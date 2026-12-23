#!/usr/bin/env node
// BolBhai device bridge: lets your own BolBhai account see and operate a device you choose, and chat with the AI
// programs installed on it (OpenCode, Google Antigravity).
//   node bolbhai-bridge.mjs --server https://your-bolbhai-host --token <pairing token from BolBhai>
// Works on Windows, macOS and Linux (X11). Add --android to control an Android phone or tablet over adb instead,
// from a computer or from the phone itself (Termux). One run of this program is one device.
// Stop any time: move the mouse or touch the phone while BolBhai is acting (Windows also: Esc twice), or press Ctrl+C.
// On Windows it goes on without its window: the B icon next to the clock shows that and disconnects it. Add --here to
// keep it in the window. Without --server and --token it connects as it did the last time.
// No npm install needed (Node 18 or newer).
import { execFile, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import readline from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const VERSION = '2.1.0';
const MAX_SHOT_WIDTH = 1280;
const TAKEOVER_PX = 40; // physical mouse movement that counts as "the user took over"
const WINDOWS = process.platform === 'win32';
const USER_HOLD_MS = 30_000; // the AI waits this long after you last controlled the device yourself

const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const HOME = path.join(os.homedir(), 'BolBhai');
const SAVED = path.join(HOME, 'bridge.json'); // the last connection, for starting it again
const saved = () => {
  try {
    return JSON.parse(readFileSync(SAVED, 'utf8'));
  } catch {
    return {};
  }
};
const given = { server: flag('server') || process.env.BOLBHAI_SERVER, token: flag('token') || process.env.BOLBHAI_BRIDGE_TOKEN };
const link = given.server || given.token ? given : saved(); // never a saved token for another server
const SERVER = String(link.server || '').replace(/\/+$/, '');
const TOKEN = String(link.token || '');

/* ------------------------------------------------------------------ */
/* Windows: one long-lived PowerShell process running C#               */
/* ------------------------------------------------------------------ */

const CSHARP = String.raw`
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32;
using Forms = System.Windows.Forms;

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
  static long lastStep = 0;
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

  static Bitmap Grab(int maxW) {
    int ow = Math.Min(maxW, W), oh = (int)Math.Round(H * (ow / (double)W));
    var small = new Bitmap(ow, oh, PixelFormat.Format24bppRgb);
    using (var full = new Bitmap(W, H, PixelFormat.Format24bppRgb)) {
      using (var g = Graphics.FromImage(full)) g.CopyFromScreen(0, 0, 0, 0, new Size(W, H));
      using (var g = Graphics.FromImage(small)) {
        g.InterpolationMode = InterpolationMode.HighQualityBilinear;
        g.DrawImage(full, 0, 0, ow, oh);
      }
    }
    return small;
  }

  static string Jpeg(Bitmap b, long quality) {
    var codec = ImageCodecInfo.GetImageEncoders().First(c => c.MimeType == "image/jpeg");
    var prm = new EncoderParameters(1);
    prm.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
    using (var ms = new MemoryStream()) { b.Save(ms, codec, prm); return Convert.ToBase64String(ms.ToArray()); }
  }

  static string Shot(int maxW) {
    using (var b = Grab(maxW)) return b.Width + " " + b.Height + " " + Jpeg(b, 70L);
  }

  static byte[] viewed; // the pixels of the last View

  // "w h full <jpeg>", or with changes: "w h parts x,y,<jpeg> ..." for what differs from the last View.
  // The boxes are found as in changedBoxes() below.
  static string View(int maxW, bool changes) {
    using (var b = Grab(maxW)) {
      int w = b.Width, h = b.Height;
      var data = b.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
      int stride = data.Stride;
      var now = new byte[stride * h];
      Marshal.Copy(data.Scan0, now, 0, now.Length);
      b.UnlockBits(data);
      var before = viewed;
      viewed = now;
      string size = w + " " + h;
      if (changes && before != null && before.Length == now.Length) {
        var boxes = new List<Rectangle>();
        for (int y = 0; y < h; y++) {
          int a = y * stride, from = a, to = a + w * 3 - 1;
          while (from <= to && before[from] == now[from]) from++;
          if (from > to) continue;
          while (before[to] == now[to]) to--;
          var line = Rectangle.FromLTRB((from - a) / 3, y, (to - a) / 3 + 1, y + 1);
          int last = boxes.Count - 1;
          if (last >= 0 && y - boxes[last].Bottom < 32) boxes[last] = Rectangle.Union(boxes[last], line);
          else boxes.Add(line);
        }
        if (boxes.Sum(r => r.Width * r.Height) < w * h / 2) {
          var res = new StringBuilder(size + " parts");
          foreach (var r in boxes) using (var part = b.Clone(r, b.PixelFormat)) res.Append(" " + r.X + "," + r.Y + "," + Jpeg(part, 60L));
          return res.ToString();
        }
      }
      return size + " full " + Jpeg(b, 60L);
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

  static void Shortcuts(string folder, bool deep, StringBuilder all) {
    try {
      foreach (var f in Directory.GetFiles(folder))
        if (f.EndsWith(".lnk", StringComparison.OrdinalIgnoreCase) || f.EndsWith(".url", StringComparison.OrdinalIgnoreCase))
          all.Append(Path.GetFileNameWithoutExtension(f) + "\t" + f + "\n");
      if (deep) foreach (var d in Directory.GetDirectories(folder)) Shortcuts(d, true, all);
    } catch (UnauthorizedAccessException) { } catch (IOException) { } catch (ArgumentException) { }
  }

  // The apps on this PC, a name and what to open on each line: the shortcuts in the Start menu and on the desktop, then
  // Windows' own list. That one has the Store's apps, but leaves out games that share one launcher, such as Riot's.
  static string Apps() {
    var all = new StringBuilder();
    Shortcuts(Environment.GetFolderPath(Environment.SpecialFolder.StartMenu), true, all);
    Shortcuts(Environment.GetFolderPath(Environment.SpecialFolder.CommonStartMenu), true, all);
    Shortcuts(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), false, all);
    Shortcuts(Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory), false, all);
    dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application"));
    foreach (dynamic app in shell.NameSpace("shell:AppsFolder").Items()) all.Append(app.Name + "\tshell:AppsFolder\\" + app.Path + "\n");
    return Convert.ToBase64String(Encoding.UTF8.GetBytes(all.ToString()));
  }

  // The icon next to the clock. It shows that BolBhai can use this PC, and it is where you end that.
  static void Tray(string startCommand) {
    var picture = new Bitmap(32, 32);
    using (var g = Graphics.FromImage(picture)) {
      g.SmoothingMode = SmoothingMode.AntiAlias;
      g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAlias;
      g.FillEllipse(new SolidBrush(Color.FromArgb(240, 138, 93)), 0, 0, 31, 31);
      var middle = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };
      g.DrawString("B", new Font("Georgia", 22, FontStyle.Bold, GraphicsUnit.Pixel), new SolidBrush(Color.FromArgb(42, 24, 16)), new RectangleF(0, 1, 32, 32), middle);
    }
    var icon = new Forms.NotifyIcon { Icon = Icon.FromHandle(picture.GetHicon()), Text = "BolBhai can use this PC. Right-click to disconnect." };
    var run = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run");
    var auto = new Forms.ToolStripMenuItem("Start with Windows") { CheckOnClick = true, Checked = run.GetValue("BolBhai") != null };
    auto.Click += (s, e) => { if (auto.Checked) run.SetValue("BolBhai", startCommand); else run.DeleteValue("BolBhai", false); };
    var menu = new Forms.ContextMenuStrip();
    menu.Items.Add(auto);
    menu.Items.Add("Disconnect BolBhai", null, (s, e) => { icon.Visible = false; Emit("QUIT"); });
    icon.ContextMenuStrip = menu;
    icon.Visible = true;
    icon.ShowBalloonTip(8000, "BolBhai can use this PC", "To disconnect it, right-click the B next to the clock.", Forms.ToolTipIcon.None);
    Forms.Application.Run();
  }

  static void WatchEsc() {
    bool wasDown = false;
    while (true) {
      bool down = (GetAsyncKeyState(0x1B) & 0x8000) != 0;
      if (down && !wasDown && DateTime.UtcNow.Ticks > Interlocked.Read(ref suppressEscUntil)) Emit("ESC");
      wasDown = down;
      Thread.Sleep(DateTime.UtcNow.Ticks - Interlocked.Read(ref lastStep) < TimeSpan.FromMinutes(10).Ticks ? 25 : 500); // spares the battery
    }
  }

  static string B64(string s) { return Encoding.UTF8.GetString(Convert.FromBase64String(s)); }

  public static void Run(string startCommand) {
    SetProcessDPIAware();
    if (startCommand != "") {
      var tray = new Thread(() => Tray(startCommand)) { IsBackground = true };
      tray.SetApartmentState(ApartmentState.STA);
      tray.Start();
    }
    // shortcut: primary monitor only (SM_CXSCREEN/SM_CYSCREEN); use the virtual-screen metrics 76-79 when multi-monitor support is needed.
    W = GetSystemMetrics(0); H = GetSystemMetrics(1);
    new Thread(WatchEsc) { IsBackground = true }.Start();
    Emit("READY " + W + " " + H);
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      string[] p = line.Split(' ');
      Interlocked.Exchange(ref lastStep, DateTime.UtcNow.Ticks);
      try {
        string res = "";
        switch (p[0]) {
          case "pos": res = Pos(); break;
          case "shot": res = Shot(int.Parse(p[1])); break;
          case "view": res = View(int.Parse(p[1]), p[2] == "1"); break;
          case "move": SetCursorPos(int.Parse(p[1]), int.Parse(p[2])); res = Pos(); break;
          case "click": Click(int.Parse(p[1]), int.Parse(p[2]), p[3], int.Parse(p[4])); res = Pos(); break;
          case "scroll": Scroll(int.Parse(p[1]), int.Parse(p[2]), int.Parse(p[3])); res = Pos(); break;
          case "type": TypeText(B64(p[1])); res = Pos(); break;
          case "keys": Keys(p[1].Split(',').Select(int.Parse).ToArray()); res = Pos(); break;
          case "open": Open(B64(p[1])); res = Pos(); break;
          case "apps": res = Apps(); break;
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
'@ -ReferencedAssemblies System.Drawing, System.Windows.Forms, System.Linq, System.Core, Microsoft.CSharp
[BB]::Run($env:BOLBHAI_TRAY)`;

/** With `startCommand` (what starts this bridge at sign-in, if you choose that) there is an icon next to the clock. */
export function startNative(onEsc, onExit = () => {}, { startCommand = '', onQuit = () => {} } = {}) {
  const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(PS_SCRIPT, 'utf16le').toString('base64')], {
    env: { ...process.env, BOLBHAI_TRAY: startCommand },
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
    if (line === 'QUIT') return onQuit();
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

const CALL_MS = 35_000; // typing 2000 characters takes 24 s

/** The helper that `start` starts. When it stops or hangs, that one step fails and the next step gets a new helper. */
export function steadyNative(start, limitMs = CALL_MS) {
  let helper = null;
  const running = () => {
    if (!helper) {
      const mine = start(() => {
        if (helper === mine) helper = null;
      });
      helper = mine;
    }
    return helper;
  };
  return {
    get ready() {
      return running().ready;
    },
    async call(cmd) {
      const mine = running();
      await mine.ready;
      let timer;
      const late = new Promise((_, reject) => {
        timer = setTimeout(() => {
          mine.kill();
          reject(new Error('This computer did not react in time. Take a new screenshot and try again.'));
        }, limitMs);
      });
      return Promise.race([mine.call(cmd), late]).finally(() => clearTimeout(timer));
    },
    kill: () => helper?.kill(),
  };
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

function keyNames(combo) {
  const names = String(combo || '').toLowerCase().split('+').map((s) => s.trim()).filter(Boolean);
  if (!names.length || names.length > 5) throw new Error(`Invalid key combo "${combo}".`);
  return names;
}

const unknownKey = (name) => {
  throw new Error(`Unknown key "${name}".`);
};

export function keysToVk(combo) {
  return keyNames(combo).map((n) => {
    if (VK[n] != null) return VK[n];
    if (/^[a-z0-9]$/.test(n)) return n.toUpperCase().charCodeAt(0);
    const f = /^f([1-9]|1[0-9]|2[0-4])$/.exec(n);
    if (f) return 0x6f + Number(f[1]);
    return unknownKey(n);
  });
}

export function isSafeOpenTarget(target) {
  return /^https?:\/\/[^\s"]+$/i.test(target) || /^[\w .-]{1,80}$/.test(target);
}

const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Carries out BolBhai's actions on one device. A backend has screen {width, height}, screenshot(), cursor() (null
 * without a mouse pointer), move, click, scroll, type, key, open, openPath and stop. A phone has watch() and
 * touched() instead of a pointer to notice that its user took over. view(have) is the picture for the user's own remote
 * control: only what changed since the one called `have`. Without it they get whole screenshots.
 */
export function createRunner(backend, onTakeover) {
  // Where the agent last left (or first saw) the cursor in the current run. Any move away from it
  // before the agent's next input means the user took over. A new run, or a step the user just
  // approved in the browser (cmd.fresh), starts a new baseline, because the user moved the mouse on purpose.
  let runId = null;
  let baseline = null;
  let stoppedRun = null;
  let heldAt = -USER_HOLD_MS; // when the user last acted on this device from BolBhai
  const px = (n, size) => Math.max(0, Math.min(size - 1, Math.round((Number(n) / 1000) * size)));

  async function screenshot(cmd) {
    const shot = cmd.remote && backend.view ? await backend.view(cmd.have) : await backend.screenshot();
    const at = await backend.cursor();
    if (at && !baseline) baseline = at;
    const { width, height } = backend.screen;
    return { ...shot, cursor: at ? { x: Math.round((at[0] / width) * 1000), y: Math.round((at[1] / height) * 1000) } : null };
  }

  return async function run(cmd) {
    const a = cmd.action;
    const acting = a !== 'screenshot' && a !== 'wait';
    // cmd.remote is the user themselves, from another of their devices: the takeover rules are not for them.
    if (cmd.remote) {
      if (acting) heldAt = performance.now();
    } else if (cmd.runId !== runId || cmd.fresh) {
      runId = cmd.runId;
      baseline = null;
      stoppedRun = null;
      await backend.watch?.();
    }
    if (acting && !cmd.remote) {
      if (performance.now() - heldAt < USER_HOLD_MS) throw new Error('The user is controlling this device themselves right now. Stop and ask how to continue.');
      if (stoppedRun === runId) throw new Error('The user took over this run. Stop and ask how to continue.');
      const at = await backend.cursor();
      const moved = at && baseline && Math.hypot(at[0] - baseline[0], at[1] - baseline[1]) > TAKEOVER_PX;
      if (moved || backend.touched?.()) {
        stoppedRun = runId;
        onTakeover();
        throw new Error(`The user ${moved ? 'moved the mouse' : 'touched the screen'} and took over. Stop and ask how to continue.`);
      }
    }
    const x = px(cmd.x, backend.screen.width);
    const y = px(cmd.y, backend.screen.height);
    let settle = 450;
    switch (a) {
      case 'screenshot':
        settle = 0;
        break;
      case 'wait':
        settle = Math.max(200, Math.min(10000, Number(cmd.ms) || 1000));
        break;
      case 'move':
        await backend.move(x, y);
        break;
      case 'click':
      case 'double_click':
      case 'right_click':
        await backend.click(x, y, a === 'right_click' ? 'right' : 'left', a === 'double_click' ? 2 : 1);
        settle = 700;
        break;
      case 'scroll': {
        const n = Math.max(1, Math.min(20, Number(cmd.amount) || 5));
        await backend.scroll(x, y, cmd.direction === 'up' ? n : -n);
        break;
      }
      case 'type':
        if (!cmd.text) throw new Error('Nothing to type.');
        await backend.type(String(cmd.text).slice(0, 2000));
        break;
      case 'key':
        await backend.key(cmd.keys);
        settle = 600;
        break;
      case 'open':
        if (!isSafeOpenTarget(String(cmd.target || ''))) throw new Error('Open only accepts an http(s) URL or a plain app name.');
        await backend.open(String(cmd.target));
        settle = 1800;
        break;
      default:
        throw new Error(`Unsupported action "${a}".`);
    }
    if (acting && !cmd.remote) baseline = (await backend.cursor()) || baseline;
    if (settle) await sleep(settle);
    return { ok: true, ...(await screenshot(cmd)) };
  };
}

/* ------------------------------------------------------------------ */
/* One backend per system                                              */
/* ------------------------------------------------------------------ */

/**
 * A backend's view(have). `look(changes)` takes the picture: { image, width, height }, or with `changes` also
 * { parts: [{ image, x, y }], width, height }, against the picture it took before.
 */
export function createView(look) {
  let tag = ''; // names the picture that the viewer has after the last answer
  return async (have) => {
    const seen = await look(Boolean(tag) && have === tag);
    if (seen.image || seen.parts.length) tag = crypto.randomUUID();
    return { ...seen, tag };
  };
}

/**
 * Where a picture (RGB bytes) differs from the one before: a box around each group of changed rows. Rows 32 or more apart
 * are separate groups, so a clock below and a text cursor above do not make the whole screen one box.
 */
export function changedBoxes(before, now, width) {
  const boxes = [];
  const row = width * 3;
  for (let y = 0; y * row < now.length; y += 1) {
    const a = y * row;
    if (!before.compare(now, a, a + row, a, a + row)) continue;
    let from = a;
    let to = a + row - 1;
    while (before[from] === now[from]) from += 1;
    while (before[to] === now[to]) to -= 1;
    const left = Math.floor((from - a) / 3);
    const right = Math.floor((to - a) / 3) + 1;
    const last = boxes.at(-1);
    if (last && y - last.bottom < 32) Object.assign(last, { left: Math.min(last.left, left), right: Math.max(last.right, right), bottom: y + 1 });
    else boxes.push({ left, right, top: y, bottom: y + 1 });
  }
  return boxes;
}

/** The changed parts of a picture as PNGs. Null when there is no picture of the same size to compare with. */
function pngParts(before, { rgb, width, height }) {
  if (before?.width !== width || before.height !== height) return null;
  return changedBoxes(before.rgb, rgb, width).map((box) => ({ image: dataUrl('png', png(rgb, width, box)), x: box.left, y: box.top }));
}

/** The installed app that a plain name means: that very name, or else the shortest name with all of its words. */
export function matchApp(name, apps) {
  const words = (text) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const want = words(name);
  if (!want.length) return undefined;
  const real = apps.filter((app) => !/uninstall/i.test(app.name));
  return (
    real.find((app) => words(app.name).join('') === want.join('')) ||
    real.filter((app) => want.every((w) => words(app.name).some((x) => x.startsWith(w)))).sort((a, b) => a.name.length - b.name.length)[0]
  );
}

export function windowsBackend(native, screen) {
  const start = (target) => native.call(`open ${b64(target)}`);
  return {
    platform: 'win32',
    screen,
    view: createView(async (changes) => {
      const [w, h, kind, ...data] = (await native.call(`view ${MAX_SHOT_WIDTH} ${changes ? 1 : 0}`)).split(' ');
      const size = { width: Number(w), height: Number(h) };
      if (kind === 'full') return { image: `data:image/jpeg;base64,${data[0]}`, ...size };
      const parts = data.map((part) => part.split(','));
      return { parts: parts.map(([x, y, jpeg]) => ({ image: `data:image/jpeg;base64,${jpeg}`, x: Number(x), y: Number(y) })), ...size };
    }),
    async screenshot() {
      const [w, h, data] = (await native.call(`shot ${MAX_SHOT_WIDTH}`)).split(' ');
      return { image: `data:image/jpeg;base64,${data}`, width: Number(w), height: Number(h) };
    },
    cursor: async () => (await native.call('pos')).split(' ').map(Number),
    move: (x, y) => native.call(`move ${x} ${y}`),
    click: (x, y, button, count) => native.call(`click ${x} ${y} ${button} ${count}`),
    scroll: (x, y, notches) => native.call(`scroll ${x} ${y} ${notches}`),
    type: (text) => native.call(`type ${b64(text)}`),
    key: (combo) => native.call(`keys ${keysToVk(combo).join(',')}`),
    async open(target) {
      try {
        return await start(target); // a website, or a name that Windows itself knows, such as notepad or chrome
      } catch (err) {
        if (/^https?:/i.test(target)) throw err;
      }
      const lines = Buffer.from(await native.call('apps'), 'base64').toString('utf8').split('\n').filter(Boolean);
      const app = matchApp(target, lines.map((l) => ({ name: l.split('\t')[0], id: l.split('\t')[1] })));
      if (!app) throw new Error(`There is no app called "${target}" on this computer. Look for it on the screen instead.`);
      return start(app.id);
    },
    openPath: start,
    stop: () => native.kill(),
  };
}

/** Whether a program is installed. Not every Linux system has `which` to ask. */
const onPath = (name) =>
  WINDOWS
    ? spawnSync('where.exe', [name], { windowsHide: true }).status === 0
    : String(process.env.PATH).split(':').some((dir) => dir && existsSync(path.join(dir, name)));

/** Runs a program without a shell, gives it `input`, and returns what it printed. */
const exec = (file, args, { input, ...options } = {}) =>
  new Promise((resolve, reject) => {
    const child = execFile(file, args, { maxBuffer: 64 * 1024 * 1024, timeout: 30_000, windowsHide: true, ...options }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).trim().split('\n')[0].slice(0, 300)));
      else resolve(stdout);
    });
    if (input) child.stdin.on('error', () => {}).end(input); // a program that stopped early is reported above
  });

