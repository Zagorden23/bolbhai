#!/usr/bin/env node
// BolBhai device bridge: lets your own BolBhai account see and operate a device you choose, and chat with the AI
// programs installed on it (OpenCode, Google Antigravity).
//   node bolbhai-bridge.mjs --server https://your-bolbhai-host --token <pairing token from BolBhai>
// Works on Windows, macOS and Linux (X11). Add --android to control an Android phone or tablet over adb instead,
// from a computer or from the phone itself (Termux). One run of this program is one device.
// Stop any time: press Esc twice on Windows, move the mouse on a Mac or Linux, touch the phone, or press Ctrl+C.
// On Windows, BolBhai waits while you use the mouse yourself, and goes on when you are done.
// On Windows it goes on without its window: the B icon next to the clock shows that and disconnects it. Add --here to
// keep it in the window. Without --server and --token it connects as it did the last time.
// No npm install needed (Node 18 or newer).
import { execFile, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import { closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, lstat, readdir, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import readline from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const VERSION = '2.7.8';
const MAX_SHOT_WIDTH = 1280;
const TAKEOVER_PX = 40; // physical mouse movement that counts as "the user took over"
const WINDOWS = process.platform === 'win32';
const HANDS_OFF_MS = 3000; // no mouse and no key for this long: the user is done
const USER_HOLD_MS = 30_000; // the AI waits this long after you last controlled the device yourself

const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const HOME = path.join(os.homedir(), 'BolBhai');
const SAVED = path.join(HOME, 'bridge.json'); // the last connection, for starting it again
const saved = (file = SAVED) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
};
/** Saves `link` only once the server has accepted it, so that running an old command cannot replace a good connection. */
export function connectionStore(file, link) {
  let kept = false;
  return {
    keep() {
      if (kept) return;
      kept = true;
      writeFileSync(file, JSON.stringify(link));
    },
    /** Removes the saved connection if it is this one, and says whether it was. */
    forget() {
      if (saved(file).token !== link.token) return false;
      rmSync(file, { force: true });
      return true;
    },
  };
}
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
using System.Device.Location;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Management;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using Microsoft.Win32;
using Forms = System.Windows.Forms;
using UIA = System.Windows.Automation;

[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator {
  [PreserveSig] int EnumAudioEndpoints(int flow, int state, out IntPtr devices);
  [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
}
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice {
  [PreserveSig] int Activate(ref Guid iid, int context, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object result);
  [PreserveSig] int OpenPropertyStore(int access, out IPropertyStore properties);
}
[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume { // all of it up to GetMute, because the order is what counts
  [PreserveSig] int RegisterControlChangeNotify(IntPtr notify);
  [PreserveSig] int UnregisterControlChangeNotify(IntPtr notify);
  [PreserveSig] int GetChannelCount(out uint count);
  [PreserveSig] int SetMasterVolumeLevel(float db, ref Guid context);
  [PreserveSig] int SetMasterVolumeLevelScalar(float level, ref Guid context);
  [PreserveSig] int GetMasterVolumeLevel(out float db);
  [PreserveSig] int GetMasterVolumeLevelScalar(out float level);
  [PreserveSig] int SetChannelVolumeLevel(uint channel, float db, ref Guid context);
  [PreserveSig] int SetChannelVolumeLevelScalar(uint channel, float level, ref Guid context);
  [PreserveSig] int GetChannelVolumeLevel(uint channel, out float db);
  [PreserveSig] int GetChannelVolumeLevelScalar(uint channel, out float level);
  [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid context);
  [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
}

[ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPropertyStore {
  [PreserveSig] int GetCount(out uint count);
  [PreserveSig] int GetAt(uint index, out PropertyKey key);
  [PreserveSig] int GetValue(ref PropertyKey key, [Out] PropVariant value);
}
[StructLayout(LayoutKind.Sequential, Pack = 4)] struct PropertyKey { public Guid id; public uint pid; }
[StructLayout(LayoutKind.Sequential)] class PropVariant { public ushort type; public ushort a, b, c; public IntPtr value; public IntPtr more; }

public static class BB {
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUT i);

  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUT { public uint size; public uint time; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }

  static readonly object OutLock = new object();
  static long suppressEscUntil = 0;
  static long lastStep = 0;
  static Rectangle A; // the monitor in use

  static void Emit(string line) { lock (OutLock) { Console.Out.WriteLine(line); Console.Out.Flush(); } }

  static void Send(params INPUT[] inputs) {
    if (SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))) != inputs.Length)
      throw new Exception("Windows blocked the input (an elevated window may be focused).");
  }
  static INPUT Mouse(uint flags, uint data) { var i = new INPUT { type = 0 }; i.u.mi.dwFlags = flags; i.u.mi.mouseData = data; return i; }
  static INPUT Key(ushort vk, ushort scan, uint flags) { var i = new INPUT { type = 1 }; i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags; return i; }
  static bool Extended(int vk) { return (vk >= 0x21 && vk <= 0x2E) || vk == 0x5B || vk == 0x5C; }

  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int maxCount);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string title);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint which);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int max);
  [DllImport("shell32.dll")] static extern int SHGetPropertyStoreForWindow(IntPtr window, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore store);
  [DllImport("ole32.dll")] static extern int PropVariantClear([In, Out] PropVariant value);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint id);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern int GetApplicationUserModelId(IntPtr process, ref uint length, StringBuilder id);
  [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int state);
  [DllImport("winmm.dll")] static extern int waveInOpen(out IntPtr mic, uint device, ref WAVEFORMAT format, IntPtr tell, IntPtr with, uint how);
  [DllImport("winmm.dll")] static extern int waveInPrepareHeader(IntPtr mic, IntPtr head, int size);
  [DllImport("winmm.dll")] static extern int waveInUnprepareHeader(IntPtr mic, IntPtr head, int size);
  [DllImport("winmm.dll")] static extern int waveInAddBuffer(IntPtr mic, IntPtr head, int size);
  [DllImport("winmm.dll")] static extern int waveInStart(IntPtr mic);
  [DllImport("winmm.dll")] static extern int waveInReset(IntPtr mic);
  [DllImport("winmm.dll")] static extern int waveInClose(IntPtr mic);
  [StructLayout(LayoutKind.Sequential)] struct WAVEFORMAT { public ushort Tag, Channels; public uint Rate, Bytes; public ushort Block, Bits, More; }
  [StructLayout(LayoutKind.Sequential)] struct WAVEHEAD { public IntPtr Data; public uint Length, Recorded; public IntPtr User; public uint Flags, Loops; public IntPtr Next, Reserved; }

  // What the microphone has heard so far, in pieces of 50 ms, and whether somebody spoke and has finished.
  class Heard {
    readonly MemoryStream all = new MemoryStream();
    readonly Queue<double> lately = new Queue<double>();
    int still, voiced, firstVoiceByte = -1, lastVoiceByte;
    public int Pieces;
    public double Level;
    public double Loudest;
    public bool Spoke;
    public bool Finished { get { return Spoke && still >= 17; } } // silent for 850 ms (matches Live Voice)

    public void Add(byte[] piece) {
      if (piece == null || piece.Length < 2) return;
      all.Write(piece, 0, piece.Length);
      Pieces++;
      double sum = 0;
      for (int i = 0; i + 1 < piece.Length; i += 2) {
        int s = BitConverter.ToInt16(piece, i);
        double a = s == short.MinValue ? 32767 : Math.Abs(s);
        sum += s * (double)s;
        if (a > Loudest) Loudest = a;
      }
      Level = Math.Sqrt(sum / Math.Max(1, piece.Length / 2));
      // Skip the first 200 ms (Realtek mic fade-in) and use the 15th percentile so one 0.5 noise-gate dip cannot poison the floor.
      double floor = 25;
      if (Pieces > 4) {
        lately.Enqueue(Level);
        if (lately.Count > 60) lately.Dequeue();
        var sorted = lately.ToArray();
        Array.Sort(sorted);
        floor = Math.Max(15, Math.Min(600, sorted[(int)((sorted.Length - 1) * 0.15)]));
      }
      // In those first 200 ms nothing counts as a voice: the room is not known yet, and a fan would be taken for speech.
      double gate = Spoke ? Math.Max(38, floor * 1.8) : Math.Max(55, floor * 2.6);
      if (Pieces > 4 && Level > gate) {
        if (firstVoiceByte < 0) firstVoiceByte = Math.Max(0, (int)all.Length - piece.Length);
        voiced++;
        still = 0;
        lastVoiceByte = (int)all.Length;
      } else still++;
      if (voiced >= 3) Spoke = true;
      else if (still > 8) { voiced = 0; if (!Spoke) firstVoiceByte = -1; } // that was a click or a knock
    }

    // The recording, trimmed of leading/trailing silence (300 ms pre-roll, 250 ms post-roll) and normalized via the 98th percentile.
    public byte[] Wav() {
      var sound = all.ToArray();
      if (Spoke && lastVoiceByte > 3200) {
        int start = firstVoiceByte > 9600 ? firstVoiceByte - 9600 : 0;
        start -= start % 2;
        int end = Math.Min(sound.Length, lastVoiceByte + 8000);
        end -= end % 2;
        if (end > start + 3200 && (start > 0 || end < sound.Length)) {
          var trimmed = new byte[end - start];
          Buffer.BlockCopy(sound, start, trimmed, 0, trimmed.Length);
          sound = trimmed;
        }
      }
      int total = sound.Length / 2;
      if (total > 64) {
        int step = Math.Max(1, total / 4000);
        var mags = new List<int>(total / step + 1);
        for (int i = 0; i < total; i += step) {
          int s = BitConverter.ToInt16(sound, i * 2);
          mags.Add(s == short.MinValue ? 32767 : Math.Abs(s));
        }
        mags.Sort();
        int p98 = mags[(int)((mags.Count - 1) * 0.98)];
        if (p98 >= 20 && p98 < 12000) {
          double gain = Math.Min(12.0, 14000.0 / p98);
          if (gain > 1.15) {
            for (int i = 0; i + 1 < sound.Length; i += 2) {
              int scaled = (int)Math.Round(BitConverter.ToInt16(sound, i) * gain);
              short v = (short)Math.Max(-32768, Math.Min(32767, scaled));
              sound[i] = (byte)(v & 0xFF);
              sound[i + 1] = (byte)((v >> 8) & 0xFF);
            }
          }
        }
      }
      var w = new BinaryWriter(new MemoryStream());
      w.Write(Encoding.ASCII.GetBytes("RIFF")); w.Write(36 + sound.Length); w.Write(Encoding.ASCII.GetBytes("WAVEfmt "));
      w.Write(16); w.Write((short)1); w.Write((short)1); w.Write(16000); w.Write(32000); w.Write((short)2); w.Write((short)16);
      w.Write(Encoding.ASCII.GetBytes("data")); w.Write(sound.Length); w.Write(sound);
      return ((MemoryStream)w.BaseStream).ToArray();
    }
  }

  // The microphone, read while somebody speaks.
  class Ear {
    const int Piece = 1600; // 50 ms of 16 kHz, one channel, 16 bits
    readonly int size = Marshal.SizeOf(typeof(WAVEHEAD));
    readonly List<IntPtr> heads = new List<IntPtr>();
    IntPtr mic;
    int next;
    public readonly Heard Sound = new Heard();

    public bool Open() {
      var format = new WAVEFORMAT { Tag = 1, Channels = 1, Rate = 16000, Bytes = 32000, Block = 2, Bits = 16 };
      if (waveInOpen(out mic, 0xffffffff, ref format, IntPtr.Zero, IntPtr.Zero, 0) != 0 &&
          waveInOpen(out mic, 0, ref format, IntPtr.Zero, IntPtr.Zero, 0) != 0) { mic = IntPtr.Zero; return false; }
      for (int i = 0; i < 24; i++) {
        var head = Marshal.AllocHGlobal(size);
        Marshal.StructureToPtr(new WAVEHEAD { Data = Marshal.AllocHGlobal(Piece), Length = Piece }, head, false);
        heads.Add(head);
        waveInPrepareHeader(mic, head, size);
        waveInAddBuffer(mic, head, size);
      }
      if (waveInStart(mic) == 0) return true;
      Close();
      return false;
    }

    public void Listen() {
      for (int i = 0; i < heads.Count; i++) {
        var head = (WAVEHEAD)Marshal.PtrToStructure(heads[next], typeof(WAVEHEAD));
        if ((head.Flags & 1) == 0) return; // not full yet
        if (head.Recorded > 0) {
          var piece = new byte[head.Recorded];
          Marshal.Copy(head.Data, piece, 0, piece.Length);
          Sound.Add(piece);
        }
        head.Flags &= ~1u;
        head.Recorded = 0;
        Marshal.StructureToPtr(head, heads[next], false);
        waveInAddBuffer(mic, heads[next], size);
        next = (next + 1) % heads.Count;
      }
    }

    public void Close() {
      if (mic == IntPtr.Zero) return;
      waveInReset(mic);
      foreach (var head in heads) {
        waveInUnprepareHeader(mic, head, size);
        Marshal.FreeHGlobal(((WAVEHEAD)Marshal.PtrToStructure(head, typeof(WAVEHEAD))).Data);
        Marshal.FreeHGlobal(head);
      }
      heads.Clear();
      waveInClose(mic);
      mic = IntPtr.Zero;
    }
  }

  static readonly Regex Games = new Regex(@"^(VALORANT|cs2|csgo|League of Legends|Fortnite|r5apex|TslGame|RainbowSix|cod\d*$|FC ?\d\d|FIFA ?\d\d|Overwatch|RustClient|EscapeFromTarkov|destiny2|GenshinImpact|RobloxPlayer)", RegexOptions.IgnoreCase);

  static string FocusApp() {
    try {
      uint id;
      GetWindowThreadProcessId(GetForegroundWindow(), out id);
      if (id == 0) return "";
      using (var p = Process.GetProcessById((int)id)) return p.ProcessName ?? "";
    } catch { return ""; }
  }

  // The program in front, the title of its window, and the id by which Windows knows the app.
  static string FocusInfo() {
    return FocusApp() + "\t" + Convert.ToBase64String(Encoding.UTF8.GetBytes(FocusTitle())) + "\t" + Convert.ToBase64String(Encoding.UTF8.GetBytes(AppId(GetForegroundWindow())));
  }

  static string ClassOf(IntPtr window) {
    var name = new StringBuilder(120);
    GetClassName(window, name, name.Capacity);
    return name.ToString();
  }

  // A web app, such as YouTube from a browser, has its id on the window; an app from the Store has it on the program.
  static string AppId(IntPtr window) {
    try {
      var iid = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
      IPropertyStore store;
      if (SHGetPropertyStoreForWindow(window, ref iid, out store) == 0 && store != null) {
        var key = new PropertyKey { id = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 5 }; // System.AppUserModel.ID
        var value = new PropVariant();
        try {
          if (store.GetValue(ref key, value) == 0 && value.type == 31) return CleanLine(Marshal.PtrToStringUni(value.value), 200);
        } finally { PropVariantClear(value); Marshal.ReleaseComObject(store); }
      }
      if (ClassOf(window) == "CabinetWClass") return "Microsoft.Windows.Explorer"; // a folder, not the desktop
      uint id;
      GetWindowThreadProcessId(window, out id);
      var program = OpenProcess(0x1000, false, id);
      if (program == IntPtr.Zero) return "";
      try {
        uint length = 200;
        var own = new StringBuilder(200);
        return GetApplicationUserModelId(program, ref length, own) == 0 ? CleanLine(own.ToString(), 200) : "";
      } finally { CloseHandle(program); }
    } catch { return ""; }
  }

  static string FocusTitle() {
    try {
      var hwnd = GetForegroundWindow();
      if (hwnd == IntPtr.Zero) return "";
      var sb = new StringBuilder(256);
      if (GetWindowText(hwnd, sb, sb.Capacity) <= 0) return "";
      return CleanLine(sb.ToString(), 160);
    } catch { return ""; }
  }

  static string CleanLine(string s, int max) {
    if (string.IsNullOrEmpty(s)) return "";
    string clean = Regex.Replace(s, @"[\t\r\n]+", " ").Trim();
    return clean.Length > max ? clean.Substring(0, max) : clean;
  }

  // Bounded read-only Windows Location query (returns "lat lon acc" or "" if Location Services is off or only has a coarse IP guess > 5 km).
  static string Geo() {
    try {
      using (var w = new GeoCoordinateWatcher(GeoPositionAccuracy.High)) {
        w.TryStart(false, TimeSpan.FromMilliseconds(1500));
        var sw = Stopwatch.StartNew();
        while (w.Position.Location.IsUnknown && sw.ElapsedMilliseconds < 1500 && w.Permission != GeoPositionPermission.Denied)
          Thread.Sleep(75);
        var c = w.Position.Location;
        if (c.IsUnknown || double.IsNaN(c.Latitude) || double.IsNaN(c.Longitude)) return "";
        double acc = (double.IsNaN(c.HorizontalAccuracy) || c.HorizontalAccuracy <= 0) ? -1 : c.HorizontalAccuracy;
        if (acc <= 0 || acc > 5000) return ""; // reject coarse ISP/IP-gateway estimates (e.g. 50 km) that point hundreds of km away
        return string.Format(CultureInfo.InvariantCulture, "{0:F5} {1:F5} {2:F0}", c.Latitude, c.Longitude, acc);
      }
    } catch { return ""; }
  }

  // Anti-cheat programs can ban a player for clicks, keys or drawings that come from another program.
  static void NotInGame() {
    int state;
    string name = FocusApp();
    if (Games.IsMatch(name) || (SHQueryUserNotificationState(out state) == 0 && state == 3))
      throw new Exception("A game is open in front. BolBhai never clicks, types or draws in games, because their anti-cheat programs can ban the player for that. Ask the user to leave the game first.");
  }

  [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int what, out int value, int size, out int needed);

  static bool RunsAsAdmin(uint id) {
    IntPtr program = OpenProcess(0x1000, false, id), token = IntPtr.Zero;
    try {
      int admin = 0, size;
      return OpenProcessToken(program, 8, out token) && GetTokenInformation(token, 20, out admin, 4, out size) && admin != 0;
    } finally { CloseHandle(token); CloseHandle(program); }
  }

  // Windows drops what a normal program sends to one that runs as administrator, and SendInput reports success all the same.
  static void NotForAdmin(IntPtr window) {
    uint id;
    GetWindowThreadProcessId(window, out id);
    if (!RunsAsAdmin(id) || RunsAsAdmin((uint)Process.GetCurrentProcess().Id)) return;
    var title = new StringBuilder(160);
    GetWindowText(window, title, title.Capacity);
    string name = CleanLine(title.ToString(), 60);
    throw new Exception("\"" + (name == "" ? "This window" : name) + "\" runs as administrator, and Windows lets no normal program such as BolBhai click or type in it. Nothing was done, and no other place in it will work either. The user has to do that step there themselves.");
  }

  // Read-only UIA focus check: never reads ValuePattern or TextPattern.
  static bool IsPasswordFocused() {
    try {
      var el = UIA.AutomationElement.FocusedElement;
      return el != null && el.Current.IsPassword;
    } catch { return false; }
  }

  static readonly HashSet<int> InteractiveControlTypes = new HashSet<int> {
    UIA.ControlType.Button.Id, UIA.ControlType.Hyperlink.Id, UIA.ControlType.TabItem.Id,
    UIA.ControlType.MenuItem.Id, UIA.ControlType.CheckBox.Id, UIA.ControlType.RadioButton.Id,
    UIA.ControlType.Edit.Id, UIA.ControlType.ComboBox.Id, UIA.ControlType.Slider.Id,
    UIA.ControlType.ListItem.Id, UIA.ControlType.DataItem.Id, UIA.ControlType.TreeItem.Id
  };

  // How a control stands: a slider in percent, a switch on or off, a tab selected, a list open. Never the text in it.
  static string State(UIA.AutomationElement el) {
    try {
      int type = el.Current.ControlType.Id;
      object p;
      if ((type == UIA.ControlType.Slider.Id || type == UIA.ControlType.ProgressBar.Id) && el.TryGetCurrentPattern(UIA.RangeValuePattern.Pattern, out p)) {
        var range = ((UIA.RangeValuePattern)p).Current;
        if (range.Maximum > range.Minimum) return Math.Round((range.Value - range.Minimum) * 100 / (range.Maximum - range.Minimum)) + "%";
      }
      if ((type == UIA.ControlType.CheckBox.Id || type == UIA.ControlType.Button.Id) && el.TryGetCurrentPattern(UIA.TogglePattern.Pattern, out p))
        return ((UIA.TogglePattern)p).Current.ToggleState.ToString().ToLowerInvariant();
      if ((type == UIA.ControlType.RadioButton.Id || type == UIA.ControlType.TabItem.Id || type == UIA.ControlType.ListItem.Id) && el.TryGetCurrentPattern(UIA.SelectionItemPattern.Pattern, out p))
        return ((UIA.SelectionItemPattern)p).Current.IsSelected ? "selected" : "";
      if ((type == UIA.ControlType.ComboBox.Id || type == UIA.ControlType.TreeItem.Id || type == UIA.ControlType.MenuItem.Id) && el.TryGetCurrentPattern(UIA.ExpandCollapsePattern.Pattern, out p)) {
        var open = ((UIA.ExpandCollapsePattern)p).Current.ExpandCollapseState;
        return open == UIA.ExpandCollapseState.Expanded ? "open" : open == UIA.ExpandCollapseState.Collapsed ? "closed" : "";
      }
    } catch { }
    return "";
  }

  // Asks another program for something, but never waits long for it: one that hangs must not hold up the step.
  static bool InTime(Action ask, int max = 250) {
    var asking = new Thread(() => { try { ask(); } catch { } }) { IsBackground = true };
    asking.Start();
    return asking.Join(max);
  }

  static UIA.AutomationElement hit; // what the last click, drag or text landed on
  static string hitAs = ""; // its kind, name and state before

  // Remembers the control that find() gives: the button or slider itself, not the picture or thumb in it.
  static void Aim(Func<UIA.AutomationElement> find) {
    UIA.AutomationElement at = null;
    string was = "";
    bool known = InTime(() => {
      var el = find();
      var up = el;
      for (int i = 0; i < 4 && up != null; i++, up = UIA.TreeWalker.ControlViewWalker.GetParent(up))
        if (InteractiveControlTypes.Contains(up.Current.ControlType.Id)) { el = up; break; }
      var cur = el.Current;
      was = cur.IsPassword ? "password field\t\t" : (cur.ControlType.ProgrammaticName ?? "").Replace("ControlType.", "") + "\t" + CleanLine(cur.Name ?? "", 120) + "\t" + State(el);
      at = el;
    });
    hit = known ? at : null;
    hitAs = known ? was : "";
  }
  static void Aim(int x, int y) {
    var point = new System.Windows.Point(A.X + x, A.Y + y);
    var top = TopAt(x, y);
    // Asked for a point, the taskbar answers with all of itself, without a name. So its icon there is found by its place.
    Aim(() => (TaskbarHandles().Contains(top) ? TaskbarIcons(top).Find(el => el.Cached.BoundingRectangle.Contains(point)) : null) ?? UIA.AutomationElement.FromPoint(point));
  }

  static string Hit() {
    var el = hit;
    if (el == null) return "";
    string now = "gone"; // such as a menu entry that closed its menu
    if (!InTime(() => { if (el.Current.ProcessId != 0) now = State(el); })) now = ""; // asking one that is gone throws
    return Convert.ToBase64String(Encoding.UTF8.GetBytes(hitAs + "\t" + now));
  }

  static string FoldAlphaNum(string s) {
    if (string.IsNullOrEmpty(s)) return "";
    var sb = new StringBuilder(s.Length);
    foreach (char c in s) if (char.IsLetterOrDigit(c)) sb.Append(char.ToLowerInvariant(c));
    return sb.ToString();
  }

  static List<IntPtr> TaskbarHandles() {
    var list = new List<IntPtr>();
    var main = FindWindow("Shell_TrayWnd", null);
    if (main != IntPtr.Zero) list.Add(main);
    IntPtr sec = IntPtr.Zero;
    for (int i = 0; i < 6; i++) {
      sec = FindWindowEx(IntPtr.Zero, sec, "Shell_SecondaryTrayWnd", null);
      if (sec == IntPtr.Zero) break;
      list.Add(sec);
    }
    return list;
  }

  static IntPtr DesktopListHandle() {
    var prog = FindWindow("Progman", null);
    if (prog != IntPtr.Zero) {
      var view = FindWindowEx(prog, IntPtr.Zero, "SHELLDLL_DefView", null);
      if (view != IntPtr.Zero) return FindWindowEx(view, IntPtr.Zero, "SysListView32", null);
    }
    IntPtr worker = IntPtr.Zero;
    for (int i = 0; i < 32; i++) {
      worker = FindWindowEx(IntPtr.Zero, worker, "WorkerW", null);
      if (worker == IntPtr.Zero) break;
      var view = FindWindowEx(worker, IntPtr.Zero, "SHELLDLL_DefView", null);
      if (view != IntPtr.Zero) return FindWindowEx(view, IntPtr.Zero, "SysListView32", null);
    }
    return IntPtr.Zero;
  }

  // The window that one sees at (x, y).
  static IntPtr TopAt(int x, int y) { return GetAncestor(WindowFromPoint(new POINT { X = A.X + x, Y = A.Y + y }), 2); }

  static UIA.Condition OfType(UIA.ControlType type) { return new UIA.PropertyCondition(UIA.AutomationElement.ControlTypeProperty, type); }
  static List<UIA.AutomationElement> Icons(IntPtr window, UIA.ControlType type) { return Named(UIA.AutomationElement.FromHandle(window), OfType(type)); }

  // Everything of that kind in it that shows and has a name, asked for at once.
  static List<UIA.AutomationElement> Named(UIA.AutomationElement within, UIA.Condition kind) {
    var ask = new UIA.CacheRequest();
    foreach (var p in new[] { UIA.AutomationElement.NameProperty, UIA.AutomationElement.AutomationIdProperty, UIA.AutomationElement.ControlTypeProperty, UIA.AutomationElement.BoundingRectangleProperty, UIA.AutomationElement.IsOffscreenProperty }) ask.Add(p);
    using (ask.Activate())
      return within.FindAll(UIA.TreeScope.Descendants, kind)
        .Cast<UIA.AutomationElement>().Where(el => !el.Cached.IsOffscreen && !string.IsNullOrWhiteSpace(el.Cached.Name)).ToList();
  }

  // All icons of a taskbar at once, which takes 30 ms. One after the other it took 250, and the last ones were left out.
  static List<UIA.AutomationElement> TaskbarIcons(IntPtr bar) { return Icons(bar, UIA.ControlType.Button); }

  static void AppendIcons(StringBuilder sb, List<UIA.AutomationElement> icons, string scope, ref int count) {
    foreach (var el in icons) {
      string id = el.Cached.AutomationId ?? "";
      AppendElement(sb, null, el.Cached, scope, 110, ref count, id.StartsWith("Appid: ") ? CleanLine(id.Substring(7), 200) : "");
    }
  }

  static readonly HashSet<int> Lists = new HashSet<int> { UIA.ControlType.List.Id, UIA.ControlType.Tree.Id, UIA.ControlType.DataGrid.Id, UIA.ControlType.Table.Id };
  static readonly HashSet<int> Buttons = new HashSet<int> { UIA.ControlType.Button.Id, UIA.ControlType.Hyperlink.Id, UIA.ControlType.CheckBox.Id, UIA.ControlType.RadioButton.Id, UIA.ControlType.ComboBox.Id, UIA.ControlType.Slider.Id };

  // The rows of the list, tree or table at (x, y), such as the files in a folder, whose middle can be clicked. None on a button in a row, and none when it answers too slowly.
  static List<UIA.AutomationElement> RowsAt(int x, int y) {
    UIA.AutomationElement list = null;
    List<UIA.AutomationElement> rows = null;
    InTime(() => {
      var el = UIA.AutomationElement.FromPoint(new System.Windows.Point(A.X + x, A.Y + y));
      for (int i = 0; i < 8 && el != null && !Lists.Contains(el.Current.ControlType.Id); i++) {
        if (Buttons.Contains(el.Current.ControlType.Id)) return;
        el = UIA.TreeWalker.ControlViewWalker.GetParent(el);
      }
      if (el != null && Lists.Contains(el.Current.ControlType.Id)) list = el;
    }, 600); // the first question after the start takes 250 ms
    if (list != null) InTime(() => {
      var room = list.Current.BoundingRectangle;
      rows = Named(list, new UIA.OrCondition(OfType(UIA.ControlType.ListItem), OfType(UIA.ControlType.DataItem), OfType(UIA.ControlType.TreeItem)))
        .Where(el => { var r = el.Cached.BoundingRectangle; return !r.IsEmpty && room.Contains(new System.Windows.Point(r.X + r.Width / 2, r.Y + r.Height / 2)); }).ToList();
    }, 1200);
    return rows ?? new List<UIA.AutomationElement>();
  }

  // The icons where (x, y) is: those of the taskbar or of the desktop, or the rows of a list in a window. Never those of something covered.
  static string IconsAt(int x, int y) {
    var top = TopAt(x, y);
    var sb = new StringBuilder();
    int count = 0;
    if (TaskbarHandles().Contains(top)) AppendIcons(sb, TaskbarIcons(top), "taskbar", ref count);
    else if (ClassOf(top) == "Progman" || ClassOf(top) == "WorkerW") AppendIcons(sb, Icons(DesktopListHandle(), UIA.ControlType.ListItem), "desktop", ref count);
    else {
      NotInGame();
      AppendIcons(sb, RowsAt(x, y), "list", ref count);
    }
    return Convert.ToBase64String(Encoding.UTF8.GetBytes(sb.ToString()));
  }

  static void AppendElement(StringBuilder sb, UIA.AutomationElement el, UIA.AutomationElement.AutomationElementInformation cur, string scope, int maxName, ref int count, string appId = "") {
    var r = cur.BoundingRectangle;
    if (r.IsEmpty || double.IsNaN(r.X) || double.IsInfinity(r.X) || r.Width < 2 || r.Height < 2) return;
    double left = r.Left - A.X, top = r.Top - A.Y;
    if (left + r.Width <= 0 || top + r.Height <= 0 || left >= A.Width || top >= A.Height) return;
    int nx = Math.Max(0, Math.Min(1000, (int)Math.Round(left * 1000.0 / A.Width)));
    int ny = Math.Max(0, Math.Min(1000, (int)Math.Round(top * 1000.0 / A.Height)));
    int nw = Math.Max(1, Math.Min(1000, (int)Math.Round(r.Width * 1000.0 / A.Width)));
    int nh = Math.Max(1, Math.Min(1000, (int)Math.Round(r.Height * 1000.0 / A.Height)));
    string role = (cur.ControlType.ProgrammaticName ?? "").Replace("ControlType.", "");
    string name = CleanLine(cur.Name ?? "", maxName);
    sb.Append(role).Append('\t').Append(name).Append('\t').Append(nx).Append('\t').Append(ny).Append('\t').Append(nw).Append('\t').Append(nh).Append('\t').Append(el == null ? "" : State(el)).Append('\t').Append(scope).Append('\t').Append(appId).Append('\n');
    count++;
  }

  static void ScanControlsRoot(IntPtr hwnd, string scope, StringBuilder sb, int maxCount, int maxVisited, int maxMs, int maxDepth, bool requireName, ref int totalCount) {
    if (hwnd == IntPtr.Zero) return;
    try {
      var root = UIA.AutomationElement.FromHandle(hwnd);
      if (root == null) return;
      var walker = UIA.TreeWalker.ControlViewWalker;
      var queue = new Queue<Tuple<UIA.AutomationElement, int>>();
      queue.Enqueue(Tuple.Create(root, 0));
      var sw = Stopwatch.StartNew();
      int count = 0, visited = 0;
      while (queue.Count > 0 && count < maxCount && visited < maxVisited && sw.ElapsedMilliseconds < maxMs) {
        var item = queue.Dequeue();
        var el = item.Item1;
        int depth = item.Item2;
        visited++;
        try {
          var cur = el.Current;
          if (cur.IsPassword) continue;
          if (!cur.IsOffscreen && InteractiveControlTypes.Contains(cur.ControlType.Id)) {
            if (!requireName || !string.IsNullOrWhiteSpace(cur.Name)) {
              AppendElement(sb, el, cur, scope, 110, ref count);
            }
          }
          if (depth < maxDepth) {
            for (var child = walker.GetFirstChild(el); child != null && visited < maxVisited && sw.ElapsedMilliseconds < maxMs; child = walker.GetNextSibling(child)) {
              queue.Enqueue(Tuple.Create(child, depth + 1));
            }
          }
        } catch { }
      }
      totalCount += count;
    } catch { }
  }

  // The icons of the taskbar on this monitor, with the names that Windows gives them.
  static string Taskbar() {
    if (A.Width <= 0 || A.Height <= 0) return "";
    var sb = new StringBuilder();
    int total = 0;
    foreach (var tb in TaskbarHandles()) AppendIcons(sb, TaskbarIcons(tb), "taskbar", ref total);
    return Convert.ToBase64String(Encoding.UTF8.GetBytes(sb.ToString()));
  }

  // Bounded read-only UIA scan of visible interactive controls in the foreground window + Windows Taskbar.
  // Password controls are skipped before reading their Name; what is written in a control is never read, only State().
  static string Controls() {
    if (A.Width <= 0 || A.Height <= 0) return "";
    var sb = new StringBuilder();
    int total = 0;
    var fg = GetForegroundWindow();
    var tbs = TaskbarHandles();
    if (fg != IntPtr.Zero && !tbs.Contains(fg)) ScanControlsRoot(fg, "window", sb, 65, 1100, 280, 14, false, ref total);
    foreach (var tb in tbs) AppendIcons(sb, TaskbarIcons(tb), "taskbar", ref total);
    return Convert.ToBase64String(Encoding.UTF8.GetBytes(sb.ToString()));
  }

  static readonly HashSet<string> QUERY_NOISE = new HashSet<string>(new[] {
    "app", "apps", "application", "program", "software", "windows", "window", "taskbar", "icon", "button",
    "shortcut", "pinned", "desktop", "start", "menu", "open", "launch", "click", "from", "on", "in", "the", "my"
  });

  static string CleanAppQuery(string query) {
    string raw = (query ?? "").Trim().ToLowerInvariant();
    if (raw.Length == 0) return "";
    var parts = raw.Split(new[] { ' ', '-', '_', '.' }, StringSplitOptions.RemoveEmptyEntries);
    var meaningful = parts.Where(p => !QUERY_NOISE.Contains(p)).ToArray();
    return meaningful.Length > 0 ? string.Join(" ", meaningful) : raw;
  }

  static bool Fits(string name, string qLow, string qFold, string[] qTokens) {
    string low = name.ToLowerInvariant();
    return low.Contains(qLow) || FoldAlphaNum(low).Contains(qFold) || (qTokens.Length > 1 && qTokens.All(tok => low.Contains(tok)));
  }

  static void SearchUiRoot(IntPtr hwnd, string scope, string qLow, string qFold, string[] qTokens, StringBuilder sb, int maxCount, int maxVisited, int maxMs, int maxDepth, ref int totalCount) {
    if (hwnd == IntPtr.Zero || totalCount >= maxCount) return;
    try {
      var root = UIA.AutomationElement.FromHandle(hwnd);
      if (root == null) return;
      var walker = UIA.TreeWalker.ControlViewWalker;
      var queue = new Queue<Tuple<UIA.AutomationElement, int>>();
      queue.Enqueue(Tuple.Create(root, 0));
      var sw = Stopwatch.StartNew();
      int visited = 0;
      while (queue.Count > 0 && totalCount < maxCount && visited < maxVisited && sw.ElapsedMilliseconds < maxMs) {
        var item = queue.Dequeue();
        var el = item.Item1;
        int depth = item.Item2;
        visited++;
        try {
          var cur = el.Current;
          if (cur.IsPassword) continue;
          string rawName = CleanLine(cur.Name ?? "", 140);
          if (rawName.Length > 0 && !cur.IsOffscreen && Fits(rawName, qLow, qFold, qTokens)) AppendElement(sb, el, cur, scope, 120, ref totalCount);
          if (depth < maxDepth) {
            for (var child = walker.GetFirstChild(el); child != null && visited < maxVisited && sw.ElapsedMilliseconds < maxMs; child = walker.GetNextSibling(child)) {
              queue.Enqueue(Tuple.Create(child, depth + 1));
            }
          }
        } catch { }
      }
    } catch { }
  }

  // Deep targeted UIA text search across the foreground window, Windows Taskbar, and Desktop icons.
  // Returns exact matching elements with verified Name, Role, Scope, and 0-1000 bounding box so the AI never guesses rows or icons.
  static string FindUi(string query) {
    if (A.Width <= 0 || A.Height <= 0) return "";
    string qLow = CleanAppQuery(query);
    string qFold = FoldAlphaNum(qLow);
    if (qFold.Length == 0) return "";
    string[] qTokens = qLow.Split(new[] { ' ', '-', '_', '.' }, StringSplitOptions.RemoveEmptyEntries);
    var sb = new StringBuilder();
    int total = 0;
    var fg = GetForegroundWindow();
    var tbs = TaskbarHandles();
    foreach (var tb in tbs) AppendIcons(sb, TaskbarIcons(tb).Where(el => Fits(el.Cached.Name, qLow, qFold, qTokens)).ToList(), "taskbar", ref total);
    if (fg != IntPtr.Zero && !tbs.Contains(fg)) SearchUiRoot(fg, "window", qLow, qFold, qTokens, sb, 40, 3000, 500, 16, ref total);
    if (total < 10) {
      var desk = DesktopListHandle();
      if (desk != IntPtr.Zero) SearchUiRoot(desk, "desktop", qLow, qFold, qTokens, sb, 40, 600, 220, 4, ref total);
    }
    return Convert.ToBase64String(Encoding.UTF8.GetBytes(sb.ToString()));
  }

  // Read-only enumeration of installed Windows programs from Control Panel Registry Uninstall hives + Store/PWA apps.
  static void ReadUninstallKey(RegistryKey root, string subPath, string source, Dictionary<string, string> seen) {
    try {
      using (var key = root.OpenSubKey(subPath)) {
        if (key == null) return;
        foreach (var subName in key.GetSubKeyNames()) {
          try {
            using (var sub = key.OpenSubKey(subName)) {
              if (sub == null) continue;
              string name = Convert.ToString(sub.GetValue("DisplayName") ?? "").Replace('\t', ' ').Replace('\r', ' ').Replace('\n', ' ').Trim();
              if (name.Length == 0) continue;
              object sysComp = sub.GetValue("SystemComponent");
              if (sysComp != null && Convert.ToInt32(sysComp) == 1) continue;
              string pub = Convert.ToString(sub.GetValue("Publisher") ?? "").Replace('\t', ' ').Replace('\r', ' ').Replace('\n', ' ').Trim();
              string ver = Convert.ToString(sub.GetValue("DisplayVersion") ?? "").Replace('\t', ' ').Replace('\r', ' ').Replace('\n', ' ').Trim();
              string k = name.ToLowerInvariant();
              if (!seen.ContainsKey(k)) seen[k] = name + "\t" + pub + "\t" + ver + "\t" + source;
            }
          } catch { }
        }
      }
    } catch { }
  }

  static string InstalledApps(string filter) {
    var seen = new Dictionary<string, string>();
    ReadUninstallKey(Registry.LocalMachine, @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall", "ControlPanel", seen);
    ReadUninstallKey(Registry.LocalMachine, @"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall", "ControlPanel", seen);
    ReadUninstallKey(Registry.CurrentUser, @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall", "UserInstall", seen);
    try {
      dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application"));
      foreach (dynamic app in shell.NameSpace("shell:AppsFolder").Items()) {
        string name = Convert.ToString(app.Name ?? "").Replace('\t', ' ').Replace('\r', ' ').Replace('\n', ' ').Trim();
        if (name.Length == 0) continue;
        string k = name.ToLowerInvariant();
        if (!seen.ContainsKey(k)) seen[k] = name + "\t\t\tAppsFolder";
      }
    } catch { }
    string fLow = CleanAppQuery(filter);
    string fFold = FoldAlphaNum(fLow);
    string[] fTokens = fLow.Split(new[] { ' ', '-', '_', '.' }, StringSplitOptions.RemoveEmptyEntries);
    var sb = new StringBuilder();
    int added = 0;
    foreach (var kv in seen.OrderBy(p => p.Key)) {
      if (fFold.Length > 0) {
        string kFold = FoldAlphaNum(kv.Key);
        bool match = kv.Key.Contains(fLow) || kFold.Contains(fFold) || (fTokens.Length > 1 && fTokens.All(tok => kv.Key.Contains(tok)));
        if (!match) continue;
      }
      sb.Append(kv.Value).Append('\n');
      added++;
      if (added >= 120) break;
    }
    return Convert.ToBase64String(Encoding.UTF8.GetBytes(sb.ToString()));
  }

  static string Pos() { POINT p; GetCursorPos(out p); return (p.X - A.X) + " " + (p.Y - A.Y); }

  // For how many ms nobody has touched the mouse or the keyboard.
  static string Idle() {
    var i = new LASTINPUT { size = 8 };
    if (!GetLastInputInfo(ref i)) return "0";
    return unchecked((uint)Environment.TickCount - i.time).ToString();
  }

  // Looks at another monitor from now on; 0 is the main one. Returns its size and how many there are.
  static string Area(int n) {
    var all = Forms.Screen.AllScreens.OrderByDescending(s => s.Primary).ThenBy(s => s.Bounds.X).ToArray();
    A = all[Math.Max(0, Math.Min(n, all.Length - 1))].Bounds;
    viewed = null;
    return A.Width + " " + A.Height + " " + all.Length;
  }

  // A part of this monitor as a picture that is ow pixels wide.
  static Bitmap Part(Rectangle r, int ow) {
    int oh = Math.Max(1, (int)Math.Round(r.Height * (ow / (double)r.Width)));
    var small = new Bitmap(ow, oh, PixelFormat.Format24bppRgb);
    using (var full = new Bitmap(r.Width, r.Height, PixelFormat.Format24bppRgb)) {
      using (var g = Graphics.FromImage(full)) g.CopyFromScreen(A.X + r.X, A.Y + r.Y, 0, 0, r.Size);
      using (var g = Graphics.FromImage(small)) {
        g.InterpolationMode = InterpolationMode.HighQualityBilinear;
        g.DrawImage(full, 0, 0, ow, oh);
      }
    }
    return small;
  }
  static Bitmap Grab(int maxW) { return Part(new Rectangle(0, 0, A.Width, A.Height), Math.Min(maxW, A.Width)); }

  static byte[] Pixels(Bitmap b, out int stride) {
    var data = b.LockBits(new Rectangle(0, 0, b.Width, b.Height), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
    stride = data.Stride;
    var all = new byte[stride * b.Height];
    Marshal.Copy(data.Scan0, all, 0, all.Length);
    b.UnlockBits(data);
    return all;
  }

  static byte[] before; // the screen before a step, tiny
  static byte[] Tiny() { int stride; using (var b = Grab(320)) return Pixels(b, out stride); }
  static bool Same(byte[] a, byte[] b) {
    int n = a.Length == b.Length ? 0 : 9;
    for (int i = 0; i < a.Length && n < 9; i++) if (Math.Abs(a[i] - b[i]) > 24) n++;
    return n < 9;
  }

  // Waits for what comes of a step: until the screen has changed since "mark" and then stays as it is, but never longer than max.
  static void Quiet(int max) {
    var until = DateTime.UtcNow.AddMilliseconds(max);
    var last = before ?? Tiny();
    for (bool moved = false; DateTime.UtcNow < until; ) {
      Thread.Sleep(90);
      var now = Tiny();
      bool same = Same(last, now);
      if (same && moved) return;
      moved |= !same;
      last = now;
    }
  }

  // Whether the screen around a point still looks as in the last View. If not, a click there may hit something else.
  static string Still(int x, int y) {
    if (viewed == null) return "1";
    int stride, w, h;
    byte[] now;
    using (var b = Grab(viewedW)) { w = b.Width; h = b.Height; now = Pixels(b, out stride); }
    if (now.Length != viewed.Length) return "0";
    int cx = x * w / A.Width, cy = y * h / A.Height, all = 0, other = 0;
    for (int j = Math.Max(0, cy - 12); j < Math.Min(h, cy + 13); j++)
      for (int i = Math.Max(0, cx - 24); i < Math.Min(w, cx + 25); i++) {
        int at = j * stride + i * 3;
        all++;
        if (Math.Abs(now[at] - viewed[at]) + Math.Abs(now[at + 1] - viewed[at + 1]) + Math.Abs(now[at + 2] - viewed[at + 2]) > 90) other++;
      }
    return other * 2 > all ? "0" : "1";
  }

  static string Jpeg(Bitmap b, long quality) {
    var codec = ImageCodecInfo.GetImageEncoders().First(c => c.MimeType == "image/jpeg");
    var prm = new EncoderParameters(1);
    prm.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
    using (var ms = new MemoryStream()) { b.Save(ms, codec, prm); return Convert.ToBase64String(ms.ToArray()); }
  }

  static string Shot(int maxW) {
    using (var b = Grab(maxW)) return b.Width + " " + b.Height + " " + Jpeg(b, 85L);
  }

  // A part of the screen as large as it goes, to read small text.
  static string Zoom(int x, int y, int w, int h, int maxW) {
    int cx = Math.Max(0, Math.Min(x, Math.Max(0, A.Width - 1)));
    int cy = Math.Max(0, Math.Min(y, Math.Max(0, A.Height - 1)));
    var r = Rectangle.Intersect(new Rectangle(cx, cy, Math.Max(1, w), Math.Max(1, h)), new Rectangle(0, 0, A.Width, A.Height));
    if (r.Width <= 0 || r.Height <= 0) throw new InvalidOperationException("Zoom area is outside the screen.");
    using (var b = Part(r, Math.Max(1, Math.Min(maxW, r.Width * 3)))) return b.Width + " " + b.Height + " " + Jpeg(b, 80L);
  }

  static byte[] viewed; // the pixels of the last View
  static int viewedW;

  // "w h full <jpeg>", or with changes: "w h parts x,y,<jpeg> ..." for what differs from the last View.
  // The boxes are found as in changedBoxes() below.
  static string View(int maxW, bool changes) {
    using (var b = Grab(maxW)) {
      int w = b.Width, h = b.Height, stride;
      var now = Pixels(b, out stride);
      var before = viewed;
      viewed = now;
      viewedW = w;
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
          foreach (var r in boxes) using (var part = b.Clone(r, b.PixelFormat)) res.Append(" " + r.X + "," + r.Y + "," + Jpeg(part, 78L));
          return res.ToString();
        }
      }
      return size + " full " + Jpeg(b, 78L);
    }
  }

  static void Put(int x, int y) { SetCursorPos(A.X + x, A.Y + y); }

  // The same as input from a mouse. While a button is held down the moves come this way, as they do from a hand.
  static void Push(int x, int y) {
    var all = Forms.SystemInformation.VirtualScreen;
    var move = Mouse(0x0001 | 0x8000 | 0x4000, 0);
    move.u.mi.dx = ((A.X + x - all.X) * 65536 + all.Width - 1) / all.Width;
    move.u.mi.dy = ((A.Y + y - all.Y) * 65536 + all.Height - 1) / all.Height;
    Send(move);
  }

  // Moves the pointer there in ms milliseconds, so that whoever watches can follow it.
  static void Glide(int x, int y, int ms, bool held = false) {
    MakeRoom(x, y);
    Action<int, int> go = held ? (Action<int, int>)Push : Put;
    POINT p;
    GetCursorPos(out p);
    int fromX = p.X - A.X, fromY = p.Y - A.Y;
    for (int i = 1, n = ms / 15; i < n; i++) {
      double t = i / (double)n, s = t * t * (3 - 2 * t);
      go((int)(fromX + (x - fromX) * s), (int)(fromY + (y - fromY) * s));
      Thread.Sleep(15);
    }
    go(x, y);
  }

  static void Drag(int x, int y, int toX, int toY, int ms) {
    Glide(x, y, ms);
    Aim(x, y);
    Thread.Sleep(60);
    Send(Mouse(0x0002, 0));
    try { Thread.Sleep(120); Glide(toX, toY, 450, true); Thread.Sleep(120); }
    finally { Send(Mouse(0x0004, 0)); }
  }

  static void Click(int x, int y, string button, int count, int ms) {
    Glide(x, y, ms);
    Aim(x, y);
    Thread.Sleep(40);
    uint down = button == "right" ? 0x0008u : button == "middle" ? 0x0020u : 0x0002u;
    uint up = button == "right" ? 0x0010u : button == "middle" ? 0x0040u : 0x0004u;
    for (int i = 0; i < count; i++) { Send(Mouse(down, 0), Mouse(up, 0)); Thread.Sleep(60); }
  }

  static void Scroll(int x, int y, int notches) {
    MakeRoom(x, y);
    Put(x, y);
    Thread.Sleep(30);
    Send(Mouse(0x0800, unchecked((uint)(notches * 120))));
  }

  static void TypeText(string text) {
    if (IsPasswordFocused())
      throw new Exception("A password field is focused. BolBhai never reads or types into password fields — please enter it yourself.");
    Aim(() => UIA.AutomationElement.FocusedElement);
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

  // ---- Settings of the PC itself. With an empty value they are only read. ----

  // The output that the volume keys change.
  static IAudioEndpointVolume Sound() {
    var all = (IMMDeviceEnumerator)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")));
    IMMDevice device;
    if (all.GetDefaultAudioEndpoint(0, 1, out device) != 0) throw new Exception("This PC has no speaker or headphones connected.");
    var iid = typeof(IAudioEndpointVolume).GUID;
    object found;
    Marshal.ThrowExceptionForHR(device.Activate(ref iid, 23, IntPtr.Zero, out found));
    return (IAudioEndpointVolume)found;
  }

  static string Volume(string value) {
    var sound = Sound();
    var none = Guid.Empty;
    float now;
    if (value != "") Marshal.ThrowExceptionForHR(sound.SetMasterVolumeLevelScalar(int.Parse(value) / 100f, ref none));
    Marshal.ThrowExceptionForHR(sound.GetMasterVolumeLevelScalar(out now));
    return Math.Round(now * 100).ToString();
  }

  static string Mute(string value) {
    var sound = Sound();
    var none = Guid.Empty;
    bool now;
    if (value != "") Marshal.ThrowExceptionForHR(sound.SetMute(value == "on", ref none));
    Marshal.ThrowExceptionForHR(sound.GetMute(out now));
    return now ? "on" : "off";
  }

  static string Brightness(string value) {
    try {
      if (value != "")
        using (var find = new ManagementObjectSearcher(@"root\wmi", "SELECT * FROM WmiMonitorBrightnessMethods"))
          foreach (ManagementObject screen in find.Get()) screen.InvokeMethod("WmiSetBrightness", new object[] { 1u, (byte)int.Parse(value) });
      using (var find = new ManagementObjectSearcher(@"root\wmi", "SELECT CurrentBrightness FROM WmiMonitorBrightness"))
        foreach (ManagementObject screen in find.Get()) return Convert.ToString(screen["CurrentBrightness"]);
    } catch (ManagementException) { }
    throw new Exception("Windows cannot change the brightness of this screen. A separate monitor has its own buttons for that.");
  }

  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr w, string l, uint how, uint ms, out IntPtr result);

  static string DarkMode(string value) {
    const string sub = @"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";
    if (value == "") {
      using (var key = Registry.CurrentUser.OpenSubKey(sub, false)) {
        if (key == null) return "off";
        return Convert.ToInt32(key.GetValue("AppsUseLightTheme", 1)) == 0 ? "on" : "off";
      }
    }
    using (var key = Registry.CurrentUser.CreateSubKey(sub)) {
      foreach (var name in new[] { "AppsUseLightTheme", "SystemUsesLightTheme" }) key.SetValue(name, value == "on" ? 0 : 1, RegistryValueKind.DWord);
      IntPtr done;
      SendMessageTimeout((IntPtr)0xffff, 0x001A, IntPtr.Zero, "ImmersiveColorSet", 2, 200, out done); // open windows change with it
      return Convert.ToInt32(key.GetValue("AppsUseLightTheme", 1)) == 0 ? "on" : "off";
    }
  }

  static object Finish(object operation, Type result) {
    var asTask = Assembly.Load("System.Runtime.WindowsRuntime, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089")
      .GetType("System.WindowsRuntimeSystemExtensions").GetMethods()
      .First(m => m.Name == "AsTask" && m.GetParameters().Length == 1 && m.GetParameters()[0].ParameterType.Name.StartsWith("IAsyncOperation${"`"}1"));
    dynamic task = asTask.MakeGenericMethod(result).Invoke(null, new[] { operation });
    if (!task.Wait(8000)) throw new Exception("Windows did not answer in time.");
    return task.Result;
  }

  static string RadioSwitch(string kind, string value) {
    Func<string, Type> type = name => Type.GetType("Windows.Devices.Radios." + name + ", Windows.System.Devices, ContentType=WindowsRuntime", true);
    var radio = type("Radio");
    Func<object, string, string> read = (one, what) => radio.GetProperty(what).GetValue(one, null).ToString();
    var list = Finish(radio.GetMethod("GetRadiosAsync").Invoke(null, null), typeof(IReadOnlyList<>).MakeGenericType(radio));
    var all = ((System.Collections.IEnumerable)list).Cast<object>().Where(one => read(one, "Kind") == kind).ToList();
    if (all.Count == 0) throw new Exception("This PC has no " + kind + ".");
    if (value != "") {
      Finish(radio.GetMethod("RequestAccessAsync").Invoke(null, null), type("RadioAccessStatus"));
      foreach (var one in all) {
        var answer = Finish(radio.GetMethod("SetStateAsync").Invoke(one, new[] { Enum.Parse(type("RadioState"), value == "on" ? "On" : "Off") }), type("RadioAccessStatus")).ToString();
        if (answer != "Allowed") throw new Exception("Windows did not allow that (" + answer + ").");
      }
    }
    return all.Any(one => read(one, "State") == "On") ? "on" : "off";
  }

  static string Battery() {
    var power = Forms.SystemInformation.PowerStatus;
    if ((power.BatteryChargeStatus & Forms.BatteryChargeStatus.NoSystemBattery) != 0) return "This PC has no battery.";
    return Math.Round(power.BatteryLifePercent * 100) + "%, " + (power.PowerLineStatus == Forms.PowerLineStatus.Online ? "plugged in" : "on battery");
  }

  static string AudioDeviceName(int flow) {
    try {
      var all = (IMMDeviceEnumerator)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")));
      IMMDevice dev;
      if (all.GetDefaultAudioEndpoint(flow, 1, out dev) != 0 || dev == null) return "";
      IPropertyStore store;
      if (dev.OpenPropertyStore(0, out store) != 0 || store == null) return "";
      var key = new PropertyKey { id = new Guid("A45C254E-DF1C-4EFD-8020-67D146A850E0"), pid = 14 }; // PKEY_Device_FriendlyName
      var val = new PropVariant();
      try {
        if (store.GetValue(ref key, val) == 0 && val.type == 31 && val.value != IntPtr.Zero) return CleanLine(Marshal.PtrToStringUni(val.value), 90);
      } finally { PropVariantClear(val); Marshal.ReleaseComObject(store); }
    } catch { }
    return "";
  }

  static string RunQuick(string file, string args, int ms = 2500) {
    try {
      var psi = new ProcessStartInfo(file, args) { UseShellExecute = false, RedirectStandardOutput = true, CreateNoWindow = true, StandardOutputEncoding = Encoding.UTF8 };
      using (var p = Process.Start(psi)) {
        if (p == null) return "";
        string output = p.StandardOutput.ReadToEnd();
        if (!p.WaitForExit(ms)) { try { p.Kill(); } catch { } }
        return output ?? "";
      }
    } catch { return ""; }
  }

  static string FormatSpeed(long bps) {
    if (bps <= 0) return "";
    if (bps >= 1000000000L) return string.Format(CultureInfo.InvariantCulture, "{0:0.##} Gbps", bps / 1000000000.0);
    if (bps >= 1000000L) return string.Format(CultureInfo.InvariantCulture, "{0:0.#} Mbps", bps / 1000000.0);
    return (bps / 1000) + " Kbps";
  }

  static string PingMs(string host, int timeoutMs) {
    if (string.IsNullOrWhiteSpace(host)) return "";
    try {
      using (var ping = new Ping()) {
        var r = ping.Send(host, timeoutMs);
        if (r != null && r.Status == IPStatus.Success) return r.RoundtripTime + " ms";
      }
    } catch { }
    return "";
  }

  static string NetKind(NetworkInterface n) {
    string desc = ((n.Name ?? "") + " " + (n.Description ?? "")).ToLowerInvariant();
    if (Regex.IsMatch(desc, @"\b(vpn|wireguard|tailscale|zerotier|wintun|tap-windows|openvpn|nordlynx|proton|warp|cloudflare|anyconnect|fortinet|globalprotect)\b") || n.NetworkInterfaceType == NetworkInterfaceType.Tunnel || n.NetworkInterfaceType == NetworkInterfaceType.Ppp) return "VPN";
    if (Regex.IsMatch(desc, @"\b(hyper-v|vethernet|wsl|vmware|virtualbox|docker|virtual|loopback|teredo|isatap|bluetooth)\b")) return "Virtual";
    if (n.NetworkInterfaceType == NetworkInterfaceType.Wireless80211 || desc.Contains("wi-fi") || desc.Contains("wifi") || desc.Contains("wireless")) return "Wi-Fi";
    if (n.NetworkInterfaceType == NetworkInterfaceType.Wwanpp || n.NetworkInterfaceType == NetworkInterfaceType.Wwanpp2 || desc.Contains("cellular") || desc.Contains("mobile broadband")) return "Cellular";
    if (desc.Contains("rndis") || desc.Contains("usb ethernet") || desc.Contains("android") || desc.Contains("apple mobile")) return "USB Tethering";
    if (n.NetworkInterfaceType == NetworkInterfaceType.Ethernet || n.NetworkInterfaceType == NetworkInterfaceType.GigabitEthernet || n.NetworkInterfaceType == NetworkInterfaceType.FastEthernetT || n.NetworkInterfaceType == NetworkInterfaceType.FastEthernetFx) return "Ethernet";
    return n.NetworkInterfaceType.ToString();
  }

  // Strictly read-only network diagnostics (never reads Wi-Fi passwords/keys).
  static string NetworkInfo() {
    var wlan = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    string wlanRaw = RunQuick("netsh.exe", "wlan show interfaces", 2500);
    foreach (var rawLine in wlanRaw.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries)) {
      int colon = rawLine.IndexOf(':');
      if (colon <= 0) continue;
      string k = rawLine.Substring(0, colon).Trim();
      string v = rawLine.Substring(colon + 1).Trim();
      if (k.Length > 0 && v.Length > 0 && !wlan.ContainsKey(k)) wlan[k] = v;
    }
    var all = NetworkInterface.GetAllNetworkInterfaces().Where(n => n.NetworkInterfaceType != NetworkInterfaceType.Loopback).ToList();
    var primary = new List<string>();
    var secondary = new List<string>();
    var inactive = new List<string>();
    string primaryType = "";
    string firstGateway = "";

    foreach (var n in all) {
      string kind = NetKind(n);
      if (n.OperationalStatus != OperationalStatus.Up) {
        if (kind == "Wi-Fi" || kind == "Ethernet" || kind == "Cellular") {
          string st = n.OperationalStatus == OperationalStatus.Down ? "disconnected" : n.OperationalStatus.ToString().ToLowerInvariant();
          inactive.Add(kind + " (" + CleanLine(n.Name, 32) + " / " + CleanLine(n.Description, 48) + ": " + st + ")");
        }
        continue;
      }
      var ip = n.GetIPProperties();
      var ipv4s = ip.UnicastAddresses.Where(a => a.Address.AddressFamily == AddressFamily.InterNetwork && !a.Address.ToString().StartsWith("169.254.")).Select(a => a.Address.ToString()).ToList();
      var ipv6s = ip.UnicastAddresses.Where(a => a.Address.AddressFamily == AddressFamily.InterNetworkV6 && !a.Address.IsIPv6LinkLocal).Select(a => a.Address.ToString()).Take(2).ToList();
      var gws = ip.GatewayAddresses.Where(g => g.Address != null && g.Address.ToString() != "0.0.0.0" && g.Address.ToString() != "::").Select(g => g.Address.ToString()).Distinct().ToList();
      var dns = ip.DnsAddresses.Where(d => d.AddressFamily == AddressFamily.InterNetwork || (!d.IsIPv6SiteLocal && !d.IsIPv6LinkLocal)).Select(d => d.ToString()).Distinct().Take(4).ToList();
      if (ipv4s.Count == 0 && ipv6s.Count == 0 && gws.Count == 0) continue;

      bool isMain = gws.Count > 0 && kind != "Virtual";
      if (isMain && primaryType == "") primaryType = kind;
      if (isMain && firstGateway == "") firstGateway = gws.FirstOrDefault(g => !g.Contains(":")) ?? gws[0];

      var details = new List<string>();
      details.Add(kind + " [" + CleanLine(n.Name, 36) + "]");
      details.Add("Adapter: " + CleanLine(n.Description, 60));
      if (kind == "Wi-Fi" && wlan.Count > 0) {
        string ssid; if (wlan.TryGetValue("SSID", out ssid)) details.Add("SSID: " + CleanLine(ssid, 48));
        string sig; if (wlan.TryGetValue("Signal", out sig)) details.Add("Signal: " + sig);
        string band; if (wlan.TryGetValue("Band", out band)) details.Add("Band: " + band);
        string radio; if (wlan.TryGetValue("Radio type", out radio)) details.Add("Radio: " + radio);
        string ch; if (wlan.TryGetValue("Channel", out ch)) details.Add("Ch: " + ch);
        string rx, tx;
        bool hasRx = wlan.TryGetValue("Receive rate (Mbps)", out rx), hasTx = wlan.TryGetValue("Transmit rate (Mbps)", out tx);
        if (hasRx || hasTx) details.Add("Rate: " + (hasRx ? rx : "?") + "/" + (hasTx ? tx : "?") + " Mbps (Rx/Tx)");
        string auth, cipher;
        bool hasAuth = wlan.TryGetValue("Authentication", out auth), hasCipher = wlan.TryGetValue("Cipher", out cipher);
        if (hasAuth) details.Add("Security: " + auth + (hasCipher ? "/" + cipher : ""));
      }
      string spd = FormatSpeed(n.Speed);
      if (spd != "") details.Add("Link speed: " + spd);
      if (ipv4s.Count > 0) details.Add("IPv4: " + string.Join(", ", ipv4s));
      if (ipv6s.Count > 0) details.Add("IPv6: " + string.Join(", ", ipv6s));
      if (gws.Count > 0) details.Add("Gateway: " + string.Join(", ", gws));
      if (dns.Count > 0) details.Add("DNS: " + string.Join(", ", dns));
      try {
        var v4Props = ip.GetIPv4Properties();
        if (v4Props != null) details.Add("DHCP: " + (v4Props.IsDhcpEnabled ? "on" : "static"));
      } catch { }
      var macBytes = n.GetPhysicalAddress().GetAddressBytes();
      if (macBytes.Length == 6) details.Add("MAC: " + string.Join(":", macBytes.Select(b => b.ToString("X2"))));

      string line = string.Join(", ", details);
      if (isMain) primary.Add(line);
      else if (kind != "Virtual") secondary.Add(line);
    }

    var sb = new StringBuilder();
    if (primary.Count == 0 && secondary.Count == 0) {
      sb.Append("Connectivity: Offline (no active network adapter)");
    } else {
      sb.Append("Primary connectivity: ").Append(primaryType != "" ? primaryType : "Connected").Append(". ");
      if (primary.Count > 0) sb.Append(string.Join(" | ", primary));
      else sb.Append(string.Join(" | ", secondary));
      if (primary.Count > 0 && secondary.Count > 0) sb.Append(" | Other active: ").Append(string.Join(" | ", secondary.Take(2)));
    }
    string gwPing = firstGateway != "" ? PingMs(firstGateway, 800) : "";
    string netPing = PingMs("1.1.1.1", 1200);
    string pingHost = "1.1.1.1";
    if (netPing == "") { netPing = PingMs("8.8.8.8", 1200); pingHost = "8.8.8.8"; }
    if (gwPing != "" || netPing != "") {
      sb.Append(" | Latency: ");
      if (gwPing != "") sb.Append("gateway ").Append(gwPing).Append(netPing != "" ? ", " : "");
      if (netPing != "") sb.Append("internet ").Append(netPing).Append(" (").Append(pingHost).Append(")");
    }
    if (inactive.Count > 0) sb.Append(" | Inactive physical adapters: ").Append(string.Join("; ", inactive.Take(4)));
    return Convert.ToBase64String(Encoding.UTF8.GetBytes(sb.ToString()));
  }

  static string SystemInfo() {
    var parts = new List<string>();
    try {
      using (var q = new ManagementObjectSearcher("SELECT Caption, Version, BuildNumber, OSArchitecture, TotalVisibleMemorySize, FreePhysicalMemory, LastBootUpTime FROM Win32_OperatingSystem"))
        foreach (ManagementObject o in q.Get()) {
          parts.Add("OS: " + CleanLine(Convert.ToString(o["Caption"]), 60) + " (Build " + Convert.ToString(o["BuildNumber"]) + ", " + Convert.ToString(o["OSArchitecture"]) + ")");
          double totalGb = Convert.ToDouble(o["TotalVisibleMemorySize"] ?? 0) / (1024.0 * 1024.0);
          double freeGb = Convert.ToDouble(o["FreePhysicalMemory"] ?? 0) / (1024.0 * 1024.0);
          if (totalGb > 0) {
            double usedGb = Math.Max(0, totalGb - freeGb);
            parts.Add(string.Format(CultureInfo.InvariantCulture, "RAM: {0:F1}/{1:F1} GB used ({2:F0}%, {3:F1} GB free)", usedGb, totalGb, usedGb * 100.0 / totalGb, freeGb));
          }
          try {
            var boot = ManagementDateTimeConverter.ToDateTime(Convert.ToString(o["LastBootUpTime"]));
            var up = DateTime.Now - boot;
            parts.Add(string.Format(CultureInfo.InvariantCulture, "Uptime: {0}d {1}h {2}m", up.Days, up.Hours, up.Minutes));
          } catch { }
          break;
        }
    } catch { parts.Add("OS: " + Environment.OSVersion.VersionString); }
    try {
      using (var q = new ManagementObjectSearcher("SELECT Manufacturer, Model FROM Win32_ComputerSystem"))
        foreach (ManagementObject o in q.Get()) {
          string model = (CleanLine(Convert.ToString(o["Manufacturer"]), 30) + " " + CleanLine(Convert.ToString(o["Model"]), 45)).Trim();
          if (model != "") parts.Add("Device: " + model);
          break;
        }
    } catch { }
    try {
      using (var q = new ManagementObjectSearcher("SELECT Name, NumberOfCores, NumberOfLogicalProcessors FROM Win32_Processor"))
        foreach (ManagementObject o in q.Get()) {
          parts.Add("CPU: " + CleanLine(Convert.ToString(o["Name"]), 64) + " (" + o["NumberOfCores"] + "C/" + o["NumberOfLogicalProcessors"] + "T)");
          break;
        }
    } catch { }
    try {
      var gpus = new List<string>();
      using (var q = new ManagementObjectSearcher("SELECT Name FROM Win32_VideoController"))
        foreach (ManagementObject o in q.Get()) {
          string g = CleanLine(Convert.ToString(o["Name"]), 60);
          if (g != "" && !gpus.Contains(g)) gpus.Add(g);
        }
      if (gpus.Count > 0) parts.Add("GPU: " + string.Join(" + ", gpus.Take(3)));
    } catch { }
    try {
      var drives = new List<string>();
      foreach (var d in DriveInfo.GetDrives().Where(d => d.IsReady && d.DriveType == DriveType.Fixed)) {
        double tot = d.TotalSize / 1073741824.0, free = d.AvailableFreeSpace / 1073741824.0;
        drives.Add(string.Format(CultureInfo.InvariantCulture, "{0} {1:F1}/{2:F1} GB free ({3:F0}%)", d.Name.TrimEnd('\\'), free, tot, tot > 0 ? free * 100.0 / tot : 0));
      }
      if (drives.Count > 0) parts.Add("Drives: " + string.Join(", ", drives));
    } catch { }
    try {
      var screens = Forms.Screen.AllScreens.Select(s => s.Bounds.Width + "x" + s.Bounds.Height + (s.Primary ? " primary" : "")).ToList();
      if (screens.Count > 0) parts.Add("Display: " + string.Join(", ", screens));
    } catch { }
    string spk = AudioDeviceName(0), mic = AudioDeviceName(1);
    if (spk != "" || mic != "") parts.Add("Audio: speaker=" + (spk != "" ? spk : "none") + ", mic=" + (mic != "" ? mic : "none"));
    parts.Add("Battery: " + Battery());
    return Convert.ToBase64String(Encoding.UTF8.GetBytes(string.Join(" | ", parts)));
  }

  static string ProcessesInfo() {
    var procs = Process.GetProcesses();
    var windows = new List<string>();
    var byName = new Dictionary<string, Tuple<long, int>>(StringComparer.OrdinalIgnoreCase);
    foreach (var p in procs) {
      try {
        string name = p.ProcessName ?? "";
        if (name == "") continue;
        long mem = p.WorkingSet64;
        Tuple<long, int> cur;
        byName[name] = byName.TryGetValue(name, out cur) ? Tuple.Create(cur.Item1 + mem, cur.Item2 + 1) : Tuple.Create(mem, 1);
        if (p.MainWindowHandle != IntPtr.Zero && !string.Equals(name, "TextInputHost", StringComparison.OrdinalIgnoreCase)) {
          string title = CleanLine(p.MainWindowTitle, 64);
          if (title != "") windows.Add(name + " (" + title + ")");
        }
      } catch { }
      finally { try { p.Dispose(); } catch { } }
    }
    var topMem = byName.OrderByDescending(kv => kv.Value.Item1).Take(10)
      .Select(kv => kv.Key + (kv.Value.Item2 > 1 ? " x" + kv.Value.Item2 : "") + " " + Math.Round(kv.Value.Item1 / 1048576.0) + " MB")
      .ToList();
    var sb = new StringBuilder();
    sb.Append("Total processes: ").Append(procs.Length);
    if (windows.Count > 0) sb.Append(" | Open windows: ").Append(string.Join("; ", windows.Distinct().Take(12)));
    if (topMem.Count > 0) sb.Append(" | Top RAM: ").Append(string.Join(", ", topMem));
    return Convert.ToBase64String(Encoding.UTF8.GetBytes(sb.ToString()));
  }

  [DllImport("user32.dll", SetLastError = true)] static extern bool LockWorkStation();

  static string Setting(string name, string value) {
    switch (name) {
      case "volume": return Volume(value);
      case "mute": return Mute(value);
      case "brightness": return Brightness(value);
      case "dark_mode": return DarkMode(value);
      case "wifi": return RadioSwitch("WiFi", value);
      case "bluetooth": return RadioSwitch("Bluetooth", value);
      case "battery": return Battery();
      case "network": return NetworkInfo();
      case "system": return SystemInfo();
      case "processes": return ProcessesInfo();
      case "lock":
        if (!LockWorkStation()) throw new Exception("Windows did not lock the PC.");
        return "";
      default: throw new Exception("unknown setting " + name);
    }
  }

  [DllImport("user32.dll")] static extern bool SetWindowDisplayAffinity(IntPtr window, uint how);
  [DllImport("user32.dll")] static extern bool UpdateLayeredWindow(IntPtr window, IntPtr screen, ref POINT at, ref POINT size, IntPtr from, ref POINT start, int key, ref BLEND blend, int flags);
  [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr window);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr window, IntPtr dc);
  [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
  [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
  [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr what);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr what);
  [StructLayout(LayoutKind.Sequential, Pack = 1)] struct BLEND { public byte Op; public byte Flags; public byte Alpha; public byte Format; }

  // A window that BolBhai draws in: above everything, clicks go through it, and pictures of the screen leave it out
  // (from Windows 10 version 2004 on).
  class Layer : Forms.Form {
    readonly Forms.Timer gone = new Forms.Timer();
    public Layer() {
      FormBorderStyle = Forms.FormBorderStyle.None;
      ShowInTaskbar = false;
      gone.Tick += (s, e) => { gone.Stop(); Hide(); };
      SetWindowDisplayAffinity(Handle, 0x11);
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override Forms.CreateParams CreateParams {
      get { var p = base.CreateParams; p.ExStyle |= 0x80000 | 0x20 | 0x8 | 0x80 | 0x8000000; return p; }
    }
    public void Put(Bitmap picture, int x, int y, int ms) {
      IntPtr screen = GetDC(IntPtr.Zero), dc = CreateCompatibleDC(screen), bits = picture.GetHbitmap(Color.FromArgb(0)), old = SelectObject(dc, bits);
      POINT at = new POINT { X = x, Y = y }, size = new POINT { X = picture.Width, Y = picture.Height }, start = new POINT();
      var blend = new BLEND { Alpha = 255, Format = 1 };
      UpdateLayeredWindow(Handle, screen, ref at, ref size, dc, ref start, 0, ref blend, 2);
      SelectObject(dc, old);
      DeleteObject(bits);
      DeleteDC(dc);
      ReleaseDC(IntPtr.Zero, screen);
      Show();
      gone.Stop();
      gone.Interval = ms;
      gone.Start();
    }
  }

  static Layer marks, words; // what BolBhai points at, and what it is doing

  // Draws on a layer, in the thread that owns both.
  static void Paint(bool onMarks, Size size, int x, int y, int ms, Action<Graphics> draw) {
    if (marks == null) {
      var ready = new ManualResetEvent(false);
      var owner = new Thread(() => { words = new Layer(); marks = new Layer(); ready.Set(); Forms.Application.Run(); }) { IsBackground = true };
      owner.SetApartmentState(ApartmentState.STA);
      owner.Start();
      ready.WaitOne();
    }
    var picture = new Bitmap(size.Width, size.Height, PixelFormat.Format32bppPArgb);
    using (var g = Graphics.FromImage(picture)) {
      g.SmoothingMode = SmoothingMode.AntiAlias;
      g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAlias;
      draw(g);
    }
    var layer = onMarks ? marks : words;
    layer.BeginInvoke((Action)(() => { using (picture) layer.Put(picture, A.X + x, A.Y + y, ms); }));
  }

  static float Unit() { return Math.Max(1f, A.Height / 1080f); }
  static readonly Color Dark = Color.FromArgb(240, 30, 18, 12), Light = Color.FromArgb(248, 241, 237);

  static GraphicsPath Round(RectangleF r, float corner) {
    var p = new GraphicsPath();
    float d = Math.Max(1f, Math.Min(corner * 2, Math.Min(r.Width, r.Height)));
    p.AddArc(r.X, r.Y, d, d, 180, 90);
    p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
    p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
    p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
    p.CloseFigure();
    return p;
  }

  // Text in a dark pill, kept on the screen. Returns the room it took.
  static RectangleF Pill(Graphics g, string text, float x, float y, Color edge, float u) {
    using (var font = new Font("Segoe UI", 15 * u, FontStyle.Bold, GraphicsUnit.Pixel)) {
      var size = g.MeasureString(text, font, (int)(420 * u));
      var r = new RectangleF(x, y, size.Width + 16 * u, size.Height + 8 * u);
      r.X = Math.Max(4, Math.Min(A.Width - r.Width - 4, r.X));
      r.Y = Math.Max(4, Math.Min(A.Height - r.Height - 4, r.Y));
      using (var shape = Round(r, 10 * u)) {
        using (var b = new SolidBrush(Dark)) g.FillPath(b, shape);
        using (var p = new Pen(edge, 2 * u)) g.DrawPath(p, shape);
      }
      using (var b = new SolidBrush(Light)) g.DrawString(text, font, b, new RectangleF(r.X + 8 * u, r.Y + 4 * u, size.Width + 2, size.Height + 2));
      return r;
    }
  }

  // Each line dark first and then in its colour, so that it shows on light and on dark screens.
  static void Twice(Color color, float u, Action<Pen> draw) {
    using (var p = new Pen(Dark, 8 * u) { StartCap = LineCap.Round, EndCap = LineCap.Round }) draw(p);
    using (var p = new Pen(color, 4 * u) { StartCap = LineCap.Round, EndCap = LineCap.Round }) draw(p);
  }

  // Marks on the screen for ms milliseconds, one on each line: kind x y width height toX toY number color text.
  static void Draw(string lines, int ms) {
    float u = Unit();
    Paint(true, A.Size, 0, 0, ms, g => {
      foreach (var line in lines.Split('\n').Where(l => l != "")) {
        var p = line.Split('\t');
        float x = float.Parse(p[1]), y = float.Parse(p[2]), w = float.Parse(p[3]), h = float.Parse(p[4]), toX = float.Parse(p[5]), toY = float.Parse(p[6]);
        var color = ColorTranslator.FromHtml(p[8]);
        string text = p[9];
        if (p[0] == "box") {
          var r = new RectangleF(x, y, Math.Max(w, 12), Math.Max(h, 12));
          using (var b = new SolidBrush(Color.FromArgb(28, color))) g.FillRectangle(b, r);
          using (var shape = Round(r, 10 * u)) Twice(color, u, pen => g.DrawPath(pen, shape));
          if (text != "") Pill(g, text, x, y - 38 * u < 4 ? y + h + 8 * u : y - 38 * u, color, u);
        } else if (p[0] == "circle") {
          Twice(color, u, pen => g.DrawEllipse(pen, x - w / 2, y - h / 2, w, h));
          if (text != "") Pill(g, text, x - w / 2, y + h / 2 + 8 * u, color, u);
        } else if (p[0] == "arrow") {
          double way = Math.Atan2(toY - y, toX - x);
          Twice(color, u, pen => {
            g.DrawLine(pen, x, y, toX, toY);
            foreach (double side in new[] { 2.6, -2.6 }) g.DrawLine(pen, toX, toY, toX + (float)Math.Cos(way + side) * 22 * u, toY + (float)Math.Sin(way + side) * 22 * u);
          });
          if (text != "") Pill(g, text, x - 30 * u, toY > y ? y - 38 * u : y + 8 * u, color, u);
        } else if (p[0] == "step") {
          float d = 34 * u;
          if (text != "") Pill(g, text, x + d / 2 + 4 * u, y - 15 * u, color, u);
          using (var b = new SolidBrush(color)) g.FillEllipse(b, x - d / 2, y - d / 2, d, d);
          using (var pen = new Pen(Dark, 2 * u)) g.DrawEllipse(pen, x - d / 2, y - d / 2, d, d);
          using (var font = new Font("Segoe UI", 18 * u, FontStyle.Bold, GraphicsUnit.Pixel))
          using (var b = new SolidBrush(Dark))
          using (var middle = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
            g.DrawString(p[7], font, b, new RectangleF(x - d / 2, y - d / 2 + u, d, d), middle);
        } else Pill(g, text, x, y, color, u);
      }
    });
  }

  // One line at the top of the screen for a few seconds: what BolBhai does there now.
  static void Say(string text) {
    float u = Unit();
    int w = (int)(470 * u), h = (int)(64 * u);
    Paint(false, new Size(w, h), (A.Width - w) / 2, (int)(6 * u), 2600, g => {
      using (var font = new Font("Segoe UI", 15 * u, FontStyle.Bold, GraphicsUnit.Pixel)) {
        var size = g.MeasureString(text, font);
        float width = Math.Min(w - 2, size.Width + 24 * u);
        var r = new RectangleF((w - width) / 2, 1, width, size.Height + 10 * u);
        using (var shape = Round(r, 16 * u)) {
          using (var b = new SolidBrush(Dark)) g.FillPath(b, shape);
          using (var p = new Pen(Color.FromArgb(191, 146, 116), 1.5f * u)) g.DrawPath(p, shape);
        }
        using (var b = new SolidBrush(Light))
        using (var cut = new StringFormat { Trimming = StringTrimming.EllipsisCharacter, FormatFlags = StringFormatFlags.NoWrap, Alignment = StringAlignment.Center })
          g.DrawString(text, font, b, new RectangleF(r.X + 8 * u, r.Y + 5 * u, r.Width - 16 * u, size.Height), cut);
      }
    });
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

  // ---- The round window: Karjak stays here, also when BolBhai is closed in the browser ----
  // Both windows are left out of the pictures that the AI gets, and they make room before it clicks or types, so that
  // the AI can neither read them nor press Yes for the user.

  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr window);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out EDGES r);
  [StructLayout(LayoutKind.Sequential)] struct EDGES { public int Left; public int Top; public int Right; public int Bottom; }

  static readonly Color Choco = Color.FromArgb(42, 24, 16), Peach = Color.FromArgb(240, 138, 93), Cream = Color.FromArgb(248, 241, 237), Cocoa = Color.FromArgb(62, 38, 27);
  static Orb orb;
  static TalkBox talk;
  static volatile IntPtr talkWindow;

  // A game, a film or a talk in full screen: nothing of Karjak lies on top of that.
  static bool FillsTheScreen(IntPtr front) {
    string kind = ClassOf(front);
    if (front == IntPtr.Zero || front == talkWindow || kind == "Progman" || kind == "WorkerW") return false;
    int state;
    if (Games.IsMatch(FocusApp()) || (SHQueryUserNotificationState(out state) == 0 && state == 3)) return true;
    EDGES r;
    if (IsZoomed(front) || !GetWindowRect(front, out r)) return false;
    var all = Forms.Screen.PrimaryScreen.Bounds;
    return r.Left <= all.Left && r.Top <= all.Top && r.Right >= all.Right && r.Bottom >= all.Bottom;
  }

  class Orb : Layer {
    static RegistryKey Settings { get { return Registry.CurrentUser.CreateSubKey(@"Software\BolBhai"); } }
    readonly Forms.Timer turning = new Forms.Timer { Interval = 160 }, watch = new Forms.Timer { Interval = 1000 };
    readonly Forms.ContextMenuStrip menu;
    readonly float u;
    readonly int side;
    Point at, grabbed, from;
    bool held, moved;
    int angle;
    long asideUntil;
    public string State = "off"; // off (not connected yet, or not any more), "" (ready), work, ask, or new (an answer that waits)
    public bool Wanted = true;

    public Orb(Forms.ContextMenuStrip menu) {
      this.menu = menu;
      using (var g = Graphics.FromHwnd(IntPtr.Zero)) u = g.DpiX / 96f;
      side = (int)(64 * u);
      var room = Forms.Screen.PrimaryScreen.WorkingArea;
      at = new Point(room.Left + (room.Width - side) / 2, room.Top + (int)(8 * u));
      // Where the user has put it. A monitor that is gone since then must not hide it.
      var kept = Regex.Match(Settings.GetValue("RoundWindow") as string ?? "", @"^(-?\d{1,6}),(-?\d{1,6})$");
      if (kept.Success) {
        var there = new Point(int.Parse(kept.Groups[1].Value), int.Parse(kept.Groups[2].Value));
        if (Forms.Screen.AllScreens.Any(s => s.WorkingArea.Contains(new Rectangle(there, new Size(side, side))))) at = there;
      }
      Text = AccessibleName = "Karjak";
      Cursor = Forms.Cursors.Hand;
      turning.Tick += (s, e) => { angle = (angle + (State == "work" ? 12 : 4)) % 360; if (Visible) Draw(); };
      turning.Start();
      watch.Tick += (s, e) => Look();
      watch.Start();
    }
    // Unlike the layers that BolBhai draws in, this one takes clicks.
    protected override Forms.CreateParams CreateParams { get { var p = base.CreateParams; p.ExStyle &= ~0x20; return p; } }

    public Point Place { get { return at; } }
    public int Side { get { return side; } }

    public void Set(string state) {
      State = state;
      turning.Interval = state == "work" ? 60 : 160; // the water runs faster while Karjak works
      Draw();
    }

    public bool Free { get { return Wanted && DateTime.UtcNow.Ticks > asideUntil && !FillsTheScreen(GetForegroundWindow()); } }

    public void Look() {
      var front = GetForegroundWindow();
      if (front != IntPtr.Zero && front != talkWindow) talk.Before = front;
      bool shown = Free;
      if (shown && !Visible) Draw();
      else if (!shown && Visible) { Hide(); talk.Hide(); }
    }

    public void StepAside() {
      asideUntil = DateTime.UtcNow.AddSeconds(2).Ticks;
      Hide();
    }

    public void Draw() {
      if (!Free) return;
      using (var picture = Picture()) Put(picture, at.X, at.Y, int.MaxValue);
    }

    public Bitmap Picture() {
      var picture = new Bitmap(side, side, PixelFormat.Format32bppPArgb);
      using (var g = Graphics.FromImage(picture)) {
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAlias;
        bool off = State == "off";
        var disc = new RectangleF(4 * u, 3 * u, side - 8 * u, side - 8 * u);
        float mx = disc.X + disc.Width / 2, my = disc.Y + disc.Height / 2, flow = (float)(angle * Math.PI / 180);
        using (var b = new SolidBrush(Color.FromArgb(70, 0, 0, 0))) g.FillEllipse(b, 3 * u, 5 * u, side - 6 * u, side - 6 * u);
        using (var shape = new GraphicsPath()) {
          shape.AddEllipse(disc);
          g.SetClip(shape);
          using (var b = new LinearGradientBrush(disc, Color.FromArgb(150, 211, 235), Color.FromArgb(24, 92, 138), 75f)) g.FillRectangle(b, disc);
          // Currents of blue and grey water, with foam on their crests.
          var waters = new[] { Color.FromArgb(150, 139, 156, 168), Color.FromArgb(165, 52, 137, 186), Color.FromArgb(140, 190, 201, 208), Color.FromArgb(165, 88, 172, 212), Color.FromArgb(150, 112, 131, 145) };
          for (int i = 0; i < waters.Length; i++) {
            var wave = new PointF[9];
            for (int k = 0; k < wave.Length; k++)
              wave[k] = new PointF(disc.X + disc.Width * (k - 0.5f) / 7f, disc.Y + disc.Height * (0.1f + 0.2f * i) + (float)Math.Sin(k * 1.35 + i * 1.7 + flow) * 5 * u);
            using (var p = new Pen(waters[i], 7 * u)) g.DrawCurve(p, wave);
            using (var p = new Pen(Color.FromArgb(120, 255, 255, 255), 1.1f * u)) g.DrawCurve(p, wave.Select(w => new PointF(w.X, w.Y - 3.4f * u)).ToArray());
            for (int k = 1; k < 8; k++) {
              float size = (1.4f + (k * 7 + i * 3) % 4 * 0.7f) * u;
              using (var b = new SolidBrush(Color.FromArgb(215, 250, 253, 255))) g.FillEllipse(b, wave[k].X - size / 2, wave[k].Y - 4.2f * u - size / 2 + (k + i) % 3 * u, size, size);
            }
          }
          g.ResetClip();
        }
        using (var p = new Pen(Color.FromArgb(225, 240, 249, 253), 1.8f * u)) g.DrawEllipse(p, RectangleF.Inflate(disc, -1 * u, -1 * u));
        // The middle says whether Karjak can act: grass green, or tomato red without a connection.
        float core = disc.Width * 0.21f;
        using (var middle = new GraphicsPath()) {
          middle.AddEllipse(mx - core, my - core, 2 * core, 2 * core);
          using (var b = new PathGradientBrush(middle) { CenterPoint = new PointF(mx - core * 0.25f, my - core * 0.3f), CenterColor = off ? Color.FromArgb(255, 143, 118) : Color.FromArgb(139, 212, 70), SurroundColors = new[] { off ? Color.FromArgb(205, 52, 28) : Color.FromArgb(38, 120, 28) } }) g.FillPath(b, middle);
          using (var p = new Pen(Color.FromArgb(190, 245, 252, 255), 1.4f * u)) g.DrawPath(p, middle);
        }
        if (State == "work") using (var p = new Pen(Color.White, 3 * u) { StartCap = LineCap.Round, EndCap = LineCap.Round }) g.DrawArc(p, mx - core - 3 * u, my - core - 3 * u, 2 * core + 6 * u, 2 * core + 6 * u, angle * 3, 90);
        var centred = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };
        using (var font = new Font("Georgia", 16 * u, FontStyle.Bold | FontStyle.Italic, GraphicsUnit.Pixel)) {
          var box = new RectangleF(mx - 20 * u, my - 20 * u, 40 * u, 41 * u);
          using (var b = new SolidBrush(Color.FromArgb(150, 0, 0, 0))) g.DrawString("K", font, b, new RectangleF(box.X + u, box.Y + u, box.Width, box.Height), centred);
          using (var b = new SolidBrush(Color.FromArgb(255, 162, 0))) g.DrawString("K", font, b, box, centred); // deep yellow with orangish tone
        }
        if (State == "ask" || State == "new" || off) { // a sign too, for whoever does not see the difference between green and red
          var dot = new RectangleF(side - 25 * u, 1 * u, 22 * u, 22 * u);
          using (var b = new SolidBrush(State == "ask" ? Color.FromArgb(255, 199, 92) : Peach)) g.FillEllipse(b, dot);
          using (var font = new Font("Segoe UI", 14 * u, FontStyle.Bold, GraphicsUnit.Pixel))
          using (var b = new SolidBrush(Choco)) g.DrawString(State == "ask" ? "?" : off ? "!" : "1", font, b, dot, centred);
        }
      }
      return picture;
    }

    protected override void OnMouseDown(Forms.MouseEventArgs e) {
      if (e.Button != Forms.MouseButtons.Left) return;
      held = true;
      moved = false;
      grabbed = Forms.Control.MousePosition;
      from = at;
    }
    protected override void OnMouseMove(Forms.MouseEventArgs e) {
      if (!held) return;
      var now = Forms.Control.MousePosition;
      int dx = now.X - grabbed.X, dy = now.Y - grabbed.Y;
      if (!moved && Math.Abs(dx) + Math.Abs(dy) < 6 * u) return;
      moved = true;
      var room = Forms.SystemInformation.VirtualScreen;
      at = new Point(Math.Max(room.Left, Math.Min(room.Right - side, from.X + dx)), Math.Max(room.Top, Math.Min(room.Bottom - side, from.Y + dy)));
      Draw();
      if (talk.Visible) talk.Stand();
    }
    protected override void OnMouseUp(Forms.MouseEventArgs e) {
      if (e.Button == Forms.MouseButtons.Right) { menu.Show(Forms.Control.MousePosition); return; }
      if (held && moved) Settings.SetValue("RoundWindow", at.X + "," + at.Y);
      if (held && !moved) talk.Toggle();
      held = false;
    }
  }

  // The box beside the circle: the last answer, a line to write in, and Yes or No when a step needs that.
  class TalkBox : Forms.Form {
    readonly float u;
    readonly Forms.RichTextBox said = new Forms.RichTextBox();
    readonly Forms.TextBox line = new Forms.TextBox();
    readonly Forms.Button yes, no, stop, speak, open;
    readonly Forms.Timer hearing = new Forms.Timer { Interval = 40 };
    readonly Forms.Panel loud = new Forms.Panel { BackColor = Peach, Visible = false }; // how loud the microphone hears
    public IntPtr Before; // the window that the user was in
    string asked = "";
    Ear ear;
    bool quiet;
    public bool Recording { get { return ear != null; } }

    public TalkBox() {
      using (var g = Graphics.FromHwnd(IntPtr.Zero)) u = g.DpiX / 96f;
      AutoScaleMode = Forms.AutoScaleMode.None;
      FormBorderStyle = Forms.FormBorderStyle.None;
      StartPosition = Forms.FormStartPosition.Manual;
      ShowInTaskbar = false;
      KeyPreview = true;
      Text = "Karjak";
      BackColor = Choco;
      ForeColor = Cream;
      Font = new Font("Segoe UI", 15 * u, GraphicsUnit.Pixel);
      ClientSize = new Size(S(380), S(320));
      Region = new Region(Round(new RectangleF(0, 0, Width, Height), 18 * u));

      Controls.Add(new Forms.Label { Text = "Karjak", Font = new Font("Georgia", 21 * u, FontStyle.Bold | FontStyle.Italic, GraphicsUnit.Pixel), ForeColor = Peach, Bounds = Box(16, 12, 180, 30) });
      open = Press("Open BolBhai", 252, 12, 112, false, "OPEN");
      said.Bounds = Box(16, 52, 348, 168);
      said.ReadOnly = true;
      said.BorderStyle = Forms.BorderStyle.None;
      said.BackColor = Choco;
      said.ForeColor = Cream;
      said.AccessibleName = "Answer";
      said.Font = line.Font = new Font("Nirmala UI", 15 * u, GraphicsUnit.Pixel); // Segoe UI shows boxes for Bengali here
      said.DetectUrls = false; // they would be dark blue on brown
      said.MouseUp += (s, e) => {
        int place = said.GetCharIndexFromPosition(e.Location);
        foreach (Match link in Links.Matches(said.Text))
          if (said.SelectionLength == 0 && place >= link.Index && place < link.Index + link.Length) try { Process.Start(link.Value); } catch { }
      };
      Write("Write below what to find, open or do, then press Enter. I ask you before anything risky.");
      yes = Press("Yes", 16, 230, 150, true, "YES");
      no = Press("No", 176, 230, 90, false, "NO");
      stop = Press("Stop", 16, 230, 90, false, "STOP");
      line.Bounds = Box(16, 276, 264, 30);
      line.BackColor = Cocoa;
      line.ForeColor = Cream;
      line.BorderStyle = Forms.BorderStyle.FixedSingle;
      line.MaxLength = 4000;
      line.AccessibleName = "Your order for Karjak";
      speak = Press("Speak", 288, 274, 76, false, "");
      speak.AccessibleDescription = "Record your voice order with the microphone";
      speak.Click += (s, e) => ToggleMic();
      hearing.Tick += (s, e) => Listen();
      Controls.Add(loud);
      Controls.Add(said);
      Controls.Add(line);
      Buttons("");
      line.KeyDown += (s, e) => {
        if (e.KeyCode == Forms.Keys.Enter) {
          e.SuppressKeyPress = true;
          if (Recording) StopMic(true);
          else Send();
        }
      };
      KeyDown += (s, e) => {
        if (e.KeyCode == Forms.Keys.Escape && !Recording) GoAway();
      };
      FormClosing += (s, e) => { if (e.CloseReason == Forms.CloseReason.UserClosing) { e.Cancel = true; GoAway(); } };
      SetWindowDisplayAffinity(Handle, 0x11);
      talkWindow = Handle;
      IntPtr done;
      SendMessageTimeout(line.Handle, 0x1501, (IntPtr)1, "Write an order, then press Enter", 0, 250, out done);
    }

    static readonly Regex Links = new Regex(@"https?://[^\s()<>]+", RegexOptions.IgnoreCase);

    void Write(string text, bool links = true) {
      said.Text = text;
      if (links) {
        foreach (Match link in Links.Matches(said.Text)) {
          said.Select(link.Index, link.Length);
          said.SelectionColor = Peach;
          said.SelectionFont = new Font(said.Font, FontStyle.Underline);
        }
        said.Select(0, 0);
      } else {
        said.Select(said.TextLength, 0);
        said.ScrollToCaret();
      }
    }

    int S(float n) { return (int)(n * u); }
    Rectangle Box(float x, float y, float w, float h) { return new Rectangle(S(x), S(y), S(w), S(h)); }

    Forms.Button Press(string text, float x, float y, float w, bool main, string tells) {
      var b = new Forms.Button { Text = text, Bounds = Box(x, y, w, 32), FlatStyle = Forms.FlatStyle.Flat, BackColor = main ? Peach : Cocoa, ForeColor = main ? Choco : Cream, UseVisualStyleBackColor = false };
      b.FlatAppearance.BorderSize = 0;
      if (tells != "") b.Click += (s, e) => { Emit(tells); if (tells != "STOP") GoAway(); };
      Controls.Add(b);
      return b;
    }

    protected override bool ShowWithoutActivation { get { return quiet; } }
    protected override Forms.CreateParams CreateParams { get { var p = base.CreateParams; p.ExStyle |= 0x8 | 0x80; return p; } }

    void Buttons(string state) {
      yes.Visible = no.Visible = state == "ask";
      stop.Visible = state == "work";
    }

    protected override bool ProcessCmdKey(ref Forms.Message msg, Forms.Keys keyData) {
      if (Recording && keyData == Forms.Keys.Enter) { StopMic(true); return true; }
      if (Recording && keyData == Forms.Keys.Escape) { StopMic(false); return true; }
      return base.ProcessCmdKey(ref msg, keyData);
    }

    void ToggleMic() {
      if (Recording) StopMic(true);
      else StartMic();
    }

    void SpeakButton(string text, bool on, bool busy) {
      speak.Text = text;
      speak.Enabled = !busy;
      speak.BackColor = on ? Peach : Cocoa;
      speak.ForeColor = on ? Choco : Cream;
      loud.Visible = on;
      hearing.Enabled = on;
    }

    void StartMic() {
      ear = new Ear();
      if (!ear.Open()) {
        ear = null;
        Write("Windows does not let me use the microphone. Is one connected, and is it allowed in the Settings under Privacy and security, Microphone? You can also write your order below.");
        return;
      }
      loud.Bounds = Box(16, 236, 4, 5);
      SpeakButton("Done", true, false);
      Write("I am listening. Just speak: I notice when you have finished.");
    }

    void Listen() {
      if (ear == null) return;
      ear.Listen();
      loud.Width = S(4 + (float)Math.Min(344, 344 * Math.Sqrt(ear.Sound.Level / 2500)));
      if (ear.Sound.Finished || ear.Sound.Pieces > 600) StopMic(true); // half a minute at most
      else if (!ear.Sound.Spoke && ear.Sound.Pieces > 200) {
        if (ear.Sound.Loudest > 300) { StopMic(true); return; } // perhaps a voice in a loud room
        StopMic(false);
        Write("I heard nobody speak for 10 seconds. Is the right microphone switched on in Windows, and not muted? Press Speak to try again, or write your order below.");
      }
    }

    public void StopMic(bool send) {
      if (ear == null) return;
      ear.Listen();
      ear.Close();
      var sound = ear.Sound;
      ear = null;
      if (!send || sound.Pieces < 6) {
        SpeakButton("Speak", false, false);
        Write("I have stopped listening. Press Speak to try again, or write your order below.");
        return;
      }
      SpeakButton("Speak", false, true);
      Write("One moment, I am writing down what you said…");
      Emit("VOICE " + Convert.ToBase64String(sound.Wav()));
    }

    // A click on the circle. After somebody has spoken it means "go on", not "forget it".
    public void Toggle() {
      if (Recording && ear.Sound.Spoke) StopMic(true);
      else if (Visible) GoAway();
      else OpenUp();
    }

    // The order is given: keyboard focus returns to the previous window while TalkBox stays visible to show progress & answer.
    void Given(string order) {
      asked = order;
      Buttons("work");
      Write("“" + order + "”\n\nI am on it…");
      if (GetForegroundWindow() == Handle && Before != IntPtr.Zero) SetForegroundWindow(Before);
    }

    void ShowQuietly() {
      if (Visible || !orb.Free) return;
      quiet = true; // the user may be writing somewhere else
      Stand();
      Show();
    }

    void Send() {
      string order = line.Text.Trim();
      if (order == "") return;
      line.Clear();
      Given(order);
      Emit("ASK " + Convert.ToBase64String(Encoding.UTF8.GetBytes(order)));
    }

    // Hidden, for example by a game, it never goes on listening.
    protected override void OnVisibleChanged(EventArgs e) {
      base.OnVisibleChanged(e);
      if (!Visible && Recording) StopMic(false);
    }

    public void Stand() {
      var room = Forms.Screen.FromPoint(orb.Place).WorkingArea;
      bool below = orb.Place.Y + orb.Side + S(8) + Height <= room.Bottom;
      int x = orb.Place.X + (orb.Side - Width) / 2;
      Location = new Point(Math.Max(room.Left + S(8), Math.Min(room.Right - Width - S(8), x)), below ? orb.Place.Y + orb.Side + S(8) : Math.Max(room.Top, orb.Place.Y - Height - S(8)));
    }

    public void OpenUp() {
      Before = GetForegroundWindow();
      quiet = false;
      Stand();
      Show();
      Activate();
      SetForegroundWindow(Handle);
      line.Focus();
      if (orb.State == "new") orb.Set("");
    }

    // Goes, and gives the keyboard back to the window that the user was in, because Karjak may type there next.
    public void GoAway() {
      bool mine = GetForegroundWindow() == Handle;
      Hide();
      if (mine && Before != IntPtr.Zero) SetForegroundWindow(Before);
    }

    public void Tell(string what, string text, string word) {
      if (what == "voice_ready") { SpeakButton("Speak", false, false); Write(text); return; }
      if (what == "voice_heard") { SpeakButton("Speak", false, false); Given(text); return; }
      if (what == "off" || what == "on") { if (orb.State == "" || orb.State == "off") orb.Set(what == "off" ? "off" : ""); return; }
      if (what == "stream") {
        Buttons("work");
        if (text != "") Write(asked != "" ? "“" + asked + "”\n\n" + text : text, false);
        orb.Set("work");
        return;
      }
      Buttons(what);
      if (what == "ask") yes.Text = word;
      if (text != "") Write(what == "work" && asked != "" ? "“" + asked + "”\n\n" + text : text);
      if (what == "work") { orb.Set("work"); return; }
      asked = "";
      bool shown = orb.Free;
      orb.Set(what == "ask" ? "ask" : shown ? "" : "new");
      ShowQuietly();
    }
  }

  // Before the AI's pointer goes to a place: the round window and its box leave it.
  static void MakeRoom(int x, int y) {
    if (orb == null || !orb.IsHandleCreated) return;
    orb.Invoke((Action)(() => {
      var p = new Point(A.X + x, A.Y + y);
      if (talk.Visible && talk.Bounds.Contains(p)) talk.Hide();
      if (orb.Visible && new Rectangle(orb.Place, new Size(orb.Side, orb.Side)).Contains(p)) orb.StepAside();
    }));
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
    var circle = new Forms.ToolStripMenuItem("Show the round window") { CheckOnClick = true, Checked = true };
    circle.Click += (s, e) => { orb.Wanted = circle.Checked; orb.Look(); };
    menu.Items.Add("Open BolBhai", null, (s, e) => Emit("OPEN"));
    menu.Items.Add(circle);
    menu.Items.Add(auto);
    menu.Items.Add("Close Karjak (disconnect this PC)", null, (s, e) => { icon.Visible = false; Emit("QUIT"); });
    icon.ContextMenuStrip = menu;
    icon.Visible = true;
    Forms.Application.EnableVisualStyles(); // the hint in the empty line needs them
    orb = new Orb(menu);
    talk = new TalkBox();
    orb.Look();
    icon.ShowBalloonTip(8000, "Karjak is on this PC", "Click the round K to give it an order. Right-click it to hide or close it.", Forms.ToolTipIcon.None);
    Forms.Application.Run();
  }

  static void ClearMarks() {
    if (marks != null) {
      try { marks.BeginInvoke((Action)(() => marks.Hide())); } catch { }
    }
  }

  static void WatchEsc() {
    bool wasDown = false;
    while (true) {
      bool down = (GetAsyncKeyState(0x1B) & 0x8000) != 0;
      if (down && !wasDown && DateTime.UtcNow.Ticks > Interlocked.Read(ref suppressEscUntil)) {
        ClearMarks();
        Emit("ESC");
      }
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
    string size = Area(0);
    new Thread(WatchEsc) { IsBackground = true }.Start();
    Emit("READY " + size);
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      string[] p = line.Split(' ');
      Interlocked.Exchange(ref lastStep, DateTime.UtcNow.Ticks);
      try {
        string res = "";
        if ("move click drag scroll type keys draw say".Split(' ').Contains(p[0])) NotInGame();
        if ("click drag scroll type keys".Split(' ').Contains(p[0]) && talkWindow != IntPtr.Zero && GetForegroundWindow() == talkWindow)
          throw new Exception("The user is writing in Karjak's own window right now. Nothing was done. Wait a moment, then try again.");
        // Before the mouse moves: a step that fails halfway would look as if the user had taken the mouse.
        if (p[0] == "type" || p[0] == "keys") NotForAdmin(GetForegroundWindow());
        else if (p[0] == "click" || p[0] == "drag" || p[0] == "scroll") {
          int x = int.Parse(p[1]), y = int.Parse(p[2]);
          MakeRoom(x, y);
          NotForAdmin(TopAt(x, y));
        }
        switch (p[0]) {
          case "pos": res = Pos(); break;
          case "idle": res = Idle(); break;
          case "shot": res = Shot(int.Parse(p[1])); break;
          case "view": res = View(int.Parse(p[1]), p[2] == "1"); break;
          case "area": res = Area(int.Parse(p[1])); break;
          case "zoom": res = Zoom(int.Parse(p[1]), int.Parse(p[2]), int.Parse(p[3]), int.Parse(p[4]), int.Parse(p[5])); break;
          case "still": res = Still(int.Parse(p[1]), int.Parse(p[2])); break;
          case "mark": before = Tiny(); break;
          case "quiet": Quiet(int.Parse(p[1])); break;
          case "draw": Draw(B64(p[1]), int.Parse(p[2])); break;
          case "clear": ClearMarks(); break;
          case "focus": res = FocusInfo(); break;
          case "geo": res = Geo(); break;
          case "taskbar": res = Taskbar(); break;
          case "icons": res = IconsAt(int.Parse(p[1]), int.Parse(p[2])); break;
          case "controls": res = Controls(); break;
          case "findui": res = FindUi(p.Length > 1 ? B64(p[1]) : ""); break;
          case "installed_apps": res = InstalledApps(p.Length > 1 ? B64(p[1]) : ""); break;
          case "hit": res = Hit(); break;
          case "setting": res = Setting(p[1], p.Length > 2 ? p[2] : ""); break;
          case "say": Say(B64(p[1])); break;
          case "orb": if (orb != null) { string word = p.Length > 3 ? B64(p[3]) : "", text = p.Length > 2 ? B64(p[2]) : ""; orb.BeginInvoke((Action)(() => talk.Tell(p[1], text, word))); } break;
          case "move": Glide(int.Parse(p[1]), int.Parse(p[2]), int.Parse(p[3])); res = Pos(); break;
          case "click": Click(int.Parse(p[1]), int.Parse(p[2]), p[3], int.Parse(p[4]), int.Parse(p[5])); res = Pos(); break;
          case "drag": Drag(int.Parse(p[1]), int.Parse(p[2]), int.Parse(p[3]), int.Parse(p[4]), int.Parse(p[5])); res = Pos(); break;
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

// The program comes as the first line of the input, because it is too long for a Windows command line.
const PS_SCRIPT = `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$program = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadLine()))
Add-Type -TypeDefinition $program -ReferencedAssemblies System.Drawing, System.Windows.Forms, System.Linq, System.Core, Microsoft.CSharp, WindowsBase, UIAutomationClient, UIAutomationTypes, System.Device, System.Management
[BB]::Run($env:BOLBHAI_TRAY)`;

/** With `startCommand` (what starts this bridge at sign-in, if you choose that) there is an icon next to the clock. */
export function startNative(onEsc, onExit = () => {}, { startCommand = '', onQuit = () => {}, onTalk = () => {} } = {}) {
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
  let started = false;
  let stderr = '';
  ps.stderr.on('data', (d) => {
    stderr = (stderr + d).slice(-4000);
  });
  ps.on('exit', (code) => {
    readyReject(new Error(`Native helper exited (${code}). ${stderr.trim().slice(0, 800)}`));
    while (waiting.length) waiting.shift().reject(new Error('Native helper stopped.'));
    onExit(code);
    // Ended in the Task Manager: the user wants it gone, so it is not started again. After a fault there is an error text.
    if (started && startCommand && code === 1 && !/Exception|S="Error"/.test(stderr)) onQuit();
  });
  ps.stdin.on('error', () => {}); // a write after the helper died is reported through 'exit' above
  ps.stdin.write(`${Buffer.from(CSHARP, 'utf8').toString('base64')}\n`);
  readline.createInterface({ input: ps.stdout }).on('line', (line) => {
    if (line === 'ESC') return onEsc();
    if (line === 'QUIT') return onQuit();
    const said = /^(ASK|YES|NO|STOP|OPEN|VOICE)(?: (.+))?$/.exec(line);
    if (said) return onTalk(said[1], said[1] === 'VOICE' ? (said[2] || '') : Buffer.from(said[2] || '', 'base64').toString('utf8'));
    if (line.startsWith('READY ')) {
      const [, w, h, monitors] = line.split(' ');
      started = true;
      return readyResolve({ width: Number(w), height: Number(h), monitors: Number(monitors) });
    }
    if (!line.startsWith('OK') && !line.startsWith('ERR')) return;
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
      let timer;
      const late = new Promise((_, reject) => {
        timer = setTimeout(() => {
          if (helper === mine) helper = null;
          mine.kill();
          reject(new Error('This computer did not react in time. Take a new screenshot and try again.'));
        }, limitMs);
      });
      return Promise.race([mine.ready.then(() => mine.call(cmd)), late]).finally(() => clearTimeout(timer));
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
  return /^https?:\/\/[^\s"]+$/i.test(target) || /^[\p{L}\p{M}\p{N}_ .,+'’()!-]{1,80}$/u.test(target);
}

const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// How long a step's effect may take to show, in ms. Where the backend sees the screen settle, it is the longest wait.
const SETTLE_MS = { move: 450, scroll: 450, type: 450, monitor: 0, key: 600, click: 700, double_click: 700, right_click: 700, drag: 700, open: 1800 };
const LONGEST_SETTLE_MS = { move: 300, scroll: 700, type: 600, monitor: 0, key: 1300, click: 1300, double_click: 2000, right_click: 900, drag: 900, open: 3500 };
// The speed the user chose for the live talk: how long to wait, how long the mouse is on its way, and the pause between two steps.
const PACE = { careful: { wait: 1.5, glide: 450, gap: 400 }, balanced: { wait: 1, glide: 150, gap: 150 }, fast: { wait: 0.6, glide: 0, gap: 90 } };

/**
 * Carries out BolBhai's actions on one device. A backend has screen {width, height}, screenshot(), cursor() (null
 * without a mouse pointer), move, click, drag, scroll, type, key, open, openPath and stop. A phone has watch() and
 * touched() instead of a pointer to notice that its user took over. view(have) is a picture with only what changed since
 * the one called `have`. Without it they get whole screenshots. mark() and quiet(ms) wait for the screen to settle,
 * still(x, y) says whether a place looks as in the last view, and say(text) shows what BolBhai does. idle() says for how
 * many ms the user has touched nothing; only a backend with another way to stop, such as Esc twice, may have it, because
 * with it a moved mouse is a pause and not a stop. `settings` holds what the device itself lets be read (get) or changed
 * (set), by name: 0-100 for volume and brightness, 'on' or 'off' for a switch; `near` is how far a step of the device may miss. hit() says what the last click, drag or
 * text really landed on: { role, name, before, now }, with how it stood before and stands now, or null. aim(x, y, label)
 * gives the place of the icon that the label names, where icons are known by name. open(target) returns { openedApp, openedInFront }
 * where it can see that: the real name of the app, and whether its window is the one in front now.
 * `steps` is a command with several steps, from the live talk: it ends with one picture, also when a step did not work.
 */
export function createRunner(backend, onTakeover, patienceMs = 15_000) { // BolBhai's server gives a step 45 s
  // Where the agent last left (or first saw) the cursor in the current run. Any move away from it
  // before the agent's next input means the user took over. A new run, or a step the user just
  // approved in the browser (cmd.fresh), starts a new baseline, because the user moved the mouse on purpose.
  let runId = null;
  let baseline = null;
  let stoppedRun = null;
  let heldAt = -USER_HOLD_MS; // when the user last acted on this device from BolBhai
  let doubted = ''; // the place of a click that was held back because the screen had changed there
  const takenBack = new Set(); // ids of commands that BolBhai does not want any more
  const TAKEN_OVER = 'The user took over this run. Stop and ask how to continue.';
  const px = (n, size) => Math.max(0, Math.min(size - 1, Math.round((Number(n) / 1000) * size)));
  const NO_PICTURE = ['controls', 'find_ui', 'installed_apps', 'taskbar', 'clear_marks', 'setting']; // on their own they need none afterwards
  const isActing = ({ action }) => action !== 'screenshot' && action !== 'wait' && !NO_PICTURE.includes(action);

  async function readFocus() {
    if (backend.focusInfo) return backend.focusInfo().catch(() => ({ app: '', title: '' }));
    const app = backend.focusApp ? await backend.focusApp().catch(() => '') : '';
    return { app, title: '' };
  }

  async function screenshot(cmd) {
    const shot = (cmd.remote || cmd.steps) && backend.view ? await backend.view(cmd.have) : await backend.screenshot();
    const at = await backend.cursor();
    if (at && !baseline) baseline = at;
    const { width, height } = backend.screen;
    const { app: frontmostApp, title: frontmostTitle } = await readFocus();
    return {
      ...shot,
      cursor: at ? { x: Math.round((at[0] / width) * 1000), y: Math.round((at[1] / height) * 1000) } : null,
      ...(frontmostApp ? { frontmostApp } : {}),
      ...(frontmostTitle ? { frontmostTitle } : {}),
    };
  }

  /** Waits while the user uses the mouse and keyboard. False when they go on for long, or want no more of this. */
  async function userIsDone(id) {
    await backend.say?.('waiting for you. Esc twice stops.');
    for (const until = performance.now() + patienceMs; performance.now() < until; await sleep(250)) {
      if (takenBack.has(id) || stoppedRun === runId) return false;
      if ((await backend.idle()) >= HANDS_OFF_MS) return true;
    }
    return false;
  }

  async function checkUser(id) {
    if (performance.now() - heldAt < USER_HOLD_MS) throw new Error('The user is controlling this device themselves right now. Stop and ask how to continue.');
    if (stoppedRun === runId) throw new Error(TAKEN_OVER);
    const at = await backend.cursor();
    const moved = at && baseline && Math.hypot(at[0] - baseline[0], at[1] - baseline[1]) > TAKEOVER_PX;
    if (moved || backend.touched?.()) {
      if (backend.idle && (await userIsDone(id))) {
        baseline = await backend.cursor();
        throw new Error('The user used the mouse themselves and is done now, so this step was left out or not finished. Look at the screen again and go on with the task.');
      }
      if (takenBack.has(id)) throw new Error('Stopped.');
      if (stoppedRun !== runId) onTakeover();
      stoppedRun = runId;
      throw new Error(`The user ${moved ? 'moved the mouse' : 'touched the screen'} and took over. Stop and ask how to continue.`);
    }
    baseline ||= at;
  }

  /** The first click of a talk's steps goes by a picture that may be old by now. The same click again is meant. */
  async function checkPlace(x, y) {
    const place = `${x},${y}`;
    if (doubted === place || !backend.still || (await backend.still(x, y))) {
      doubted = '';
      return;
    }
    doubted = place;
    throw new Error('The screen has changed at that place since your last picture, so nothing was clicked. Look at the new picture and decide again.');
  }

  /**
   * Reads a setting of the device itself, or changes it and reads it again: `now` is what the device has, whatever was
   * asked for. It needs no mouse and no screen, so there is nothing to miss.
   */
  async function setting({ setting: name, value, change }) {
    const one = Object.hasOwn(backend.settings || {}, name) ? backend.settings[name] : null;
    if (!one) throw new Error(`BolBhai cannot read or change "${name || 'that'}" on this device directly. Use the screen for it, or tell the user.`);
    const before = await one.get?.();
    if (value == null && !change) {
      if (!one.get) throw new Error(`Say what to do with "${name}".`);
      return { setting: name, now: before };
    }
    if (!one.set) throw new Error(`"${name}" can only be read.`);
    let wanted = value;
    if (change) wanted = Math.max(0, Math.min(100, before + change));
    else if (value === 'toggle') wanted = before === 'on' ? 'off' : 'on';
    await one.set(wanted);
    if (!one.get) return { setting: name, wanted };
    let note;
    const { mute } = backend.settings;
    if (name === 'volume' && wanted > 0 && !(change < 0) && mute && (await mute.get()) === 'on') {
      await mute.set('off'); // or it would not be heard
      note = 'The sound was muted. That is off now.';
    }
    let now = await one.get();
    const reached = () => now === wanted || (one.near >= Math.abs(now - wanted) && now !== before); // `near`: it moves in steps
    for (let i = 0; i < 10 && !reached(); i += 1) { // Windows switches Bluetooth a moment after it has agreed to
      await sleep(100);
      now = await one.get();
    }
    return { setting: name, before, now, wanted, reached: reached(), ...(note ? { note } : {}) };
  }

  /** What the device itself lists: the controls in front, taskbar icons, those with a name, or the installed programs. */
  async function lookUp(step) {
    const [list, as] = { controls: [backend.controls, 'controls'], taskbar: [backend.taskbar, 'taskbar'], find_ui: [backend.findUi, 'matches'], installed_apps: [backend.installedApps, 'apps'] }[step.action];
    if (!list) throw new Error('This device cannot list its controls, taskbar icons or programs. Look at the picture instead.');
    if (as === 'controls' || as === 'taskbar') return { [as]: await list() };
    const query = String(step.query || step.text || step.label || '').trim();
    return { query, [as]: await list(query) };
  }

  /** Carries out one step, and returns what it found or measured. */
  async function act(step, glide, go) {
    const a = step.action;
    const { width, height } = backend.screen;
    const x = px(step.x, width);
    const y = px(step.y, height);
    switch (a) {
      case 'screenshot':
      case 'wait':
        break;
      case 'controls':
      case 'taskbar':
      case 'find_ui':
      case 'installed_apps':
        return lookUp(step);
      case 'clear_marks':
        await backend.clearMarks?.();
        break;
      case 'move':
        await backend.move(x, y, glide);
        break;
      case 'click':
      case 'double_click':
      case 'right_click': {
        const place = (step.label && (await backend.aim?.(x, y, step.label))) || [x, y];
        await backend.click(...place, a === 'right_click' ? 'right' : 'left', a === 'double_click' ? 2 : 1, glide);
        break;
      }
      case 'drag':
        await backend.drag(x, y, px(step.toX, width), px(step.toY, height), glide);
        break;
      case 'scroll': {
        const n = Math.max(1, Math.min(20, Number(step.amount) || 5));
        await backend.scroll(x, y, step.direction === 'up' ? n : -n);
        break;
      }
      case 'type':
        if (!step.text) throw new Error('Nothing to type.');
        for (const part of String(step.text).slice(0, 2000).match(/[^]{1,120}/gu)) { // in parts, so that it can be stopped
          await go();
          await backend.type(part);
        }
        break;
      case 'key':
        await backend.key(step.keys);
        break;
      case 'open': {
        if (!isSafeOpenTarget(String(step.target || ''))) throw new Error('Open only accepts an http(s) URL or a plain app name.');
        const opened = await backend.open(String(step.target));
        return opened?.openedApp ? opened : {};
      }
      case 'monitor':
        if (!backend.monitor) throw new Error('BolBhai sees only one monitor of this device.');
        await backend.monitor(Number(step.monitor) || 1);
        baseline = null;
        break;
      case 'setting':
        return { settings: [await setting(step)] };
      default:
        throw new Error(`Unsupported action "${a}".`);
    }
    return {};
  }

  async function run(cmd) {
    const steps = cmd.steps || [cmd];
    const pace = PACE[cmd.pace] || PACE.balanced;
    // cmd.remote is the user themselves, from another of their devices: the takeover rules are not for them.
    if (cmd.remote) {
      if (steps.some(isActing)) heldAt = performance.now();
    } else if (cmd.fresh) {
      if (steps.some((step) => step.action !== 'setting')) {
        runId = cmd.runId;
        baseline = null;
        await backend.watch?.();
      }
      stoppedRun = null;
    } else if (cmd.runId !== runId && steps.some((step) => step.action !== 'setting')) { // "louder" leaves a running task alone
      runId = cmd.runId;
      baseline = null;
      stoppedRun = null;
      await backend.watch?.();
    }
    /** Before each step, and before each part of a long text: is this still wanted? */
    const go = async (acting = true) => {
      if (takenBack.has(cmd.id)) throw new Error('Stopped.');
      if (acting && !cmd.remote) await checkUser(cmd.id);
    };
    let done = 0;
    let error = '';
    const found = {};
    const gather = (more) => {
      for (const [key, value] of Object.entries(more)) found[key] = Array.isArray(value) ? [...(found[key] || []), ...value] : value;
    };
    try {
      for (const step of steps) {
        const acting = isActing(step);
        await go(acting);
        if (step.action === 'setting' && stoppedRun && stoppedRun === cmd.runId) throw new Error(TAKEN_OVER);
        const last = step === steps.at(-1);
        if (acting && !cmd.remote) {
          if (cmd.steps && !done && Number.isFinite(step.x)) await checkPlace(px(step.x, backend.screen.width), px(step.y, backend.screen.height));
          if (step.label) await backend.say?.(step.label);
        }
        if (last && acting) await backend.mark?.();
        gather(await act(step, cmd.remote ? 0 : pace.glide, go));
        // Typing does not move the mouse, so a move meanwhile was the user's.
        if (acting && !cmd.remote && step.action !== 'type') baseline = (await backend.cursor()) || baseline;
        done += 1;
        if (step.action === 'wait') await sleep(Math.max(200, Math.min(10000, Number(step.ms) || 1000)));
        else if (!last) await sleep(step.action === 'open' ? 1200 : pace.gap);
        else if (acting && backend.quiet) await backend.quiet(Math.round(LONGEST_SETTLE_MS[step.action] * pace.wait));
        else if (acting) await sleep(SETTLE_MS[step.action] * pace.wait);
        if (backend.hit && !cmd.remote && ['click', 'double_click', 'right_click', 'drag', 'type'].includes(step.action)) {
          const hit = await backend.hit().catch(() => null); // only a note: the step itself has worked
          if (hit) gather({ hits: [{ step: done, ...(step.label ? { wanted: step.label } : {}), ...hit }] });
        }
      }
    } catch (err) {
      if (!cmd.steps) throw err;
      error = err.message;
    } finally {
      takenBack.delete(cmd.id);
    }
    if (cmd.steps) return { ok: true, done, error, ...found, ...(await screenshot(cmd).catch((err) => ({ error: error || err.message }))) };
    if (!NO_PICTURE.includes(cmd.action)) return { ok: true, ...found, ...(await screenshot(cmd)) };
    const wantsFocus = found.controls || found.matches || found.taskbar;
    const { app: frontmostApp, title: frontmostTitle } = wantsFocus ? await readFocus() : { app: '', title: '' };
    return { ok: true, ...found, ...(frontmostApp ? { frontmostApp } : {}), ...(frontmostTitle ? { frontmostTitle } : {}) };
  }
  /** Ends the command with this id before its next step. */
  run.takeBack = (id) => {
    if (takenBack.size > 500) takenBack.clear();
    takenBack.add(id);
  };
  /** The user wants the AI to stop: nothing more of this run happens, also when BolBhai cannot be reached now. */
  run.stop = () => {
    stoppedRun = runId;
  };
  return run;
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

/**
 * Whether the patch around (cx, cy) in an RGB picture has mostly changed since `before` — the same test the
 * Windows helper makes in Still(): a pixel counts when its channels together moved by more than 90, and the
 * place has changed when more than half of the patch has. cx/cy are in the picture's own pixels.
 */
export function patchChanged(before, now, width, height, cx, cy) {
  if (!before || !now || before.length !== now.length || !width || !height) return true;
  const x0 = Math.max(0, Math.round(cx) - 24), x1 = Math.min(width, Math.round(cx) + 25);
  const y0 = Math.max(0, Math.round(cy) - 12), y1 = Math.min(height, Math.round(cy) + 13);
  let all = 0;
  let other = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const at = (y * width + x) * 3;
      all += 1;
      if (Math.abs(now[at] - before[at]) + Math.abs(now[at + 1] - before[at + 1]) + Math.abs(now[at + 2] - before[at + 2]) > 90) other += 1;
    }
  }
  return all > 0 && other * 2 > all;
}

/** The changed parts of a picture as PNGs. Null when there is no picture of the same size to compare with. */
function pngParts(before, { rgb, width, height }) {
  if (before?.width !== width || before.height !== height) return null;
  return changedBoxes(before.rgb, rgb, width).map((box) => ({ image: dataUrl('png', png(rgb, width, box)), x: box.left, y: box.top }));
}

/* What people say around the name of an app or an icon: "the red YouTube app icon on the taskbar". */
const APP_NOISE = new Set(
  `app apps application program software windows window desktop icon icons button logo symbol shortcut browser from on in at of to the a an my this that
  taskbar start menu bar pinned open opened launch click tap press pc computer laptop please running active red green blue yellow orange purple pink
  black white grey gray colorful colourful small big round square left right top bottom middle center first second third fourth fifth last next`.split(/\s+/),
);
const MAKERS = new Set(['microsoft', 'ms', 'google', 'adobe']); // "Microsoft Word" is only called "Word" in the Start menu
// What a name may have more than people say, and still be that app: "OBS Studio", "VLC media player", "Python 3.12 (64-bit)".
const KINDS_OF_APP = new Set(['studio', 'visual', 'media', 'player', 'client', 'launcher', 'games', 'suite', 'edition', 'bit', 'beta', 'for']);
const words = (text) => String(text || '').toLowerCase().match(/[\p{L}\p{M}\p{N}+#]+/gu) || [];
const isNoise = (w) => APP_NOISE.has(w);
const joined = (thing) => words(thing.name).join('');
const withoutMaker = (thing) => words(thing.name).filter((w) => !MAKERS.has(w)).join('');
const cleanTaskbarTitle = (name) =>
  String(name || '')
    .replace(/\s*-\s*\d+\s+running\s+windows?\b/i, '')
    .replace(/\s+\bpinned\b$/i, '')
    .trim();

/** The things that have exactly this name, also when it is said with more words around it or without its maker. */
function calledExactly(name, things, around = isNoise) {
  const said = words(name);
  const parts = said
    .flatMap((_, i) => said.slice(i).map((__, n) => [i, i + n + 1]))
    .filter(([from, to]) => [...said.slice(0, from), ...said.slice(to)].every(around))
    .sort((a, b) => b[1] - b[0] - (a[1] - a[0]));
  for (const [from, to] of parts) {
    for (const own of [joined, withoutMaker]) {
      const found = things.filter((t) => own(t) === said.slice(from, to).join(''));
      if (found.length) return found;
    }
  }
  return [];
}

/** The things that a name may mean, such as "chrome" for Google Chrome and "vs code" for Visual Studio Code. */
function called(name, things) {
  const rest = words(name).filter((w) => !isNoise(w));
  for (const want of [rest, rest.filter((w) => !MAKERS.has(w))]) {
    if (!want.length) continue;
    const exact = calledExactly(want === rest ? name : want.join(' '), things);
    if (exact.length) return exact;
    const starts = things.filter((t) => want.every((w) => words(t.name).some((x) => x.startsWith(w))));
    if (starts.length) return starts;
    const short = things.filter((t) => {
      const own = words(t.name);
      const initials = own.map((w) => w[0]).join('');
      return want.every((w) => own.some((x) => x.startsWith(w)) || (w.length > 1 && initials.includes(w)));
    });
    if (short.length) return short;
  }
  return [];
}

/* What people say around the name of a row in a list as well: "the Temp folder in File Explorer". */
const ROW_NOISE = new Set(['folder', 'folders', 'directory', 'file', 'files', 'explorer', 'drive', 'item', 'row', 'entry', 'list', 'named', 'called', 'select', 'double']);
const isRowNoise = (w) => isNoise(w) || ROW_NOISE.has(w);

/** The rows of a list that a label may mean: by the whole name, else by its words, else by how those begin. */
function rowsCalled(label, rows) {
  const exact = calledExactly(label, rows, isRowNoise);
  const want = words(label).filter((w) => !isRowNoise(w));
  if (exact.length || !want.length) return exact;
  const having = (fits) => rows.filter((r) => want.every((w) => words(r.name).some((x) => fits(x, w))));
  const whole = having((x, w) => x === w);
  return whole.length ? whole : having((x, w) => x.startsWith(w));
}

/** Whether this is the app itself and not a relative of it: "YouTube Music" is not what "YouTube" means. */
function isTheOne(app, name) {
  const said = words(name);
  const own = words(app.name);
  const extra = own.filter((w) => !said.some((s) => w.startsWith(s) || s.includes(w)) && !isNoise(w) && !MAKERS.has(w) && !KINDS_OF_APP.has(w) && !/^\d+$/.test(w));
  return !extra.length || said.some((s) => s.length > 1 && own.map((w) => w[0]).join('').includes(s)); // "vs" stands for Visual Studio
}

/** The installed app that a name means, or undefined. With `whole` it must be the app's whole name. Throws when it could be several. */
export function matchApp(name, apps, whole = false) {
  const real = apps.filter((app) => !/uninstall/i.test(app.name));
  const rank = ({ id }) => (/\.url$/i.test(id) ? 2 : /^shell:/i.test(id) ? 0 : 1); // Windows' own list has the ids of the apps, a .url is only a link
  const found = (whole ? calledExactly(name, real) : called(name, real)).sort((a, b) => a.name.length - b.name.length || rank(a) - rank(b));
  if (!found.length || found.every((app) => joined(app).startsWith(joined(found[0])))) return found.find((app) => isTheOne(app, name));
  throw new Error(`"${name}" could be one of these: ${[...new Set(found.map((app) => app.name))].slice(0, 12).join(', ')}. Say the whole name of the one you mean.`);
}

const BROWSERS = /^(chrome|msedge|brave|firefox|opera|vivaldi|arc|chromium|zen)$/i;

/** Whether the window in front is that of this app: by the id that Windows gives both, else by the program and the title. */
export function isInFront({ name, appId = '' }, front) {
  const [want, have, program] = [appId, front.appId, front.app].map((text) => String(text || '').toLowerCase());
  if (want && have) {
    // "Chrome.UserData.Profile 1" is Chrome too, but "Chrome._crx_..." is a web app of its own.
    if (have === want || (have.startsWith(`${want}.`) && !have.slice(want.length).includes('_crx_'))) return true;
    if (BROWSERS.test(program)) return false;
  }
  if (want.includes('_crx_')) return false;
  if (program && want.endsWith(`\\${program}.exe`)) return true;
  // "YouTube ideas - Word" is Word: before the last dash stands what is open in it. Neither "(64-bit)" nor "3.9.1" is a name.
  const plain = (text) => words(text.replace(/[([].*$/, '')).join(' ').replace(/( \d+)+$/, '');
  const mine = plain(name);
  const seen = [String(front.title || '').split(/\s[-–—|]\s/).at(-1), program].map(plain);
  return mine !== '' && seen.some((one) => one === mine || (!want && one.startsWith(mine))); // without an id it may be short, such as "calc"
}

const MARK_COLORS = { amber: '#e0a070', cyan: '#5fd3dc', mint: '#6fdc98', violet: '#c49bf0', rose: '#ff86ad' };

/** BolBhai's marks (0-1000, as in the browser) for the Windows helper: one on each line, in pixels of the screen. */
export function markLines(marks, { width, height }) {
  const across = (n) => Math.round((Number(n) || 0) * width / 1000);
  const down = (n) => Math.round((Number(n) || 0) * height / 1000);
  return marks
    .slice(0, 8)
    .map((m) => {
      const kind = { box: 'box', highlight: 'box', circle: 'circle', arrow: 'arrow', step: 'step', pointer: 'circle' }[m.kind] || 'text';
      const small = m.kind === 'pointer'; // a ring around one point
      const text = String(m.label || '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(0, 160);
      return [
        kind, across(m.x), down(m.y), small ? across(24) : across(m.width), small ? across(24) : down(m.height), across(m.toX ?? m.x), down(m.toY ?? m.y),
        Number(m.stepNumber) || 1, MARK_COLORS[m.color] || MARK_COLORS.amber, text,
      ].join('\t');
    })
    .join('\n');
}

/** Parses base64-decoded UIA TSV rows into reading-order numbered controls (0-1000) with optional scope, skipping password fields. */
export function parseControlsTsv(raw, max = 80) {
  const clamp = (v, min = 0) => Math.max(min, Math.min(1000, Math.round(Number(v) || 0)));
  const clean = (s, n) => String(s || '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().slice(0, n);
  const items = [];
  for (const line of String(raw || '').split(/\r?\n/)) {
    if (!line) continue;
    const [roleRaw, nameRaw, xRaw, yRaw, wRaw, hRaw, stateRaw, scopeRaw, appIdRaw] = line.split('\t');
    const role = clean(roleRaw, 32);
    if (!role || /password/i.test(role)) continue;
    const name = clean(nameRaw, 120);
    const x = clamp(xRaw, 0);
    const y = clamp(yRaw, 0);
    const w = clamp(wRaw, 1);
    const h = clamp(hRaw, 1);
    const state = clean(stateRaw, 24);
    const scope = clean(scopeRaw, 16);
    const appId = clean(appIdRaw, 200);
    items.push({ role, name, x, y, w, h, ...(state ? { state } : {}), ...(scope ? { scope } : {}), ...(appId ? { appId } : {}) });
  }
  items.sort((a, b) => Math.floor(a.y / 18) - Math.floor(b.y / 18) || a.x - b.x);
  return items.slice(0, max).map((c, idx) => ({ n: idx + 1, ...c }));
}

/** Parses installed-apps TSV rows and strictly matches `query` (e.g. "grok bot app" -> "GrokBot") without false matches. */
export function parseInstalledAppsTsv(raw, query = '', max = 80) {
  const clean = (s, n) => String(s || '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().slice(0, n);
  const fold = (s) => clean(s, 140).toLowerCase().replace(/[^a-z0-9]+/g, '');
  const NOISE = new Set(['app', 'apps', 'application', 'program', 'software', 'windows']);
  const rawTokens = clean(query, 100).toLowerCase().split(/[\s._-]+/).filter((t) => t.length > 0);
  const meaningful = rawTokens.filter((t) => !NOISE.has(t));
  const qTokens = meaningful.length ? meaningful : rawTokens;
  const qLow = qTokens.join(' ');
  const qFold = fold(qLow);
  const seen = new Set();
  const list = [];
  for (const line of String(raw || '').split(/\r?\n/)) {
    if (!line) continue;
    const [nameRaw, pubRaw, verRaw, srcRaw] = line.split('\t');
    const name = clean(nameRaw, 120);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const nFold = fold(name);
    let score = 1;
    if (qFold) {
      const exact = key === qLow || nFold === qFold;
      const contains = key.includes(qLow) || nFold.includes(qFold);
      const allToks = qTokens.length > 1 && qTokens.every((t) => key.includes(t) || nFold.includes(t));
      if (!exact && !contains && !allToks) continue;
      score = exact ? 3 : contains ? 2 : 1.5;
    }
    list.push({
      name,
      publisher: clean(pubRaw, 80),
      version: clean(verRaw, 40),
      source: clean(srcRaw, 24) || 'ControlPanel',
      _score: score,
    });
  }
  list.sort((a, b) => b._score - a._score || a.name.length - b.name.length || a.name.localeCompare(b.name));
  return list.slice(0, max).map(({ _score, ...rest }) => rest);
}

/* What a setting may be set to. These values become part of commands, so nothing else gets through. */
function percent(value) {
  const n = value === '' ? NaN : Math.round(Number(value));
  if (!(n >= 0 && n <= 100)) throw new Error('Give a number from 0 to 100.');
  return n;
}
function onOff(value) {
  if (value !== 'on' && value !== 'off') throw new Error('Say on or off.');
  return value;
}
function oneOf(all, value) {
  if (!Object.hasOwn(all, value)) throw new Error(`Choose one of: ${Object.keys(all).join(', ')}.`);
  return all[value];
}

const MEDIA_VK = { play_pause: 0xb3, next: 0xb0, previous: 0xb1 };
// The pages of Windows' own Settings app: learn.microsoft.com/windows/apps/develop/launch/launch-settings
const WINDOWS_PAGES = {
  wifi: 'network-wifi', bluetooth: 'bluetooth', network: 'network-status', airplane_mode: 'network-airplanemode', hotspot: 'network-mobilehotspot',
  vpn: 'network-vpn', display: 'display', night_light: 'nightlight', sound: 'sound', volume_mixer: 'apps-volume', notifications: 'notifications',
  focus: 'quiethours', power: 'powersleep', battery: 'batterysaver', storage: 'storagesense', about: 'about', mouse: 'mousetouchpad',
  touchpad: 'devices-touchpad', typing: 'typing', printers: 'printers', camera: 'camera', usb: 'usb', background: 'personalization-background',
  colors: 'personalization-colors', themes: 'themes', lock_screen: 'lockscreen', taskbar: 'taskbar', apps: 'appsfeatures',
  default_apps: 'defaultapps', startup_apps: 'startupapps', date_time: 'dateandtime', language: 'regionlanguage', update: 'windowsupdate',
  sign_in: 'signinoptions', account: 'yourinfo',
};

export function windowsBackend(native, screen, frontMs = 8_000) {
  const start = (target) => native.call(`open ${b64(target)}`);
  const textOf = async (cmd) => Buffer.from(await native.call(cmd), 'base64').toString('utf8');
  const listOf = async (cmd, max) =>
    parseControlsTsv(await textOf(cmd), max).map(({ appId, ...c }) => ({ ...c, ...(c.scope === 'taskbar' ? { name: cleanTaskbarTitle(c.name) } : {}), cx: Math.min(1000, Math.round(c.x + c.w / 2)), cy: Math.min(1000, Math.round(c.y + c.h / 2)) }));
  const iconsOf = async (cmd) => parseControlsTsv(await textOf(cmd), 2000).map((c) => ({ ...c, name: cleanTaskbarTitle(c.name), windows: Number(/ - (\d+) /.exec(c.name)?.[1]) || 0 }));
  const middle = (c) => [Math.round(((c.x + c.w / 2) / 1000) * screen.width), Math.round(((c.y + c.h / 2) / 1000) * screen.height)];
  const focusInfo = async () => {
    const [app = '', ...rest] = String(await native.call('focus').catch(() => '')).split('\t');
    const [title = '', appId = ''] = rest.map((text) => Buffer.from(text, 'base64').toString('utf8').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim());
    return { app: app.trim(), title: title.slice(0, 160), appId };
  };

  let known = { at: -Infinity, apps: [] }; // reading them takes a second
  async function installed(maxAgeMs = 600_000) {
    if (performance.now() - known.at > maxAgeMs) {
      const lines = (await textOf('apps')).split('\n').filter(Boolean).map((l) => l.split('\t'));
      known = { at: performance.now(), apps: lines.map(([name, id = '']) => ({ name, id, appId: /^shell:AppsFolder\\(.+)/i.exec(id)?.[1] || '' })) };
    }
    return known.apps;
  }

  const onTaskbar = async () => (await iconsOf('taskbar').catch(() => [])).filter((c) => c.appId).map(({ name, appId }) => ({ name, appId }));

  /** Clicks the app's icon on the taskbar, as the user would. False when it has none, or when something covers it. */
  async function clickIcon({ name, appId }, onlyRunning) {
    const icons = await iconsOf('taskbar').catch(() => []);
    const icon = icons.find((c) => (appId && c.appId ? c.appId === appId : c.name === name));
    if (!icon || (onlyRunning && icon.windows !== 1)) return false; // with more windows it only shows small pictures of them
    const [x, y] = middle(icon);
    const there = await iconsOf(`icons ${x} ${y}`).catch(() => []);
    if (!there.some((c) => c.scope === 'taskbar' && c.name === icon.name)) return false;
    return native.call(`click ${x} ${y} left 1 150`).then(() => true, () => false); // refused while a game is in front
  }

  /** Waits until an app is in front: at most `ms`, and at once when it is. `each` runs after every look at the window in front. */
  async function comesUp(app, ms, each = async () => {}) {
    for (const from = performance.now(); ; await sleep(Math.min(200, ms / 10))) {
      const front = await focusInfo();
      if (isInFront(app, front)) return true;
      if (performance.now() - from >= ms) return false;
      await each(front, performance.now() - from);
    }
  }

  /** Shows an app: its open window, or a new one. True when it really is in front in the end. */
  async function bringUp(app) {
    const before = await focusInfo();
    if (isInFront(app, before)) return true; // a click on its icon would minimise it
    if ((await clickIcon(app, Boolean(app.id))) && (await comesUp(app, frontMs / 3))) return true;
    if (!app.id) return false;
    await start(app.id);
    let clicked = false;
    return comesUp(app, frontMs, async ({ app: program, title }, ms) => {
      // It opened behind the others. Once another window has come up, a click could minimise the right one.
      if (!clicked && ms > frontMs / 5 && program === before.app && title === before.title) clicked = await clickIcon(app, true);
    });
  }

  const own = (name, check, from = String) => ({
    get: async () => from(await native.call(`setting ${name}`)),
    set: async (value) => native.call(`setting ${name} ${check(value)}`),
  });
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
    async zoom(x, y, width, height) {
      const [w, h, data] = (await native.call(`zoom ${x} ${y} ${width} ${height} ${MAX_SHOT_WIDTH}`)).split(' ');
      return { image: `data:image/jpeg;base64,${data}`, width: Number(w), height: Number(h) };
    },
    async monitor(n) {
      if (n > screen.monitors) throw new Error(`This computer has ${screen.monitors} monitor${screen.monitors === 1 ? '' : 's'}.`);
      const [width, height, monitors] = (await native.call(`area ${n - 1}`)).split(' ').map(Number);
      Object.assign(screen, { width, height, monitors });
    },
    still: async (x, y) => (await native.call(`still ${x} ${y}`)) === '1',
    mark: () => native.call('mark'),
    quiet: (ms) => native.call(`quiet ${ms}`),
    say: (text) => native.call(`say ${b64(`BolBhai: ${text}`)}`).catch(() => {}), // only a note; the step itself says what is wrong
    draw: (marks, ms) => native.call(`draw ${b64(markLines(marks, screen))} ${ms}`),
    clearMarks: () => native.call('clear'),
    focusInfo,
    geo: async () => {
      const raw = await native.call('geo').catch(() => '');
      const [lat, lon, acc] = String(raw || '').trim().split(/\s+/).map(Number);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
      if (Number.isFinite(acc) && acc > 5000) return null; // never send coarse IP-routed location estimates
      return { lat, lon, ...(Number.isFinite(acc) && acc > 0 ? { accuracy: acc } : {}) };
    },
    taskbar: async () =>
      (await iconsOf('taskbar')).map(({ appId, windows, n, role, scope, ...c }) => ({ n, role, name: c.name, ...(windows ? { state: 'open' } : {}), scope, cx: Math.round(c.x + c.w / 2), cy: Math.round(c.y + c.h / 2), ...c })),
    controls: async () => (await listOf('controls', 120)).map(({ cx, cy, ...c }) => c),
    findUi: (query) => listOf(`findui ${b64(query)}`, 40),
    installedApps: async (query = '') =>
      parseInstalledAppsTsv(Buffer.from(await native.call(`installed_apps ${b64(query)}`), 'base64').toString('utf8'), query),
    async hit() {
      const all = Buffer.from(await native.call('hit'), 'base64').toString('utf8').split('\t');
      const [role, name, before, now] = all.map((text) => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, 100));
      return all.length === 4 ? { role, name: role === 'Button' ? cleanTaskbarTitle(name) : name, ...(before ? { before } : {}), ...(now ? { now } : {}) } : null;
    },
    cursor: async () => (await native.call('pos')).split(' ').map(Number),
    idle: async () => Number(await native.call('idle')),
    move: (x, y, glide = 0) => native.call(`move ${x} ${y} ${glide}`),
    click: (x, y, button, count, glide = 0) => native.call(`click ${x} ${y} ${button} ${count} ${glide}`),
    drag: (x, y, toX, toY, glide = 0) => native.call(`drag ${x} ${y} ${toX} ${toY} ${glide}`),
    scroll: (x, y, notches) => native.call(`scroll ${x} ${y} ${notches}`),
    type: (text) => native.call(`type ${b64(text)}`),
    key: (combo) => native.call(`keys ${keysToVk(combo).join(',')}`),
    /**
     * Where a click with this label goes. The taskbar's icons are tiny and side by side, and an AI that points by eye often
     * hits the next one, and so it does with the thin rows of a folder. So the name decides there: [x, y] of that icon or row,
     * or undefined to click where it points.
     */
    async aim(x, y, label) {
      const icons = await iconsOf(`icons ${x} ${y}`).catch(() => []);
      const [nx, ny] = [(x / screen.width) * 1000, (y / screen.height) * 1000];
      const here = icons.find((c) => nx >= c.x && nx <= c.x + c.w && ny >= c.y && ny <= c.y + c.h);
      if (icons[0]?.scope === 'list') {
        const rows = rowsCalled(label, icons);
        if (!rows.length || rows.includes(here)) return undefined;
        const names = [...new Set(rows.map((c) => c.name))];
        if (names.length > 1) throw new Error(`Nothing was clicked: at that place is ${here ? `"${here.name}"` : 'no row'}, not "${label}". Several rows there could be meant: ${names.join(', ')}. Click one by its whole name.`);
        const far = (c) => Math.abs(c.y + c.h / 2 - ny);
        const row = rows.reduce((a, b) => (far(b) < far(a) ? b : a)); // the same folder can stand twice at the side of File Explorer
        return [nx >= row.x && nx <= row.x + row.w ? x : middle(row)[0], middle(row)[1]];
      }
      const named = called(label, icons);
      if (!icons.length || named.includes(here) || words(label).every(isNoise)) return undefined;
      if (named.length === 1) return middle(named[0]);
      const apps = icons.filter((c) => c.appId);
      if (here && !(apps.length ? here.appId : here.scope === 'taskbar')) return undefined; // a file on the desktop, the clock: the AI may describe those in its own words
      if (!here && !named.length) return undefined;
      throw new Error(`Nothing was clicked: at that place is ${here ? `"${here.name}"` : 'no icon'}, not "${label}". The icons there are: ${(apps.length ? apps : icons).map((c) => c.name).join(', ')}. Click one by its name, or use open with the name of the app.`);
    },
    async open(target) {
      if (/^https?:/i.test(target)) return void (await start(target));
      let app = matchApp(target, await installed(), true);
      // A name that Windows itself knows, such as chrome or winword.
      if (!app && /^[\w .-]+$/.test(target) && (await start(target).then(() => true, () => false))) return { openedApp: target, openedInFront: await comesUp({ name: target }, frontMs) };
      app ||= matchApp(target, await installed()) || matchApp(target, await onTaskbar()) || matchApp(target, await installed(5_000)); // the last for one that is new
      const near = app ? '' : [...new Set(called(target, await installed()).filter((a) => !/uninstall/i.test(a.name)).map((a) => a.name))].slice(0, 5).join(', ');
      if (!app) throw new Error(`There is no app called "${target}" on this computer: it is not among the installed apps and not on the taskbar.${near ? ` Another app comes near: ${near}. Ask the user before you open that.` : ''} When the user asked for the app, tell them so and open nothing else in its place. When they meant a website, open its address.`);
      return { openedApp: app.name, openedInFront: await bringUp(app) };
    },
    openPath: start,
    settings: {
      volume: own('volume', percent, Number),
      mute: own('mute', onOff),
      brightness: own('brightness', percent, Number),
      dark_mode: own('dark_mode', onOff),
      wifi: own('wifi', onOff),
      bluetooth: own('bluetooth', onOff),
      battery: { get: () => native.call('setting battery') },
      network: { get: () => textOf('setting network') },
      system: { get: () => textOf('setting system') },
      processes: { get: () => textOf('setting processes') },
      media: { set: async (value) => native.call(`keys ${oneOf(MEDIA_VK, value)}`) },
      page: { set: async (value) => start(`ms-settings:${oneOf(WINDOWS_PAGES, value)}`) },
      lock: { set: () => native.call('setting lock') },
    },
    stop: () => native.kill(),
  };
}

/** Whether a program is installed on a POSIX-style PATH without relying on `which`, which not every Linux system has. */
const posixOnPath = (name) =>
  String(process.env.PATH || '')
    .split(path.delimiter)
    .some((dir) => dir && existsSync(path.join(dir, name)));

/** Whether a program is installed. Not every Linux system has `which` to ask. */
const onPath = (name) =>
  WINDOWS
    ? spawnSync('where.exe', [name], { windowsHide: true }).status === 0
    : posixOnPath(name);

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
  if (op === 'drag') {
    const to = $.CGPointMake(Number(argv[3]), Number(argv[4]));
    const send = (type, x, y) => $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent($(), type, $.CGPointMake(x, y), $.kCGMouseButtonLeft));
    send($.kCGEventLeftMouseDown, at.x, at.y);
    delay(0.12);
    for (let i = 1; i <= 25; i += 1) { send($.kCGEventLeftMouseDragged, at.x + ((to.x - at.x) * i) / 25, at.y + ((to.y - at.y) * i) / 25); delay(0.015); }
    delay(0.12);
    send($.kCGEventLeftMouseUp, to.x, to.y);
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

const yes = (text) => (/^\W*(true|yes|1)\b/i.test(String(text)) ? 'on' : 'off');

/** Read-only network summary for macOS/Linux (never reads Wi-Fi passwords). */
async function posixNetwork(run, platform) {
  const ifaces = os.networkInterfaces();
  const active = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    const ext = (addrs || []).filter((a) => !a.internal);
    if (!ext.length) continue;
    const v4 = ext.filter((a) => a.family === 'IPv4' && !a.address.startsWith('169.254.')).map((a) => a.address);
    const v6 = ext.filter((a) => a.family === 'IPv6' && !a.address.startsWith('fe80')).map((a) => a.address).slice(0, 1);
    if (!v4.length && !v6.length) continue;
    const kind = /^(wl|en0$|wi-?fi)/i.test(name) ? 'Wi-Fi' : /^(utun|tun|tap|wg|tailscale|ppp)/i.test(name) ? 'VPN' : /^(eth|en\d)/i.test(name) ? 'Ethernet' : 'Network';
    active.push(`${kind} [${name}]: ${[v4.length && `IPv4 ${v4.join(', ')}`, v6.length && `IPv6 ${v6.join(', ')}`].filter(Boolean).join(', ')}`);
  }
  const route =
    platform === 'darwin'
      ? await run('route', ['-n', 'get', 'default']).catch(() => '')
      : await run('ip', ['route', 'show', 'default']).catch(() => '');
  const gw = /(?:gateway:|via)\s+([\d.]+)/i.exec(String(route))?.[1] || '';
  const dev = /(?:interface:|dev)\s+(\S+)/i.exec(String(route))?.[1] || '';
  const ping = await run('ping', platform === 'darwin' ? ['-c', '1', '-W', '1000', '1.1.1.1'] : ['-c', '1', '-W', '1', '1.1.1.1']).catch(() => '');
  const rtt = /time[=<]([\d.]+)\s*ms/i.exec(String(ping))?.[1] || '';
  return [
    active.length ? `Primary interface: ${dev || active[0].split('[')[0].trim()}. ${active.slice(0, 4).join(' | ')}` : 'Connectivity: Offline',
    gw && `Gateway: ${gw}`,
    rtt && `Latency: internet ${rtt} ms (1.1.1.1)`,
  ].filter(Boolean).join(' | ');
}

function posixSystem() {
  const cpus = os.cpus() || [];
  const totalGb = (os.totalmem() / 1073741824).toFixed(1);
  const freeGb = (os.freemem() / 1073741824).toFixed(1);
  const usedGb = ((os.totalmem() - os.freemem()) / 1073741824).toFixed(1);
  const upMin = Math.floor(os.uptime() / 60);
  return `OS: ${os.type()} ${os.release()} (${os.arch()}) | CPU: ${cpus[0]?.model || 'unknown'} (${cpus.length} cores) | RAM: ${usedGb}/${totalGb} GB used (${freeGb} GB free) | Uptime: ${Math.floor(upMin / 60)}h ${upMin % 60}m`;
}

async function posixProcesses(run) {
  const raw = String(await run('ps', ['-axo', 'comm=,rss=']).catch(() => ''));
  const byName = new Map();
  let count = 0;
  for (const line of raw.split('\n')) {
    const m = /^\s*(.+?)\s+(\d+)\s*$/.exec(line);
    if (!m) continue;
    count += 1;
    const name = path.basename(m[1].trim());
    byName.set(name, (byName.get(name) || 0) + Number(m[2]));
  }
  const top = [...byName.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([n, kb]) => `${n} ${Math.round(kb / 1024)} MB`);
  return `Total processes: ${count}${top.length ? ` | Top RAM: ${top.join(', ')}` : ''}`;
}

export async function macBackend(run = exec) {
  const mouse = async (...args) => String(await run('osascript', ['-l', 'JavaScript', '-e', MAC_MOUSE, '--', ...args.map(String)])).trim();
  const script = (body, ...args) => run('osascript', ['-e', 'on run argv', '-e', body, '-e', 'end run', '--', ...args]);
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
      try {
        await run('sips', ['--resampleHeightWidth', String(h), String(w), file]);
        const data = await readFile(file);
        return shot('jpeg', data, w, h);
      } finally {
        await rm(file, { force: true }).catch(() => {});
      }
    },
    cursor: async () => (await mouse('pos')).split(' ').map(Number),
    move: (x, y) => mouse('move', x, y),
    click: (x, y, button, count) => mouse('click', x, y, button, count),
    drag: (x, y, toX, toY) => mouse('drag', x, y, toX, toY),
    scroll: (x, y, notches) => mouse('scroll', x, y, notches),
    type: (text) => script(/^[\x00-\x7f]*$/.test(text) ? 'tell application "System Events" to keystroke (item 1 of argv)' : MAC_PASTE, text),
    key: (combo) => {
      const { code, using } = macKey(combo);
      return script(`tell application "System Events" to key code ${code}${using.length ? ` using {${using.join(', ')}}` : ''}`);
    },
    open: (target) => run('open', /^https?:/i.test(target) ? [target] : ['-a', target]),
    openPath: (full) => run('open', [full]),
    settings: {
      volume: {
        async get() {
          const now = parseInt(await script('output volume of (get volume settings)'), 10);
          if (Number.isNaN(now)) throw new Error('This speaker has no volume that the Mac can change. Use its own buttons.');
          return now;
        },
        set: async (value) => script('set volume output volume ((item 1 of argv) as integer)', String(percent(value))),
      },
      mute: {
        get: async () => yes(await script('output muted of (get volume settings)')),
        set: async (value) => script('set volume output muted ((item 1 of argv) is "on")', onOff(value)),
      },
      dark_mode: {
        get: async () => yes(await script('tell application "System Events" to tell appearance preferences to get dark mode')),
        set: async (value) => script('tell application "System Events" to tell appearance preferences to set dark mode to ((item 1 of argv) is "on")', onOff(value)),
      },
      battery: {
        get: async () => /(\d+%); ([\w ]+)/.exec(await run('pmset', ['-g', 'batt']))?.slice(1, 3).join(', ') || 'This Mac has no battery.',
      },
      network: { get: () => posixNetwork(run, 'darwin') },
      system: { get: async () => posixSystem() },
      processes: { get: () => posixProcesses(run) },
      lock: { set: () => script('tell application "System Events" to key code 12 using {control down, command down}') },
    },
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
  const converter = posixOnPath('convert') ? 'convert' : posixOnPath('magick') ? 'magick' : '';
  if (!posixOnPath('xdotool') || !posixOnPath('import') || !converter) throw new Error('Install two tools first:  sudo apt install xdotool imagemagick   (Fedora: sudo dnf install xdotool ImageMagick)');
  const xdo = (...args) => run('xdotool', args.map(String));
  const size = async () => {
    const [width, height] = String(await xdo('getdisplaygeometry')).trim().split(/\s+/).map(Number);
    return { width, height };
  };
  const screen = await size();
  /** A program that most desktops have, with its answers in English. */
  const tool = async (name, from, ...args) => {
    if (!posixOnPath(name)) throw new Error(`This needs the program "${name}" on that computer (package ${from}).`);
    return run(name, args, { env: { ...process.env, LC_ALL: 'C' } });
  };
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
      return shot('jpeg', await run(converter, ['-size', `${width}x${height}`, '-depth', '8', 'rgb:-', '-quality', '60', 'jpg:-'], { encoding: 'buffer', input: rgb }), width, height);
    }),
    async screenshot() {
      Object.assign(screen, await size()); // a monitor may have been plugged in or turned
      const w = Math.min(MAX_SHOT_WIDTH, screen.width);
      const data = await run('import', ['-window', 'root', '-resize', `${w}x`, '-quality', '70', 'jpg:-'], { encoding: 'buffer' });
      return shot('jpeg', data, w, Math.round((screen.height * w) / screen.width));
    },
    async still(x, y) {
      if (!viewed) return true; // no View yet: nothing to compare with, like the Windows helper
      const rgb = await run('import', ['-window', 'root', '-resize', `${viewed.width}x`, '-depth', '8', 'rgb:-'], { encoding: 'buffer' });
      return !patchChanged(viewed.rgb, rgb, viewed.width, viewed.height, (x * viewed.width) / screen.width, (y * viewed.height) / screen.height);
    },
    async cursor() {
      const out = String(await xdo('getmouselocation', '--shell'));
      return [Number(/X=(-?\d+)/.exec(out)?.[1] || 0), Number(/Y=(-?\d+)/.exec(out)?.[1] || 0)];
    },
    move: (x, y) => xdo('mousemove', x, y),
    click: (x, y, button, count) => xdo('mousemove', x, y, 'click', '--repeat', count, '--delay', 60, button === 'right' ? 3 : 1),
    async drag(x, y, toX, toY) {
      await xdo('mousemove', x, y, 'mousedown', 1);
      try {
        for (let i = 1; i <= 10; i += 1) await xdo('mousemove', Math.round(x + ((toX - x) * i) / 10), Math.round(y + ((toY - y) * i) / 10));
      } finally {
        await xdo('mouseup', 1);
      }
    },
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
    settings: {
      volume: {
        get: async () => {
          const m = /(\d+)%/.exec(await tool('pactl', 'pulseaudio-utils', 'get-sink-volume', '@DEFAULT_SINK@'));
          if (!m) throw new Error('Could not read the volume from PulseAudio/PipeWire.');
          return Number(m[1]);
        },
        set: async (value) => tool('pactl', 'pulseaudio-utils', 'set-sink-volume', '@DEFAULT_SINK@', `${percent(value)}%`),
      },
      mute: {
        get: async () => yes(String(await tool('pactl', 'pulseaudio-utils', 'get-sink-mute', '@DEFAULT_SINK@')).replace('Mute:', '')),
        set: async (value) => tool('pactl', 'pulseaudio-utils', 'set-sink-mute', '@DEFAULT_SINK@', onOff(value) === 'on' ? '1' : '0'),
      },
      brightness: {
        get: async () => {
          const m = /(\d+)%/.exec(await tool('brightnessctl', 'brightnessctl', '-c', 'backlight', '-m'));
          if (!m) throw new Error('Could not read a display backlight on this computer.');
          return Number(m[1]);
        },
        set: async (value) => tool('brightnessctl', 'brightnessctl', '-c', 'backlight', 'set', `${Math.max(1, percent(value))}%`),
      },
      dark_mode: {
        get: async () => (/dark/.test(await tool('gsettings', 'libglib2.0-bin', 'get', 'org.gnome.desktop.interface', 'color-scheme')) ? 'on' : 'off'),
        set: async (value) => tool('gsettings', 'libglib2.0-bin', 'set', 'org.gnome.desktop.interface', 'color-scheme', onOff(value) === 'on' ? 'prefer-dark' : 'default'),
      },
      media: { set: async (value) => xdo('key', oneOf({ play_pause: 'XF86AudioPlay', next: 'XF86AudioNext', previous: 'XF86AudioPrev' }, value)) },
      network: { get: () => posixNetwork(run, 'linux') },
      system: { get: async () => posixSystem() },
      processes: { get: () => posixProcesses(run) },
      lock: { set: async () => tool('loginctl', 'systemd', 'lock-session') },
    },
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

const ANDROID_PAGES = {
  wifi: 'WIFI_SETTINGS', bluetooth: 'BLUETOOTH_SETTINGS', airplane_mode: 'AIRPLANE_MODE_SETTINGS', display: 'DISPLAY_SETTINGS',
  night_light: 'NIGHT_DISPLAY_SETTINGS', sound: 'SOUND_SETTINGS', storage: 'INTERNAL_STORAGE_SETTINGS', apps: 'APPLICATION_SETTINGS',
  date_time: 'DATE_SETTINGS', language: 'LOCALE_SETTINGS', about: 'DEVICE_INFO_SETTINGS',
};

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
  const sound = async () => {
    const [, now, max] = /volume is (\d+) in range \[\d+\.\.(\d+)\]/.exec(await shell('cmd media_session volume --stream 3 --get')) || [];
    if (!max) throw new Error('This phone does not let its volume be read this way.');
    return { now: Number(now), max: Number(max) };
  };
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
    async still(x, y) {
      if (!viewed) return true; // no View yet: nothing to compare with, like the Windows helper
      const cx = (x * viewed.width) / screen.width;
      const cy = (y * viewed.height) / screen.height;
      const now = await capture();
      return !patchChanged(viewed.rgb, now.rgb, viewed.width, viewed.height, cx, cy);
    },
    cursor: async () => null,
    watch,
    touched: () => touched,
    move: async () => {},
    async click(x, y, button, count) {
      if (button === 'right') return shell(`input swipe ${x} ${y} ${x} ${y} 700`); // press and hold
      for (let i = 0; i < count; i += 1) await shell(`input tap ${x} ${y}`);
      return undefined;
    },
    drag: (x, y, toX, toY) => shell(`input draganddrop ${x} ${y} ${toX} ${toY} 900`),
    scroll(x, y, notches) {
      const far = Math.round(Math.sign(notches) * Math.min(0.6, Math.abs(notches) * 0.07) * screen.height);
      const from = Math.max(1, Math.min(screen.height - 1, Math.round(y - far / 2)));
      const to = Math.max(1, Math.min(screen.height - 1, from + far));
      return shell(`input swipe ${x} ${from} ${x} ${to} 300`);
    },
    async type(text) {
      for (const part of adbText(text)) {
        if (part === null) await shell('input keyevent 66');
        else if (part.startsWith("'-")) {
          // Leading '-' is parsed as an option by Android's `input text`; send KEYCODE_MINUS (69) first.
          let rest = part.slice(1, -1);
          while (rest.startsWith('-')) {
            await shell('input keyevent 69');
            rest = rest.slice(1);
          }
          if (rest) await shell(`input text '${rest}'`);
        } else await shell(`input text ${part}`);
      }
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
    settings: {
      volume: {
        async get() {
          const { now, max } = await sound();
          return Math.round((now / max) * 100);
        },
        set: async (value) => shell(`cmd media_session volume --stream 3 --set ${Math.round((percent(value) / 100) * (await sound()).max)}`),
        near: 4, // a phone has 15 steps
      },
      brightness: {
        get: async () => Math.round((Number(await shell('settings get system screen_brightness')) / 255) * 100),
        set: async (value) => shell(`settings put system screen_brightness_mode 0; settings put system screen_brightness ${Math.round((percent(value) / 100) * 255)}`),
      },
      battery: {
        async get() {
          const all = await shell('dumpsys battery');
          return `${/level: (\d+)/.exec(all)?.[1] || '?'}%${/status: 2/.test(all) ? ', charging' : ''}`;
        },
      },
      dark_mode: {
        get: async () => yes((await shell('cmd uimode night')).replace(/.*:/, '')),
        set: async (value) => shell(`cmd uimode night ${onOff(value) === 'on' ? 'yes' : 'no'}`),
      },
      ...Object.fromEntries(['wifi', 'bluetooth'].map((name) => [name, {
        get: async () => yes(await shell(`settings get global ${name}_on`)),
        set: async (value) => shell(`svc ${name} ${onOff(value) === 'on' ? 'enable' : 'disable'}`),
      }])),
      media: { set: async (value) => shell(`input keyevent ${oneOf({ play_pause: 85, next: 87, previous: 88 }, value)}`) },
      page: { set: async (value) => shell(`am start -a android.settings.${oneOf(ANDROID_PAGES, value)}`) },
      lock: { set: () => shell('input keyevent 223') }, // the screen goes off, which locks a phone that has a lock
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
const TEMP_MS = 20_000;
const DAY_MS = 86_400_000;
const NOT_SEARCHED = /^(\$.*|system volume information|windows|node_modules|\.git)$/i;

const lower = (p, pmod = path) => pmod.resolve(p).toLowerCase();
const inside = (p, folder, pmod = path) => lower(p, pmod) === lower(folder, pmod) || lower(p, pmod).startsWith(`${lower(folder, pmod)}${pmod.sep}`);

function hostSys(sys) {
  if (sys?.pmod) return sys;
  const isWin = sys?.platform ? sys.platform === 'win32' : WINDOWS;
  const pmod = isWin ? path.win32 : path.posix;
  return {
    isWin,
    pmod,
    home: sys?.home || os.homedir(),
    env: sys?.env || process.env,
    exists: sys?.exists || ((p) => Boolean(lstatSync(p, { throwIfNoEntry: false }))),
    realpath:
      sys?.realpath ||
      ((p) => (isWin ? pmod.resolve(realpathSync.native(p)) : pmod.resolve(realpathSync.native(p)))),
    tmpdir: sys?.tmpdir || (isWin ? null : realpathSync.native(os.tmpdir())),
  };
}

/** A path as the system really knows it: no "..", short names or trailing dots. Throws when it is not a plain local path. */
function localPath(value, sys) {
  const { isWin, pmod } = sys ? hostSys(sys) : { isWin: WINDOWS, pmod: WINDOWS ? path.win32 : path.posix };
  if (!isWin) {
    const text = String(value || '').trim();
    if (!text.startsWith('/') || /[\u0000-\u001f]/.test(text)) throw new Error('Give one full path on this computer, like /home/you/Downloads/old.zip.');
    return pmod.resolve(text);
  }
  const text = String(value || '').trim().replace(/\//g, '\\');
  if (!/^[a-z]:\\/i.test(text) || /[*?"<>|\u0000-\u001f]/.test(text) || text.indexOf(':', 2) > 0) {
    throw new Error('Give one full path on this computer, like D:\\Games\\old.zip.');
  }
  return pmod.resolve(text);
}

function protectedDirs(sys) {
  const { isWin, pmod, home, env, tmpdir } = hostSys(sys);
  const system = isWin
    ? [env.SystemRoot || 'C:\\Windows', env.ProgramData, pmod.join(home, '.ssh')].filter(Boolean)
    : [
        ...['/bin', '/boot', '/dev', '/etc', '/lib', '/lib64', '/proc', '/root', '/run', '/sbin', '/sys', '/usr', '/var', '/opt', '/System', '/Library', '/Applications', '/private'].filter((d) => !inside(home, d, pmod)),
        pmod.join(home, '.ssh'),
        pmod.join(home, 'Library'),
      ];
  const programs = isWin ? [env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean) : [];
  const temporary = isWin ? null : tmpdir; // on a Mac it lies inside /private
  const keep = [
    ...system, ...programs, home,
    ...['Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Videos', 'Movies', 'AppData', 'AppData/Local', 'AppData/Roaming', 'OneDrive', '.config'].map((f) => pmod.join(home, f)),
  ].filter(Boolean);
  return { system, programs, temporary, keep, pmod };
}

function resolveNearestReal(full, sys) {
  const { pmod, exists, realpath } = hostSys(sys);
  const missing = [];
  let cur = full;
  while (cur && !exists(cur)) {
    const parent = pmod.dirname(cur);
    if (parent === cur) break;
    missing.unshift(pmod.basename(cur));
    cur = parent;
  }
  try {
    return pmod.join(realpath(cur), ...missing);
  } catch {
    return full;
  }
}

/**
 * The exact path that may be deleted or moved, or an error that says why not. It only looks and never changes anything.
 * Refused: drives, system and program folders, and your main personal folders (what is in the personal ones is fine).
 */
export function changeablePath(value, sys) {
  const s = hostSys(sys);
  const { pmod, exists, realpath } = s;
  const full = localPath(value, s);
  if (!exists(full)) throw new Error(`${full} is not there.`);
  const exact = full === pmod.parse(full).root ? full : pmod.join(realpath(pmod.dirname(full)), pmod.basename(full));
  let real = exact;
  try {
    real = realpath(full);
  } catch {
    real = exact; // broken symlink: keep exact parent-resolved path so it can still be recycled/moved safely
  }
  const { system, programs, temporary, keep } = protectedDirs(s);
  const forbidden = [...system, ...programs];
  for (const p of [exact, real]) {
    if (p === pmod.parse(p).root || forbidden.some((f) => inside(p, f, pmod) && !(temporary && inside(p, temporary, pmod))) || keep.some((f) => inside(f, p, pmod))) {
      throw new Error(`${p} is protected: BolBhai never moves or deletes drives, system and program folders, or your main personal folders.`);
    }
  }
  return exact;
}

/** Validates a destination path for moving/renaming files so nothing is written into system, program, or protected roots. */
export function writableTargetPath(value, sys) {
  const s = hostSys(sys);
  const { pmod } = s;
  const full = localPath(value, s);
  const real = resolveNearestReal(full, s);
  const { system, programs, temporary, keep } = protectedDirs(s);
  const forbidden = [...system, ...programs];
  // On macOS, /var/folders/... resolves to /private/var/folders/... (temporary), so check resolved `real`.
  for (const p of temporary && inside(real, temporary, pmod) ? [real] : [full, real]) {
    if (p === pmod.parse(p).root || forbidden.some((f) => inside(p, f, pmod) && !(temporary && inside(p, temporary, pmod))) || keep.some((f) => inside(f, p, pmod))) {
      throw new Error(`${p} is protected: BolBhai never moves files into drives, system or program folders, or overwrites your main personal folders.`);
    }
  }
  return real;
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
    return exec('osascript', ['-e', 'on run argv', '-e', 'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)', '-e', 'end run', '--', full]);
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

const DOCUMENT = /\.(pdf|pptx?|ppsx?|docx?|xlsx?|od[pst]|rtf|csv|epub)$/i;
const MAX_DOWNLOAD = 200 * 1024 * 1024;

function parseIPv6Groups(addr) {
  let s = addr;
  const lastColon = s.lastIndexOf(':');
  const tail = lastColon >= 0 ? s.slice(lastColon + 1) : '';
  if (tail.includes('.')) {
    if (!net.isIPv4(tail)) return null;
    const [a, b, c, d] = tail.split('.').map(Number);
    s = `${s.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 ? missing !== 0 : missing < 0) return null;
  const raw = halves.length === 1 ? left : [...left, ...Array(missing).fill('0'), ...right];
  if (raw.length !== 8) return null;
  const groups = raw.map((g) => Number.parseInt(g, 16));
  if (groups.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  return groups;
}

const groupsToIPv4 = (hi, lo) => `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;

export function isPrivateHostIp(ip) {
  const s = String(ip || '').toLowerCase().split('%')[0];
  if (net.isIPv4(s)) {
    const parts = s.split('.').map(Number);
    if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return true;
    const [a, b, c] = parts;
    return (
      a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0 && (c === 0 || c === 2)) ||
      (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113) || a >= 224
    );
  }
  if (net.isIPv6(s)) {
    const g = parseIPv6Groups(s);
    if (!g) return true;
    const z5 = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
    if (z5 && g[5] === 0 && g[6] === 0 && (g[7] === 0 || g[7] === 1)) return true;
    if (z5 && (g[5] === 0 || g[5] === 0xffff)) return isPrivateHostIp(groupsToIPv4(g[6], g[7]));
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) return isPrivateHostIp(groupsToIPv4(g[6], g[7]));
    if (g[0] === 0x0064 && g[1] === 0xff9b && ((g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) || g[2] === 1)) return isPrivateHostIp(groupsToIPv4(g[6], g[7]));
    if (g[0] === 0x2002) return isPrivateHostIp(groupsToIPv4(g[1], g[2]));
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
    if (g[0] === 0x2001 && (g[1] === 0x0000 || (g[1] === 0x0002 && g[2] === 0x0000) || g[1] === 0x0db8)) return true;
    if ((g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0 || (g[0] & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

async function assertDownloadUrl(raw, allowLocal = false) {
  let u;
  try {
    u = new URL(String(raw || ''));
  } catch {
    throw new Error('That download address is not valid.');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http and https downloads are allowed.');
  if (allowLocal) return u;
  const bare = u.hostname.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (!bare || bare === 'localhost' || bare.endsWith('.localhost') || bare.endsWith('.local') || bare.endsWith('.internal')) {
    throw new Error('Private or local network downloads are blocked.');
  }
  if (net.isIP(bare)) {
    if (isPrivateHostIp(bare)) throw new Error('Private or local network downloads are blocked.');
    return u;
  }
  const addrs = await dns.lookup(bare, { all: true });
  if (!addrs.length || addrs.some((r) => isPrivateHostIp(r.address))) throw new Error('Private or local network downloads are blocked.');
  return u;
}

/** Saves a document from the web in Downloads, under a name that is still free. Anything else, such as a program, is refused. */
async function saveDocument({ url, name }, folder, allowLocal = false) {
  let current = await assertDownloadUrl(url, allowLocal);
  let res;
  for (let hop = 0; hop <= 5; hop += 1) {
    res = await fetch(current, {
      redirect: 'manual',
      signal: AbortSignal.timeout(180_000),
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36' },
    });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      if (!loc) break;
      if (hop === 5) throw new Error('Too many redirects while downloading the file.');
      current = await assertDownloadUrl(new URL(loc, current).toString(), allowLocal);
      continue;
    }
    break;
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`The website did not give the file (${res.status}).`);
  }
  if (!res.body) throw new Error('The website gave an empty file, so nothing was saved.');
  const parts = [];
  let size = 0;
  for await (const part of res.body) {
    size += part.length;
    if (size > MAX_DOWNLOAD) throw new Error('This file is bigger than 200 MB, so it was not saved.');
    parts.push(part);
  }
  const bytes = Buffer.concat(parts);
  const start = bytes.toString('latin1', 0, 1024);
  let clean = String(name || '').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(-150);
  if (start.includes('%PDF-') && !/\.pdf$/i.test(clean)) clean = `${clean || 'document'}.pdf`;
  // By its first bytes, not by its name: many websites answer with a page instead of the file.
  if (!DOCUMENT.test(clean) || !(start.includes('%PDF-') || /^(PK\x03\x04|\xd0\xcf\x11\xe0|\{\\rtf)/.test(start) || (/\.csv$/i.test(clean) && !/^\s*</.test(start)))) {
    throw new Error('The website gave something that is not a document, so nothing was saved.');
  }
  await mkdir(folder, { recursive: true });
  const { name: stem, ext } = path.parse(clean);
  for (let copy = 0; ; copy += 1) {
    const file = path.join(folder, copy ? `${stem} (${copy})${ext}` : clean);
    try {
      await writeFile(file, bytes, { flag: 'wx' });
    } catch (err) {
      if (err.code === 'EEXIST' && copy < 99) continue;
      throw err;
    }
    // Marks it as coming from the internet, as browsers do, so that Office opens it in Protected View.
    if (WINDOWS) await writeFile(`${file}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n').catch(() => {});
    return { ok: true, path: file, size };
  }
}

