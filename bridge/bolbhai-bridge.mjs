#!/usr/bin/env node
// BolBhai desktop bridge: lets your own BolBhai account see and operate THIS computer,
// and chat with the AI programs installed on it (OpenCode, Google Antigravity).
//   node bolbhai-bridge.mjs --server https://your-bolbhai-host --token <pairing token from BolBhai>
// Stop any time: press Esc twice quickly, move your mouse while BolBhai is acting, or press Ctrl+C here.
// No npm install needed (Node 18+). Windows only for now.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { readdir, rename, stat } from 'node:fs/promises';
import os from 'node:os';
import readline from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '1.2.0';
const MAX_SHOT_WIDTH = 1280;
const TAKEOVER_PX = 40; // physical mouse movement that counts as "the user took over"

const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const SERVER = String(flag('server') || process.env.BOLBHAI_SERVER || '').replace(/\/+$/, '');
const TOKEN = String(flag('token') || process.env.BOLBHAI_BRIDGE_TOKEN || '');

/* ------------------------------------------------------------------ */
/* Native helper: one long-lived PowerShell process running C#         */
/* ------------------------------------------------------------------ */

const CSHARP = String.raw`
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class BB {
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);

  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }

  static readonly object OutLock = new object();
  static long suppressEscUntil = 0;
  static int W, H;

  static void Emit(string line) { lock (OutLock) { Console.Out.WriteLine(line); Console.Out.Flush(); } }

  static void Send(params INPUT[] inputs) {
    if (SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))) != inputs.Length)
      throw new Exception("Windows blocked the input (an elevated window may be focused).");
  }
  static INPUT Mouse(uint flags, uint data) { var i = new INPUT { type = 0 }; i.u.mi.dwFlags = flags; i.u.mi.mouseData = data; return i; }
  static INPUT Key(ushort vk, ushort scan, uint flags) { var i = new INPUT { type = 1 }; i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags; return i; }
  static bool Extended(int vk) { return (vk >= 0x21 && vk <= 0x2E) || vk == 0x5B || vk == 0x5C; }

  static string Pos() { POINT p; GetCursorPos(out p); return p.X + " " + p.Y; }

  static string Shot(int maxW) {
    using (var full = new Bitmap(W, H, PixelFormat.Format24bppRgb)) {
      using (var g = Graphics.FromImage(full)) g.CopyFromScreen(0, 0, 0, 0, new Size(W, H));
      int ow = Math.Min(maxW, W), oh = (int)Math.Round(H * (ow / (double)W));
      using (var small = new Bitmap(ow, oh, PixelFormat.Format24bppRgb)) {
        using (var g = Graphics.FromImage(small)) {
          g.InterpolationMode = InterpolationMode.HighQualityBilinear;
          g.DrawImage(full, 0, 0, ow, oh);
        }
        var codec = ImageCodecInfo.GetImageEncoders().First(c => c.MimeType == "image/jpeg");
        var prm = new EncoderParameters(1);
        prm.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 70L);
        using (var ms = new MemoryStream()) {
          small.Save(ms, codec, prm);
          return ow + " " + oh + " " + Convert.ToBase64String(ms.ToArray());
        }
      }
    }
  }

  static void Click(int x, int y, string button, int count) {
    SetCursorPos(x, y);
    Thread.Sleep(40);
    uint down = button == "right" ? 0x0008u : button == "middle" ? 0x0020u : 0x0002u;
    uint up = button == "right" ? 0x0010u : button == "middle" ? 0x0040u : 0x0004u;
    for (int i = 0; i < count; i++) { Send(Mouse(down, 0), Mouse(up, 0)); Thread.Sleep(60); }
  }

  static void Scroll(int x, int y, int notches) {
    SetCursorPos(x, y);
    Thread.Sleep(30);
    Send(Mouse(0x0800, unchecked((uint)(notches * 120))));
  }

  static void TypeText(string text) {
    foreach (char c in text) {
      if (c == '\r') continue;
      if (c == '\n') Send(Key(0x0D, 0, 0), Key(0x0D, 0, 2));
      else if (c == '\t') Send(Key(0x09, 0, 0), Key(0x09, 0, 2));
      else Send(Key(0, c, 4), Key(0, c, 4 | 2));
      Thread.Sleep(12);
    }
  }

  static void Keys(int[] vks) {
    if (vks.Contains(0x1B)) Interlocked.Exchange(ref suppressEscUntil, DateTime.UtcNow.Ticks + TimeSpan.FromMilliseconds(600).Ticks);
    foreach (int vk in vks) Send(Key((ushort)vk, 0, Extended(vk) ? 1u : 0u));
    foreach (int vk in vks.Reverse()) Send(Key((ushort)vk, 0, (Extended(vk) ? 1u : 0u) | 2u));
  }

  static void Open(string target) {
    Process.Start(new ProcessStartInfo(target) { UseShellExecute = true });
  }

  static void WatchEsc() {
    bool wasDown = false;
    while (true) {
      bool down = (GetAsyncKeyState(0x1B) & 0x8000) != 0;
      if (down && !wasDown && DateTime.UtcNow.Ticks > Interlocked.Read(ref suppressEscUntil)) Emit("ESC");
      wasDown = down;
      Thread.Sleep(25);
    }
  }

  static string B64(string s) { return Encoding.UTF8.GetString(Convert.FromBase64String(s)); }

  public static void Run() {
    SetProcessDPIAware();
    // shortcut: primary monitor only (SM_CXSCREEN/SM_CYSCREEN); use the virtual-screen metrics 76-79 when multi-monitor support is needed.
    W = GetSystemMetrics(0); H = GetSystemMetrics(1);
    new Thread(WatchEsc) { IsBackground = true }.Start();
    Emit("READY " + W + " " + H);
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      string[] p = line.Split(' ');
      try {
        string res = "";
        switch (p[0]) {
          case "pos": res = Pos(); break;
          case "shot": res = Shot(int.Parse(p[1])); break;
          case "move": SetCursorPos(int.Parse(p[1]), int.Parse(p[2])); res = Pos(); break;
          case "click": Click(int.Parse(p[1]), int.Parse(p[2]), p[3], int.Parse(p[4])); res = Pos(); break;
          case "scroll": Scroll(int.Parse(p[1]), int.Parse(p[2]), int.Parse(p[3])); res = Pos(); break;
          case "type": TypeText(B64(p[1])); res = Pos(); break;
          case "keys": Keys(p[1].Split(',').Select(int.Parse).ToArray()); res = Pos(); break;
          case "open": Open(B64(p[1])); res = Pos(); break;
          default: throw new Exception("unknown op " + p[0]);
        }
        Emit("OK " + res);
      } catch (Exception e) {
        Emit("ERR " + e.Message.Replace('\r', ' ').Replace('\n', ' '));
      }
    }
  }
}
`;