/** Starts a program that goes on by itself, e.g. a browser. */
const launch = (file, args) =>
  new Promise((resolve, reject) => {
    const child = spawn(file, args, { detached: true, stdio: 'ignore' });
    child.once('error', (err) => reject(new Error(`It could not be opened (${err.message}).`)));
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });

const dataUrl = (type, data) => `data:image/${type};base64,${data.toString('base64')}`;
const shot = (type, data, width, height) => ({ image: dataUrl(type, data), width, height });

/* macOS: what ships with it (screencapture, sips, osascript). ------- */

const MAC_CODES = {
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12, w: 13, e: 14, r: 15, y: 16, t: 17,
  1: 18, 2: 19, 3: 20, 4: 21, 6: 22, 5: 23, '=': 24, plus: 24, 9: 25, 7: 26, '-': 27, minus: 27, 8: 28, 0: 29, ']': 30, o: 31, u: 32,
  '[': 33, i: 34, p: 35, enter: 36, return: 36, l: 37, j: 38, "'": 39, k: 40, ';': 41, '\\': 42, ',': 43, '/': 44, n: 45, m: 46, '.': 47,
  tab: 48, space: 49, '`': 50, backspace: 51, esc: 53, escape: 53, f5: 96, f6: 97, f7: 98, f3: 99, f8: 100, f9: 101, f11: 103, f10: 109,
  f12: 111, insert: 114, home: 115, pageup: 116, delete: 117, del: 117, f4: 118, end: 119, f2: 120, pagedown: 121, f1: 122,
  left: 123, right: 124, down: 125, up: 126,
};
const MAC_MODS = {
  cmd: 'command down', command: 'command down', meta: 'command down', win: 'command down', ctrl: 'control down', control: 'control down',
  alt: 'option down', option: 'option down', shift: 'shift down',
};

