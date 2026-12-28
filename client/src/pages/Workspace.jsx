import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  AudioLines,
  BookOpen,
  Brain,
  CalendarClock,
  Camera,
  Clock,
  Compass,
  ExternalLink,
  FileCode2,
  FileText,
  Globe,
  Layers,
  Lightbulb,
  Loader2,
  MessageSquare,
  Mic,
  MicOff,
  MonitorUp,
  PanelRight,
  Paperclip,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  UploadCloud,
  X,
  Zap,
} from 'lucide-react';
import { BrandName } from '../components/Logo.jsx';
import Orrery from '../components/Orrery.jsx';
import ApprovalCard from '../components/ApprovalCard.jsx';
import { EffortPicker, ModelPicker } from '../components/ModelPicker.jsx';
import Message from '../components/Message.jsx';
import WordSuggest from '../components/WordSuggest.jsx';
import ArtifactModal, { KIND_META } from '../components/ArtifactModal.jsx';
import { ChatComputer } from '../components/ComputerStage.jsx';
import CompanionCursor from '../components/CompanionCursor.jsx';
import KarjakOverlay from '../components/KarjakOverlay.jsx';
import { useApp } from '../context/AppContext.jsx';
import { api, followRun, newRunId, streamChat } from '../lib/api.js';
import { screenSharing } from '../lib/deviceControl.js';
import { cachedLocation, requestBrowserLocation } from '../lib/location.js';
import { modelName } from '../lib/models.js';
import { startDictation } from '../lib/voice.js';
import VoiceWaveform from '../components/VoiceWaveform.jsx';
import {
  artifactExtension,
  artifactMime,
  cn,
  downloadBlob,
  formatDateTime,
  formatDuration,
  formatNumber,
  localTimezone,
  safeFilename,
  speakText,
  timeAgo,
  validateAttachmentFile,
} from '../lib/utils.js';

const MODE_ORDER = ['chat', 'agent', 'research', 'create'];
const MAX_MESSAGE = 200_000; // the server refuses more (routes/chat.js)

const MODE_META = {
  chat: { label: 'Chat', icon: MessageSquare, blurb: 'Quick, focused answers', color: '#aac9f0' },
  agent: { label: 'Agent', icon: Zap, blurb: 'Full autonomous toolkit', color: '#bf9274' },
  research: { label: 'Research', icon: Compass, blurb: 'Cited deep dives', color: '#9de8b8' },
  create: { label: 'Create', icon: Sparkles, blurb: 'Apps, dashboards & docs', color: '#d8bdf5' },
};

const PLACEHOLDERS = {
  chat: 'Ask a quick question — or attach a file or screenshot…',
  agent: 'Ask BolBhai to research, build, analyze or automate anything…',
  research: 'What should BolBhai investigate? Add a question, topic or file…',
  create: 'Describe the app, dashboard, report or visual you want to build…',
};

const SUGGESTIONS = {
  chat: [
    {
      icon: Lightbulb,
      title: 'Explain it simply',
      text: 'Explain how tool calling works in large language models, with a simple analogy and a short example.',
      mode: 'chat',
    },
    {
      icon: Search,
      title: 'Quick web check',
      text: 'What are the latest developments in reusable rockets? Search the web and summarize the three most important recent milestones with sources.',
      mode: 'chat',
    },
    {
      icon: FileText,
      title: 'Draft a crisp email',
      text: 'Draft a short, friendly follow-up email to a client who hasn’t replied to my proposal in a week. Keep it under 120 words.',
      mode: 'chat',
    },
    {
      icon: Compass,
      title: 'A practical framework',
      text: 'Give me a simple 5-step framework for prioritizing a messy to-do list, with a one-line example for each step.',
      mode: 'chat',
    },
  ],
  agent: [
    {
      icon: Globe,
      title: 'Market research → dashboard',
      text: 'Research India’s EV charging market: key numbers, growth drivers and main players. Then build a board-ready HTML dashboard with the findings and cite your sources.',
      mode: 'agent',
    },
    {
      icon: FileCode2,
      title: 'Analyze with code',
      text: 'Using the JavaScript sandbox, calculate the EMI on a ₹12,00,000 loan at 9.2% annual interest over 5 years, and show the first 12 months of the amortization schedule.',
      mode: 'agent',
    },
    {
      icon: Clock,
      title: 'Set a recurring brief',
      text: 'Every weekday at 8:00 AM, research the top 5 developments in AI and Indian markets and email me a crisp brief with sources.',
      mode: 'agent',
    },
    {
      icon: Brain,
      title: 'Remember my preferences',
      text: 'Remember that I prefer concise, board-ready answers with bullet points and concrete numbers.',
      mode: 'agent',
    },
  ],
  research: [
    {
      icon: Globe,
      title: 'Cited market brief',
      text: 'Research the current state of the global electric vehicle battery market. Read multiple primary sources, compare the top players, and give me a cited report with key numbers and risks.',
      mode: 'research',
    },
    {
      icon: BookOpen,
      title: 'Compare two options',
      text: 'Compare the leading open-source vector databases for a production RAG app. Cite sources and recommend one based on performance, ecosystem and operational cost.',
      mode: 'research',
    },
    {
      icon: Layers,
      title: 'Deep dive → report artifact',
      text: 'Research the economics of nuclear power for data centers. Write a structured report with inline citations and save it as a Markdown artifact in my Library.',
      mode: 'research',
    },
    {
      icon: Clock,
      title: 'What changed this week',
      text: 'Search for the most significant AI policy and regulation news from this week. Summarize each development with a source link and why it matters.',
      mode: 'research',
    },
  ],
  create: [
    {
      icon: FileCode2,
      title: 'SaaS landing page',
      text: 'Build a polished, responsive HTML landing page for a focus-timer app called “DeepWork”. Make it a complete, self-contained artifact with working interactions and a distinctive visual style.',
      mode: 'create',
    },
    {
      icon: Layers,
      title: 'Finance dashboard',
      text: 'Create a beautiful interactive HTML dashboard for tracking monthly expenses and savings goals, with realistic sample data, charts and filters.',
      mode: 'create',
    },
    {
      icon: Sparkles,
      title: 'SVG logo concept',
      text: 'Design a modern geometric SVG logo for a developer tools startup called “Stackline”. Make it clean, scalable and striking on dark and light backgrounds.',
      mode: 'create',
    },
    {
      icon: FileText,
      title: 'Product spec doc',
      text: 'Write a concise product requirements document for a team habit tracker app, covering goals, personas, core flows, success metrics and a phased rollout plan.',
      mode: 'create',
    },
  ],
};

const usedComputer = (message) => Boolean(message?.blocks?.some((b) => b.type === 'tool' && b.name === 'desktop'));