const PS_SCRIPT = `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
${CSHARP}
'@ -ReferencedAssemblies System.Drawing, System.Linq, System.Core
[BB]::Run()`;

export function startNative(onEsc, onExit = () => {}) {
  const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(PS_SCRIPT, 'utf16le').toString('base64')], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const waiting = [];
  let readyResolve;
  let readyReject;
  const ready = new Promise((res, rej) => {
    readyResolve = res;
    readyReject = rej;
  });
  let stderr = '';
  ps.stderr.on('data', (d) => {
    stderr += d;
  });
  ps.on('exit', (code) => {
    readyReject(new Error(`Native helper exited (${code}). ${stderr.trim().slice(0, 800)}`));
    while (waiting.length) waiting.shift().reject(new Error('Native helper stopped.'));
    onExit(code);
  });
  ps.stdin.on('error', () => {}); // a write after the helper died is reported through 'exit' above
  readline.createInterface({ input: ps.stdout }).on('line', (line) => {
    if (line === 'ESC') return onEsc();
    if (line.startsWith('READY ')) {
      const [, w, h] = line.split(' ');
      return readyResolve({ width: Number(w), height: Number(h) });
    }
    const next = waiting.shift();
    if (!next) return;
    if (line.startsWith('OK')) next.resolve(line.slice(3));
    else next.reject(new Error(line.slice(4) || 'Native action failed.'));
  });
  // Calls are serialized: the C# loop answers one line per request, in order.
  const call = (cmd) =>
    new Promise((resolve, reject) => {
      waiting.push({ resolve, reject });
      ps.stdin.write(`${cmd}\n`);
    });
  return { ready, call, kill: () => ps.kill() };
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

const VK = {
  ctrl: 0x11, control: 0x11, alt: 0x12, shift: 0x10, win: 0x5b, windows: 0x5b, meta: 0x5b, cmd: 0x5b,
  enter: 0x0d, return: 0x0d, tab: 0x09, esc: 0x1b, escape: 0x1b, space: 0x20, backspace: 0x08,
  delete: 0x2e, del: 0x2e, insert: 0x2d, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22,
  up: 0x26, down: 0x28, left: 0x25, right: 0x27, capslock: 0x14, printscreen: 0x2c,
  ';': 0xba, '=': 0xbb, plus: 0xbb, ',': 0xbc, '-': 0xbd, minus: 0xbd, '.': 0xbe, '/': 0xbf, '`': 0xc0,
  '[': 0xdb, '\\': 0xdc, ']': 0xdd, "'": 0xde,
};