/**
 * The old things in this user's own Temp folder: what nothing has been written to for a day, down to the last file in it.
 * Whatever is newer, leads somewhere else by a link, or could not be looked through in time is left out.
 */
async function oldTemp({ temp = os.tmpdir(), windows = WINDOWS, now = Date.now() }) {
  if (!windows) throw new Error('Temporary files can be cleared in one go only on Windows.');
  const folder = changeablePath(temp);
  const until = Date.now() + TEMP_MS;
  const old = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const item = { name: entry.name, files: 0, size: 0 };
    const visit = (dir, e) => {
      let s;
      try {
        s = lstatSync(path.join(dir, e.name));
      } catch {
        return 'stop'; // in use, or gone by now
      }
      if (s.isSymbolicLink() || Math.max(s.mtimeMs, s.birthtimeMs) > now - DAY_MS) return 'stop'; // unpacked files keep an old date, but came just now
      if (s.isFile()) {
        item.files += 1;
        item.size += s.size;
      }
      return '';
    };
    if (visit(folder, entry) !== 'stop' && (!entry.isDirectory() || (await walk([path.join(folder, entry.name)], until - Date.now(), visit)))) old.push(item);
  }
  return { folder, old };
}

const sumOf = (items) => ({ files: items.reduce((n, i) => n + i.files, 0), size: items.reduce((n, i) => n + i.size, 0) });