export function macKey(combo) {
  const names = keyNames(combo);
  const key = names.pop();
  return { code: Object.hasOwn(MAC_CODES, key) ? MAC_CODES[key] : unknownKey(key), using: names.map((n) => MAC_MODS[n] || unknownKey(n)) };
}

const MAC_MOUSE = `
ObjC.import('CoreGraphics');
function run(argv) {
  const op = argv[0];
  if (op === 'pos') { const p = $.CGEventGetLocation($.CGEventCreate($())); return Math.round(p.x) + ' ' + Math.round(p.y); }
  if (op === 'size') { const b = $.CGDisplayBounds($.CGMainDisplayID()); return Math.round(b.size.width) + ' ' + Math.round(b.size.height); }
  const at = $.CGPointMake(Number(argv[1]), Number(argv[2]));
  const post = (type, button, clicks) => {
    const e = $.CGEventCreateMouseEvent($(), type, at, button);
    if (clicks) $.CGEventSetIntegerValueField(e, $.kCGMouseEventClickState, clicks);
    $.CGEventPost($.kCGHIDEventTap, e);
  };
  post($.kCGEventMouseMoved, $.kCGMouseButtonLeft);
  if (op === 'click') {
    const right = argv[3] === 'right';
    const button = right ? $.kCGMouseButtonRight : $.kCGMouseButtonLeft;
    for (let i = 1; i <= Number(argv[4]); i += 1) {
      post(right ? $.kCGEventRightMouseDown : $.kCGEventLeftMouseDown, button, i);
      post(right ? $.kCGEventRightMouseUp : $.kCGEventLeftMouseUp, button, i);
      delay(0.06);
    }
  }
  if (op === 'scroll') $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateScrollWheelEvent2($(), $.kCGScrollEventUnitLine, 1, Number(argv[3]) * 3, 0, 0));
  return '';
}`;