export function keysToVk(combo) {
  const names = String(combo || '').toLowerCase().split('+').map((s) => s.trim()).filter(Boolean);
  if (!names.length || names.length > 5) throw new Error(`Invalid key combo "${combo}".`);
  return names.map((n) => {
    if (VK[n] != null) return VK[n];
    if (/^[a-z0-9]$/.test(n)) return n.toUpperCase().charCodeAt(0);
    const f = /^f([1-9]|1[0-9]|2[0-4])$/.exec(n);
    if (f) return 0x6f + Number(f[1]);
    throw new Error(`Unknown key "${n}".`);
  });
}

export function isSafeOpenTarget(target) {
  return /^https?:\/\/[^\s"]+$/i.test(target) || /^[\w .-]{1,80}$/.test(target);
}

const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createRunner(native, screen, onTakeover) {
  // Where the agent last left (or first saw) the cursor in the current run. Any move away from it
  // before the agent's next input means the user took over. A new run, or a step the user just
  // approved in the browser (cmd.fresh), starts a new baseline, because the user moved the mouse on purpose.
  let runId = null;
  let baseline = null;
  let stoppedRun = null;
  const px = (n, size) => Math.max(0, Math.min(size - 1, Math.round((Number(n) / 1000) * size)));
  const parsePos = (s) => s.split(' ').map(Number);

  async function screenshot() {
    const [w, h, data] = (await native.call(`shot ${MAX_SHOT_WIDTH}`)).split(' ');
    const [cx, cy] = parsePos(await native.call('pos'));
    if (!baseline) baseline = [cx, cy];
    return {
      image: `data:image/jpeg;base64,${data}`,
      width: Number(w),
      height: Number(h),
      cursor: { x: Math.round((cx / screen.width) * 1000), y: Math.round((cy / screen.height) * 1000) },
    };
  }

  return async function run(cmd) {
    const a = cmd.action;
    if (cmd.runId !== runId || cmd.fresh) {
      runId = cmd.runId;
      baseline = null;
      stoppedRun = null;
    }
    if (a !== 'screenshot' && a !== 'wait') {
      if (stoppedRun === runId) throw new Error('The user took over this run. Stop and ask how to continue.');
      const [cx, cy] = parsePos(await native.call('pos'));
      if (baseline && Math.hypot(cx - baseline[0], cy - baseline[1]) > TAKEOVER_PX) {
        stoppedRun = runId;
        onTakeover();
        throw new Error('The user moved the mouse and took over. Stop and ask how to continue.');
      }
    }
    const x = px(cmd.x, screen.width);
    const y = px(cmd.y, screen.height);
    let settle = 450;
    let pos;
    switch (a) {
      case 'screenshot':
        settle = 0;
        break;
      case 'wait':
        settle = Math.max(200, Math.min(10000, Number(cmd.ms) || 1000));
        break;
      case 'move':
        pos = await native.call(`move ${x} ${y}`);
        break;
      case 'click':
      case 'double_click':
      case 'right_click':
        pos = await native.call(`click ${x} ${y} ${a === 'right_click' ? 'right' : 'left'} ${a === 'double_click' ? 2 : 1}`);
        settle = 700;
        break;
      case 'scroll': {
        const n = Math.max(1, Math.min(20, Number(cmd.amount) || 5));
        pos = await native.call(`scroll ${x} ${y} ${cmd.direction === 'up' ? n : -n}`);
        break;
      }
      case 'type':
        if (!cmd.text) throw new Error('Nothing to type.');
        pos = await native.call(`type ${b64(String(cmd.text).slice(0, 2000))}`);
        break;
      case 'key':
        pos = await native.call(`keys ${keysToVk(cmd.keys).join(',')}`);
        settle = 600;
        break;
      case 'open':
        if (!isSafeOpenTarget(String(cmd.target || ''))) throw new Error('Open only accepts an http(s) URL or a plain app name.');
        pos = await native.call(`open ${b64(cmd.target)}`);
        settle = 1800;
        break;
      default:
        throw new Error(`Unsupported action "${a}".`);
    }
    if (pos) baseline = parsePos(pos);
    if (settle) await sleep(settle);
    return { ok: true, ...(await screenshot()) };
  };
}

/* ------------------------------------------------------------------ */
/* Files on this computer                                              */
/* ------------------------------------------------------------------ */

// Looking is free. BolBhai asks you in the browser, with the exact path, before it opens, moves or deletes anything,
// and "delete" only ever means the Recycle Bin.
const FIND_MS = 25_000;
const FIND_MORE_MS = 4_000; // after the first hit; folders near the top are searched first
const FACTS_MS = 4_000;
const RECYCLE_WAIT_MS = 30_000;
const NOT_SEARCHED = /^(\$.*|system volume information|windows|node_modules|\.git)$/i;

const lower = (p) => path.resolve(p).toLowerCase();
const inside = (p, folder) => lower(p) === lower(folder) || lower(p).startsWith(`${lower(folder)}\\`);

/** A path as Windows really knows it: no "..", short names or trailing dots. Throws when it is not a plain local path. */
function localPath(value) {
  const text = String(value || '').trim().replace(/\//g, '\\');
  if (!/^[a-z]:\\/i.test(text) || /[*?"<>|\u0000-\u001f]/.test(text) || text.indexOf(':', 2) > 0) {
    throw new Error('Give one full path on this computer, like D:\\Games\\old.zip.');
  }
  return path.resolve(text);
}

/**
 * The exact path that may be deleted or moved, or an error that says why not. It only looks and never changes anything.
 * Refused: drives, Windows and program folders, and your main personal folders (what is in the personal ones is fine).
 */
export function changeablePath(value) {
  const full = localPath(value);
  if (!lstatSync(full, { throwIfNoEntry: false })) throw new Error(`${full} is not there.`);
  const exact = full === path.parse(full).root ? full : path.join(realpathSync.native(path.dirname(full)), path.basename(full));
  const home = os.homedir();
  const system = [process.env.SystemRoot || 'C:\\Windows', process.env.ProgramData].filter(Boolean);
  const keep = [
    ...system, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], home,
    ...['Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Videos', 'AppData', 'AppData\\Local', 'AppData\\Roaming', 'OneDrive'].map((f) => path.join(home, f)),
  ].filter(Boolean);
  for (const p of [exact, realpathSync.native(full)]) {
    if (p === path.parse(p).root || system.some((f) => inside(p, f)) || keep.some((f) => inside(f, p))) {
      throw new Error(`${p} is protected: BolBhai never moves or deletes drives, Windows and program folders, or your main personal folders.`);
    }
  }
  return exact;
}

const kindOf = (entry) => (entry.isDirectory() ? 'folder' : 'file');

async function describe(full) {
  const s = await stat(full).catch(() => null);
  return { path: full, kind: s ? kindOf(s) : 'file', size: s?.isFile() ? s.size : undefined, changed: s?.mtime.toISOString().slice(0, 10) };
}

/** Walks folders side by side until `visit(dir, entry)` has seen everything, it returns true, or the time is up. */
async function walk(folders, ms, visit) {
  const until = Date.now() + ms;
  const queue = [...folders];
  while (queue.length) {
    if (Date.now() > until) return false;
    const batch = queue.splice(0, 32);
    const lists = await Promise.all(batch.map((dir) => readdir(dir, { withFileTypes: true }).catch(() => []))); // no permission: skipped
    for (const [i, entries] of lists.entries()) {
      for (const entry of entries) {
        const next = visit(batch[i], entry);
        if (next === 'stop') return false;
        if (next !== 'skip' && entry.isDirectory()) queue.push(path.join(batch[i], entry.name));
      }
    }
  }
  return true;
}

async function findFiles(query, folder) {
  const wanted = String(query || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!wanted.length) throw new Error('Say what to look for: a word or two from the name.');
  const drives = [...'CDEFGHIJKLMNOPQRSTUVWXYZ'].map((l) => `${l}:\\`).filter((d) => existsSync(d));
  const hits = [];
  let enough = Infinity;
  const complete = await walk(folder ? [localPath(folder)] : drives, FIND_MS, (dir, entry) => {
    if (Date.now() > enough) return 'stop';
    if (NOT_SEARCHED.test(entry.name)) return 'skip';
    const name = entry.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    if (!wanted.every((w) => name.includes(w))) return '';
    if (!hits.length) enough = Date.now() + FIND_MORE_MS;
    hits.push(path.join(dir, entry.name));
    return hits.length >= 40 ? 'stop' : 'skip'; // a folder that fits is one hit, not everything in it
  });
  return { items: await Promise.all(hits.map(describe)), complete };
}

// Windows itself moves it, in a process of its own: if something does not fit in the Recycle Bin, Windows asks on this
// screen before it deletes for good (FOF_WANTNUKEWARNING), and that question must not hold up everything else.
const RECYCLE_PS = `Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class Bin {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Op {
    public IntPtr hwnd; public uint func; public string from; public string to; public ushort flags;
    [MarshalAs(UnmanagedType.Bool)] public bool aborted; public IntPtr names; public string title;
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHFileOperationW(ref Op op);
  public static void Recycle(string path) {
    var op = new Op { func = 3, from = path + "\\0", flags = 0x0040 | 0x0010 | 0x0004 | 0x4000 };
    SHFileOperationW(ref op);
  }
}
'@
[Bin]::Recycle($env:BOLBHAI_RECYCLE)`;

function recycle(full) {
  const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(RECYCLE_PS, 'utf16le').toString('base64')], {
    env: { ...process.env, BOLBHAI_RECYCLE: full },
    stdio: 'ignore',
    windowsHide: true,
  });
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, RECYCLE_WAIT_MS);
    for (const event of ['exit', 'error']) ps.on(event, () => resolve(clearTimeout(timer)));
  });
}