/** Puts the old temporary files into one folder and that into the Recycle Bin. What a program has open cannot be moved and stays. */
async function clearTemp(tools) {
  const { folder, old } = await oldTemp(tools);
  if (!old.length) throw new Error('There are no old temporary files to clear.');
  const bin = await mkdtemp(path.join(folder, 'old-temp-'));
  const moved = [];
  for (const item of old) await rename(path.join(folder, item.name), path.join(bin, item.name)).then(() => moved.push(item), () => {});
  if (!moved.length) {
    await rmdir(bin);
    throw new Error('Every old temporary file is in use right now, so nothing was cleared.');
  }
  await (tools.recycle || recycle)(bin);
  return { ok: true, path: folder, ...sumOf(moved), done: !existsSync(bin) };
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
      const to = cmd.to ? writableTargetPath(cmd.to) : '';
      const s = await lstat(full);
      if (s.isSymbolicLink() || s.isFile()) return { ok: true, path: full, ...(to ? { to } : {}), kind: 'file', size: s.size };
      const found = [];
      const complete = await walk([full], FACTS_MS, (dir, e) => {
        if (e.isFile()) found.push(path.join(dir, e.name));
        return '';
      });
      const sizes = await Promise.all(found.slice(0, 5000).map((f) => stat(f).then((x) => x.size, () => 0)));
      return { ok: true, path: full, ...(to ? { to } : {}), kind: 'folder', files: found.length, size: sizes.reduce((a, b) => a + b, 0), complete: complete && found.length <= 5000 };
    }
    case 'open': {
      const full = localPath(cmd.path);
      if (!existsSync(full)) throw new Error(`${full} is not there.`);
      await tools.open(full);
      return { ok: true, path: full };
    }
    case 'move': {
      const from = changeablePath(cmd.path);
      const to = writableTargetPath(cmd.to);
      if (lstatSync(to, { throwIfNoEntry: false })) throw new Error(`There is already something at ${to}.`);
      if (path.parse(from).root.toLowerCase() !== path.parse(to).root.toLowerCase()) throw new Error('Moving to another drive is not possible yet, only within the same drive.');
      await rename(from, to);
      return { ok: true, path: from, to };
    }
    case 'delete': {
      const full = changeablePath(cmd.path);
      await (tools.recycle || recycle)(full);
      return { ok: true, path: full, done: !existsSync(full) };
    }
    case 'temp': {
      const { folder, old } = await oldTemp(tools);
      return { ok: true, path: folder, ...sumOf(old) };
    }
    case 'clear_temp':
      return clearTemp(tools);
    case 'download':
      return saveDocument(cmd, tools.downloads || path.join(os.homedir(), 'Downloads'), Boolean(tools.allowLocal));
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