// The keystroke command only knows the letters on the current keyboard, so other text goes through the clipboard,
// which gets back what it held.
const MAC_PASTE = `
set old to missing value
try
  set old to the clipboard as record
end try
set the clipboard to (item 1 of argv)
tell application "System Events" to keystroke "v" using command down
delay 0.5
if old is not missing value then set the clipboard to old`;

export async function macBackend(run = exec) {
  const mouse = async (...args) => String(await run('osascript', ['-l', 'JavaScript', '-e', MAC_MOUSE, ...args.map(String)])).trim();
  const script = (body, ...args) => run('osascript', ['-e', 'on run argv', '-e', body, '-e', 'end run', ...args]);
  const [width, height] = (await mouse('size')).split(' ').map(Number); // in points, as the mouse counts
  const screen = { width, height };
  const file = path.join(os.tmpdir(), `bolbhai-screen-${process.pid}.jpg`);
  return {
    platform: 'darwin',
    screen,
    async screenshot() {
      await run('screencapture', ['-x', '-C', '-m', '-t', 'jpg', file]);
      const w = Math.min(MAX_SHOT_WIDTH, screen.width);
      const h = Math.round((screen.height * w) / screen.width);
      await run('sips', ['--resampleHeightWidth', String(h), String(w), file]);
      const data = await readFile(file);
      await rm(file, { force: true });
      return shot('jpeg', data, w, h);
    },
    cursor: async () => (await mouse('pos')).split(' ').map(Number),
    move: (x, y) => mouse('move', x, y),
    click: (x, y, button, count) => mouse('click', x, y, button, count),
    scroll: (x, y, notches) => mouse('scroll', x, y, notches),
    type: (text) => script(/^[\x00-\x7f]*$/.test(text) ? 'tell application "System Events" to keystroke (item 1 of argv)' : MAC_PASTE, text),
    key: (combo) => {
      const { code, using } = macKey(combo);
      return script(`tell application "System Events" to key code ${code}${using.length ? ` using {${using.join(', ')}}` : ''}`);
    },
    open: (target) => run('open', /^https?:/i.test(target) ? [target] : ['-a', target]),
    openPath: (full) => run('open', [full]),
    stop() {},
  };
}