/** One file action. `tools` are the parts that really change something, so tests can replace them. */
export async function fileAction(cmd, tools = {}) {
  switch (cmd.op) {
    case 'find':
      return { ok: true, ...(await findFiles(cmd.query, cmd.path)) };
    case 'list': {
      const dir = localPath(cmd.path);
      const entries = await readdir(dir, { withFileTypes: true });
      const items = await Promise.all(entries.slice(0, 200).map((e) => describe(path.join(dir, e.name))));
      return { ok: true, items, complete: entries.length <= 200 };
    }
    case 'facts': {
      // What the user is shown before they approve: is it a folder, and how much is in it?
      const full = cmd.change ? changeablePath(cmd.path) : localPath(cmd.path);
      const s = await stat(full);
      if (s.isFile()) return { ok: true, path: full, kind: 'file', size: s.size };
      const found = [];
      const complete = await walk([full], FACTS_MS, (dir, e) => {
        if (e.isFile()) found.push(path.join(dir, e.name));
        return '';
      });
      const sizes = await Promise.all(found.slice(0, 5000).map((f) => stat(f).then((x) => x.size, () => 0)));
      return { ok: true, path: full, kind: 'folder', files: found.length, size: sizes.reduce((a, b) => a + b, 0), complete: complete && found.length <= 5000 };
    }
    case 'open': {
      const full = localPath(cmd.path);
      if (!existsSync(full)) throw new Error(`${full} is not there.`);
      await tools.open(full);
      return { ok: true, path: full };
    }
    case 'move': {
      const from = changeablePath(cmd.path);
      const to = localPath(cmd.to);
      if (existsSync(to)) throw new Error(`There is already something at ${to}.`);
      if (path.parse(from).root.toLowerCase() !== path.parse(to).root.toLowerCase()) throw new Error('Moving to another drive is not possible yet, only within the same drive.');
      await rename(from, to);
      return { ok: true, path: from, to };
    }
    case 'delete': {
      const full = changeablePath(cmd.path);
      await (tools.recycle || recycle)(full);
      return { ok: true, path: full, done: !existsSync(full) };
    }
    default:
      throw new Error(`Unsupported file action "${cmd.op}".`);
  }
}

