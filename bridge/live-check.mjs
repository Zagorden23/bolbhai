#!/usr/bin/env node
// Strictly read-only live self-check for BolBhai's local device bridge (bridge/bolbhai-bridge.mjs).
// Never moves the mouse, clicks, types, opens apps, or mutates OS settings; discards screenshots in memory.
//   node bridge/live-check.mjs [--json]
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  VERSION,
  linuxBackend,
  macBackend,
  matchApp,
  startNative,
  steadyNative,
  windowsBackend,
} from './bolbhai-bridge.mjs';
import {
  describeMeasuredSettings,
  misclickedHit,
  wrongWindowOpened,
} from '../server/src/services/deviceSettings.js';

const READABLE_SETTINGS = ['volume', 'mute', 'brightness', 'dark_mode', 'wifi', 'bluetooth', 'battery'];

function cleanName(name) {
  return String(name || '')
    .replace(/\s*-\s*\d+\s+running\s+windows?\b/i, '')
    .replace(/\s+\bpinned\b$/i, '')
    .trim();
}

function validBox(item) {
  return (
    Number.isFinite(item?.x) &&
    Number.isFinite(item?.y) &&
    Number.isFinite(item?.w) &&
    Number.isFinite(item?.h) &&
    item.x >= 0 &&
    item.x <= 1000 &&
    item.y >= 0 &&
    item.y <= 1000 &&
    item.w > 0 &&
    item.h > 0 &&
    Number.isFinite(item?.cx) &&
    Number.isFinite(item?.cy) &&
    item.cx >= 0 &&
    item.cx <= 1000 &&
    item.cy >= 0 &&
    item.cy <= 1000
  );
}

async function runCheck(name, fn) {
  const t0 = performance.now();
  try {
    const out = await fn();
    return { name, ok: out?.ok !== false, skipped: Boolean(out?.skipped), detail: out?.detail || '', data: out?.data, ms: Math.round(performance.now() - t0) };
  } catch (err) {
    return { name, ok: false, skipped: false, detail: String(err?.message || err), ms: Math.round(performance.now() - t0) };
  }
}

/**
 * Runs 10 read-only checks against an initialized bridge backend (Windows, macOS, Linux, or a mock).
 * Returns `{ version, platform, passed, failed, skipped, total, ok, checks }`.
 */