/* Linux on X11: xdotool and ImageMagick. ----------------------------- */

const XDO_KEYS = {
  enter: 'Return', return: 'Return', tab: 'Tab', esc: 'Escape', escape: 'Escape', space: 'space', backspace: 'BackSpace',
  delete: 'Delete', del: 'Delete', insert: 'Insert', home: 'Home', end: 'End', pageup: 'Prior', pagedown: 'Next', up: 'Up', down: 'Down',
  left: 'Left', right: 'Right', capslock: 'Caps_Lock', printscreen: 'Print', ctrl: 'ctrl', control: 'ctrl', alt: 'alt', shift: 'shift',
  win: 'super', windows: 'super', meta: 'super', super: 'super', cmd: 'super', ';': 'semicolon', '=': 'equal', plus: 'plus', ',': 'comma',
  '-': 'minus', minus: 'minus', '.': 'period', '/': 'slash', '`': 'grave', '[': 'bracketleft', '\\': 'backslash', ']': 'bracketright',
  "'": 'apostrophe',
};

export function xdoKeys(combo) {
  return keyNames(combo)
    .map((n) => {
      if (Object.hasOwn(XDO_KEYS, n)) return XDO_KEYS[n];
      if (/^[a-z0-9]$/.test(n)) return n;
      return /^f([1-9]|1[0-9]|2[0-4])$/.test(n) ? n.toUpperCase() : unknownKey(n);
    })
    .join('+');
}

/**
 * The xdotool calls that type `text`. A letter the keyboard lacks borrows a spare key for a moment, and apps miss it
 * when that moment is short (at 12 ms none of 8 test lines arrived whole, from 50 ms all did).
 */
export function xdoTyping(text) {
  if (text.replace(/[\x00-\x7f]/g, '').length > 300) throw new Error('Type at most 300 letters of this alphabet at a time.'); // 30 s
  return text.match(/[\x00-\x7f]+|[^\x00-\x7f]+/g).map((part) => ['type', '--delay', part.charCodeAt(0) < 128 ? '12' : '100', '--', part]);
}

/** The id of an installed app, so that "open" can only start apps and never a command such as shutdown. */
async function desktopEntry(name) {
  const want = name.toLowerCase();
  const folders = [
    path.join(os.homedir(), '.local/share/applications'), '/usr/local/share/applications', '/usr/share/applications',
    '/var/lib/snapd/desktop/applications', '/var/lib/flatpak/exports/share/applications',
  ];
  let close = '';
  for (const folder of folders) {
    for (const file of await readdir(folder).catch(() => [])) {
      if (!file.endsWith('.desktop')) continue;
      const id = file.slice(0, -8);
      const title = /^Name=(.*)$/m.exec(await readFile(path.join(folder, file), 'utf8').catch(() => ''))?.[1].toLowerCase() || '';
      if (title === want || id.toLowerCase() === want || id.toLowerCase().endsWith(`.${want}`)) return id;
      if (!close && (title.includes(want) || id.toLowerCase().includes(want))) close = id;
    }
  }
  return close;
}

export async function linuxBackend(run = exec) {
  if (process.env.XDG_SESSION_TYPE === 'wayland') {
    throw new Error('This is a Wayland session, which does not let programs control the screen. Log out, and on the sign-in screen pick an "Xorg" or "X11" session. If there is none, BolBhai cannot control this computer yet.');
  }
  if (!onPath('xdotool') || !onPath('import')) throw new Error('Install two tools first:  sudo apt install xdotool imagemagick   (Fedora: sudo dnf install xdotool ImageMagick)');
  const xdo = (...args) => run('xdotool', args.map(String));
  const size = async () => {
    const [width, height] = String(await xdo('getdisplaygeometry')).trim().split(/\s+/).map(Number);
    return { width, height };
  };
  const screen = await size();
  let viewed = null;
  return {
    platform: 'linux',
    screen,
    view: createView(async (changes) => {
      Object.assign(screen, await size());
      const width = Math.min(MAX_SHOT_WIDTH, screen.width);
      const rgb = await run('import', ['-window', 'root', '-resize', `${width}x`, '-depth', '8', 'rgb:-'], { encoding: 'buffer' });
      const before = viewed;
      viewed = { rgb, width, height: rgb.length / (width * 3) };
      const { height } = viewed;
      const parts = changes && pngParts(before, viewed);
      if (parts && parts.reduce((sum, part) => sum + part.image.length, 0) < 60_000) return { parts, width, height }; // more than that, and one JPEG is smaller
      return shot('jpeg', await run('convert', ['-size', `${width}x${height}`, '-depth', '8', 'rgb:-', '-quality', '60', 'jpg:-'], { encoding: 'buffer', input: rgb }), width, height);
    }),
    async screenshot() {
      Object.assign(screen, await size()); // a monitor may have been plugged in or turned
      const w = Math.min(MAX_SHOT_WIDTH, screen.width);
      const data = await run('import', ['-window', 'root', '-resize', `${w}x`, '-quality', '70', 'jpg:-'], { encoding: 'buffer' });
      return shot('jpeg', data, w, Math.round((screen.height * w) / screen.width));
    },
    async cursor() {
      const out = String(await xdo('getmouselocation', '--shell'));
      return [Number(/X=(\d+)/.exec(out)[1]), Number(/Y=(\d+)/.exec(out)[1])];
    },
    move: (x, y) => xdo('mousemove', x, y),
    click: (x, y, button, count) => xdo('mousemove', x, y, 'click', '--repeat', count, '--delay', 60, button === 'right' ? 3 : 1),
    scroll: (x, y, notches) => xdo('mousemove', x, y, 'click', '--repeat', Math.abs(notches), '--delay', 30, notches > 0 ? 4 : 5),
    async type(text) {
      for (const args of xdoTyping(text)) await xdo(...args);
    },
    key: (combo) => xdo('key', '--', xdoKeys(combo)),
    async open(target) {
      if (/^https?:/i.test(target)) return launch('xdg-open', [target]);
      const id = await desktopEntry(target);
      if (!id) throw new Error(`There is no app called "${target}" on this computer.`);
      return launch('gtk-launch', [id]);
    },
    openPath: (full) => launch('xdg-open', [full]),
    stop() {},
  };
}

/* Android, over adb: from a computer, or from Termux on the phone. ---- */

const ANDROID_KEYS = {
  enter: 66, return: 66, tab: 61, esc: 111, escape: 111, space: 62, backspace: 67, delete: 112, del: 112, up: 19, down: 20, left: 21,
  right: 22, home: 3, back: 4, recents: 187, appswitch: 187, menu: 82, search: 84, volumeup: 24, volumedown: 25, pageup: 92,
  pagedown: 93, end: 123, ctrl: 113, control: 113, cmd: 113, shift: 59, alt: 57, win: 117, meta: 117,
};