/* ------------------------------------------------------------------ */
/* AI programs on this computer (OpenCode, Google Antigravity)         */
/* ------------------------------------------------------------------ */

// Both speak the Agent Client Protocol (ACP): JSON-RPC, one message per line, over stdin/stdout.
// They run unmodified, with your own account, and only for the BolBhai account this bridge is paired with.
const AGENT_DIR = path.join(os.homedir(), 'BolBhai');
const AGENT_IDLE_MS = 10 * 60_000;
const AGENT_ACTIONS = new Set(['models', 'agent', 'agent_cancel', 'agent_permission']);

const onPath = (name) => spawnSync('where.exe', [name], { windowsHide: true }).status === 0;
const AGY = process.env.BOLBHAI_ANTIGRAVITY_BIN || path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe');
const OPENCODE_BIN = process.env.BOLBHAI_OPENCODE_BIN || '';

const ENGINES = {
  opencode: {
    name: 'OpenCode',
    installed: () => (OPENCODE_BIN ? existsSync(OPENCODE_BIN) : onPath('opencode')),
    command: OPENCODE_BIN ? [OPENCODE_BIN, ['acp']] : ['cmd.exe', ['/d', '/s', '/c', 'opencode acp']],
    env: {
      OPENCODE_DISABLE_CLAUDE_CODE: '1',
      // Reading is free; commands, edits and anything outside the folder ask you first.
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        permissions: [
          { action: '*', resource: '*', effect: 'ask' },
          ...['read', 'glob', 'grep', 'websearch', 'webfetch'].map((action) => ({ action, resource: '*', effect: 'allow' })),
          { action: 'external_directory', resource: '*', effect: 'ask' },
        ],
      }),
    },
    // Only OpenCode's own models. Other providers connected there would spend their own keys.
    keep: (id) => id.startsWith('opencode/'),
    free: (id) => /-free$|\/big-pickle$/.test(id),
  },
  agy: {
    name: 'Google Antigravity',
    installed: () => existsSync(AGY) || onPath('agy'),
    command: [existsSync(AGY) ? AGY : 'agy.exe', ['acp', '--include-default-customizations=false']],
    env: {},
    keep: () => true,
    free: () => false,
  },
};

const LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** The program's own thinking level for a BolBhai effort: the highest it offers that is not above the ask. */
export function pickLevel(offered, effort) {
  const wanted = LEVELS.indexOf(effort === 'very_high' ? 'xhigh' : effort);
  const known = LEVELS.filter((l) => offered.includes(l));
  return known.filter((l) => LEVELS.indexOf(l) <= wanted).at(-1) || known[0];
}

