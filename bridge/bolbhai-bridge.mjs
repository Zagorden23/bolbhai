#!/usr/bin/env node
// BolBhai desktop bridge: lets your own BolBhai account see and operate THIS computer.
//   node bolbhai-bridge.mjs --server https://your-bolbhai-host --token <pairing token from BolBhai>
// Stop any time: press Esc twice quickly, move your mouse while BolBhai is acting, or press Ctrl+C here.
// No npm install needed (Node 18+). Windows only for now.
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '1.0.0';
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
/* Server link (HTTP long-poll, outbound only)                         */
/* ------------------------------------------------------------------ */

async function main() {
  if (!SERVER || !TOKEN) {
    console.error('Usage: node bolbhai-bridge.mjs --server https://your-bolbhai-host --token <pairing token>');
    console.error('Get the exact command from BolBhai: Skydive Studio → Act → "Connect this computer".');
    process.exit(1);
  }
  if (process.platform !== 'win32') {
    console.error('This bridge drives Windows only for now.');
    process.exit(1);
  }
  const auth = { Authorization: `Bridge ${TOKEN}` };
  let stopping = false;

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
      console.error('The screen/input helper stopped unexpectedly. Run the bridge command again.');
      process.exit(1);
    },
  );
  const screen = await native.ready;
  const run = createRunner(native, screen, () => sendStop('You moved the mouse'));

  const shutdown = () => {
    stopping = true;
    native.kill();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  console.log(`BolBhai desktop bridge ${VERSION}`);
  console.log(`Server: ${SERVER}   Screen: ${screen.width}x${screen.height}`);
  console.log('BolBhai can now see this screen and use the mouse and keyboard when you ask it to in Act mode.');
  console.log('Stop: press Esc twice, move your mouse while it acts, or press Ctrl+C here.\n');

  const query = `screen=${screen.width}x${screen.height}&platform=${process.platform}&version=${VERSION}`;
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
      console.log(`→ ${cmd.action}${label ? ` — ${label}` : ''}`);
      let result;
      try {
        result = await run(cmd);
      } catch (err) {
        console.log(`  ✗ ${err.message}`);
        result = { ok: false, error: err.message };
      }
      await fetch(`${SERVER}/api/bridge/result`, {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: cmd.id, ...result }),
        signal: AbortSignal.timeout(30000),
      });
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
