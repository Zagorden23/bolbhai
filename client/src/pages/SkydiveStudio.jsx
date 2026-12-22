import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  AppWindow,
  BookmarkPlus,
  Check,
  Copy,
  Download,
  Eraser,
  Eye,
  EyeOff,
  Gauge,
  History,
  Laptop,
  Layers,
  Loader2,
  Mic,
  MicOff,
  MonitorOff,
  MonitorUp,
  MousePointerClick,
  Play,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Unplug,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react';
import SkydiveOverlay from '../components/SkydiveOverlay.jsx';
import CompanionCursor from '../components/CompanionCursor.jsx';
import VoiceWaveform from '../components/VoiceWaveform.jsx';
import Message from '../components/Message.jsx';
import ArtifactModal from '../components/ArtifactModal.jsx';
import { useApp } from '../context/AppContext.jsx';
import { api, streamChat } from '../lib/api.js';
import { cn, formatDuration, localTimezone, speakText, timeAgo } from '../lib/utils.js';

const BUILTIN_SANDBOX_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>BolBhai Live Interactive Stage</title>
<style>
  :root { --bg:#0d1018; --card:#141926; --text:#eef2ff; --muted:#93a0b8; --accent:#ffb347; --border:rgba(255,255,255,.1); }
  body.light { --bg:#f5f7fb; --card:#ffffff; --text:#101524; --muted:#56627a; --accent:#d97706; --border:rgba(15,23,42,.12); }
  * { box-sizing:border-box; font-family:Inter,system-ui,sans-serif; }
  body { margin:0; padding:18px; background:var(--bg); color:var(--text); transition:background .2s,color .2s; }
  .top { display:flex; align-items:center; justify-content:space-between; gap:10px; margin-bottom:16px; flex-wrap:wrap; }
  .brand { font-weight:800; font-size:16px; display:flex; align-items:center; gap:8px; }
  .badge { font-size:11px; padding:3px 8px; border-radius:999px; background:rgba(255,179,71,.16); color:var(--accent); font-weight:700; }
  .controls { display:flex; gap:8px; flex-wrap:wrap; }
  button, input, select { font:inherit; border-radius:9px; border:1px solid var(--border); background:var(--card); color:var(--text); padding:7px 11px; }
  button { cursor:pointer; font-weight:600; }
  button.primary { background:var(--accent); color:#120e07; border-color:transparent; }
  .grid { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:10px; margin-bottom:14px; }
  .stat { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:12px; }
  .stat strong { display:block; font-size:20px; }
  .stat span { font-size:12px; color:var(--muted); }
  .panel { background:var(--card); border:1px solid var(--border); border-radius:13px; padding:14px; }
  .row { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:9px 10px; border-radius:9px; border:1px solid var(--border); margin-top:8px; }
  .row.done span.title { text-decoration:line-through; opacity:.6; }
  .add-form { display:flex; gap:8px; margin-top:12px; }
  .add-form input { flex:1; }
  .pill { font-size:11px; padding:2px 8px; border-radius:999px; background:rgba(92,225,255,.14); color:#5ce1ff; }
</style>
</head>
<body>
  <div class="top">
    <div class="brand">Live Operations Board <span class="badge" id="themeBadge">Dark Mode</span></div>
    <div class="controls">
      <input id="searchTasks" placeholder="Filter tasks..." />
      <select id="priorityFilter">
        <option value="all">All priorities</option>
        <option value="high">High priority</option>
        <option value="normal">Normal priority</option>
      </select>
      <button id="toggleThemeBtn" type="button">Toggle Light/Dark</button>
    </div>
  </div>
  <div class="grid">
    <div class="stat"><strong id="totalCount">3</strong><span>Total tasks</span></div>
    <div class="stat"><strong id="openCount">2</strong><span>Open tasks</span></div>
    <div class="stat"><strong id="doneCount">1</strong><span>Completed</span></div>
  </div>
  <div class="panel">
    <strong>Active Sprint Queue</strong>
    <div id="taskList"></div>
    <form class="add-form" id="addForm">
      <input id="newTaskInput" placeholder="Add a new task item..." />
      <button id="addTaskBtn" type="submit" class="primary">Add Task</button>
    </form>
  </div>
  <script>
    const tasks = [
      { id: 1, title: 'Audit API latency under load', priority: 'high', done: false },
      { id: 2, title: 'Publish Q4 investor metrics deck', priority: 'high', done: false },
      { id: 3, title: 'Verify Brevo transactional email SPF', priority: 'normal', done: true },
    ];
    function render() {
      const q = document.getElementById('searchTasks').value.trim().toLowerCase();
      const pf = document.getElementById('priorityFilter').value;
      const list = document.getElementById('taskList');
      list.innerHTML = '';
      const filtered = tasks.filter((t) => (!q || t.title.toLowerCase().includes(q)) && (pf === 'all' || t.priority === pf));
      for (const t of filtered) {
        const div = document.createElement('div');
        div.className = 'row' + (t.done ? ' done' : '');
        div.innerHTML = '<span class="title">' + t.title + '</span><div style="display:flex;gap:8px;align-items:center"><span class="pill">' + t.priority + '</span><button type="button" data-toggle="' + t.id + '">' + (t.done ? 'Reopen' : 'Complete') + '</button></div>';
        div.querySelector('button').onclick = () => { t.done = !t.done; render(); };
        list.appendChild(div);
      }
      document.getElementById('totalCount').textContent = tasks.length;
      document.getElementById('openCount').textContent = tasks.filter((t) => !t.done).length;
      document.getElementById('doneCount').textContent = tasks.filter((t) => t.done).length;
    }
    document.getElementById('searchTasks').oninput = render;
    document.getElementById('priorityFilter').onchange = render;
    document.getElementById('toggleThemeBtn').onclick = () => {
      const light = document.body.classList.toggle('light');
      document.getElementById('themeBadge').textContent = light ? 'Light Mode' : 'Dark Mode';
    };
    document.getElementById('addForm').onsubmit = (e) => {
      e.preventDefault();
      const inp = document.getElementById('newTaskInput');
      const v = inp.value.trim();
      if (!v) return;
      tasks.unshift({ id: Date.now(), title: v, priority: 'high', done: false });
      inp.value = '';
      render();
    };
    render();
  </script>
</body>
</html>`;

const BRIDGE_SCRIPT = `<script>
(function(){
  if (window.__BB_BRIDGE__) return;
  window.__BB_BRIDGE__ = true;
  function selectorFor(el) {
    if (el.id) return '#' + el.id;
    const tag = el.tagName.toLowerCase();
    const attr = el.getAttribute('data-toggle') || el.getAttribute('name') || el.getAttribute('aria-label');
    if (attr) return tag + '[aria-label="' + attr + '"], ' + tag + '[name="' + attr + '"], ' + tag + '[data-toggle="' + attr + '"]';
    return tag;
  }
  function reportDom() {
    const W = Math.max(1, window.innerWidth);
    const H = Math.max(1, window.innerHeight);
    const nodes = Array.from(document.querySelectorAll('button, input, select, textarea, a[href], [role="button"]')).slice(0, 32);
    const items = nodes.map((el) => {
      const r = el.getBoundingClientRect();
      return {
        tag: el.tagName.toLowerCase(),
        type: el.getAttribute('type') || '',
        label: (el.innerText || el.getAttribute('placeholder') || el.getAttribute('aria-label') || el.value || '').trim().slice(0, 70),
        selector: selectorFor(el),
        x: Math.round(((r.left + r.width / 2) / W) * 1000),
        y: Math.round(((r.top + r.height / 2) / H) * 1000),
        w: Math.round((r.width / W) * 1000),
        h: Math.round((r.height / H) * 1000),
      };
    }).filter((it) => it.w > 0 && it.h > 0);
    parent.postMessage({ type: 'bb:dom-snapshot', title: document.title || 'Sandbox App', elements: items }, '*');
  }
  window.addEventListener('message', (ev) => {
    const d = ev.data || {};
    if (d.type === 'bb:request-dom') { reportDom(); return; }
    if (d.type !== 'bb:cursor-action') return;
    const act = d.cursorAction || {};
    const px = Math.round((Number(act.x || 500) / 1000) * window.innerWidth);
    const py = Math.round((Number(act.y || 500) / 1000) * window.innerHeight);
    let el = null;
    if (act.selector) {
      try { el = document.querySelector(act.selector); } catch {}
    }
    if (!el) el = document.elementFromPoint(px, py);
    if (act.action === 'scroll') {
      window.scrollBy({ top: Number(act.text) || 260, behavior: 'smooth' });
    } else if (el) {
      el.focus?.();
      if (act.action === 'click') {
        el.click?.();
      } else if (act.action === 'type') {
        if ('value' in el) {
          el.value = String(act.text || '');
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
      } else if (act.action === 'select') {
        if ('value' in el) {
          el.value = String(act.text || '');
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
      } else if (act.action === 'press') {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: String(act.text || 'Enter'), bubbles: true }));
        if (String(act.text || '').toLowerCase() === 'enter' && el.form) el.form.requestSubmit?.();
      }
    }
    setTimeout(reportDom, 160);
  });
  window.addEventListener('load', () => setTimeout(reportDom, 150));
  setTimeout(reportDom, 350);
  new MutationObserver(() => setTimeout(reportDom, 120)).observe(document.documentElement, { childList: true, subtree: true, attributes: true });
})();
</script>`;

function injectBridge(html) {
  const src = String(html || BUILTIN_SANDBOX_HTML);
  if (src.includes('</body>')) return src.replace('</body>', `${BRIDGE_SCRIPT}</body>`);
  return `${src}${BRIDGE_SCRIPT}`;
}

export default function SkydiveStudio() {
  const location = useLocation();
  const { user, meta, notify } = useApp();

  const [mode, setMode] = useState(location.state?.launchMode || 'act');
  const [speed, setSpeed] = useState(user?.prefs?.speedTier || 'fastest');
  const [guardMode, setGuardMode] = useState(user?.prefs?.guardMode !== false);
  const [voiceOut, setVoiceOut] = useState(Boolean(user?.prefs?.voiceOutput));
  const [dockTab, setDockTab] = useState('live');

  // Stage state: 'sandbox' | 'screen'
  const [stageSource, setStageSource] = useState('sandbox');
  const [visionHeld, setVisionHeld] = useState(Boolean(location.state?.visionHeld));
  const [screenActive, setScreenActive] = useState(false);
  const [screenStats, setScreenStats] = useState({ resolution: '', deltaPct: 0, framesSampled: 0 });

  // Interactive Sandbox state
  const [sandboxTitle, setSandboxTitle] = useState('BolBhai Live Interactive Stage');
  const [sandboxHtml, setSandboxHtml] = useState(BUILTIN_SANDBOX_HTML);
  const [libraryHtmlArtifacts, setLibraryHtmlArtifacts] = useState([]);
  const [selectedArtifactId, setSelectedArtifactId] = useState('builtin');
  const [domElements, setDomElements] = useState([]);

  // Overlays, Companion Cursor & Safety Confirmation Pill
  const [annotations, setAnnotations] = useState([]);
  const [cursor, setCursor] = useState({ visible: false, x: 500, y: 500, label: '', clicking: false, thinking: false });
  const [approval, setApproval] = useState(null);
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [approvalCountdown, setApprovalCountdown] = useState(0);

  // Conversation / Streaming
  const [conversationId, setConversationId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [statusNote, setStatusNote] = useState('');
  const [listening, setListening] = useState(false);
  const [artifactModal, setArtifactModal] = useState(null);

  // Flight Recorder Timeline & Routines
  const [timeline, setTimeline] = useState([]);
  const [timelineSummary, setTimelineSummary] = useState({ totalRuns: 0, totalOverlays: 0, totalApprovals: 0, totalBlocks: 0 });
  const [timelineFilter, setTimelineFilter] = useState('all');
  const [routines, setRoutines] = useState([]);
  const [routineForm, setRoutineForm] = useState({ name: '', prompt: '', description: '' });
  // Real desktop control through the paired bridge (bridge/bolbhai-bridge.mjs)
  const [desktop, setDesktop] = useState({ online: false, info: null });
  const [pairCommand, setPairCommand] = useState('');
  const [pairing, setPairing] = useState(false);
  const [desktopFrame, setDesktopFrame] = useState(null);

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const iframeRef = useRef(null);
  const prevPixelsRef = useRef(null);
  const abortRef = useRef(null);
  const recRef = useRef(null);
  const feedEndRef = useRef(null);
  const launchHandledRef = useRef(false);

  const bridgedSrcDoc = useMemo(() => injectBridge(sandboxHtml), [sandboxHtml]);

  useEffect(() => {
    document.title = 'Skydive Live · BolBhai';
    return () => {
      document.title = 'BolBhai — The autonomous AI workspace';
    };
  }, []);

  /* Load HTML library artifacts, timeline & routines */
  const refreshTimeline = useCallback(async (kind = timelineFilter) => {
    try {
      const data = await api.get(`/skydive/timeline?kind=${encodeURIComponent(kind)}&limit=80`);
      setTimeline(data.events || []);
      if (data.summary) setTimelineSummary(data.summary);
    } catch {
      /* best-effort */
    }
  }, [timelineFilter]);

  const refreshRoutines = useCallback(async () => {
    try {
      const data = await api.get('/skydive/routines');
      setRoutines(data.routines || []);
    } catch {
      /* best-effort */
    }
  }, []);

  const refreshHtmlArtifacts = useCallback(async () => {
    try {
      const data = await api.get('/artifacts?kind=html&limit=30');
      setLibraryHtmlArtifacts(data.artifacts || []);
    } catch {
      /* best-effort */
    }
  }, []);

  useEffect(() => {
    refreshHtmlArtifacts();
    refreshRoutines();
    refreshTimeline('all');
  }, [refreshHtmlArtifacts, refreshRoutines, refreshTimeline]);

  useEffect(() => {
    if (dockTab === 'timeline') refreshTimeline(timelineFilter);
    if (dockTab === 'routines') refreshRoutines();
  }, [dockTab, timelineFilter, refreshTimeline, refreshRoutines]);

  useEffect(() => {
    let alive = true;
    const check = () =>
      api
        .get('/bridge/status')
        .then((s) => {
          if (!alive) return;
          setDesktop(s);
          if (s.online) setPairCommand('');
        })
        .catch(() => {});
    check();
    const timer = setInterval(check, 5000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  const pairDesktop = async () => {
    setPairing(true);
    try {
      const { token } = await api.post('/bridge/pair', {});
      const origin = window.location.origin;
      setPairCommand(
        `irm "${origin}/api/bridge/script" -OutFile bolbhai-bridge.mjs; node bolbhai-bridge.mjs --server ${origin} --token ${token}`,
      );
    } catch (err) {
      notify(err.message || 'Could not create a pairing token.', 'error');
    } finally {
      setPairing(false);
    }
  };

  const unpairDesktop = async () => {
    try {
      await api.delete('/bridge/pair');
      setDesktop({ online: false, info: null });
      setPairCommand('');
      setDesktopFrame(null);
    } catch (err) {
      notify(err.message || 'Could not disconnect.', 'error');
    }
  };

  const copyPairCommand = () => {
    navigator.clipboard
      ?.writeText(pairCommand)
      .then(() => notify('Command copied. Paste it into PowerShell on this computer.', 'success'))
      .catch(() => notify('Copy failed — select the command and copy it manually.', 'error'));
  };

  /* Listen for live DOM snapshots from the sandbox iframe */
  useEffect(() => {
    const onMsg = (ev) => {
      const d = ev.data || {};
      if (d.type === 'bb:dom-snapshot' && Array.isArray(d.elements)) {
        setDomElements(d.elements);
        if (d.title) setSandboxTitle(d.title);
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);

  /* Keyboard shortcuts: Esc clears overlays, Ctrl+D voice/text flip */
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape' && annotations.length) {
        setAnnotations([]);
      } else if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        toggleVoice();
      }
    };
    const onStop = () => stopRun();
    const onVisionHeld = (ev) => setVisionHeld(Boolean(ev.detail?.held));
    window.addEventListener('keydown', onKey);
    window.addEventListener('bb:emergency-stop', onStop);
    window.addEventListener('bb:vision-held', onVisionHeld);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('bb:emergency-stop', onStop);
      window.removeEventListener('bb:vision-held', onVisionHeld);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [annotations.length, listening]);

  /* Approval countdown */
  useEffect(() => {
    if (!approval?.expiresAt) return undefined;
    const update = () => setApprovalCountdown(Math.max(0, Math.ceil((approval.expiresAt - Date.now()) / 1000)));
    update();
    const t = setInterval(update, 500);
    return () => clearInterval(t);
  }, [approval]);

  /* Change-gated live screen pixel-delta monitor */
  useEffect(() => {
    if (!screenActive || visionHeld) return undefined;
    const canvas = document.createElement('canvas');
    canvas.width = 96;
    canvas.height = 54;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const interval = setInterval(() => {
      const v = videoRef.current;
      if (!v || !v.videoWidth || !ctx) return;
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let deltaPct = 0;
      if (prevPixelsRef.current && prevPixelsRef.current.length === data.length) {
        let diff = 0;
        for (let i = 0; i < data.length; i += 4) {
          const d = Math.abs(data[i] - prevPixelsRef.current[i]) + Math.abs(data[i + 1] - prevPixelsRef.current[i + 1]) + Math.abs(data[i + 2] - prevPixelsRef.current[i + 2]);
          if (d > 38) diff += 1;
        }
        deltaPct = Math.round((diff / (canvas.width * canvas.height)) * 100);
      }
      prevPixelsRef.current = new Uint8ClampedArray(data);
      setScreenStats((prev) => ({
        resolution: `${v.videoWidth}×${v.videoHeight}`,
        deltaPct,
        framesSampled: prev.framesSampled + 1,
      }));
    }, 750);

    return () => clearInterval(interval);
  }, [screenActive, visionHeld]);

  /* Cleanup streams on unmount */
  useEffect(
    () => () => {
      abortRef.current?.abort();
      streamRef.current?.getTracks?.().forEach((t) => t.stop());
      try {
        recRef.current?.stop?.();
      } catch {
        /* ignore */
      }
    },
    [],
  );

  useEffect(() => {
    feedEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streaming]);

  /* Live Screen Share start / stop */
  const startScreenStream = async () => {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      notify('Live screen sharing requires a modern desktop browser (Chrome, Edge, Firefox).', 'warning');
      return;
    }
    try {
      streamRef.current?.getTracks?.().forEach((t) => t.stop());
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 15, max: 30 } },
        audio: false,
      });
      streamRef.current = stream;
      setStageSource('screen');
      setScreenActive(true);
      setVisionHeld(false);
      prevPixelsRef.current = null;
      const track = stream.getVideoTracks()[0];
      if (track) {
        track.onended = () => {
          setScreenActive(false);
          streamRef.current = null;
        };
      }
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
      });
      notify('Live screen vision connected — zero frame retention active.', 'success');
    } catch (err) {
      if (err?.name !== 'NotAllowedError' && err?.name !== 'AbortError') {
        notify(err?.message || 'Could not start live screen stream.', 'error');
      }
    }
  };

  const stopScreenStream = () => {
    streamRef.current?.getTracks?.().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setScreenActive(false);
    setScreenStats({ resolution: '', deltaPct: 0, framesSampled: 0 });
  };

  const captureLiveFrameDataUrl = () => {
    if (stageSource !== 'screen' || !screenActive || visionHeld) return null;
    const v = videoRef.current;
    if (!v || !v.videoWidth || !v.videoHeight) return null;
    const scale = Math.min(1, 1280 / v.videoWidth);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(v.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(v.videoHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
    return {
      dataUrl: canvas.toDataURL('image/jpeg', 0.78),
      resolution: `${canvas.width}x${canvas.height}`,
      deltaPct: screenStats.deltaPct,
    };
  };

  const loadSandboxArtifact = async (artifactId) => {
    setSelectedArtifactId(artifactId);
    setStageSource('sandbox');
    if (artifactId === 'builtin') {
      setSandboxHtml(BUILTIN_SANDBOX_HTML);
      setSandboxTitle('BolBhai Live Interactive Stage');
      return;
    }
    try {
      const data = await api.get(`/artifacts/${artifactId}`);
      if (data?.artifact?.content) {
        setSandboxHtml(data.artifact.content);
        setSandboxTitle(data.artifact.title || 'HTML Artifact');
      }
    } catch (err) {
      notify(err?.message || 'Could not load artifact into stage.', 'error');
    }
  };

  const stopRun = () => {
    abortRef.current?.abort();
    setStreaming(false);
    setStatusNote('');
    setApproval(null);
    setCursor((c) => ({ ...c, thinking: false, clicking: false }));
  };

  const toggleVoice = () => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      notify('Voice input is not supported in this browser. Try Chrome or Edge.', 'warning');
      return;
    }
    if (listening) {
      try {
        recRef.current?.stop();
      } catch {
        /* ignore */
      }
      setListening(false);
      return;
    }
    try {
      const rec = new SR();
      rec.lang = navigator.language || 'en-US';
      rec.interimResults = true;
      rec.continuous = false;
      const base = input.trim() ? `${input.trimEnd()} ` : '';
      let finalStr = '';
      rec.onresult = (ev) => {
        let interim = '';
        for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
          const t = ev.results[i][0]?.transcript || '';
          if (ev.results[i].isFinal) finalStr += t;
          else interim += t;
        }
        setInput(`${base}${finalStr}${interim}`);
      };
      rec.onerror = () => setListening(false);
      rec.onend = () => setListening(false);
      recRef.current = rec;
      rec.start();
      setListening(true);
    } catch {
      setListening(false);
    }
  };

  /* Handle real SSE Skydive execution */
  const sendCommand = async (rawText, overrideOpts = {}) => {
    const trimmed = String(rawText ?? input).trim();
    if (!trimmed) return;

    // Built-in Skydive slash commands
    if (trimmed.startsWith('/')) {
      const [cmd, ...rest] = trimmed.split(/\s+/);
      const arg = rest.join(' ').trim();
      if (cmd === '/clear') {
        setAnnotations([]);
        setInput('');
        notify('Screen overlays cleared.', 'info');
        return;
      }
      if (cmd === '/stop') {
        stopRun();
        setInput('');
        return;
      }
      if (cmd === '/guide') {
        setMode('guide');
        setInput('');
        notify('Switched to Guide (Show) mode.', 'info');
        return;
      }
      if (cmd === '/act') {
        setMode('act');
        setInput('');
        notify('Switched to Act (Do) mode.', 'info');
        return;
      }
      if (cmd === '/vision') {
        const off = arg.toLowerCase() === 'off';
        setVisionHeld(off);
        setInput('');
        notify(off ? 'Vision Blindfold ON — screen frames paused.' : 'Vision Blindfold OFF — live frames active.', 'info');
        return;
      }
      if (cmd === '/speed') {
        const fast = /fast/i.test(arg);
        setSpeed(fast ? 'fastest' : 'default');
        setInput('');
        notify(`Speed tier: ${fast ? 'Fastest' : 'Default'}.`, 'info');
        return;
      }
      if (cmd === '/run' && arg) {
        const found = routines.find((r) => r.slug === arg.toLowerCase() || r.name.toLowerCase() === arg.toLowerCase());
        if (!found) {
          notify(`Routine "${arg}" not found.`, 'warning');
          return;
        }
        setInput('');
        api.post(`/skydive/routines/${found.id}/touch`, {}).catch(() => {});
        await sendCommand(found.prompt, { mode: found.mode, speed: found.speed });
        return;
      }
    }

    // Mid-task interruption & steering: cleanly abort active stream before launching new instruction
    if (streaming) {
      abortRef.current?.abort();
    }

    const activeMode = overrideOpts.mode || mode;
    const activeSpeed = overrideOpts.speed || speed;
    const inlineFrame = captureLiveFrameDataUrl();
    const screenContext = {
      source:
        stageSource === 'desktop'
          ? desktop.online
            ? 'paired-desktop (use the desktop tool)'
            : 'desktop-not-connected'
          : stageSource === 'screen'
            ? screenActive
              ? 'live-screen-stream'
              : 'screen-idle'
            : 'interactive-sandbox',
      label: stageSource === 'desktop' ? 'User computer via desktop bridge' : stageSource === 'screen' ? 'User Shared Screen' : sandboxTitle,
      resolution: stageSource === 'screen' ? screenStats.resolution : 'interactive-iframe',
      visionHeld,
      interactiveElements: stageSource === 'sandbox' ? domElements : [],
    };

    const userMsg = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: trimmed,
      createdAt: new Date().toISOString(),
    };
    const tempAssistantId = `a_${Date.now()}`;
    const assistantMsg = {
      id: tempAssistantId,
      role: 'assistant',
      content: '',
      blocks: [],
      mode: activeMode,
      status: 'streaming',
      createdAt: new Date().toISOString(),
    };

    setInput('');
    setMessages((prev) => [...prev, userMsg, assistantMsg]);
    setStreaming(true);
    setStatusNote(inlineFrame ? 'Analyzing live screen frame…' : 'Thinking…');
    setCursor((c) => ({ ...c, visible: activeMode === 'act', thinking: true }));

    const ac = new AbortController();
    abortRef.current = ac;
    let accumulatedText = '';

    const updateAssistant = (updater) => {
      setMessages((prev) => prev.map((m) => (m.id === tempAssistantId ? updater(m) : m)));
    };

    try {
      await streamChat(
        {
          conversationId,
          message: trimmed,
          mode: activeMode,
          speed: activeSpeed,
          guardMode,
          timezone: localTimezone(),
          inlineFrame,
          screenContext,
        },
        {
          signal: ac.signal,
          onEvent(ev) {
            if (ev.type === 'meta') {
              if (ev.conversationId) setConversationId(ev.conversationId);
              updateAssistant((m) => ({ ...m, model: ev.model }));
            } else if (ev.type === 'status') {
              setStatusNote(ev.message || 'Working…');
            } else if (ev.type === 'step') {
              setStatusNote(`Step ${ev.step} of ${ev.max}…`);
            } else if (ev.type === 'delta') {
              accumulatedText += ev.text || '';
              updateAssistant((m) => {
                const blocks = [...(m.blocks || [])];
                const last = blocks[blocks.length - 1];
                if (last && last.type === 'text') blocks[blocks.length - 1] = { ...last, text: last.text + ev.text };
                else blocks.push({ type: 'text', text: ev.text });
                return { ...m, content: accumulatedText, blocks };
              });
            } else if (ev.type === 'tool_start') {
              setStatusNote(`${ev.label || ev.name}…`);
              updateAssistant((m) => ({
                ...m,
                blocks: [
                  ...(m.blocks || []),
                  { type: 'tool', id: ev.id, name: ev.name, label: ev.label, args: ev.args, status: 'running' },
                ],
              }));
            } else if (ev.type === 'tool_end') {
              updateAssistant((m) => ({
                ...m,
                blocks: (m.blocks || []).map((b) =>
                  b.type === 'tool' && b.id === ev.id
                    ? { ...b, status: ev.status, durationMs: ev.durationMs, display: ev.display, preview: ev.preview, error: ev.error }
                    : b,
                ),
              }));
              // If BolBhai built a new HTML artifact, mount it immediately into the Live Stage!
              const art = ev.display?.artifact;
              if (art && art.kind === 'html' && (ev.name === 'create_artifact' || ev.name === 'update_artifact')) {
                refreshHtmlArtifacts();
                loadSandboxArtifact(art.id);
              }
            } else if (ev.type === 'overlay') {
              setAnnotations((prev) => (ev.clearPrevious ? ev.annotations || [] : [...prev, ...(ev.annotations || [])]));
            } else if (ev.type === 'clear_overlays') {
              setAnnotations([]);
            } else if (ev.type === 'cursor_action' && ev.cursorAction) {
              const ca = ev.cursorAction;
              setCursor({ visible: true, x: ca.x, y: ca.y, label: ca.targetLabel || ca.action, clicking: true, thinking: false });
              if (stageSource === 'sandbox' && iframeRef.current?.contentWindow) {
                iframeRef.current.contentWindow.postMessage({ type: 'bb:cursor-action', cursorAction: ca }, '*');
              }
              setTimeout(() => setCursor((c) => ({ ...c, clicking: false })), 650);
            } else if (ev.type === 'desktop_frame' && ev.image) {
              setDesktopFrame(ev);
              setStageSource('desktop');
              const pointed = Number.isFinite(ev.x) && Number.isFinite(ev.y);
              setCursor({
                visible: pointed,
                x: pointed ? ev.x : 500,
                y: pointed ? ev.y : 500,
                label: ev.label || ev.action,
                clicking: String(ev.action).includes('click'),
                thinking: false,
              });
              setTimeout(() => setCursor((c) => ({ ...c, clicking: false })), 650);
            } else if (ev.type === 'approval_required') {
              setApproval(ev);
              setStatusNote('Paused — awaiting your Safety Gate approval…');
            } else if (ev.type === 'approval_resolved') {
              setApproval(null);
            } else if (ev.type === 'error') {
              updateAssistant((m) => ({
                ...m,
                status: 'error',
                error: ev.message,
                blocks: [...(m.blocks || []), { type: 'error', message: ev.message }],
              }));
            } else if (ev.type === 'done') {
              updateAssistant((m) => ({
                ...m,
                status: ev.status || 'done',
                durationMs: ev.durationMs || 0,
                usage: ev.usage || {},
                model: ev.model || m.model,
              }));
              if (voiceOut && accumulatedText.trim()) {
                speakText(accumulatedText);
              }
            }
          },
        },
      );
    } catch (err) {
      if (err?.name !== 'AbortError') {
        notify(err?.message || 'Skydive run failed.', 'error');
        updateAssistant((m) => ({
          ...m,
          status: 'error',
          error: err?.message || 'Run failed',
          blocks: [...(m.blocks || []), { type: 'error', message: err?.message || 'Run failed' }],
        }));
      }
    } finally {
      setStreaming(false);
      setStatusNote('');
      setApproval(null);
      setCursor((c) => ({ ...c, thinking: false }));
      refreshTimeline(timelineFilter);
      window.dispatchEvent(new CustomEvent('bb:conversations-changed'));
    }
  };

  /* Handle commands dispatched from the Floating Capsule */
  useEffect(() => {
    const onCap = (ev) => {
      const d = ev.detail || {};
      if (d.mode) setMode(d.mode);
      if (d.visionHeld !== undefined) setVisionHeld(Boolean(d.visionHeld));
      if (d.text) sendCommand(d.text, { mode: d.mode });
    };
    window.addEventListener('bb:skydive-command', onCap);
    return () => window.removeEventListener('bb:skydive-command', onCap);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, stageSource, screenActive, visionHeld, domElements, mode, speed, guardMode, desktop.online]);

  useEffect(() => {
    if (location.state?.launchPrompt && !launchHandledRef.current) {
      launchHandledRef.current = true;
      sendCommand(location.state.launchPrompt, { mode: location.state.launchMode || 'act' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state]);

  const handleApproval = async (approved) => {
    if (!approval?.token || approvalBusy) return;
    setApprovalBusy(true);
    try {
      await api.post(`/chat/confirm/${approval.token}`, { approved });
      setApproval(null);
      notify(approved ? 'Action approved — resuming BolBhai.' : 'Action rejected — BolBhai stood down.', approved ? 'success' : 'warning');
    } catch (err) {
      notify(err?.message || 'Confirmation expired.', 'error');
      setApproval(null);
    } finally {
      setApprovalBusy(false);
    }
  };

  const saveRoutine = async (e) => {
    e.preventDefault();
    if (!routineForm.name.trim() || !routineForm.prompt.trim()) {
      notify('Enter a routine name and prompt.', 'warning');
      return;
    }
    try {
      await api.post('/skydive/routines', { ...routineForm, mode, speed });
      setRoutineForm({ name: '', prompt: '', description: '' });
      refreshRoutines();
      notify('Routine saved — replay anytime in one click or with /run.', 'success');
    } catch (err) {
      notify(err?.message || 'Could not save routine.', 'error');
    }
  };

  const deleteRoutine = async (id) => {
    try {
      await api.delete(`/skydive/routines/${id}`);
      refreshRoutines();
      notify('Routine deleted.', 'success');
    } catch (err) {
      notify(err?.message || 'Could not delete routine.', 'error');
    }
  };

  return (
    <div className="sd-page">
      <header className="sd-topbar">
        <div className="sd-topbar-left">
          <div className="sd-title-group">
            <span className={cn('sd-title-badge', (screenActive || stageSource === 'sandbox') && 'is-live')}>
              <Sparkles size={12} /> Skydive Live
            </span>
            <h1>BolBhai Command Center</h1>
          </div>

          <div className="sd-seg" role="radiogroup" aria-label="Skydive Mode">
            <button type="button" className={cn(mode === 'guide' && 'is-active is-guide')} onClick={() => setMode('guide')}>
              <Eye size={13} /> Guide (Show)
            </button>
            <button type="button" className={cn(mode === 'act' && 'is-active')} onClick={() => setMode('act')}>
              <MousePointerClick size={13} /> Act (Do)
            </button>
          </div>

          <div className="sd-seg" role="radiogroup" aria-label="Speed Tier">
            <button type="button" className={cn(speed === 'default' && 'is-active')} onClick={() => setSpeed('default')}>
              Default
            </button>
            <button type="button" className={cn(speed === 'fastest' && 'is-active is-fast')} onClick={() => setSpeed('fastest')}>
              <Gauge size={13} /> Fastest
            </button>
          </div>
        </div>

        <div className="sd-topbar-right">
          <button
            type="button"
            className={cn('btn btn-sm', guardMode ? 'btn-outline' : 'btn-ghost')}
            onClick={() => setGuardMode((v) => !v)}
            title="Human-in-the-Loop Safety Gate pauses sensitive actions for your approval"
          >
            <ShieldCheck size={14} /> Guard {guardMode ? 'ON' : 'OFF'}
          </button>
          <button
            type="button"
            className={cn('btn btn-sm', visionHeld ? 'btn-primary' : 'btn-ghost')}
            onClick={() => setVisionHeld((v) => !v)}
            title="Vision Blindfold pauses screen frames immediately"
          >
            {visionHeld ? <EyeOff size={14} /> : <Eye size={14} />}
            {visionHeld ? 'Blindfold ON' : 'Vision Live'}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setVoiceOut((v) => !v)}
            title="Toggle spoken voice replies"
          >
            {voiceOut ? <Volume2 size={14} /> : <VolumeX size={14} />}
          </button>
          {streaming ? (
            <button type="button" className="btn btn-danger btn-sm" onClick={stopRun}>
              <Square size={12} /> Stop
            </button>
          ) : null}
        </div>
      </header>

      <div className="sd-grid">
        {/* LEFT: LIVE SKYDIVE STAGE */}
        <section className="sd-stage-col">
          <div className="sd-stage-toolbar">
            <div className="sd-stage-sources">
              <button
                type="button"
                className={cn('btn btn-sm', stageSource === 'screen' && screenActive ? 'btn-primary' : 'btn-outline')}
                onClick={screenActive ? stopScreenStream : startScreenStream}
              >
                {screenActive ? <MonitorOff size={14} /> : <MonitorUp size={14} />}
                {screenActive ? 'Stop Screen Share' : 'Share Live Screen'}
              </button>

              <button
                type="button"
                className={cn('btn btn-sm', stageSource === 'sandbox' ? 'btn-primary' : 'btn-outline')}
                onClick={() => setStageSource('sandbox')}
              >
                <AppWindow size={14} /> Interactive Stage
              </button>

              <button
                type="button"
                className={cn('btn btn-sm', stageSource === 'desktop' ? 'btn-primary' : 'btn-outline')}
                onClick={() => setStageSource('desktop')}
              >
                <Laptop size={14} /> My Computer
                <span
                  className={cn('sd-desktop-dot', desktop.online && 'is-on')}
                  role="img"
                  aria-label={desktop.online ? 'connected' : 'not connected'}
                />
              </button>

              {stageSource === 'sandbox' ? (
                <select
                  className="input"
                  style={{ width: 'auto', padding: '5px 10px', fontSize: '12px' }}
                  value={selectedArtifactId}
                  onChange={(e) => loadSandboxArtifact(e.target.value)}
                  aria-label="Choose interactive sandbox app"
                >
                  <option value="builtin">Live Ops Board (Interactive)</option>
                  {libraryHtmlArtifacts.map((a) => (
                    <option key={a.id} value={a.id}>
                      Artifact: {a.title}
                    </option>
                  ))}
                </select>
              ) : null}

              {annotations.length > 0 ? (
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAnnotations([])}>
                  <Eraser size={13} /> Clear {annotations.length} overlay{annotations.length === 1 ? '' : 's'}
                </button>
              ) : null}
            </div>

            <div className="sd-stage-hud">
              <span className="sd-hud-chip is-zero">
                <ShieldCheck size={12} /> Zero-retention stream
              </span>
              {stageSource === 'screen' && screenActive ? (
                <span className="sd-hud-chip">
                  {screenStats.resolution || 'Live'} · Δ {screenStats.deltaPct}%
                </span>
              ) : stageSource === 'desktop' ? (
                <span className={cn('sd-hud-chip', desktop.online && 'is-zero')}>
                  {desktop.online ? `Real desktop · ${desktop.info?.screen || ''}` : 'Desktop not connected'}
                </span>
              ) : (
                <span className="sd-hud-chip">{domElements.length} live UI targets</span>
              )}
            </div>
          </div>

          <div className="sd-stage-frame">
            {stageSource === 'desktop' ? (
              desktopFrame && desktop.online ? (
                <img className="sd-video" src={desktopFrame.image} alt="Latest screenshot of your computer, taken by BolBhai" />
              ) : (
                <div className="sd-stage-empty">
                  <Laptop size={34} color="#5ce1ff" />
                  {desktop.online ? (
                    <>
                      <h2>Your computer is connected</h2>
                      <p>
                        Ask in <strong>Act</strong> mode, e.g. “open Notepad and write a shopping list”. BolBhai takes a screenshot, then
                        clicks and types for real, checking a fresh screenshot after every step. Press <code>Esc</code> twice or move your mouse
                        to stop it.
                      </p>
                      <div className="sd-stage-empty-actions">
                        <span className="sd-hud-chip">
                          {desktop.info?.platform || 'desktop'} · {desktop.info?.screen || ''}
                        </span>
                        <button type="button" className="btn btn-outline btn-sm" onClick={unpairDesktop}>
                          <Unplug size={14} /> Disconnect
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <h2>Let BolBhai use this computer</h2>
                      <p>
                        Run a small bridge on your Windows PC (needs Node.js 18+). It connects out to BolBhai, so no ports are opened. It sends
                        screenshots only while a task runs, and nothing is stored.
                      </p>
                      {pairCommand ? (
                        <>
                          <code className="sd-pair-command">{pairCommand}</code>
                          <div className="sd-stage-empty-actions">
                            <button type="button" className="btn btn-primary btn-sm" onClick={copyPairCommand}>
                              <Copy size={14} /> Copy command
                            </button>
                            <span className="sd-hud-chip">
                              <Loader2 size={12} className="spin" /> Waiting for the bridge…
                            </span>
                          </div>
                          <p>Paste it into PowerShell and keep that window open. The token works for this account only; pairing again revokes it.</p>
                        </>
                      ) : (
                        <div className="sd-stage-empty-actions">
                          <button type="button" className="btn btn-primary" onClick={pairDesktop} disabled={pairing}>
                            {pairing ? <Loader2 size={15} className="spin" /> : <Laptop size={15} />} Connect this computer
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )
            ) : stageSource === 'screen' ? (
              screenActive ? (
                <video ref={videoRef} className="sd-video" autoPlay muted playsInline />
              ) : (
                <div className="sd-stage-empty">
                  <MonitorUp size={34} color="#5ce1ff" />
                  <h2>Share any screen, window, or browser tab</h2>
                  <p>
                    BolBhai streams transient live frames straight to Gemini Vision (never stored), projects glowing on-screen
                    annotations in <strong>Guide</strong> mode, and operates with its companion cursor in <strong>Act</strong> mode.
                  </p>
                  <div className="sd-stage-empty-actions">
                    <button type="button" className="btn btn-primary" onClick={startScreenStream}>
                      <MonitorUp size={15} /> Start Live Screen Vision
                    </button>
                    <button type="button" className="btn btn-outline" onClick={() => setStageSource('sandbox')}>
                      <AppWindow size={15} /> Use Interactive App Stage
                    </button>
                  </div>
                </div>
              )
            ) : (
              <iframe
                ref={iframeRef}
                title={sandboxTitle}
                className="sd-sandbox-iframe"
                sandbox="allow-scripts allow-forms allow-modals"
                srcDoc={bridgedSrcDoc}
              />
            )}

            <SkydiveOverlay
              annotations={annotations}
              onDismiss={(id) => setAnnotations((prev) => prev.filter((a) => a.id !== id))}
            />

            <CompanionCursor cursor={cursor} />

            {visionHeld ? (
              <div className="sd-blindfold">
                <EyeOff size={30} color="#ffb347" />
                <strong>Vision Blindfold Active</strong>
                <p>Outbound screen frames are frozen and masked. Zero pixels leave your browser while Blindfold is on.</p>
                <button type="button" className="btn btn-primary btn-sm" onClick={() => setVisionHeld(false)}>
                  <Eye size={14} /> Resume Live Vision
                </button>
              </div>
            ) : null}

            {approval ? (
              <div className="sd-approval-pill" role="alertdialog" aria-label="BolBhai Safety Confirmation">
                <div className="sd-approval-copy">
                  <span className="sd-approval-kicker">
                    <ShieldAlert size={12} /> Safety Gate · {approvalCountdown}s
                  </span>
                  <strong>{approval.title}</strong>
                  <span>{approval.detail}</span>
                </div>
                <div className="sd-approval-actions">
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => handleApproval(false)} disabled={approvalBusy}>
                    Reject
                  </button>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => handleApproval(true)} disabled={approvalBusy}>
                    {approvalBusy ? <Loader2 size={13} className="spin" /> : <Check size={13} />} Approve
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </section>

        {/* RIGHT: SKYDIVE COMMAND DOCK */}
        <aside className="sd-dock-col">
          <div className="sd-dock-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={dockTab === 'live'} className={cn(dockTab === 'live' && 'is-active')} onClick={() => setDockTab('live')}>
              <Zap size={13} /> Live
            </button>
            <button type="button" role="tab" aria-selected={dockTab === 'timeline'} className={cn(dockTab === 'timeline' && 'is-active')} onClick={() => setDockTab('timeline')}>
              <History size={13} /> Timeline
            </button>
            <button type="button" role="tab" aria-selected={dockTab === 'routines'} className={cn(dockTab === 'routines' && 'is-active')} onClick={() => setDockTab('routines')}>
              <Layers size={13} /> Routines
            </button>
            <button type="button" role="tab" aria-selected={dockTab === 'guard'} className={cn(dockTab === 'guard' && 'is-active')} onClick={() => setDockTab('guard')}>
              <ShieldCheck size={13} /> Guard
            </button>
          </div>

          <div className="sd-dock-body">
            {dockTab === 'live' ? (
              <>
                {messages.length === 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div className="sd-guard-card">
                      <strong>Ready for real-time {mode === 'guide' ? 'Visual Guidance' : 'Autonomous Action'}</strong>
                      <span className="sd-event-detail">
                        {stageSource === 'screen'
                          ? 'Share your screen or switch to the Interactive Stage, then speak (Ctrl+D) or type what you want BolBhai to show or do.'
                          : 'BolBhai sees every real button and input on the Interactive Stage and can highlight elements (Guide) or operate them live with its AI cursor (Act).'}
                      </span>
                    </div>
                    <div className="sd-quick-chips">
                      <button
                        type="button"
                        className="sd-quick-chip"
                        onClick={() =>
                          sendCommand(
                            'Highlight the Light/Dark toggle and the Add Task input with numbered Guide overlays so I see where they are.',
                            { mode: 'guide' },
                          )
                        }
                      >
                        Guide: Highlight controls
                      </button>
                      <button
                        type="button"
                        className="sd-quick-chip"
                        onClick={() =>
                          sendCommand(
                            'Toggle Light Mode on the stage, filter to High priority, and add a new task called "Ship Skydive v2 on Render" using the AI cursor.',
                            { mode: 'act' },
                          )
                        }
                      >
                        Act: Operate live stage
                      </button>
                      <button
                        type="button"
                        className="sd-quick-chip"
                        onClick={() =>
                          sendCommand(
                            'Build an interactive real-time Pomodoro + Focus Analytics HTML app artifact and load it onto the stage.',
                            { mode: 'act' },
                          )
                        }
                      >
                        Act: Build & mount app
                      </button>
                    </div>
                  </div>
                ) : (
                  messages.map((m) => (
                    <Message
                      key={m.id}
                      message={m}
                      onOpenArtifact={(art) => setArtifactModal(art)}
                    />
                  ))
                )}
                {streaming && statusNote ? (
                  <div className="sd-hud-chip" style={{ alignSelf: 'flex-start' }}>
                    <Loader2 size={12} className="spin" /> {statusNote}
                  </div>
                ) : null}
                <div ref={feedEndRef} />
              </>
            ) : null}

            {dockTab === 'timeline' ? (
              <>
                <div className="sd-kpi-row">
                  <div className="sd-kpi">
                    <strong>{timelineSummary.totalRuns}</strong>
                    <span>Runs</span>
                  </div>
                  <div className="sd-kpi">
                    <strong>{timelineSummary.totalOverlays}</strong>
                    <span>Visual/Act</span>
                  </div>
                  <div className="sd-kpi">
                    <strong>{timelineSummary.totalApprovals}</strong>
                    <span>Approved</span>
                  </div>
                  <div className="sd-kpi">
                    <strong>{timelineSummary.totalBlocks}</strong>
                    <span>Guarded</span>
                  </div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <select
                    className="input"
                    style={{ width: 'auto', padding: '5px 10px', fontSize: 12 }}
                    value={timelineFilter}
                    onChange={(e) => setTimelineFilter(e.target.value)}
                  >
                    <option value="all">All events</option>
                    <option value="run">Runs</option>
                    <option value="frame">Live frames</option>
                    <option value="overlay">Overlays</option>
                    <option value="cursor">Cursor actions</option>
                    <option value="approval">Approvals</option>
                    <option value="guard">Guard trips</option>
                  </select>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <a className="btn btn-outline btn-sm" href="/api/skydive/report" download>
                      <Download size={13} /> Report
                    </a>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => refreshTimeline(timelineFilter)}>
                      <RefreshCw size={13} />
                    </button>
                  </div>
                </div>
                <div className="sd-event-list">
                  {timeline.length === 0 ? (
                    <div className="sd-event-detail">No Flight Recorder events recorded yet. Run a Skydive task to see real telemetry.</div>
                  ) : (
                    timeline.map((ev) => (
                      <div key={ev.id} className="sd-event-card">
                        <div className="sd-event-top">
                          <strong>{ev.title}</strong>
                          <span className={`sd-event-kind is-${ev.status}`}>{ev.kind}</span>
                        </div>
                        {ev.detail ? <div className="sd-event-detail">{ev.detail}</div> : null}
                        <div className="sd-event-detail">
                          {ev.mode} · {timeAgo(ev.createdAt)} {ev.durationMs ? `· ${formatDuration(ev.durationMs)}` : ''}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </>
            ) : null}

            {dockTab === 'routines' ? (
              <>
                <form className="sd-routine-form" onSubmit={saveRoutine}>
                  <strong>Save reusable Routine</strong>
                  <input
                    className="input"
                    placeholder="Routine name (e.g. Morning Brief)"
                    value={routineForm.name}
                    onChange={(e) => setRoutineForm((f) => ({ ...f, name: e.target.value }))}
                  />
                  <textarea
                    className="input"
                    rows={3}
                    placeholder="Prompt instructions executed every time you click Run or type /run <slug>…"
                    value={routineForm.prompt}
                    onChange={(e) => setRoutineForm((f) => ({ ...f, prompt: e.target.value }))}
                  />
                  <button type="submit" className="btn btn-primary btn-sm">
                    <BookmarkPlus size={14} /> Save Routine
                  </button>
                </form>

                {routines.length === 0 ? (
                  <div className="sd-event-detail">No routines saved yet. Save a multi-step prompt above to replay it in one click.</div>
                ) : (
                  routines.map((r) => (
                    <div key={r.id} className="sd-routine-item">
                      <div className="sd-routine-head">
                        <div>
                          <strong>{r.name}</strong>
                          <div className="sd-event-detail">
                            <code>/run {r.slug}</code> · {r.mode} · ran {r.runCount || 0}×
                          </div>
                        </div>
                        <div className="sd-routine-actions">
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => {
                              setDockTab('live');
                              api.post(`/skydive/routines/${r.id}/touch`, {}).catch(() => {});
                              sendCommand(r.prompt, { mode: r.mode, speed: r.speed });
                            }}
                          >
                            <Play size={12} /> Run
                          </button>
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => deleteRoutine(r.id)}>
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                      <div className="sd-event-detail">{r.prompt}</div>
                    </div>
                  ))
                )}
              </>
            ) : null}

            {dockTab === 'guard' ? (
              <>
                <div className="sd-guard-card">
                  <strong>
                    <ShieldCheck size={14} style={{ verticalAlign: -2 }} /> Human-in-the-Loop Safety Gate
                  </strong>
                  <span className="sd-event-detail">
                    When ON, BolBhai pauses on the server before executing sensitive cursor actions, sending emails, or deleting artifacts/schedules and shows an interactive Approval Pill on stage.
                  </span>
                  <button type="button" className={cn('btn btn-sm', guardMode ? 'btn-primary' : 'btn-outline')} onClick={() => setGuardMode((v) => !v)}>
                    {guardMode ? 'Guard Enabled (Protected)' : 'Enable Safety Guard'}
                  </button>
                </div>

                <div className="sd-guard-card">
                  <strong>
                    <Activity size={14} style={{ verticalAlign: -2 }} /> Zero-Retention Visual Stream
                  </strong>
                  <span className="sd-event-detail">
                    Live frames from <code>getDisplayMedia</code> are sent transiently in memory directly to Gemini Vision and never written to MongoDB or disk. Toggle Vision Blindfold anytime to freeze frames.
                  </span>
                </div>

                <div className="sd-guard-card">
                  <strong>
                    <AlertTriangle size={14} style={{ verticalAlign: -2 }} /> Runaway Loop & Kill-Switch
                  </strong>
                  <span className="sd-event-detail">
                    Automatic 3× identical-tool loop breaker is always active. Press <code>Esc × 2</code> anywhere to abort streams and cancel pending approvals immediately.
                  </span>
                </div>

                <div className="sd-guard-card">
                  <strong>Desktop bridge</strong>
                  <span className="sd-event-detail">
                    Status:{' '}
                    <strong>
                      {desktop.online
                        ? `Connected (${desktop.info?.platform || 'desktop'} ${desktop.info?.screen || ''})`
                        : 'Not connected: BolBhai can only act inside the browser stage'}
                    </strong>
                    . On the computer, <code>Esc × 2</code> or moving your mouse stops a run instantly.
                  </span>
                  <button type="button" className="btn btn-outline btn-sm" onClick={() => setStageSource('desktop')}>
                    <Laptop size={14} /> {desktop.online ? 'Open My Computer' : 'Connect this computer'}
                  </button>
                </div>
              </>
            ) : null}
          </div>

          <form
            className="sd-composer"
            onSubmit={(e) => {
              e.preventDefault();
              sendCommand(input);
            }}
          >
            <div className="sd-composer-box">
              <button
                type="button"
                className={cn('sd-cap-icon', listening && 'is-live')}
                onClick={toggleVoice}
                title="Voice / Text flip (Ctrl+D)"
              >
                {listening ? <MicOff size={14} /> : <Mic size={14} />}
                <VoiceWaveform active={listening} compact />
              </button>
              <textarea
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    sendCommand(input);
                  }
                }}
                placeholder={
                  streaming
                    ? 'Speak or type to interrupt & redirect BolBhai mid-task…'
                    : mode === 'guide'
                      ? 'Ask where something is or how to do it… (/act, /clear)'
                      : 'Tell BolBhai what to operate, build, or automate… (/guide, /run)'
                }
              />
              <button type="submit" className="sd-cap-send" disabled={!input.trim()} title="Send command">
                <Send size={13} />
              </button>
            </div>
            <div className="sd-composer-foot">
              <span>
                {meta?.models?.length ? `Model: ${speed === 'fastest' ? meta.fastestModel : meta.defaultModel}` : 'Checking models…'}
              </span>
              <span>Ctrl+D voice · Esc clear · Esc×2 stop</span>
            </div>
          </form>
        </aside>
      </div>

      {artifactModal ? (
        <ArtifactModal
          artifact={artifactModal}
          onClose={() => setArtifactModal(null)}
        />
      ) : null}
    </div>
  );
}