function untilLabel(input) {
  if (!input) return '—';
  const diff = new Date(input).getTime() - Date.now();
  if (!Number.isFinite(diff)) return '—';
  if (diff <= 0) return 'due now';
  const min = Math.round(diff / 60000);
  if (min < 60) return `in ${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `in ${hr}h${min % 60 ? ` ${min % 60}m` : ''}`;
  const d = Math.floor(hr / 24);
  return `in ${d}d${hr % 24 ? ` ${hr % 24}h` : ''}`;
}

function ModePills({ mode, onChange, disabled, meta }) {
  return (
    <div className="mode-pills" role="radiogroup" aria-label="Work mode">
      {MODE_ORDER.map((id) => {
        const m = MODE_META[id];
        const Icon = m.icon;
        const active = mode === id;
        const desc = (meta?.modes || []).find((x) => x.id === id)?.description || m.blurb;
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={active}
            className={cn('mode-pill', active && 'is-active')}
            style={{ '--pill-color': m.color }}
            onClick={() => onChange(id)}
            disabled={disabled}
            title={`${m.label} — ${desc}`}
          >
            <Icon size={13} />
            <span>{m.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export default function Workspace() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { user, meta, metaError, notify, loadMeta, words } = useApp();

  const prefs = user?.prefs || {};
  const defaultMode = MODE_META[prefs.defaultMode] ? prefs.defaultMode : 'agent';
  const defaultModelPref = prefs.defaultModel || '';
  const defaultEffort = prefs.effort || 'auto';
  const firstName = (user?.name || 'there').split(/\s+/)[0];

  const [conversation, setConversation] = useState(null);
  const [messages, setMessages] = useState([]);
  const [artifacts, setArtifacts] = useState([]);
  const [loading, setLoading] = useState(Boolean(id));
  const [loadError, setLoadError] = useState('');

  const [mode, setMode] = useState(defaultMode);
  const [model, setModel] = useState(defaultModelPref);
  const [effort, setEffort] = useState(defaultEffort);
  const modeRef = useRef(mode);
  const modelRef = useRef(model);

  const [input, setInput] = useState('');
  const [attachments, setAttachments] = useState([]);
  const attachmentsRef = useRef(attachments);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);

  const [streaming, setStreaming] = useState(false);
  const streamingRef = useRef(false);
  const [statusNote, setStatusNote] = useState('');
  const [approvals, setApprovals] = useState([]);
  const [runStats, setRunStats] = useState(null);
  const [listening, setListening] = useState(false);
  const [micStream, setMicStream] = useState(null);
  const [writing, setWriting] = useState(false); // what the user said is being written down
  const [frame, setFrame] = useState(null); // BolBhai's last step on a computer
  const [annotations, setAnnotations] = useState([]);
  const [capturing, setCapturing] = useState(false);
  const [panelOpen, setPanelOpen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth > 1180 : true));
  const [artifactModal, setArtifactModal] = useState(null);
  const [overview, setOverview] = useState(null);
  const [schedules, setSchedules] = useState([]);
  const [overviewTick, setOverviewTick] = useState(0);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [clock, setClock] = useState(Date.now());
  const [showJump, setShowJump] = useState(false);

  const convoIdRef = useRef(id || null);
  const routeIdRef = useRef(id || null);
  routeIdRef.current = id || null;
  const assistantIdRef = useRef(null);
  const abortRef = useRef(null);
  const runIdRef = useRef(''); // the run on screen, for Stop
  const runSeq = useRef(0);
  const skipLoadRef = useRef(null);
  const textareaRef = useRef(null);
  const fileInputRef = useRef(null);
  const cameraInputRef = useRef(null);
  const scrollRef = useRef(null);
  const stickRef = useRef(true);
  const lastTopRef = useRef(0);
  const recRef = useRef(null);
  const sendRef = useRef(null); // the newest sendMessage, for words that arrive some renders later

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);
  useEffect(() => {
    modelRef.current = model;
  }, [model]);
  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);

  const applyConversationData = useCallback(
    (data) => {
      const convo = data.conversation || null;
      setConversation(convo);
      setMessages(data.messages || []);
      setArtifacts(data.artifacts || []);
      const nextMode = convo?.mode || defaultMode;
      modeRef.current = nextMode;
      setMode(nextMode);
      const nextModel = convo?.model || '';
      modelRef.current = nextModel;
      setModel(nextModel);
      setEffort(convo?.effort || 'auto');
    },
    [defaultMode],
  );

  /* Load or reset when the route changes. */
  useEffect(() => {
    if (!id) {
      recRef.current?.abort();
      recRef.current = null;
      runSeq.current += 1;
      abortRef.current?.abort();
      streamingRef.current = false;
      setStreaming(false);
      skipLoadRef.current = null;
      convoIdRef.current = null;
      assistantIdRef.current = null;
      setConversation(null);
      setMessages([]);
      setArtifacts([]);
      setLoading(false);
      setLoadError('');
      setStatusNote('');
      setRunStats(null);
      setInput('');
      setAttachments([]);
      setMode(defaultMode);
      modeRef.current = defaultMode;
      setModel(defaultModelPref);
      modelRef.current = defaultModelPref;
      setEffort(defaultEffort);
      setApprovals([]);
      setFrame(null);
      setAnnotations([]);
      stickRef.current = true;
      setShowJump(false);
      return undefined;
    }
    if (skipLoadRef.current === id) {
      skipLoadRef.current = null;
      return undefined;
    }
    skipLoadRef.current = null;
    recRef.current?.abort();
    recRef.current = null;
    runSeq.current += 1;
    abortRef.current?.abort();
    streamingRef.current = false;
    setStreaming(false);
    convoIdRef.current = id;
    assistantIdRef.current = null;
    setApprovals([]);
    setStatusNote('');
    setLoadError('');
    setRunStats(null);
    setFrame(null);
    setAnnotations([]);
    setLoading(true);
    let alive = true;
    api
      .get(`/conversations/${id}`)
      .then((data) => {
        if (!alive) return;
        applyConversationData(data);
        stickRef.current = true;
        setShowJump(false);
        setLoading(false);
        // Still being answered (the phone locked, or another device asked): show it live again.
        api
          .get('/chat/active')
          .then(({ runs }) => {
            const run = runs.find((r) => r.conversationId === id);
            if (alive && run && !streamingRef.current) sendMessage('', { resume: run });
          })
          .catch(() => {});
      })
      .catch((err) => {
        if (!alive) return;
        setLoadError(err?.message || 'Could not load this conversation.');
        setMessages([]);
        setArtifacts([]);
        setLoading(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, location.state?.newChat]);

  useEffect(() => {
    const title = conversation?.title ? `${conversation.title} · BolBhai` : 'Workspace · BolBhai';
    document.title = title;
    return () => {
      document.title = 'BolBhai — The autonomous AI workspace';
    };
  }, [conversation?.title]);

  useEffect(() => {
    const onUpdated = (e) => {
      const c = e.detail;
      if (c && c.id === convoIdRef.current) setConversation((prev) => (prev ? { ...prev, ...c } : prev));
    };
    window.addEventListener('bb:active-conversation-updated', onUpdated);
    return () => window.removeEventListener('bb:active-conversation-updated', onUpdated);
  }, []);

  useEffect(
    () => () => {
      runSeq.current += 1;
      abortRef.current?.abort();
      try {
        recRef.current?.abort();
      } catch {
        /* ignore */
      }
      recRef.current = null;
    },
    [],
  );

  useEffect(() => {
    if (!streaming) return undefined;
    setClock(Date.now());
    const t = setInterval(() => setClock(Date.now()), 500);
    return () => clearInterval(t);
  }, [streaming]);

  useEffect(() => {
    if (!panelOpen) return undefined;
    let alive = true;
    (async () => {
      setOverviewLoading(true);
      try {
        const [ov, sc] = await Promise.all([api.get('/meta/overview'), api.get('/schedules')]);
        if (!alive) return;
        setOverview(ov);
        setSchedules(sc.schedules || []);
      } catch {
        /* mission control telemetry is best-effort */
      } finally {
        if (alive) setOverviewLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [panelOpen, overviewTick]);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [input]);

  /* The newest text stays in view while anything changes size: the answer, the computer's screen, an approval card. */
  const chatShown = messages.length > 0 && !loading && !loadError;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const watch = new ResizeObserver(() => {
      if (stickRef.current) el.scrollTo({ top: el.scrollHeight, behavior: 'instant' });
    });
    watch.observe(el);
    watch.observe(el.firstElementChild);
    return () => watch.disconnect();
  }, [chatShown]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const tag = (document.activeElement?.tagName || '').toLowerCase();
        if (tag !== 'input' && tag !== 'textarea' && !document.activeElement?.isContentEditable && !document.querySelector('.modal-backdrop')) {
          e.preventDefault();
          textareaRef.current?.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const modeBlurb = (meta?.modes || []).find((m) => m.id === mode)?.description || MODE_META[mode]?.blurb || '';
  const toolCount = meta?.toolsByMode?.[mode]?.length ?? 0;

  /* ------------------------------------------------------------------ */
  /* Attachments                                                         */
  /* ------------------------------------------------------------------ */

  const uploadFiles = async (fileList, fields = {}) => {
    const files = Array.from(fileList || []);
    let uploaded = 0;
    for (const file of files) {
      if (attachmentsRef.current.length >= 6) {
        notify('You can attach up to 6 files to one message.', 'warning');
        break;
      }
      const problem = validateAttachmentFile(file);
      if (problem) {
        notify(problem, 'warning');
        continue;
      }
      const tempId = `up_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const isImage = String(file.type || '').startsWith('image/');
      const preview = isImage ? URL.createObjectURL(file) : '';
      const optimistic = {
        tempId,
        uploading: true,
        name: file.name || 'file',
        kind: isImage ? 'image' : 'file',
        mime: file.type || '',
        preview,
        source: fields.source || 'upload',
      };
      attachmentsRef.current = [...attachmentsRef.current, optimistic];
      setAttachments((prev) => [...prev, optimistic]);
      try {
        const data = await api.upload('/assets', file, fields);
        uploaded += 1;
        setAttachments((prev) => prev.map((a) => (a.tempId === tempId ? { ...data.asset, preview: preview || undefined } : a)));
      } catch (err) {
        notify(err?.message || `Could not upload ${file.name || 'file'}.`, 'error');
        setAttachments((prev) => prev.filter((a) => a.tempId !== tempId));
      } finally {
        if (preview) setTimeout(() => URL.revokeObjectURL(preview), 120000);
      }
    }
    return uploaded;
  };

  const removeAttachment = (key) => {
    setAttachments((prev) => prev.filter((a) => (a.id || a.tempId) !== key));
  };

  const handlePaste = (e) => {
    const items = e.clipboardData?.items || [];
    const files = [];
    for (const item of items) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length) {
      e.preventDefault();
      uploadFiles(files);
    }
  };

  const onDragEnter = (e) => {
    if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return;
    e.preventDefault();
    dragDepth.current += 1;
    setDragging(true);
  };
  const onDragOver = (e) => {
    if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  };
  const onDragLeave = (e) => {
    if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  };
  const onDrop = (e) => {
    e.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    const files = e.dataTransfer?.files;
    if (files?.length) uploadFiles(files);
  };

  /* ------------------------------------------------------------------ */
  /* Voice + Screen                                                      */
  /* ------------------------------------------------------------------ */

  /**
   * What was said is an order: it goes out by itself, together with what is already in the box. It replaces an answer
   * that is still running, and waits for files that are still on their way.
   */
  const sendSpoken = async (said, startConvoId = convoIdRef.current) => {
    if (convoIdRef.current !== startConvoId) return;
    const typed = textareaRef.current?.value.trimEnd() || '';
    const text = typed ? `${typed} ${said}` : said;
    const rec = recRef.current;
    setInput(text); // the words stay there until they are really sent
    stopRun();
    while (streamingRef.current || attachmentsRef.current.some((a) => a.uploading)) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (recRef.current !== rec || convoIdRef.current !== startConvoId) return; // the page was left, or the microphone was tapped again: the words are in the box
    }
    if (convoIdRef.current !== startConvoId) return;
    sendRef.current(text);
  };

  /** Speak, pause, and BolBhai starts. */
  const toggleDictation = () => {
    if (listening) {
      recRef.current?.stop();
      return;
    }
    const startConvoId = convoIdRef.current;
    setListening(true);
    recRef.current = startDictation({
      open: setMicStream,
      writing: () => {
        setListening(false);
        setWriting(true);
      },
      text: (said) => sendSpoken(said, startConvoId),
      end: (message) => {
        setListening(false);
        setWriting(false);
        setMicStream(null);
        if (message) notify(message, 'warning');
      },
    });
  };

  // Phones and tablets have no screen sharing, so the same button takes a photo with the camera.
  const canShareScreen = screenSharing();

  const capturePhoto = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setCapturing(true);
    try {
      const uploaded = await uploadFiles([file], { source: 'screen' });
      if (uploaded) notify('Photo captured — tell BolBhai what to look for.', 'success');
    } finally {
      setCapturing(false);
    }
  };

  const captureScreen = async () => {
    if (capturing) return;
    if (!canShareScreen) {
      cameraInputRef.current?.click();
      return;
    }
    setCapturing(true);
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 5, max: 10 } }, audio: false });
      const track = stream.getVideoTracks()[0];
      const settings = track?.getSettings?.() || {};
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('The screen stream took too long to start.')), 5000);
        video.onloadedmetadata = () => {
          clearTimeout(timer);
          resolve();
        };
        video.onerror = () => {
          clearTimeout(timer);
          reject(new Error('Could not read the shared screen.'));
        };
        video.play().catch(() => {});
      });
      await new Promise((resolve) => setTimeout(resolve, 380));
      const vw = video.videoWidth || settings.width || 1280;
      const vh = video.videoHeight || settings.height || 720;
      const scale = Math.min(1, 1600 / vw);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(vw * scale));
      canvas.height = Math.max(1, Math.round(vh * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Could not prepare the capture canvas.');
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.86));
      if (!blob) throw new Error('Could not encode the screen frame.');
      const file = new File([blob], `screen-${Date.now()}.jpg`, { type: 'image/jpeg' });
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
      const uploaded = await uploadFiles([file], { source: 'screen' });
      if (uploaded) notify('Screen captured — tell BolBhai what to look for.', 'success');
    } catch (err) {
      stream?.getTracks?.().forEach((t) => t.stop());
      if (err?.name !== 'NotAllowedError' && err?.name !== 'AbortError') {
        notify(err?.message || 'Screen capture failed.', 'error');
      }
    } finally {
      setCapturing(false);
    }
  };

  /* ------------------------------------------------------------------ */
  /* Mode + model selection                                              */
  /* ------------------------------------------------------------------ */

  const changeMode = async (next) => {
    if (!MODE_META[next] || streamingRef.current) return;
    if (modeRef.current === next) return;
    modeRef.current = next;
    setMode(next);
    const cid = convoIdRef.current;
    if (cid) {
      setConversation((prev) => (prev ? { ...prev, mode: next } : prev));
      try {
        await api.patch(`/conversations/${cid}`, { mode: next });
        window.dispatchEvent(new CustomEvent('bb:conversations-changed'));
      } catch {
        /* non-fatal — the chat payload always carries the mode */
      }
    }
  };

  const saveChoice = (patch) => {
    const cid = convoIdRef.current;
    if (cid) api.patch(`/conversations/${cid}`, patch).catch(() => {}); // non-fatal: every message carries the choice
  };

  const changeModel = (next) => {
    if (streamingRef.current) return;
    modelRef.current = next;
    setModel(next);
    saveChoice({ model: next });
  };

  const changeEffort = (next) => {
    if (streamingRef.current) return;
    setEffort(next);
    saveChoice({ effort: next });
  };

  /* ------------------------------------------------------------------ */
  /* Send + SSE stream                                                   */
  /* ------------------------------------------------------------------ */

  const sendMessage = async (overrideText, overrides = {}) => {
    const { resume } = overrides; // a run that is already going: only show it
    if (streamingRef.current || (loading && !resume)) return;
    const text = resume ? '' : String(overrideText !== undefined ? overrideText : input).trim();
    const current = resume ? [] : attachmentsRef.current;
    if (current.some((a) => a.uploading)) {
      notify('Hold on — attachments are still uploading.', 'warning');
      return;
    }
    const ready = current.filter((a) => a.id);
    if (!resume && !text && !ready.length) return;
    if (text.length > MAX_MESSAGE) {
      notify('Message is too long (max 200,000 characters).', 'warning');
      return;
    }

    const nextMode = resume?.mode || overrides.mode || modeRef.current || 'agent';
    const nextModel = overrides.model !== undefined ? overrides.model : modelRef.current || '';
    if (overrides.mode && overrides.mode !== modeRef.current) {
      modeRef.current = overrides.mode;
      setMode(overrides.mode);
      const cidNow = convoIdRef.current;
      if (cidNow) {
        setConversation((prev) => (prev ? { ...prev, mode: overrides.mode } : prev));
        api
          .patch(`/conversations/${cidNow}`, { mode: overrides.mode })
          .then(() => window.dispatchEvent(new CustomEvent('bb:conversations-changed')))
          .catch(() => {});
      }
    }

    const tempUserId = `pending-user-${Date.now()}`;
    const tempAssistantId = 'pending-assistant';
    const optimisticUser = {
      id: tempUserId,
      role: 'user',
      content: text,
      createdAt: new Date().toISOString(),
      attachments: ready.map((a) => ({ id: a.id, name: a.name, mime: a.mime, size: a.size, kind: a.kind, url: a.url })),
    };
    const stub = {
      id: tempAssistantId,
      role: 'assistant',
      content: '',
      blocks: [],
      mode: nextMode,
      model: nextModel || undefined,
      status: 'done',
      createdAt: new Date().toISOString(),
    };

    if (!resume) {
      setInput('');
      setAttachments([]);
      attachmentsRef.current = [];
    }
    setMessages((prev) => {
      const saved = prev.filter((m) => m.id !== tempAssistantId); // an answer that was stopped before it began
      return resume ? [...saved, stub] : [...saved, optimisticUser, stub];
    });
    assistantIdRef.current = tempAssistantId;
    streamingRef.current = true;
    setStreaming(true);
    stickRef.current = true;
    setShowJump(false);
    setStatusNote('Warming up the engine…');
    const startedAt = Date.now();
    const initialModelName = modelName(nextModel, meta);
    setApprovals([]);
    setRunStats({
      startedAt,
      mode: nextMode,
      model: nextModel,
      modelName: initialModelName,
      step: 0,
      maxSteps: null,
      usage: null,
      tools: 0,
      sources: 0,
      durationMs: 0,
      status: 'running',
      conversationId: convoIdRef.current || null,
    });

    const token = (runSeq.current += 1);
    const controller = new AbortController();
    abortRef.current = controller;
    const runId = resume?.runId || newRunId();
    runIdRef.current = runId;

    const patchAssistant = (pid, updater) => {
      if (!pid) return;
      setMessages((prev) => prev.map((m) => (m.id === pid ? (typeof updater === 'function' ? updater(m) : { ...m, ...updater }) : m)));
    };

    const handleEvent = (ev) => {
      switch (ev.type) {
        case 'meta': {
          assistantIdRef.current = ev.assistantId;
          convoIdRef.current = ev.conversationId;
          if (ev.note) notify(ev.note, 'info');
          setConversation((prev) => ({
            ...(prev && prev.id === ev.conversationId ? prev : { id: ev.conversationId }),
            id: ev.conversationId,
            title: ev.title,
            mode: ev.mode,
            lastMessageAt: new Date().toISOString(),
          }));
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id === tempUserId) {
                const atts = ev.userMessage?.attachments?.length ? ev.userMessage.attachments : m.attachments;
                return { ...ev.userMessage, attachments: atts };
              }
              if (m.id === tempAssistantId) {
                return {
                  ...m,
                  id: ev.assistantId,
                  mode: ev.mode,
                  model: ev.model,
                  modelName: ev.modelName,
                  runId: ev.runId,
                };
              }
              return m;
            }),
          );
          assistantIdRef.current = ev.assistantId;
          setRunStats((s) =>
            s
              ? {
                  ...s,
                  mode: ev.mode,
                  model: ev.model,
                  modelName: ev.modelName,
                  conversationId: ev.conversationId,
                }
              : s,
          );
          if (routeIdRef.current !== ev.conversationId) {
            skipLoadRef.current = ev.conversationId;
            navigate(`/app/c/${ev.conversationId}`, { replace: true, state: { keep: String(token) } });
          }
          window.dispatchEvent(new CustomEvent('bb:conversations-changed'));
          break;
        }
        case 'step': {
          setRunStats((s) => (s ? { ...s, step: ev.step, maxSteps: ev.max } : s));
          patchAssistant(assistantIdRef.current, (m) => ({ ...m, step: ev.step, maxSteps: ev.max }));
          break;
        }
        case 'status': {
          setStatusNote(ev.message || '');
          break;
        }
        case 'approval_required': {
          setApprovals((list) => [...list, ev]);
          setStatusNote(ev.done ? 'Waiting for you…' : 'Waiting for your approval…');
          break;
        }
        case 'approval_resolved': {
          setApprovals((list) => list.filter((a) => a.token !== ev.token));
          setStatusNote('');
          break;
        }
        case 'delta': {
          if (!ev.text) break;
          setStatusNote('');
          patchAssistant(assistantIdRef.current, (m) => {
            const blocks = [...(m.blocks || [])];
            const last = blocks[blocks.length - 1];
            if (last && last.type === 'text') blocks[blocks.length - 1] = { ...last, text: (last.text || '') + ev.text };
            else blocks.push({ type: 'text', text: ev.text });
            return { ...m, blocks };
          });
          break;
        }
        case 'usage': {
          setRunStats((s) => (s ? { ...s, usage: ev.usage } : s));
          patchAssistant(assistantIdRef.current, { usage: ev.usage });
          break;
        }
        case 'tool_start': {
          const block = {
            type: 'tool',
            id: ev.id,
            name: ev.name,
            label: ev.label || ev.name,
            args: ev.args || {},
            status: 'running',
            startedAt: Date.now(),
          };
          setStatusNote(`${block.label}…`);
          patchAssistant(assistantIdRef.current, (m) => ({ ...m, blocks: [...(m.blocks || []), block] }));
          setRunStats((s) => (s ? { ...s, tools: (s.tools || 0) + 1 } : s));
          break;
        }
        case 'tool_end': {
          const d = ev.display || {};
          patchAssistant(assistantIdRef.current, (m) => ({
            ...m,
            blocks: (m.blocks || []).map((b) =>
              b.type === 'tool' && b.id === ev.id
                ? {
                    ...b,
                    status: ev.status || 'done',
                    durationMs: ev.durationMs || 0,
                    display: d,
                    preview: ev.preview || '',
                    error: ev.status === 'error' ? d.error || 'Tool failed' : '',
                  }
                : b,
            ),
          }));
          if (d.artifact && ['create_artifact', 'update_artifact', 'read_artifact'].includes(ev.name)) {
            setArtifacts((prev) => [{ ...d.artifact }, ...prev.filter((a) => a.id !== d.artifact.id)]);
          }
          if (ev.name === 'delete_artifact' && d.deleted?.id) {
            setArtifacts((prev) => prev.filter((a) => a.id !== d.deleted.id));
          }
          if (Array.isArray(d.sources) && d.sources.length) {
            setRunStats((s) => (s ? { ...s, sources: (s.sources || 0) + d.sources.length } : s));
          }
          setStatusNote('');
          if (
            d.artifact ||
            ['create_artifact', 'update_artifact', 'delete_artifact', 'save_memory', 'delete_memory', 'create_schedule', 'delete_schedule'].includes(
              ev.name,
            )
          ) {
            setOverviewTick((t) => t + 1);
          }
          break;
        }
        case 'desktop_frame': {
          setFrame(ev);
          break;
        }
        case 'overlay': {
          setAnnotations((prev) => [...(ev.clearPrevious ? [] : prev), ...(ev.annotations || [])]);
          break;
        }
        case 'clear_overlays': {
          setAnnotations([]);
          break;
        }
        case 'title': {
          setConversation((prev) => (prev ? { ...prev, title: ev.title } : prev));
          window.dispatchEvent(new CustomEvent('bb:conversations-changed'));
          break;
        }
        case 'error': {
          const msg = ev.message || 'The run failed.';
          const aid = assistantIdRef.current;
          if (aid) {
            patchAssistant(aid, (m) => {
              const blocks = [...(m.blocks || [])];
              if (!blocks.some((b) => b.type === 'error' && b.message === msg)) blocks.push({ type: 'error', message: msg });
              return { ...m, blocks, status: 'error' };
            });
          }
          setStatusNote('');
          break;
        }
        case 'done': {
          const aid = assistantIdRef.current;
          if (aid) {
            patchAssistant(aid, (m) => ({
              ...m,
              status: ev.status || 'done',
              durationMs: ev.durationMs || 0,
              usage: ev.usage || m.usage || {},
              model: ev.model || m.model,
              modelName: !ev.model || ev.model === m.model ? m.modelName : '', // another model took over
              error: ev.error || '',
            }));
          }
          if (ev.title) setConversation((prev) => (prev ? { ...prev, title: ev.title } : prev));
          setRunStats((s) =>
            s
              ? {
                  ...s,
                  durationMs: ev.durationMs || Date.now() - (s.startedAt || Date.now()),
                  usage: ev.usage || s.usage,
                  status: ev.status || 'done',
                  model: ev.model || s.model,
                  modelName: !ev.model || ev.model === s.model ? s.modelName : modelName(ev.model, meta),
                }
              : s,
          );
          setStatusNote('');
          break;
        }
        default:
          break;
      }
    };

    const watch = {
      signal: controller.signal,
      onEvent: (ev) => {
        if (runSeq.current === token) handleEvent(ev);
      },
    };
    const wantsLiveGeo = /\b(weather|forecast|temperature|rain|humidity|aqi|mausam|barish|abohawa|brishti|my location|where am i|near me|nearby|local time)\b|मौसम|बारिश|আবহাওয়া|বৃষ্টি|আমার লোকেশন/i.test(text);
    let liveLocation = null;
    if (!resume && user?.prefs?.locationAccess !== false) {
      const fresh = await requestBrowserLocation({ prompt: wantsLiveGeo, forceRefresh: wantsLiveGeo, timeoutMs: wantsLiveGeo ? 4500 : 1200 }).catch(() => null);
      liveLocation = (fresh && !fresh.error ? fresh : null) || cachedLocation() || user?.prefs?.location || null;
    }
    try {
      try {
        await (resume
          ? followRun(runId, watch)
          : streamChat(
              {
                runId,
                conversationId: convoIdRef.current || undefined,
                message: text,
                mode: nextMode,
                model: nextModel, // '' is Auto
                effort,
                attachments: ready.map((a) => a.id),
                timezone: localTimezone(),
                ...(liveLocation ? { location: liveLocation } : {}),
              },
              watch,
            ));
      } catch (err) {
        if (err?.code !== 'run_gone') throw err; // it ended while we were away: the saved answer is loaded below
      }
      if (runSeq.current !== token) return;
      streamingRef.current = false;
      setStreaming(false);
      setStatusNote('');

      const cid = convoIdRef.current;
      if (cid) {
        try {
          const data = await api.get(`/conversations/${cid}`);
          if (runSeq.current !== token) return;
          setConversation((prev) => ({ ...(prev || {}), ...data.conversation }));
          setMessages(data.messages || []);
          setArtifacts(data.artifacts || []);
          const finalMsg = (data.messages || []).slice(-1)[0];
          if (finalMsg?.role === 'assistant' && finalMsg.status === 'done' && user?.prefs?.voiceOutput) {
            speakText(finalMsg.content || '');
          }
        } catch {
          /* keep the streamed state if reconciliation fails */
        }
      }
      setOverviewTick((t) => t + 1);
      window.dispatchEvent(new CustomEvent('bb:conversations-changed'));
    } catch (err) {
      if (runSeq.current !== token) return;
      streamingRef.current = false;
      setStreaming(false);
      setStatusNote('');
      if (err?.name === 'AbortError') {
        abortRef.current = null;
        notify('Run stopped.', 'info');
        const cid = convoIdRef.current;
        if (cid) {
          setTimeout(async () => {
            if (runSeq.current !== token) return;
            try {
              const data = await api.get(`/conversations/${cid}`);
              if (runSeq.current !== token) return;
              setConversation((prev) => ({ ...(prev || {}), ...data.conversation }));
              setMessages(data.messages || []);
              setArtifacts(data.artifacts || []);
            } catch {
              /* ignore */
            }
          }, 700);
        } else {
          setMessages((prev) => prev.filter((m) => m.id !== 'pending-assistant'));
        }
        window.dispatchEvent(new CustomEvent('bb:conversations-changed'));
      } else {
        const msg = err?.message || 'The run could not start. Please try again.';
        notify(msg, 'error');
        const aid = assistantIdRef.current;
        if (aid) {
          patchAssistant(aid, (m) => ({
            ...m,
            status: 'error',
            blocks: [...(m.blocks || []), { type: 'error', message: msg }],
          }));
        }
        setRunStats((s) => (s ? { ...s, status: 'error' } : s));
      }
    } finally {
      if (runSeq.current === token) {
        streamingRef.current = false;
        setStreaming(false);
        setApprovals([]);
        abortRef.current = null;
        if (assistantIdRef.current === 'pending-assistant') assistantIdRef.current = null;
      }
    }
  };

  const stopRun = () => {
    if (!streamingRef.current) return;
    setStatusNote('Stopping…');
    api.post('/chat/stop', { runId: runIdRef.current }).catch((err) => notify(err.message, 'error'));
    try {
      abortRef.current?.abort();
    } catch {
      /* ignore */
    }
  };

  sendRef.current = sendMessage;

  const onSubmit = (e) => {
    e.preventDefault();
    if (streamingRef.current) return;
    sendMessage();
  };

  const onKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent?.isComposing) {
      e.preventDefault();
      if (!streamingRef.current) sendMessage();
    }
  };

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    const up = el.scrollTop < lastTopRef.current;
    lastTopRef.current = el.scrollTop;
    if (!near && !up) return; // not the user: the chat grew, e.g. by the computer's screen
    stickRef.current = near;
    setShowJump(!near);
  };

  const jumpToLatest = () => {
    const el = scrollRef.current;
    stickRef.current = true;
    setShowJump(false);
    if (el) el.scrollTop = el.scrollHeight;
  };

  const retryLoad = async () => {
    if (!id) return;
    setLoading(true);
    setLoadError('');
    try {
      const data = await api.get(`/conversations/${id}`);
      applyConversationData(data);
      stickRef.current = true;
      setShowJump(false);
    } catch (err) {
      setLoadError(err?.message || 'Could not load this conversation.');
    } finally {
      setLoading(false);
    }
  };

  /* ------------------------------------------------------------------ */
  /* Mission control derived data                                        */
  /* ------------------------------------------------------------------ */

  const sessionMemories = useMemo(() => {
    const out = [];
    const seen = new Set();
    for (const m of messages) {
      for (const b of m.blocks || []) {
        if (b.type === 'tool' && b.name === 'save_memory' && b.display?.saved) {
          const s = b.display.saved;
          if (s?.id && !seen.has(s.id)) {
            seen.add(s.id);
            out.push(s);
          }
        }
      }
    }
    return out;
  }, [messages]);

  const panelArtifacts = artifacts.length ? artifacts : overview?.recentArtifacts || [];
  const artifactScope = artifacts.length ? 'In this chat' : 'Recent from Library';
  const activeSchedules = schedules.filter((s) => s.enabled).slice(0, 3);
  const uploadingAny = attachments.some((a) => a.uploading);
  const canSend = !loading && !uploadingAny && (input.trim().length > 0 || attachments.some((a) => a.id));
  const modelLabel = modelName(model, meta);
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const statusLabel = streaming
    ? 'Running'
    : !runStats
      ? 'Idle'
      : runStats.status === 'error'
        ? 'Failed'
        : runStats.status === 'stopped'
          ? 'Stopped'
          : 'Complete';
  const liveDuration = runStats ? (streaming ? Math.max(0, clock - (runStats.startedAt || clock)) : runStats.durationMs || 0) : 0;
  const suggestions = SUGGESTIONS[mode] || SUGGESTIONS.agent;

  const downloadArtifactById = async (artifact) => {
    try {
      const data = await api.get(`/artifacts/${artifact.id}`);
      const full = data.artifact;
      downloadBlob(
        `${safeFilename(full.title)}.${artifactExtension(full.kind, full.language)}`,
        full.content,
        `${artifactMime(full.kind, full.language)};charset=utf-8`,
      );
    } catch (err) {
      notify(err?.message || 'Could not download the artifact.', 'error');
    }
  };

  const closeArtifactModal = () => {
    setArtifactModal(null);
  };

  return (
    <div
      className={cn('ws', dragging && 'is-dragging')}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="ws-main">
        <header className="ws-head">
          <div className="ws-head-left">
            <h2 className="ws-title" title={conversation?.title || 'New chat'}>
              {conversation?.title || 'New chat'}
            </h2>
            <div className="ws-subline">
              <span className={`mode-chip mode-${mode}`}>{MODE_META[mode]?.label || mode}</span>
              {streaming ? (
                <span className="ws-live">
                  <span className="live-dot" /> Working…
                </span>
              ) : (
                <span className="ws-mode-blurb">{modeBlurb}</span>
              )}
            </div>
          </div>
          <div className="ws-head-right">
            <ModelPicker value={model} onChange={changeModel} meta={meta} metaError={metaError} disabled={streaming} />
            <EffortPicker value={effort} onChange={changeEffort} disabled={streaming} />
            <button
              type="button"
              className={cn('icon-btn ws-panel-toggle', panelOpen && 'is-active')}
              onClick={() => setPanelOpen((v) => !v)}
              title="Mission control"
              aria-label="Toggle mission control"
              aria-pressed={panelOpen}
            >
              <PanelRight size={17} />
              <span className="ws-panel-toggle-label">Mission control</span>
            </button>
          </div>
        </header>

        {loading ? (
          <div className="ws-loading" role="status" aria-live="polite">
            <div className="ws-loading-head">
              <Loader2 size={16} className="spin" />
              <span>Opening conversation…</span>
            </div>
            <div className="ws-skeleton ws-skeleton-user" />
            <div className="ws-skeleton ws-skeleton-assistant" />
            <div className="ws-skeleton ws-skeleton-user short" />
            <div className="ws-skeleton ws-skeleton-assistant tall" />
          </div>
        ) : loadError ? (
          <div className="ws-error">
            <span className="ws-error-icon">
              <AlertTriangle size={24} />
            </span>
            <h2>We couldn’t open this chat</h2>
            <p>{loadError}</p>
            <div className="ws-error-actions">
              <button type="button" className="btn btn-primary" onClick={retryLoad}>
                <RefreshCw size={15} /> Try again
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => navigate('/app', { state: { newChat: Date.now() } })}>
                Start a new chat
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="ws-stage">
              {messages.length === 0 ? (
                <div className="ws-welcome-scroll">
                  <div className="welcome">
                    <div className="welcome-glow" aria-hidden="true" />
                    <Orrery className="orrery-welcome" mood={listening ? 'listening' : 'idle'} />
                    <span className="welcome-eyebrow">
                      <Sparkles size={13} /> {greeting}, {firstName}
                    </span>
                    <h1 className="welcome-title">
                      What should we <em>get done</em> today?
                    </h1>
                    <p className="welcome-sub">
                      <BrandName /> researches the live web, sees your screen, runs code, builds real artifacts and puts whole tasks on
                      autopilot.
                    </p>

                    <div className="suggest-head">
                      <span>
                        <b style={{ color: MODE_META[mode]?.color || '#bf9274' }}>
                          {MODE_META[mode]?.label || (meta?.modes || []).find((m) => m.id === mode)?.name || mode}
                        </b>{' '}
                        mode suggestions
                      </span>
                      <em>{modeBlurb}</em>
                    </div>
                    <div className="suggest-grid">
                      {suggestions.map((s) => {
                        const Icon = s.icon;
                        return (
                          <button
                            key={s.title}
                            type="button"
                            className="suggest-card"
                            style={{ '--mode-color': MODE_META[mode]?.color }}
                            onClick={() => sendMessage(s.text, { mode: s.mode })}
                          >
                            <span className="suggest-icon">
                              <Icon size={17} />
                            </span>
                            <strong>{s.title}</strong>
                            <span className="suggest-text">{s.text}</span>
                            <span className="suggest-go">
                              Try this <ArrowUpRight size={13} />
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    <div className="welcome-chips">
                      <span>
                        <Globe size={13} /> Live web research
                      </span>
                      <span>
                        <MonitorUp size={13} /> Screen &amp; image vision
                      </span>
                      <span>
                        <Layers size={13} /> Editable artifacts
                      </span>
                      <span>
                        <Brain size={13} /> Private memory
                      </span>
                      <span>
                        <Clock size={13} /> Autopilot schedules
                      </span>
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  <div className="ws-messages" ref={scrollRef} onScroll={handleScroll} role="log" aria-label="Conversation">
                    <div className="ws-messages-inner">
                      {messages.map((m, idx) => {
                        const isActiveStream = streaming && m.role === 'assistant' && idx === messages.length - 1;
                        return (
                          <Message
                            key={m.id || `${m.role}-${idx}`}
                            message={m}
                            streaming={isActiveStream}
                            statusNote={isActiveStream ? statusNote : ''}
                            onOpenArtifact={(a) => setArtifactModal({ id: a.id })}
                          />
                        );
                      })}
                      {messages.some(usedComputer) ? (
                        <ChatComputer frame={frame} latest={usedComputer(messages[messages.length - 1])}>
                          <KarjakOverlay annotations={annotations} onDismiss={(aid) => setAnnotations((prev) => prev.filter((a) => a.id !== aid))} />
                          <CompanionCursor
                            cursor={{ visible: Number.isFinite(frame?.x) && Number.isFinite(frame?.y), x: frame?.x, y: frame?.y, label: frame?.label || frame?.action }}
                          />
                        </ChatComputer>
                      ) : null}
                    </div>
                  </div>
                  {showJump ? (
                    <button type="button" className="jump-latest" onClick={jumpToLatest}>
                      <ArrowDown size={14} /> Latest
                    </button>
                  ) : null}
                </>
              )}
            </div>

            <div className="composer-wrap">
              {approvals[0] ? (
                <ApprovalCard
                  key={approvals[0].token}
                  approval={approvals[0]}
                  onClose={() => setApprovals((list) => list.filter((a) => a.token !== approvals[0].token))}
                  inline
                />
              ) : null}
              <form className={cn('composer', listening && 'is-listening')} onSubmit={onSubmit}>
                {attachments.length ? (
                  <div className="composer-atts">
                    {attachments.map((a) => (
                      <div
                        key={a.id || a.tempId}
                        className={cn('att-tile', a.kind === 'image' && 'att-image', a.uploading && 'is-uploading')}
                        title={a.source === 'screen' ? 'Screen capture' : a.name}
                      >
                        {a.kind === 'image' && (a.preview || a.url) ? (
                          <img src={a.preview || a.url} alt={a.name || 'Attachment preview'} />
                        ) : (
                          <span className="att-file-icon">
                            <FileText size={16} />
                          </span>
                        )}
                        <span className="att-name">{a.source === 'screen' ? 'Screen capture' : a.name}</span>
                        {a.uploading ? (
                          <span className="att-spinner">
                            <Loader2 size={13} className="spin" />
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="att-remove"
                            onClick={() => removeAttachment(a.id || a.tempId)}
                            aria-label={`Remove ${a.name}`}
                          >
                            <X size={12} />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                ) : null}

                <textarea
                  ref={textareaRef}
                  className="composer-input"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={onKeyDown}
                  onPaste={handlePaste}
                  placeholder={
                    listening
                      ? 'Listening… just speak. I start when you pause.'
                      : writing
                        ? 'Writing down what you said…'
                        : PLACEHOLDERS[mode] || 'Ask BolBhai anything…'
                  }
                  rows={1}
                  maxLength={MAX_MESSAGE}
                  aria-label="Message BolBhai"
                  disabled={loading}
                />
                <WordSuggest texts={words.messages} value={input} onChange={setInput} inputRef={textareaRef} />

                <div className="composer-bar">
                  <div className="composer-tools">
                    <button
                      type="button"
                      className="composer-tool"
                      onClick={() => fileInputRef.current?.click()}
                      title="Attach files or images (up to 12 MB each)"
                      aria-label="Attach files or images"
                    >
                      <Paperclip size={16} />
                    </button>
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      hidden
                      onChange={(e) => {
                        uploadFiles(e.target.files);
                        e.target.value = '';
                      }}
                    />
                    <input ref={cameraInputRef} type="file" accept="image/*" capture="environment" hidden onChange={capturePhoto} />
                    <button
                      type="button"
                      className={cn('composer-tool', capturing && 'is-active')}
                      onClick={captureScreen}
                      disabled={capturing}
                      title={canShareScreen ? 'Capture a frame of your screen' : 'Take a photo with your camera'}
                      aria-label={canShareScreen ? 'Capture a frame of your screen' : 'Take a photo with your camera'}
                    >
                      {capturing ? <Loader2 size={16} className="spin" /> : canShareScreen ? <MonitorUp size={16} /> : <Camera size={16} />}
                    </button>
                    <button
                      type="button"
                      className={cn('composer-tool', listening && 'is-listening')}
                      onClick={toggleDictation}
                      disabled={writing}
                      title={listening ? 'Done speaking' : 'Speak to BolBhai: it writes down your words and starts when you pause'}
                      aria-label={listening ? 'Stop voice input' : 'Start voice input'}
                      aria-pressed={listening}
                    >
                      {writing ? <Loader2 size={16} className="spin" /> : listening ? <MicOff size={16} /> : <Mic size={16} />}
                      {listening ? <span className="rec-dot" aria-hidden="true" /> : null}
                    </button>
                    <button
                      type="button"
                      className="composer-tool"
                      onClick={() => window.dispatchEvent(new Event('bb:talk'))}
                      title="Talk with BolBhai in a live voice call"
                      aria-label="Talk with BolBhai"
                    >
                      <AudioLines size={16} />
                    </button>
                    {listening || writing ? (
                      <span className="composer-listening" role="status">
                        {listening ? <VoiceWaveform stream={micStream} /> : null}
                        {listening ? 'Listening…' : 'Writing…'}
                      </span>
                    ) : null}
                  </div>
                  <div className="composer-right">
                    <ModePills mode={mode} onChange={changeMode} disabled={streaming || loading} meta={meta} />
                    {streaming ? (
                      <button type="button" className="send-btn send-btn-stop" onClick={stopRun} title="Stop this run" aria-label="Stop this run">
                        <Square size={13} fill="currentColor" />
                      </button>
                    ) : (
                      <button type="submit" className="send-btn" disabled={!canSend} title="Send (Enter)" aria-label="Send message">
                        <ArrowUp size={17} />
                      </button>
                    )}
                  </div>
                </div>
              </form>
              <p className="composer-hint">
                <span>
                  <kbd>Enter</kbd> send · <kbd>Shift</kbd>+<kbd>Enter</kbd> new line
                </span>
                <span className="composer-hint-mode">
                  {(() => {
                    const label = MODE_META[mode]?.label || (meta?.modes || []).find((m) => m.id === mode)?.name || mode;
                    return toolCount ? `${toolCount} tools active in ${label} mode` : `${label} mode`;
                  })()}
                </span>
              </p>
            </div>
          </>
        )}
      </div>

      {panelOpen ? (
        <>
          <div className="ws-panel-backdrop" onClick={() => setPanelOpen(false)} aria-hidden="true" />
          <aside className="ws-panel" aria-label="Mission control">
            <header className="ws-panel-head">
              <div>
                <span className="panel-eyebrow">Mission control</span>
                <h3>{conversation ? 'This run, live' : 'Workspace pulse'}</h3>
              </div>
              <button type="button" className="icon-btn" onClick={() => setPanelOpen(false)} aria-label="Close mission control">
                <PanelRight size={16} />
              </button>
            </header>

            <div className="ws-panel-scroll">
              <section className="panel-card">
                <div className="panel-card-head">
                  <span>
                    <Zap size={13} /> Run telemetry
                  </span>
                  {streaming ? (
                    <span className="panel-live">
                      <span className="live-dot" /> live
                    </span>
                  ) : (
                    <em>{statusLabel}</em>
                  )}
                </div>
                <div className="metric-grid">
                  <div className="metric-tile">
                    <span>Mode</span>
                    <strong style={{ color: MODE_META[mode]?.color }}>{MODE_META[mode]?.label || mode}</strong>
                  </div>
                  <div className="metric-tile">
                    <span>Status</span>
                    <strong>{statusLabel}</strong>
                  </div>
                  <div className="metric-tile metric-wide">
                    <span>Model</span>
                    <strong title={runStats?.modelName || modelLabel}>{runStats?.modelName || modelLabel}</strong>
                  </div>
                  <div className="metric-tile">
                    <span>Step</span>
                    <strong>{runStats?.step ? `${runStats.step}${runStats.maxSteps ? ` / ${runStats.maxSteps}` : ''}` : '—'}</strong>
                  </div>
                  <div className="metric-tile">
                    <span>Tools used</span>
                    <strong>{runStats ? runStats.tools || 0 : '—'}</strong>
                  </div>
                  <div className="metric-tile">
                    <span>Sources read</span>
                    <strong>{runStats ? runStats.sources || 0 : '—'}</strong>
                  </div>
                  <div className="metric-tile">
                    <span>Tokens</span>
                    <strong>{runStats?.usage?.totalTokens ? formatNumber(runStats.usage.totalTokens) : '—'}</strong>
                  </div>
                  <div className="metric-tile metric-wide">
                    <span>Duration</span>
                    <strong>{runStats ? formatDuration(liveDuration) : '—'}</strong>
                  </div>
                </div>
                {!runStats ? (
                  <p className="panel-note">Send a message and live telemetry — steps, tools, sources, tokens and timing — appears here.</p>
                ) : null}
              </section>

              <section className="panel-card">
                <div className="panel-card-head">
                  <span>
                    <Layers size={13} /> Artifacts
                  </span>
                  <em>{artifactScope}</em>
                </div>
                {panelArtifacts.length === 0 ? (
                  <p className="panel-empty">
                    Nothing yet. Artifacts <BrandName /> builds — HTML apps, dashboards, reports, SVG and code — appear here and in your Library.
                  </p>
                ) : (
                  <ul className="panel-artifacts">
                    {panelArtifacts.slice(0, 6).map((a) => {
                      const km = KIND_META[a.kind] || KIND_META.text;
                      const Icon = km.icon;
                      return (
                        <li key={a.id}>
                          <button
                            type="button"
                            className="panel-artifact"
                            onClick={() => setArtifactModal({ id: a.id })}
                            title={`Open ${a.title}`}
                          >
                            <span className="panel-artifact-icon" style={{ color: km.color }}>
                              <Icon size={15} />
                            </span>
                            <span className="panel-artifact-text">
                              <strong>{a.title}</strong>
                              <em>
                                {km.label}
                                {a.chars ? ` · ${formatNumber(a.chars)} chars` : ''}
                                {a.updatedAt ? ` · ${timeAgo(a.updatedAt)}` : ''}
                              </em>
                            </span>
                            <ArrowUpRight size={13} className="panel-artifact-go" />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {panelArtifacts.some((a) => a.chars) ? (
                  <button
                    type="button"
                    className="panel-download"
                    onClick={() => downloadArtifactById(panelArtifacts[0])}
                    title="Download the latest artifact"
                  >
                    Download latest
                  </button>
                ) : null}
              </section>

              <section className="panel-card">
                <div className="panel-card-head">
                  <span>
                    <Brain size={13} /> Memory
                  </span>
                  <em>{overview?.counts?.memories ?? '—'} saved</em>
                </div>
                {sessionMemories.length ? (
                  <ul className="panel-memories">
                    {sessionMemories.slice(0, 4).map((m) => (
                      <li key={m.id}>
                        <span className={`memory-cat cat-${m.category}`}>{m.category}</span>
                        <p>{m.content}</p>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="panel-empty">
                    Preferences and context <BrandName /> saves during chats show up here and are used in future conversations.
                  </p>
                )}
                <Link to="/library?tab=memories" className="panel-more">
                  Manage memories <ArrowUpRight size={12} />
                </Link>
              </section>

              <section className="panel-card">
                <div className="panel-card-head">
                  <span>
                    <CalendarClock size={13} /> Autopilot
                  </span>
                  <em>{overview?.counts?.schedules ?? '—'} total</em>
                </div>
                {activeSchedules.length === 0 ? (
                  <p className="panel-empty">No active automations yet. Schedule a recurring brief, monitor or report and it runs on its own.</p>
                ) : (
                  <ul className="panel-schedules">
                    {activeSchedules.map((s) => (
                      <li key={s.id}>
                        <span className="panel-schedule-dot" />
                        <span className="panel-schedule-text">
                          <strong>{s.title}</strong>
                          <em>
                            {s.human} · next {untilLabel(s.nextRunAt)}
                          </em>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                <Link to="/autopilot" className="panel-more">
                  Open Autopilot <ArrowUpRight size={12} />
                </Link>
              </section>
            </div>

            <div className="ws-panel-foot">
              <Link to="/library" className="panel-foot-link">
                <Layers size={12} /> Library
              </Link>
              <Link to="/autopilot" className="panel-foot-link">
                <Clock size={12} /> Autopilot
              </Link>
              <button type="button" className="panel-foot-link" onClick={() => setOverviewTick((t) => t + 1)} disabled={overviewLoading} aria-busy={overviewLoading} title="Reload mission control">
                <RefreshCw size={12} className={overviewLoading ? 'spin' : undefined} /> {overviewLoading ? 'Refreshing…' : 'Refresh'}
              </button>
            </div>
          </aside>
        </>
      ) : null}

      {dragging ? (
        <div className="ws-drop-overlay" aria-hidden="true">
          <div className="ws-drop-card">
            <UploadCloud size={30} />
            <strong>Drop to attach</strong>
            <span>Images, PDFs, CSVs, text and code files up to 12 MB</span>
          </div>
        </div>
      ) : null}

      {artifactModal ? (
        <ArtifactModal
          artifactId={artifactModal.id}
          onClose={closeArtifactModal}
          onChanged={(a) => {
            setArtifacts((prev) => {
              if (!prev.some((x) => x.id === a.id)) return prev;
              return prev.map((x) => (x.id === a.id ? { ...x, ...a } : x));
            });
            setMessages((prev) =>
              prev.map((m) => ({
                ...m,
                blocks: (m.blocks || []).map((b) =>
                  b.type === 'tool' && b.display?.artifact?.id === a.id
                    ? {
                        ...b,
                        display: {
                          ...b.display,
                          artifact: {
                            ...b.display.artifact,
                            title: a.title,
                            kind: a.kind,
                            description: a.description,
                            language: a.language,
                          },
                        },
                      }
                    : b,
                ),
              })),
            );
            setOverviewTick((t) => t + 1);
          }}
          onDeleted={(deletedId) => {
            setArtifacts((prev) => prev.filter((a) => a.id !== deletedId));
            setMessages((prev) =>
              prev.map((m) => ({
                ...m,
                blocks: (m.blocks || []).map((b) => {
                  if (b.type === 'tool' && b.display?.artifact?.id === deletedId) {
                    const { artifact: _gone, ...restDisplay } = b.display || {};
                    return { ...b, display: restDisplay };
                  }
                  return b;
                }),
              })),
            );
            setOverviewTick((t) => t + 1);
          }}
        />
      ) : null}
    </div>
  );
}