/** JSON-RPC over a child process. handlers(sessionId) returns { onUpdate, onPermission } for that session. */
export function connectAcp(child, handlers) {
  const waiting = new Map();
  let nextId = 0;
  let closed = null;
  const write = (msg) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
  const close = (why) => {
    closed ||= new Error(why);
    for (const { reject } of waiting.values()) reject(closed);
    waiting.clear();
  };
  child.stdin.on('error', () => {}); // a write after the program died is reported through 'exit'
  child.stderr.resume();
  child.on('error', (err) => close(`It could not be started (${err.message}).`));
  child.on('exit', () => close('The program closed.'));
  readline.createInterface({ input: child.stdout }).on('line', async (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return; // not a protocol message
    }
    if (!msg.method) {
      const entry = waiting.get(msg.id);
      waiting.delete(msg.id);
      if (msg.error) entry?.reject(new Error(msg.error.data?.message || msg.error.message || 'The program reported an error.'));
      else entry?.resolve(msg.result || {});
    } else if (msg.method === 'session/update') {
      handlers(msg.params.sessionId)?.onUpdate(msg.params.update);
    } else if (msg.method === 'session/request_permission') {
      const outcome = (await handlers(msg.params.sessionId)?.onPermission(msg.params)) || { outcome: 'cancelled' };
      write({ id: msg.id, result: { outcome } });
    } else if (msg.id != null) {
      write({ id: msg.id, error: { code: -32601, message: 'Not supported' } });
    }
  });
  return {
    get closed() {
      return Boolean(closed);
    },
    notify: (method, params) => write({ method, params }),
    request: (method, params) =>
      new Promise((resolve, reject) => {
        if (closed) return reject(closed);
        waiting.set(++nextId, { resolve, reject });
        return write({ id: nextId, method, params });
      }),
  };
}

const optionOf = (state, category) => state?.configOptions?.find((o) => o.category === category);
const valuesOf = (option) => (option?.options || []).flatMap((o) => o.options || [o]);

/** What the program will do, as the user should read it before approving. */
function describeInput(input) {
  if (!input || typeof input !== 'object') return '';
  const { cwd, ...rest } = input;
  const only = Object.keys(rest).length === 1 ? Object.values(rest)[0] : null;
  return typeof only === 'string' ? only : JSON.stringify(rest, null, 2);
}

function describeOutput(update) {
  return (update.content || [])
    .map((c) => (c.type === 'diff' ? `${c.path}\n${c.newText || ''}` : c.content?.text || ''))
    .filter(Boolean)
    .join('\n');
}