function winCmd(bin, args) {
  if (!WINDOWS) return [bin, args];
  if (/\.(exe|com)$/i.test(bin)) return [bin, args];
  const quoted = [bin, ...args].map((a) => (/[\s"&|<>^]/.test(a) ? `"${String(a).replace(/"/g, '""')}"` : a)).join(' ');
  return ['cmd.exe', ['/d', '/s', '/c', `"${quoted}"`]];
}

const ENGINES = {
  opencode: {
    name: 'OpenCode',
    installed: () => (OPENCODE_BIN ? existsSync(OPENCODE_BIN) : onPath('opencode')),
    command: () => winCmd(OPENCODE_BIN || 'opencode', ['acp']),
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
    command: () => winCmd(existsSync(AGY) ? AGY : 'agy', ['acp', '--include-default-customizations=false']),
    env: {},
    keep: () => true,
    free: () => false,
  },
};

const AGY_TOP_GEMINI = ['gemini-4-neon', 'gemini-4-carbon', 'gemini-helium', 'gemini-4-hydrogen'];
const agyRank = (id) => {
  const i = AGY_TOP_GEMINI.indexOf(String(id || ''));
  return i >= 0 ? i : AGY_TOP_GEMINI.length;
};
const MODEL_PROBE_MS = 45_000;

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} took too long to respond.`)), ms);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}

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
      try {
        if (msg.params?.sessionId && msg.params?.update) handlers(msg.params.sessionId)?.onUpdate(msg.params.update);
      } catch {
        /* malformed update */
      }
    } else if (msg.method === 'session/request_permission') {
      try {
        const outcome = (msg.params?.sessionId && (await handlers(msg.params.sessionId)?.onPermission(msg.params))) || { outcome: 'cancelled' };
        if (msg.id != null) write({ id: msg.id, result: { outcome } });
      } catch {
        if (msg.id != null) write({ id: msg.id, result: { outcome: { outcome: 'cancelled' } } });
      }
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
      const [bin, binArgs] = typeof command === 'function' ? command() : command;
      mkdirSync(dir, { recursive: true });
      const child = spawn(bin, binArgs, { cwd: dir, env: { ...process.env, ...env }, windowsHide: true, windowsVerbatimArguments: bin === 'cmd.exe' });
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
          e = await withTimeout(engine(id), MODEL_PROBE_MS, spec.name);
          const state = await withTimeout(newSession(e), MODEL_PROBE_MS, spec.name);
          sessionId = state?.sessionId;
          const models = valuesOf(optionOf(state, 'model'))
            .filter((o) => spec.keep(o.value))
            .map((o) => ({ id: o.value, name: String(o.name || o.value).replace(/^opencode\//i, ''), free: spec.free(o.value) }));
          if (id === 'agy') models.sort((a, b) => agyRank(a.id) - agyRank(b.id));
          return { id, name: spec.name, models };
        } catch (err) {
          stopEngine(id);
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
      let state;
      try {
        state = await newSession(e);
      } catch (err) {
        if (!e.acp.closed) throw err;
        // Cached ACP child closed between runs: spawn one fresh process transparently.
        stopEngine(cmd.engine);
        e = await engine(cmd.engine);
        state = await newSession(e);
      }
      sessionId = state.sessionId;
      const set = (option, value) =>
        option && value && option.currentValue !== value ? e.acp.request('session/set_config_option', { sessionId, configId: option.id, value }) : null;
      const afterModel = (await set(optionOf(state, 'model'), cmd.model)) || state;
      const level = optionOf(afterModel, 'thought_level');
      await Promise.resolve(set(level, pickLevel(valuesOf(level).map((o) => o.value), cmd.effort))).catch(() => null);
      // "default" is the mode that asks before risky steps.
      const mode = optionOf(afterModel, 'mode');
      if (valuesOf(mode).some((o) => o.value === 'default')) await Promise.resolve(set(mode, 'default')).catch(() => null);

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
          const tc = toolCall || {};
          const opts = Array.isArray(options) ? options : [];
          sendTool(tc, 'in_progress');
          const requestId = crypto.randomUUID();
          const t = seen.get(tc.toolCallId) || tc;
          const detail = describeInput(t.rawInput) || (t.locations || []).map((l) => l.path).join('\n');
          out.push({ type: 'permission', requestId, title: t.title || 'run a step', detail: detail.slice(0, 6000) });
          return new Promise((resolve) => {
            run.permissions.set(requestId, (approved) => {
              run.permissions.delete(requestId);
              // Only ever "allow once": a lasting permission is yours to give inside the program itself.
              const option = opts.find((o) => o.kind === (approved ? 'allow_once' : 'reject_once'));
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
  try {
    rmSync(LOG, { force: true });
  } catch {
    /* previous tray bridge may still hold bridge.log open on Windows until 409 handoff */
  }
  const initialLen = existsSync(LOG) ? readFileSync(LOG, 'utf8').length : 0;
  let shown = initialLen;
  const log = openSync(LOG, 'a');
  const child = spawn(process.execPath, [SCRIPT, '--here', '--tray'], {
    cwd: HOME,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', log, log],
    env: { ...process.env, BOLBHAI_SERVER: SERVER, BOLBHAI_BRIDGE_TOKEN: TOKEN },
  });
  closeSync(log);
  const onInterrupt = () => {
    try { child.kill(); } catch { /* already gone */ }
    process.exit(130);
  };
  process.once('SIGINT', onInterrupt);
  let connected = false;
  for (let i = 0; i < 400; i += 1) { // two minutes: a free host may have to wake up first
    await sleep(300);
    const text = readFileSync(LOG, 'utf8');
    const fresh = text.slice(shown);
    process.stdout.write(fresh);
    shown = text.length;
    if (child.exitCode !== null) {
      process.off('SIGINT', onInterrupt);
      process.exit(1); // it has just said why
    }
    if (text.slice(initialLen).includes(CONNECTED)) {
      connected = true;
      break;
    }
  }
  process.off('SIGINT', onInterrupt);
  if (!connected) {
    try { child.kill(); } catch { /* already gone */ }
    console.error('Timed out waiting for the background bridge to connect.');
    process.exit(1);
  }
  console.log('\nYou can close this window and the browser: Karjak stays on this PC as a small round K above your other windows.');
  console.log('Click it to give an order. Right-click it to hide or close it, or to let it start with Windows.');
  process.exit(0);
}

const TALK_MS = 30 * 60_000; // after that long, the next order begins a new chat

/** Markdown as plain text, because the round window shows nothing else. */
const plainText = (text, server) =>
  text
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, name, to) => `${name} (${to.startsWith('/') ? server : ''}${to})`)
    .replace(/^#{1,6} +/gm, '')
    .replace(/(\*\*|__|`)(.+?)\1/g, '$2')
    .trim();

/**
 * The talk in the round window: what the user writes there goes to BolBhai as in the chat, and show(what, text) tells
 * what comes back: 'work' (the step now), 'ask' (needs a yes, with the word on the button) or 'say' (the answer).
 */
export function createTalk({ server, auth, show, timezone = '', now = Date.now }) {
  let chat = { id: undefined, at: 0 };
  let going = null;
  let question = '';
  const post = (route, body, signal) =>
    fetch(`${server}/api/bridge/${route}`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });

  async function* eventsOf(res) {
    let rest = '';
    const decoder = new TextDecoder();
    for await (const chunk of res.body) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n');
      rest = lines.pop();
      for (const line of lines) if (line.startsWith('data: ')) yield JSON.parse(line.slice(6));
    }
  }

  async function ask(message) {
    going?.abort(); // the newest order wins, as in the chat
    const mine = (going = new AbortController());
    question = '';
    if (now() - chat.at > TALK_MS) chat.id = undefined;
    show('work', 'I am on it…');
    const parts = ['']; // the last one is the answer, the others were said between the steps
    let problem = '';
    let ended = false;
    try {
      const send = () => post('ask', { message, conversationId: chat.id, ...(timezone && { timezone }) }, mine.signal);
      let res = await send();
      if (res.status === 404 && chat.id) {
        chat.id = undefined; // the user has deleted that chat
        res = await send();
      }
      if (!res.ok) {
        const { error } = await res.json().catch(() => ({}));
        return show('say', error || `BolBhai answered with an error (${res.status}). Please try again.`);
      }
      let streamedAt = -Infinity;
      let shownText = '';
      const pushStream = () => {
        const live = plainText(parts.at(-1), server);
        if (!live || live === shownText) return;
        const t = now();
        if (shownText && t - streamedAt < 90) return;
        streamedAt = t;
        shownText = live;
        show('stream', live);
      };
      for await (const e of eventsOf(res)) {
        if (mine !== going) return undefined;
        if (e.type === 'meta') chat.id = e.conversationId;
        else if (e.type === 'delta') {
          parts[parts.length - 1] += e.text;
          pushStream();
        } else if (e.type === 'tool_start') {
          if (parts.at(-1).trim()) parts.push('');
          shownText = '';
          streamedAt = -Infinity;
          show('work', e.label || 'I am on it…');
        } else if (e.type === 'status') show('work', e.message);
        else if (e.type === 'approval_required') {
          question = e.token;
          shownText = '';
          streamedAt = -Infinity;
          show('ask', [e.title, e.detail].filter(Boolean).join('\n\n'), e.done || 'Yes');
        } else if (e.type === 'approval_resolved') {
          question = '';
          shownText = '';
          streamedAt = -Infinity;
          show('work', 'I am on it…');
        } else if (e.type === 'error') problem = e.message;
        else if (e.type === 'done') ended = true;
      }
      if (!ended) throw new Error('broken off');
      chat.at = now();
      const said = parts.findLast((p) => p.trim()) || problem || 'Done.';
      show('say', plainText(problem && said !== problem ? `${said}\n\n${problem}` : said, server));
    } catch {
      if (mine === going) show('say', 'The connection to BolBhai broke off. The answer may still be in your chats there.');
    } finally {
      if (mine === going) {
        going = null;
        question = '';
      }
    }
    return undefined;
  }

  return {
    ask,
    /** What the user said into the microphone, a WAV file in base64: written down by BolBhai, then taken as the order. */
    async voice(audio) {
      let text = '';
      let handled = false;
      const t0 = now();
      try {
        console.log(`  🎙 transcribing voice (${Math.round((String(audio || '').length * 3) / 4096)} KB)…`);
        const res = await post('transcribe', { audio, languages: ['en', 'bn', 'hi'] }, AbortSignal.timeout(95_000)); // the server may try two models
        const said = await res.json().catch(() => ({}));
        if (!res.ok) {
          console.log(`  ✗ voice transcribe HTTP ${res.status} (${now() - t0}ms): ${said.error || ''}`);
          handled = true;
          return show('voice_ready', said.error || `Your words could not be written down (${res.status}). Try again or type below.`);
        }
        text = String(said.text || '').trim().slice(0, 4000);
      } catch (err) {
        console.log(`  ✗ voice transcribe error (${now() - t0}ms): ${err?.message || err}`);
        handled = true;
        return show('voice_ready', 'Could not reach BolBhai to write down your words. Check your connection or type below.');
      } finally {
        if (!handled && !text) show('voice_ready', 'I did not hear any words. Press Speak and say your order, a little closer to the microphone.');
      }
      if (!text) {
        console.log(`  🎙 no speech detected (${now() - t0}ms)`);
        return undefined;
      }
      console.log(`  🎙 heard (${text.length} chars, ${now() - t0}ms)`);
      handled = true;
      show('voice_heard', text);
      return ask(text);
    },
    async answer(yes) {
      if (!question) return;
      const token = question;
      question = '';
      show('work', 'I am on it…');
      await post('confirm', { token, approved: yes }).catch(() => {});
    },
    async stop() {
      const mine = going;
      going = null;
      question = '';
      mine?.abort();
      await post('stop', { reason: 'Stopped in the round window' }).catch(() => {});
      show('say', 'Stopped.');
    },
    page: () => `${server}${chat.id ? `/app/c/${chat.id}` : '/app'}`,
  };
}

const CONNECTED = '✓ Connected. Waiting for actions…';

const connection = connectionStore(SAVED, { server: SERVER, token: TOKEN });

/** Started with Windows, but nothing is connected any more: it does not start again. Connecting again before that keeps the entry. */
function dropStartEntry() {
  if (WINDOWS && !argv.length) spawnSync('reg', ['delete', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'BolBhai', '/f'], { windowsHide: true, stdio: 'ignore' });
}

async function main() {
  if (!SERVER || !TOKEN) {
    dropStartEntry();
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
  let run = null;
  let talk = null;
  let show = () => {}; // in the round window
  if (android) {
    const serial = flag('android');
    backend = await androidBackend(serial && !serial.startsWith('--') ? serial : '');
  } else if (WINDOWS) {
    let lastEsc = 0;
    const onEsc = () => {
      const now = Date.now();
      if (now - lastEsc < 800) {
        run?.stop();
        sendStop('Esc pressed twice');
      }
      lastEsc = now;
    };
    const does = {
      ASK: (text) => talk.ask(text),
      VOICE: (wav) => talk.voice(wav),
      YES: () => talk.answer(true),
      NO: () => talk.answer(false),
      STOP: () => { run?.stop(); return talk.stop(); },
      OPEN: () => native.call(`open ${b64(talk.page())}`),
    };
    const tray = TRAY ? { startCommand: `"${process.execPath}" "${SCRIPT}"`, onQuit: () => shutdown(), onTalk: (what, text) => Promise.resolve(does[what](text)).catch((err) => console.log(`  ✗ ${err.message}`)) } : {};
    const native = steadyNative((onExit) => startNative(onEsc, onExit, tray));
    if (TRAY) {
      show = (what, text = '', word = '') => void native.call(`orb ${what} ${b64(text)} ${b64(word)}`).catch(() => {});
      talk = createTalk({ server: SERVER, auth, show, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || '' });
    }
    backend = windowsBackend(native, await native.ready);
  } else if (process.platform === 'darwin') {
    backend = await macBackend();
  } else {
    backend = await linuxBackend();
  }
  run = createRunner(backend, () => sendStop(android ? 'You touched the screen' : 'You moved the mouse'));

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
  const takeover = android ? "touch the phone's screen while it acts" : WINDOWS ? 'press Esc twice' : 'move your mouse while it acts';
  console.log(`Stop: ${takeover}${TRAY ? '' : ', or press Ctrl+C here'}.\n`);

  /** Marks on the screen, or a part of it seen large. */
  const look = async (cmd) => {
    if (cmd.action === 'clear_marks') {
      await backend.clearMarks?.();
      return { ok: true };
    }
    if (!backend[cmd.action]) throw new Error('This device cannot do that.');
    if (cmd.action === 'draw') {
      await backend.draw(cmd.marks || [], Math.max(1000, Math.min(120_000, Number(cmd.ms) || 20_000)));
      return { ok: true };
    }
    const at = (n, size) => Math.round((Math.max(0, Math.min(1000, Number(n) || 0)) / 1000) * size);
    const area = [at(cmd.x, screen.width), at(cmd.y, screen.height), Math.max(40, at(cmd.width, screen.width)), Math.max(30, at(cmd.height, screen.height))];
    return { ok: true, ...(await backend.zoom(...area)) };
  };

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
  // live: it takes several steps at once, drags, and ends a command in the middle. marks: it can draw on its screen.
  // settings: what it can read or change on the device itself.
  const tz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } })();
  const geo = await backend.geo?.().catch(() => null);
  const geoParams = `${tz ? `&tz=${encodeURIComponent(tz)}` : ''}${geo ? `&lat=${geo.lat}&lon=${geo.lon}${geo.accuracy > 0 ? `&acc=${geo.accuracy}` : ''}` : ''}`;
  const query = `screen=${screen.width}x${screen.height}&platform=${backend.platform}&version=${VERSION}&agents=${android ? 0 : 1}&files=${android ? 0 : 1}&steady=1&live=1&marks=${backend.draw ? 1 : 0}&still=${backend.still ? 1 : 0}&settings=${Object.keys(backend.settings).join(',')}&monitors=${screen.monitors || 1}&boot=${crypto.randomUUID()}${geoParams}`;
  let backoff = 1000;
  let announced = false;
  let work = Promise.resolve();
  while (!stopping) {
    try {
      const res = await fetch(`${SERVER}/api/bridge/poll?${query}`, { headers: auth, signal: AbortSignal.timeout(40000) });
      if (res.status === 401) {
        console.error('BolBhai rejected the pairing token. Generate a new command in BolBhai and run it again.');
        if (TRAY) connection.forget();
        return shutdown();
      }
      if (res.status === 409) {
        console.error('This device has been connected again, so this older connection ends.');
        return shutdown();
      }
      if (!res.ok && res.status !== 204) throw new Error(`HTTP ${res.status}`);
      if (!announced) {
        if (TRAY) connection.keep();
        console.log(CONNECTED);
        show('on');
        announced = true;
      }
      backoff = 1000;
      if (res.status === 204) continue;
      const cmd = await res.json();
      if (cmd.action === 'take_back') {
        run.takeBack(cmd.of);
        continue;
      }
      if (cmd.action === 'draw' || cmd.action === 'zoom' || cmd.action === 'clear_marks') {
        // Beside the steps: it changes nothing on the device.
        look(cmd)
          .catch((err) => ({ ok: false, error: err.message }))
          .then((out) => post('result', { id: cmd.id, ...out }))
          .catch((err) => console.log(`  ✗ could not report back (${err.message})`));
        continue;
      }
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
      if (!cmd.remote || cmd.action !== 'screenshot') console.log(`→ ${cmd.steps ? cmd.steps.map((s) => s.action).join(', ') : cmd.action}${cmd.remote ? ' (you, from BolBhai)' : ''}${label ? ` — ${label}` : ''}`);
      work = work.then(() => step(cmd)); // one after the other
    } catch (err) {
      if (stopping) break;
      if (backoff === 1000) console.log(`… connection problem (${err.message}); trying again until it works`);
      show('off');
      announced = false;
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 15000);
    }
  }
}

export { VERSION };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