export async function runLiveChecks(backend, { native = null, platform = backend?.platform || process.platform } = {}) {
  const checks = [];
  let taskbarItems = [];

  checks.push(await runCheck('screen', async () => {
    const s = backend?.screen;
    const ok = Number.isFinite(s?.width) && s.width > 0 && Number.isFinite(s?.height) && s.height > 0;
    return { ok, detail: ok ? `${s.width}x${s.height}${s.monitors ? ` (${s.monitors} monitor${s.monitors === 1 ? '' : 's'})` : ''}` : `invalid screen: ${JSON.stringify(s)}` };
  }));

  checks.push(await runCheck('focus', async () => {
    const info = backend?.focusInfo
      ? await backend.focusInfo()
      : { app: backend?.focusApp ? await backend.focusApp() : '', title: '' };
    const ok = typeof info?.app === 'string' && typeof info?.title === 'string';
    return { ok, detail: info.app ? `${info.app}${info.title ? ` — ${info.title.slice(0, 60)}` : ''}` : '(no foreground window reported)' };
  }));

  checks.push(await runCheck('taskbar', async () => {
    if (!backend?.taskbar) return { ok: true, skipped: true, detail: `taskbar UIA not used on ${platform}` };
    taskbarItems = await backend.taskbar();
    const ok = Array.isArray(taskbarItems) && taskbarItems.length > 0 && taskbarItems.every(validBox);
    const sample = taskbarItems.slice(0, 5).map((i) => cleanName(i.name) || i.name).join(', ');
    return { ok, detail: `${taskbarItems.length} icons${sample ? ` (${sample}${taskbarItems.length > 5 ? ', …' : ''})` : ''}` };
  }));

  checks.push(await runCheck('find_ui', async () => {
    if (!backend?.findUi) return { ok: true, skipped: true, detail: `findUi not used on ${platform}` };
    const seed = cleanName(taskbarItems.find((i) => cleanName(i.name).length >= 3)?.name) || 'Start';
    const hits = await backend.findUi(seed);
    const ok = Array.isArray(hits) && hits.length > 0 && hits.every(validBox);
    return { ok, detail: `query "${seed}" -> ${hits.length} hit${hits.length === 1 ? '' : 's'}${hits[0] ? ` (${hits[0].role} "${hits[0].name}" @ ${hits[0].cx},${hits[0].cy})` : ''}` };
  }));

  checks.push(await runCheck('app_catalog', async () => {
    if (!native?.call) return { ok: true, skipped: true, detail: `native Start/AppsFolder catalog check is Windows-only` };
    const raw = Buffer.from(await native.call('apps'), 'base64').toString('utf8');
    const apps = raw
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [name = '', id = ''] = line.split('\t');
        return { name, id };
      })
      .filter((a) => a.name && a.id);
    if (!apps.length) return { ok: false, detail: 'catalog returned 0 apps' };
    const probes = ['notepad', 'calculator', 'settings', 'file explorer'];
    const matched = probes.map((p) => [p, matchApp(p, apps)?.name || null]).filter(([, got]) => got);
    // Verify .lnk / AppsFolder preference over .url on a synthetic tie alongside the live catalog.
    const pref = matchApp('YouTube app', [
      { name: 'YouTube', id: 'C:\\Users\\Public\\Desktop\\YouTube.url' },
      { name: 'YouTube', id: 'shell:AppsFolder\\YouTube_app!App' },
    ]);
    const ok = apps.length > 0 && matched.length >= 2 && pref?.id === 'shell:AppsFolder\\YouTube_app!App';
    return { ok, detail: `${apps.length} entries; matched ${matched.map(([q, g]) => `${q}->${g}`).join(', ')}` };
  }));

  checks.push(await runCheck('installed_apps', async () => {
    if (!backend?.installedApps) return { ok: true, skipped: true, detail: `installedApps not used on ${platform}` };
    const all = await backend.installedApps('');
    if (!Array.isArray(all) || !all.length) return { ok: false, detail: '0 installed apps returned' };
    const probe = all[0].name;
    const hit = await backend.installedApps(probe);
    const miss = await backend.installedApps('__bolbhai_nonexistent_app_xyz__');
    const ok = hit.length >= 1 && miss.length === 0;
    return { ok, detail: `${all.length} installed; filter "${probe.slice(0, 32)}" -> ${hit.length}, nonsense -> ${miss.length}` };
  }));

  checks.push(await runCheck('settings_read', async () => {
    const measured = [];
    const errors = [];
    for (const key of READABLE_SETTINGS) {
      const handler = backend?.settings?.[key];
      if (!handler?.get) continue;
      try {
        const now = await handler.get();
        if (now !== '' && now != null && !(typeof now === 'number' && Number.isNaN(now))) {
          measured.push({ setting: key, now });
        }
      } catch (err) {
        if (key !== 'brightness' && key !== 'battery') errors.push(`${key}: ${err?.message || err}`);
      }
    }
    const byName = Object.fromEntries(measured.map((m) => [m.setting, m.now]));
    const volOk = !backend?.settings?.volume?.get || (typeof byName.volume === 'number' && byName.volume >= 0 && byName.volume <= 100);
    const muteOk = !backend?.settings?.mute?.get || byName.mute === 'on' || byName.mute === 'off';
    const ok = errors.length === 0 && volOk && muteOk && measured.length > 0;
    return {
      ok,
      detail: errors.length ? `errors: ${errors.join('; ')}` : describeMeasuredSettings(measured) || 'no readable settings',
    };
  }));

  checks.push(await runCheck('geo', async () => {
    if (!backend?.geo) return { ok: true, skipped: true, detail: `geo not supported on ${platform}` };
    const g = await backend.geo();
    if (!g) return { ok: true, detail: 'unavailable (Location Services off or no fix)' };
    const ok = Number.isFinite(g.lat) && g.lat >= -90 && g.lat <= 90 && Number.isFinite(g.lon) && g.lon >= -180 && g.lon <= 180;
    return { ok, detail: `${g.lat.toFixed(4)}, ${g.lon.toFixed(4)}${g.accuracy ? ` (±${Math.round(g.accuracy)}m)` : ''}` };
  }));

  checks.push(await runCheck('screenshot', async () => {
    const shot = await backend.screenshot();
    const ok = typeof shot?.image === 'string' && shot.image.startsWith('data:image/') && shot.width > 0 && shot.height > 0;
    const kb = ok ? Math.round((shot.image.length * 3) / 4 / 1024) : 0;
    return { ok, detail: ok ? `${shot.width}x${shot.height} (~${kb} KB in-memory, not saved)` : 'invalid screenshot payload' };
  }));

  checks.push(await runCheck('anti_hallucination_guards', async () => {
    // Pick two distinct real adjacent taskbar icons when available so the misclick guard is proven on live names.
    let iconA = 'YouTube pinned';
    let iconB = 'WhatsApp pinned';
    for (let i = 0; i + 1 < taskbarItems.length; i += 1) {
      const a = cleanName(taskbarItems[i].name);
      const b = cleanName(taskbarItems[i + 1].name);
      if (a && b && a.toLowerCase() !== b.toLowerCase() && misclickedHit([{ step: 1, role: 'Button', wanted: a, name: b }])) {
        iconA = taskbarItems[i].name;
        iconB = taskbarItems[i + 1].name;
        break;
      }
    }
    const exactOk = misclickedHit([{ step: 1, role: 'Button', wanted: iconA, name: iconA }]) === null;
    const neighborCaught = misclickedHit([{ step: 1, role: 'Button', wanted: iconA, name: iconB }]) !== null;
    const wrongBrowser = wrongWindowOpened('YouTube app', { frontmostApp: 'chrome', frontmostTitle: 'New Tab - Google Chrome' }) !== null;
    const rightApp = wrongWindowOpened('YouTube app', { frontmostApp: 'msedge_proxy', frontmostTitle: 'YouTube' }) === null;
    const ok = exactOk && neighborCaught && wrongBrowser && rightApp;
    return { ok, detail: `exact "${cleanName(iconA)}" ok, neighbor "${cleanName(iconB)}" rejected, browser-vs-app guard active` };
  }));

  const passed = checks.filter((c) => c.ok && !c.skipped).length;
  const skipped = checks.filter((c) => c.skipped).length;
  const failed = checks.filter((c) => !c.ok).length;
  return { version: VERSION, platform, passed, failed, skipped, total: checks.length, ok: failed === 0, checks };
}

async function main() {
  const asJson = process.argv.includes('--json');
  let native = null;
  let backend = null;
  try {
    if (process.platform === 'win32') {
      native = steadyNative((onExit) => startNative(() => {}, onExit));
      backend = windowsBackend(native, await native.ready);
    } else if (process.platform === 'darwin') {
      backend = await macBackend();
    } else {
      backend = await linuxBackend();
    }
    const report = await runLiveChecks(backend, { native, platform: process.platform });
    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`BolBhai Bridge ${report.version} read-only live check (${report.platform})`);
      for (const c of report.checks) {
        const tag = c.skipped ? 'SKIP' : c.ok ? 'PASS' : 'FAIL';
        console.log(`  [${tag}] ${c.name.padEnd(26)} ${c.detail} (${c.ms}ms)`);
      }
      console.log(`Result: ${report.passed}/${report.total - report.skipped} passed${report.skipped ? `, ${report.skipped} skipped` : ''}, ${report.failed} failed`);
    }
    process.exitCode = report.ok ? 0 : 1;
  } finally {
    try { backend?.stop?.(); } catch { /* ignore shutdown error */ }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`Bridge live check failed: ${err?.message || err}`);
    process.exit(1);
  });
}