export function androidKeys(combo) {
  return keyNames(combo).map((n) => {
    if (Object.hasOwn(ANDROID_KEYS, n)) return ANDROID_KEYS[n];
    if (/^[a-z]$/.test(n)) return 29 + n.charCodeAt(0) - 97;
    return /^[0-9]$/.test(n) ? 7 + Number(n) : unknownKey(n);
  });
}

/** Text as `input text` takes it: quoted for the phone's shell, with a null where Enter goes. */
export function adbText(text) {
  if (!/^[\x20-\x7e\r\n\t]*$/.test(text)) throw new Error('A phone can only type plain English letters, digits and symbols this way.');
  const parts = [];
  for (const [i, line] of text.replace(/\r/g, '').replace(/\t/g, ' ').split('\n').entries()) {
    if (i) parts.push(null);
    if (line) parts.push(`'${line.replace(/'/g, "'\\''").replace(/ /g, '%s')}'`);
  }
  return parts;
}

const APP_ALIASES = { gmail: 'gm', 'play store': 'vending', playstore: 'vending', phone: 'dialer', messages: 'messaging', browser: 'chrome' };

/** The launchable app ("package/activity") that a plain name means, or null. */
export function pickApp(name, components) {
  const want = name.toLowerCase().trim();
  const key = APP_ALIASES[want] || want.replace(/[^a-z0-9]/g, '');
  if (!key || key === 'com' || key === 'android' || key === 'google') return null;
  const parts = (c) => c.split('/')[0].toLowerCase().split('.');
  const last = (c) => parts(c).at(-1);
  return (
    components.find((c) => last(c) === key) ||
    components.find((c) => parts(c).slice(1).includes(key)) ||
    components.find((c) => key.length > 3 && last(c).includes(key)) ||
    null
  );
}

/** The checksum in a PNG. (zlib.crc32 needs Node 20.15; Linux often comes with 18.) */
function crc32(data) {
  let c = ~0;
  for (const byte of data) {
    c ^= byte;
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

/** The screen as `screencap` sends it (size, format, pixels), shrunk by a whole number, as RGB bytes. */
export function shrinkRaw(raw, max = MAX_SHOT_WIDTH) {
  const width = raw.readUInt32LE(0);
  const height = raw.readUInt32LE(4);
  const head = raw.length - width * height * 4;
  if (head !== 12 && head !== 16) throw new Error('This device sends its screen in a form BolBhai cannot read.');
  const step = Math.max(1, Math.ceil(Math.max(width, height) / max));
  const w = Math.floor(width / step);
  const h = Math.floor(height / step);
  const rgb = Buffer.alloc(h * w * 3);
  let out = 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let dy = 0; dy < step; dy += 1) {
        for (let dx = 0, i = head + ((y * step + dy) * width + x * step) * 4; dx < step; dx += 1, i += 4) {
          r += raw[i];
          g += raw[i + 1];
          b += raw[i + 2];
        }
      }
      const n = step * step;
      rgb[out] = r / n;
      rgb[out + 1] = g / n;
      rgb[out + 2] = b / n;
      out += 3;
    }
  }
  return { rgb, width: w, height: h, screen: { width, height } };
}