export function createAgentRunner({ sendEvents, specs = ENGINES, dir = AGENT_DIR }) {
  const engines = new Map(); // engine id -> { child, acp, sessions, idle }
  const runs = new Map(); // command id -> { cancelled, engine, sessionId, permissions }

  function stopEngine(id) {
    const e = engines.get(id);
    if (!e) return;
    engines.delete(id);
    clearTimeout(e.idle);
    e.child.stdin.end();
    // cmd.exe starts OpenCode as its own child, so close the whole tree we started.
    if (e.child.pid && e.child.exitCode === null) spawnSync('taskkill', ['/PID', String(e.child.pid), '/T', '/F'], { windowsHide: true });
  }

  function touch(id) {
    const e = engines.get(id);
    if (!e) return;
    clearTimeout(e.idle);
    e.idle = setTimeout(() => (e.sessions.size ? touch(id) : stopEngine(id)), AGENT_IDLE_MS);
    e.idle.unref();
  }

  async function engine(id) {
    if (engines.get(id)?.acp.closed) stopEngine(id);
    if (!engines.has(id)) {
      const sessions = new Map(); // session id -> { onUpdate, onPermission }
      const { command, env } = specs[id];
      mkdirSync(dir, { recursive: true });
      const child = spawn(command[0], command[1], { cwd: dir, env: { ...process.env, ...env }, windowsHide: true });
      const acp = connectAcp(child, (sessionId) => sessions.get(sessionId));
      const ready = acp.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'bolbhai-bridge', version: VERSION },
      });
      engines.set(id, { child, acp, sessions, ready });
    }
    const e = engines.get(id);
    touch(id);
    try {
      await e.ready;
    } catch (err) {
      stopEngine(id);
      throw err;
    }
    return e;
  }

  const newSession = (e) => e.acp.request('session/new', { cwd: dir, mcpServers: [] });
  const closeSession = (e, sessionId) => {
    if (!e || !sessionId || e.acp.closed) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, 1000);
      timer.unref?.();
      e.acp
        .request('session/close', { sessionId })
        .catch(() => {})
        .finally(() => {
          clearTimeout(timer);
          resolve();
        });
    });
  };

  async function listModels() {
    const found = Object.entries(specs).filter(([, e]) => e.installed());
    return Promise.all(
      found.map(async ([id, spec]) => {
        let e;
        let sessionId;
        try {
          e = await engine(id);
          const state = await newSession(e);
          sessionId = state?.sessionId;
          const models = valuesOf(optionOf(state, 'model'))
            .filter((o) => spec.keep(o.value))
            .map((o) => ({ id: o.value, name: String(o.name || o.value).replace(/^opencode\//i, ''), free: spec.free(o.value) }));
          return { id, name: spec.name, models };
        } catch (err) {
          return { id, name: spec.name, models: [], error: err.message };
        } finally {
          await closeSession(e, sessionId);
        }
      }),
    );
  }

  async function runAgent(cmd) {
    const run = { cancelled: false, permissions: new Map() };
    runs.set(cmd.id, run);
    const out = eventQueue(cmd.id, sendEvents);
    let e;
    let sessionId;
    try {
      e = await engine(cmd.engine);
      const state = await newSession(e);
      sessionId = state.sessionId;
      const set = (option, value) =>
        option && value && option.currentValue !== value ? e.acp.request('session/set_config_option', { sessionId, configId: option.id, value }) : null;
      const afterModel = (await set(optionOf(state, 'model'), cmd.model)) || state;
      const level = optionOf(afterModel, 'thought_level');
      await set(level, pickLevel(valuesOf(level).map((o) => o.value), cmd.effort));
      // "default" is the mode that asks before risky steps.
      const mode = optionOf(afterModel, 'mode');
      if (valuesOf(mode).some((o) => o.value === 'default')) await set(mode, 'default');

      const seen = new Map(); // tool id -> latest merged update
      const sendTool = (update, status) => {
        const t = { ...seen.get(update.toolCallId), ...update };
        seen.set(update.toolCallId, t);
        out.push({
          type: 'tool',
          id: t.toolCallId,
          title: t.title || t.kind || 'Working',
          status: status || t.status || 'in_progress',
          input: describeInput(t.rawInput).slice(0, 6000),
          output: describeOutput(t).slice(0, 4000),
        });
      };
      e.sessions.set(sessionId, {
        onUpdate(update) {
          if (update.sessionUpdate === 'agent_message_chunk') out.push({ type: 'text', text: update.content?.text || '' });
          else if (update.sessionUpdate === 'agent_thought_chunk') out.push({ type: 'thinking' });
          else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') sendTool(update);
        },
        onPermission({ toolCall, options }) {
          sendTool(toolCall, 'in_progress');
          const requestId = crypto.randomUUID();
          const t = seen.get(toolCall.toolCallId);
          const detail = describeInput(t.rawInput) || (t.locations || []).map((l) => l.path).join('\n');
          out.push({ type: 'permission', requestId, title: t.title || 'run a step', detail: detail.slice(0, 6000) });
          return new Promise((resolve) => {
            run.permissions.set(requestId, (approved) => {
              run.permissions.delete(requestId);
              // Only ever "allow once": a lasting permission is yours to give inside the program itself.
              const option = options.find((o) => o.kind === (approved ? 'allow_once' : 'reject_once'));
              resolve(option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' });
            });
          });
        },
      });
      Object.assign(run, { engine: e, sessionId });
      if (run.cancelled) return { ok: true, stopReason: 'cancelled' };
      const result = await e.acp.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: cmd.prompt }, ...(cmd.images || []).map((img) => ({ type: 'image', mimeType: img.mimeType, data: img.data }))],
      });
      return { ok: true, stopReason: result.stopReason, usage: result.usage };
    } finally {
      await out.flush();
      e?.sessions.delete(sessionId);
      await closeSession(e, sessionId);
      runs.delete(cmd.id);
      touch(cmd.engine);
    }
  }

  return {
    async handle(cmd) {
      if (cmd.action === 'models') return { ok: true, engines: await listModels() };
      if (cmd.action === 'agent') {
        if (!specs[cmd.engine]?.installed()) throw new Error('That program is not installed on this computer.');
        return runAgent(cmd);
      }
      const run = runs.get(cmd.target);
      if (cmd.action === 'agent_permission') run?.permissions.get(cmd.requestId)?.(cmd.approved === true);
      if (cmd.action === 'agent_cancel' && run) {
        run.cancelled = true;
        for (const answer of run.permissions.values()) answer(false);
        if (run.sessionId) run.engine.acp.notify('session/cancel', { sessionId: run.sessionId });
      }
      return { ok: true };
    },
    stop: () => [...engines.keys()].forEach(stopEngine),
  };
}

/** Sends progress in small batches, in order. Text chunks that wait together are joined. */
export function eventQueue(id, send, delayMs = 200) {
  let events = [];
  let timer = null;
  let seq = 0;
  let sending = Promise.resolve();
  const flush = () => {
    clearTimeout(timer);
    timer = null;
    if (events.length) {
      const batch = { id, seq: ++seq, events };
      events = [];
      sending = sending.then(() => send(batch)).catch(() => {}); // the run itself goes on; its result is still sent
    }
    return sending;
  };
  return {
    push(event) {
      const last = events.at(-1);
      if (event.type === last?.type && event.type === 'text') last.text += event.text;
      else if (event.type !== 'thinking' || last?.type !== 'thinking') events.push(event);
      timer ||= setTimeout(flush, delayMs);
    },
    flush,
  };
}