/** The part of a picture (RGB bytes) inside `box`, as a PNG. */
export function png(rgb, width, { left, right, top, bottom }) {
  const w = right - left;
  const h = bottom - top;
  const rows = Buffer.alloc(h * (1 + w * 3)); // each row starts with its filter byte, 0 = none
  for (let y = 0; y < h; y += 1) {
    const from = ((top + y) * width + left) * 3;
    rgb.copy(rows, y * (1 + w * 3) + 1, from, from + w * 3);
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const framed = Buffer.alloc(body.length + 8);
    framed.writeUInt32BE(data.length, 0);
    body.copy(framed, 4);
    framed.writeUInt32BE(crc32(body), body.length + 4);
    return framed;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(w, 0);
  header.writeUInt32BE(h, 4);
  header.set([8, 2], 8); // 8 bits per channel, red green blue
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function findAdb() {
  if (process.env.BOLBHAI_ADB) return process.env.BOLBHAI_ADB;
  if (onPath('adb')) return 'adb';
  const sdks = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk')];
  return sdks.filter(Boolean).map((sdk) => path.join(sdk, 'platform-tools', WINDOWS ? 'adb.exe' : 'adb')).find(existsSync) || '';
}

export async function androidBackend(serial, run = exec) {
  const adb = findAdb();
  if (!adb) {
    throw new Error('adb was not found. Get "platform-tools" from developer.android.com/tools/releases/platform-tools (in Termux: pkg install android-tools).');
  }
  const devices = String(await run(adb, ['devices']))
    .split('\n')
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter((p) => p[1] === 'device')
    .map((p) => p[0]);
  if (!serial && devices.length > 1) throw new Error(`Several Android devices are connected. Say which one, e.g. --android ${devices[0]}  (${devices.join(', ')})`);
  if (serial ? !devices.includes(serial) : !devices.length) {
    throw new Error('No Android device is ready. Turn on USB debugging (Settings → Developer options) and allow this computer on the phone, or connect it with wireless debugging ("adb pair", then "adb connect").');
  }
  const id = serial || devices[0];
  const on = (args, options) => run(adb, ['-s', id, ...args], options);
  const shell = async (command) => String(await on(['shell', command]));
  const model = (await shell('getprop ro.product.model')).trim();
  const screen = { width: 1, height: 1 };

  // Real touches and buttons show up here; the ones BolBhai sends with `input` do not.
  let watcher = null;
  let touched = false;
  const watch = () => {
    touched = false;
    if (watcher) return;
    watcher = spawn(adb, ['-s', id, 'shell', '-t', '-t', 'getevent', '-q'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    watcher.stdout.on('data', (data) => {
      if (/ 000[13] [0-9a-f]{4} /.test(data)) touched = true; // a key or a finger
    });
    watcher.on('exit', () => {
      watcher = null;
    });
    watcher.on('error', () => {});
  };

  const capture = async () => {
    const out = shrinkRaw(await on(['exec-out', 'screencap'], { encoding: 'buffer' }));
    Object.assign(screen, out.screen); // turned sideways, width and height swap
    return out;
  };
  const whole = ({ rgb, width, height }) => shot('png', png(rgb, width, { left: 0, right: width, top: 0, bottom: height }), width, height);
  let viewed = null;

  const backend = {
    platform: 'android',
    model,
    screen,
    screenshot: async () => whole(await capture()),
    view: createView(async (changes) => {
      const before = viewed;
      viewed = await capture();
      const parts = changes && pngParts(before, viewed);
      return parts ? { parts, width: viewed.width, height: viewed.height } : whole(viewed);
    }),
    cursor: async () => null,
    watch,
    touched: () => touched,
    move: async () => {},
    async click(x, y, button, count) {
      if (button === 'right') return shell(`input swipe ${x} ${y} ${x} ${y} 700`); // press and hold
      for (let i = 0; i < count; i += 1) await shell(`input tap ${x} ${y}`);
      return undefined;
    },
    scroll(x, y, notches) {
      const far = Math.round(Math.sign(notches) * Math.min(0.6, Math.abs(notches) * 0.07) * screen.height);
      const from = Math.max(1, Math.min(screen.height - 1, Math.round(y - far / 2)));
      const to = Math.max(1, Math.min(screen.height - 1, from + far));
      return shell(`input swipe ${x} ${from} ${x} ${to} 300`);
    },
    async type(text) {
      for (const part of adbText(text)) await shell(part === null ? 'input keyevent 66' : `input text ${part}`);
    },
    key(combo) {
      const codes = androidKeys(combo);
      return shell(`input ${codes.length > 1 ? 'keycombination' : 'keyevent'} ${codes.join(' ')}`);
    },
    async open(target) {
      if (/^https?:/i.test(target)) return shell(`am start -a android.intent.action.VIEW -d '${target.replace(/'/g, '%27')}'`);
      const list = await shell('cmd package query-activities --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER');
      const app = pickApp(target, list.split('\n').map((l) => l.trim()).filter((l) => /^[\w.]+\/[\w.$]+$/.test(l)));
      if (!app) throw new Error(`There is no app called "${target}" on this device. Look for it on the screen instead.`);
      return shell(`am start -n '${app}'`);
    },
    openPath: async () => {
      throw new Error('Files on a phone cannot be handled this way. Use the screen.');
    },
    stop: () => watcher?.kill(),
  };
  await shell('input keyevent KEYCODE_WAKEUP');
  await backend.screenshot(); // the size of the screen
  return backend;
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
const inside = (p, folder) => lower(p) === lower(folder) || lower(p).startsWith(`${lower(folder)}${path.sep}`);

/** A path as the system really knows it: no "..", short names or trailing dots. Throws when it is not a plain local path. */
function localPath(value) {
  if (!WINDOWS) {
    const text = String(value || '').trim();
    if (!text.startsWith('/') || /[\u0000-\u001f]/.test(text)) throw new Error('Give one full path on this computer, like /home/you/Downloads/old.zip.');
    return path.resolve(text);
  }
  const text = String(value || '').trim().replace(/\//g, '\\');
  if (!/^[a-z]:\\/i.test(text) || /[*?"<>|\u0000-\u001f]/.test(text) || text.indexOf(':', 2) > 0) {
    throw new Error('Give one full path on this computer, like D:\\Games\\old.zip.');
  }
  return path.resolve(text);
}

/**
 * The exact path that may be deleted or moved, or an error that says why not. It only looks and never changes anything.
 * Refused: drives, system and program folders, and your main personal folders (what is in the personal ones is fine).
 */
export function changeablePath(value) {
  const full = localPath(value);
  if (!lstatSync(full, { throwIfNoEntry: false })) throw new Error(`${full} is not there.`);
  const exact = full === path.parse(full).root ? full : path.join(realpathSync.native(path.dirname(full)), path.basename(full));
  const home = os.homedir();
  const system = WINDOWS
    ? [process.env.SystemRoot || 'C:\\Windows', process.env.ProgramData].filter(Boolean)
    : [
        ...['/bin', '/boot', '/dev', '/etc', '/lib', '/lib64', '/proc', '/root', '/run', '/sbin', '/sys', '/usr', '/var', '/opt', '/System', '/Library', '/Applications', '/private'].filter((d) => !inside(home, d)),
        path.join(home, '.ssh'),
        path.join(home, 'Library'),
      ];
  const temporary = WINDOWS ? null : realpathSync.native(os.tmpdir()); // on a Mac it lies inside /private
  const keep = [
    ...system, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], home,
    ...['Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Videos', 'Movies', 'AppData', 'AppData/Local', 'AppData/Roaming', 'OneDrive', '.config'].map((f) => path.join(home, f)),
  ].filter(Boolean);
  for (const p of [exact, realpathSync.native(full)]) {
    if (p === path.parse(p).root || system.some((f) => inside(p, f) && !(temporary && inside(p, temporary))) || keep.some((f) => inside(f, p))) {
      throw new Error(`${p} is protected: BolBhai never moves or deletes drives, system and program folders, or your main personal folders.`);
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
  // Windows: every drive. Elsewhere: the home folder and whatever is plugged in; the rest is the system.
  const places = WINDOWS ? [...'CDEFGHIJKLMNOPQRSTUVWXYZ'].map((l) => `${l}:\\`) : [os.homedir(), '/media', '/mnt', '/Volumes'];
  const drives = places.filter((d) => existsSync(d));
  const hits = [];
  let enough = Infinity;
  const complete = await walk(folder ? [localPath(folder)] : drives, FIND_MS, (dir, entry) => {
    if (Date.now() > enough) return 'stop';
    if (NOT_SEARCHED.test(entry.name) || (!WINDOWS && /^(library|\.cache)$/i.test(entry.name))) return 'skip';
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

/** To the Recycle Bin or Trash, never deleted for good. */
function recycle(full) {
  if (process.platform === 'darwin') {
    return exec('osascript', ['-e', 'on run argv', '-e', 'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)', '-e', 'end run', full]);
  }
  if (!WINDOWS) {
    if (!onPath('gio')) return Promise.reject(new Error('This computer has no "gio" tool to reach the Trash, so nothing was deleted.'));
    return exec('gio', ['trash', '--', full]);
  }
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
const AGENT_DIR = HOME;
const AGENT_IDLE_MS = 10 * 60_000;
const AGENT_ACTIONS = new Set(['models', 'agent', 'agent_cancel', 'agent_permission']);

const AGY =
  process.env.BOLBHAI_ANTIGRAVITY_BIN ||
  (WINDOWS ? path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe') : path.join(os.homedir(), '.local', 'bin', 'agy'));
const OPENCODE_BIN = process.env.BOLBHAI_OPENCODE_BIN || '';

const ENGINES = {
  opencode: {
    name: 'OpenCode',
    installed: () => (OPENCODE_BIN ? existsSync(OPENCODE_BIN) : onPath('opencode')),
    command: OPENCODE_BIN ? [OPENCODE_BIN, ['acp']] : WINDOWS ? ['cmd.exe', ['/d', '/s', '/c', 'opencode acp']] : ['opencode', ['acp']],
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
    command: [existsSync(AGY) ? AGY : 'agy', ['acp', '--include-default-customizations=false']],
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
    if (!e.child.pid || e.child.exitCode !== null) return;
    if (WINDOWS) spawnSync('taskkill', ['/PID', String(e.child.pid), '/T', '/F'], { windowsHide: true });
    else e.child.kill();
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

const ANDROID = argv.includes('--android') || process.platform === 'android';
const TRAY = argv.includes('--tray'); // this is the part that goes on without a window
const SCRIPT = path.join(HOME, 'bolbhai-bridge.mjs');
const LOG = path.join(HOME, 'bridge.log');

/** Windows: starts the bridge again without a window, so that closing this one does not disconnect the computer. */
async function goOnWithoutWindow() {
  mkdirSync(HOME, { recursive: true });
  const self = fileURLToPath(import.meta.url);
  if (self.toLowerCase() !== SCRIPT.toLowerCase()) copyFileSync(self, SCRIPT);
  writeFileSync(SAVED, JSON.stringify({ server: SERVER, token: TOKEN }));
  rmSync(LOG, { force: true });
  const log = openSync(LOG, 'a');
  const child = spawn(process.execPath, [SCRIPT, '--here', '--tray'], {
    cwd: HOME,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', log, log],
    env: { ...process.env, BOLBHAI_SERVER: SERVER, BOLBHAI_BRIDGE_TOKEN: TOKEN },
  });
  let shown = 0;
  for (let i = 0; i < 400; i += 1) { // two minutes: a free host may have to wake up first
    await sleep(300);
    const text = readFileSync(LOG, 'utf8');
    process.stdout.write(text.slice(shown));
    shown = text.length;
    if (child.exitCode !== null) process.exit(1); // it has just said why
    if (text.includes(CONNECTED)) break;
  }
  console.log('\nYou can close this window: BolBhai goes on in the background. The B icon next to the clock shows that');
  console.log('(it may be behind the small arrow there). Right-click it to disconnect, or to let it start with Windows.');
  process.exit(0);
}

const CONNECTED = '✓ Connected. Waiting for actions…';

/** This connection was removed or replaced in BolBhai: it must not come back at the next sign-in. */
function forgetConnection() {
  if (!TRAY || saved().token !== TOKEN) return;
  rmSync(SAVED, { force: true });
  spawnSync('reg', ['delete', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'BolBhai', '/f'], { windowsHide: true, stdio: 'ignore' });
}

async function main() {
  if (!SERVER || !TOKEN) {
    console.error('Usage: node bolbhai-bridge.mjs --server https://your-bolbhai-host --token <pairing token>');
    console.error('Get the exact command from BolBhai: Karjak Live → My Computer → "Connect a device".');
    process.exit(1);
  }
  if (WINDOWS && !ANDROID && !argv.includes('--here')) return goOnWithoutWindow();
  // A step that goes wrong must not end the connection.
  for (const out of [process.stdout, process.stderr]) out.on('error', () => {}); // its window is gone
  for (const event of ['uncaughtException', 'unhandledRejection']) process.on(event, (err) => console.error(`  ✗ ${err?.message || err}`));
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

  const android = ANDROID;
  let backend;
  if (android) {
    const serial = flag('android');
    backend = await androidBackend(serial && !serial.startsWith('--') ? serial : '');
  } else if (WINDOWS) {
    let lastEsc = 0;
    const onEsc = () => {
      const now = Date.now();
      if (now - lastEsc < 800) sendStop('Esc pressed twice');
      lastEsc = now;
    };
    const tray = TRAY ? { startCommand: `"${process.execPath}" "${SCRIPT}"`, onQuit: () => shutdown() } : {};
    const native = steadyNative((onExit) => startNative(onEsc, onExit, tray));
    backend = windowsBackend(native, await native.ready);
  } else if (process.platform === 'darwin') {
    backend = await macBackend();
  } else {
    backend = await linuxBackend();
  }
  const run = createRunner(backend, () => sendStop(android ? 'You touched the screen' : 'You moved the mouse'));

  function shutdown() {
    stopping = true;
    agents.stop();
    backend.stop();
    process.exit(0);
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  const { screen } = backend;
  console.log(`BolBhai device bridge ${VERSION}`);
  console.log(`Server: ${SERVER}   ${android ? backend.model : 'Screen'}: ${screen.width}x${screen.height}`);
  console.log(`BolBhai can now see this screen and ${android ? 'tap and type on it' : 'use the mouse and keyboard'} when you ask it to, and you can control it from BolBhai on your other devices.`);
  if (!android) {
    console.log('It can also find files for you. It asks you in the browser before it opens, moves or deletes one.');
    console.log(`Chat can also use OpenCode and Google Antigravity if they are installed here. They work in ${AGENT_DIR}.`);
  }
  if (process.platform === 'darwin') {
    console.log('On a Mac, allow this terminal under System Settings → Privacy & Security → Screen Recording and Accessibility, then run the command again.');
  }
  const takeover = android ? "touch the phone's screen while it acts" : WINDOWS ? 'press Esc twice, move your mouse while it acts' : 'move your mouse while it acts';
  console.log(`Stop: ${takeover}${TRAY ? '' : ', or press Ctrl+C here'}.\n`);

  /** Carries out one step on the screen and reports back. */
  const step = async (cmd) => {
    let result;
    try {
      result = await run(cmd);
    } catch (err) {
      console.log(`  ✗ ${err.message}`);
      result = { ok: false, error: err.message };
    }
    await post('result', { id: cmd.id, ...result }).catch((err) => console.log(`  ✗ could not report back (${err.message})`));
  };

  // steady: this bridge asks for the next step while it still works on one, so BolBhai always knows that it is there.
  const query = `screen=${screen.width}x${screen.height}&platform=${backend.platform}&version=${VERSION}&agents=${android ? 0 : 1}&files=${android ? 0 : 1}&steady=1&boot=${crypto.randomUUID()}`;
  let backoff = 1000;
  let announced = false;
  let work = Promise.resolve();
  while (!stopping) {
    try {
      const res = await fetch(`${SERVER}/api/bridge/poll?${query}`, { headers: auth, signal: AbortSignal.timeout(40000) });
      if (res.status === 401) {
        console.error('BolBhai rejected the pairing token. Generate a new command in BolBhai and run it again.');
        forgetConnection();
        return shutdown();
      }
      if (res.status === 409) {
        console.error('This device has been connected again, so this older connection ends.');
        return shutdown();
      }
      if (!res.ok && res.status !== 204) throw new Error(`HTTP ${res.status}`);
      if (!announced) {
        console.log(CONNECTED);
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
        (cmd.action === 'files' ? fileAction(cmd, { open: (file) => backend.openPath(file) }) : agents.handle(cmd))
          .catch((err) => ({ ok: false, error: err.message }))
          .then((out) => post('result', { id: cmd.id, ...out }))
          .catch((err) => console.log(`  ✗ could not report back (${err.message})`));
        continue;
      }
      // Your own remote control asks for a picture every few seconds, which would bury everything else here.
      if (!cmd.remote || cmd.action !== 'screenshot') console.log(`→ ${cmd.action}${cmd.remote ? ' (you, from BolBhai)' : ''}${label ? ` — ${label}` : ''}`);
      work = work.then(() => step(cmd)); // one after the other
    } catch (err) {
      if (stopping) break;
      if (backoff === 1000) console.log(`… connection problem (${err.message}); trying again until it works`);
      announced = false;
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