/* ------------------------------------------------------------------ */
/* Server link (HTTP long-poll, outbound only)                         */
/* ------------------------------------------------------------------ */

async function main() {
  if (!SERVER || !TOKEN) {
    console.error('Usage: node bolbhai-bridge.mjs --server https://your-bolbhai-host --token <pairing token>');
    console.error('Get the exact command from BolBhai: Karjak Live → My Computer → "Connect this computer".');
    process.exit(1);
  }
  if (process.platform !== 'win32') {
    console.error('This bridge drives Windows only for now.');
    process.exit(1);
  }
  const auth = { Authorization: `Bridge ${TOKEN}` };
  let stopping = false;

  // Sends JSON and tries again on a network problem or a server error.
  const post = async (route, body) => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        const res = await fetch(`${SERVER}/api/bridge/${route}`, {
          method: 'POST',
          headers: { ...auth, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(30000),
        });
        if (res.status < 500) return;
        throw new Error(`HTTP ${res.status}`);
      } catch (err) {
        if (attempt === 3) throw err;
        await sleep(attempt * 1000);
      }
    }
  };
  const agents = createAgentRunner({ sendEvents: (batch) => post('event', batch) });

  const sendStop = (reason) => {
    console.log(`\n■ ${reason} — telling BolBhai to stop.`);
    fetch(`${SERVER}/api/bridge/stop`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }) }).catch(() => {});
  };

  let lastEsc = 0;
  const native = startNative(
    () => {
      const now = Date.now();
      if (now - lastEsc < 800) sendStop('Esc pressed twice');
      lastEsc = now;
    },
    () => {
      if (stopping) return;
      agents.stop();
      console.error('The screen/input helper stopped unexpectedly. Run the bridge command again.');
      process.exit(1);
    },
  );
  const screen = await native.ready;
  const run = createRunner(native, screen, () => sendStop('You moved the mouse'));

  const shutdown = () => {
    stopping = true;
    agents.stop();
    native.kill();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  console.log(`BolBhai desktop bridge ${VERSION}`);
  console.log(`Server: ${SERVER}   Screen: ${screen.width}x${screen.height}`);
  console.log('BolBhai can now see this screen and use the mouse and keyboard when you ask it to.');
  console.log('It can also find files for you. It asks you in the browser before it opens, moves or deletes one.');
  console.log(`Chat can also use OpenCode and Google Antigravity if they are installed here. They work in ${AGENT_DIR}.`);
  console.log('Stop: press Esc twice, move your mouse while it acts, or press Ctrl+C here.\n');

  const query = `screen=${screen.width}x${screen.height}&platform=${process.platform}&version=${VERSION}&agents=1&files=1&boot=${crypto.randomUUID()}`;
  let backoff = 1000;
  let announced = false;
  while (!stopping) {
    try {
      const res = await fetch(`${SERVER}/api/bridge/poll?${query}`, { headers: auth, signal: AbortSignal.timeout(40000) });
      if (res.status === 401) {
        console.error('BolBhai rejected the pairing token. Generate a new command in BolBhai and run it again.');
        return shutdown();
      }
      if (!res.ok && res.status !== 204) throw new Error(`HTTP ${res.status}`);
      if (!announced) {
        console.log('✓ Connected. Waiting for actions…');
        announced = true;
      }
      backoff = 1000;
      if (res.status === 204) continue;
      const cmd = await res.json();
      // Labels are model-written: strip control characters so they cannot inject terminal escape codes.
      const label = String(cmd.label || '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
      if (AGENT_ACTIONS.has(cmd.action) || cmd.action === 'files') {
        if (cmd.action === 'agent' || cmd.action === 'files') console.log(`→ ${label}`);
        // Runs beside the poll loop, so stop and approve commands still get through.
        (cmd.action === 'files' ? fileAction(cmd, { open: (file) => native.call(`open ${b64(file)}`) }) : agents.handle(cmd))
          .catch((err) => ({ ok: false, error: err.message }))
          .then((out) => post('result', { id: cmd.id, ...out }))
          .catch((err) => console.log(`  ✗ could not report back (${err.message})`));
        continue;
      }
      console.log(`→ ${cmd.action}${label ? ` — ${label}` : ''}`);
      let result;
      try {
        result = await run(cmd);
      } catch (err) {
        console.log(`  ✗ ${err.message}`);
        result = { ok: false, error: err.message };
      }
      await post('result', { id: cmd.id, ...result });
    } catch (err) {
      if (stopping) break;
      console.log(`… connection problem (${err.message}); retrying in ${Math.round(backoff / 1000)}s`);
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 15000);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
