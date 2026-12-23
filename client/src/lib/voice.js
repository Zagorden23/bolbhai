import { api } from './api.js';
import { hostPlatform } from './deviceControl.js';
import { localTimezone, stopSpeaking, voiceCall } from './utils.js';

const LIVE_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
const QUIET_MS = 3 * 60 * 1000;
const NO_ANSWER_MS = 2000;
const STEADY_MS = 30_000;

const MIC_PROBLEMS = {
  NotAllowedError: (it) => `The ${it} is blocked. Allow it with the icon next to the web address, then try again.`,
  NotFoundError: (it) => `No ${it} was found. Connect one and try again.`,
  NotReadableError: (it) => `Another program is using the ${it}. Close it and try again.`,
};
const APPLE_BROWSERS = { CriOS: 'Chrome', FxiOS: 'Firefox', EdgiOS: 'Edge' };

/** What went wrong with the microphone (or `it`: the camera), and what the user can do about it on this device. */
export function micProblem(err, agent = navigator.userAgent, it = 'microphone') {
  if (err.name === 'NotAllowedError' && /iPhone|iPad/.test(agent)) {
    const app = APPLE_BROWSERS[agent.match(/CriOS|FxiOS|EdgiOS/)?.[0]] || 'Safari';
    const name = it[0].toUpperCase() + it.slice(1);
    return `The ${it} is blocked. On your iPhone or iPad, open Settings → Apps → ${app} and turn on ${name}. Then reload this page, start the ${it} again and choose Allow.`;
  }
  return MIC_PROBLEMS[err.name]?.(it) || err.message;
}

const UNMUTE = {
  windows: 'Press the microphone key on your keyboard, or open Settings → System → Sound, choose your microphone under Input and unmute it.',
  mac: 'Open System Settings → Sound → Input, choose your microphone and raise its input volume.',
  linux: 'Open your sound settings, choose your microphone under Input and unmute it.',
  chromeos: 'Click the time in the corner of the screen, open the audio settings and unmute your microphone.',
  android: 'Pull down the quick settings and turn on Mic access.',
  ios: 'End any phone call and close other apps that use the microphone.',
};

/** For a microphone that gives no sound at all: which one it is, and how to unmute it on this system. */
export function silentMic(name, muted, os = hostPlatform()) {
  const mic = name ? `Your microphone "${name}"` : 'Your microphone';
  return `${mic} ${muted ? 'is muted' : 'gives no sound at all. If you are speaking now, it is muted'}. ${UNMUTE[os]}`;
}

function toBase64(buffer) {
  let text = '';
  for (const byte of new Uint8Array(buffer)) text += String.fromCharCode(byte);
  return btoa(text);
}

async function askForMic() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot use the microphone.');
  return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
}

const MUTED_MS = 1000;
const NO_SOUND_MS = 6000; // longer, because a microphone with noise control can be fully silent while nobody speaks

/**
 * Hands over the sound of the microphone in pieces of 40 milliseconds (16 kHz, 16-bit, mono). `onSilent` gets a text
 * for the user when no sound comes at all, and '' when it is back: a muted microphone still counts as an open one.
 */
async function readMic(audio, stream, onPiece, onSilent) {
  audio.resume().catch(() => {}); // an iPhone pauses the sound while it asks for permission
  await audio.audioWorklet.addModule('/mic-worklet.js');
  const mic = new AudioWorkletNode(audio, 'mic', { numberOfOutputs: 0 });
  const track = stream.getAudioTracks()[0];
  let soundAt = Date.now();
  let silent = false;
  mic.port.onmessage = ({ data }) => {
    if (new Int16Array(data).some(Boolean)) soundAt = Date.now();
    onPiece(data);
  };
  audio.createMediaStreamSource(stream).connect(mic);
  const watch = setInterval(() => {
    if (audio.state === 'closed') {
      clearInterval(watch);
      return;
    }
    const nothing = Date.now() - soundAt > (track.muted ? MUTED_MS : NO_SOUND_MS);
    if (nothing === silent) return;
    silent = nothing;
    onSilent(silent ? silentMic(track.label, track.muted) : '');
  }, 250);
}

/** Puts pieces of microphone sound together into one WAV file. */
export function wavOf(pieces) {
  const size = pieces.reduce((sum, piece) => sum + piece.byteLength, 0);
  const wav = new DataView(new ArrayBuffer(44 + size));
  const word = (at, text) => [...text].forEach((c, i) => wav.setUint8(at + i, c.charCodeAt(0)));
  word(0, 'RIFF');
  wav.setUint32(4, 36 + size, true);
  word(8, 'WAVEfmt ');
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true); // plain PCM
  wav.setUint16(22, 1, true); // one channel
  wav.setUint32(24, 16000, true);
  wav.setUint32(28, 32000, true); // bytes per second
  wav.setUint16(32, 2, true);
  wav.setUint16(34, 16, true);
  word(36, 'data');
  wav.setUint32(40, size, true);
  let at = 44;
  for (const piece of pieces) {
    new Uint8Array(wav.buffer).set(new Uint8Array(piece), at);
    at += piece.byteLength;
  }
  return wav.buffer;
}

const PAUSE_MS = 1500;
const NO_SPEECH_MS = 8000;
const LONGEST_MS = 60_000;

/**
 * Tells speech from the noise of the room, for loud and quiet microphones alike: speech is clearly louder than the
 * quietest moment lately. Takes the loudness (0 to 1) of one piece of 40 milliseconds.
 */
export function speechSpotter() {
  let room = 0.005;
  return (level) => {
    room = Math.min(level, room * 1.02 + 0.00001);
    return level > Math.max(0.004, room * 3);
  };
}

/**
 * Records what the user says and has the server write it down, in any language. It stops by itself after a pause.
 * The browser's own speech service is not used: in Chrome it often hears nothing and does not say so.
 * Must be called from a click. `on`: open(stream), writing(), text(words), end(message).
 */
export function startDictation(on) {
  stopSpeaking();
  const audio = new (window.AudioContext || window.webkitAudioContext)();
  const pieces = [];
  let stream = null;
  let startedAt = 0;
  let heardAt = 0;
  let closed = false; // the microphone is off
  let ended = false;
  const isSpeech = speechSpotter();

  const closeMic = () => {
    closed = true;
    clearInterval(watch);
    stream?.getTracks().forEach((track) => track.stop());
    audio.close().catch(() => {});
  };
  const end = (message = '') => {
    if (!closed) closeMic();
    if (ended) return;
    ended = true;
    on.end(message);
  };
  const stop = async () => {
    if (closed) return;
    closeMic();
    if (!pieces.length) {
      end();
      return;
    }
    on.writing();
    try {
      const { text } = await api.post('/voice/transcribe', { audio: toBase64(wavOf(pieces)) });
      if (ended) return;
      if (text) on.text(text);
      end(text ? '' : 'I did not hear any words. Please try again a little closer to the microphone.');
    } catch (err) {
      end(err.message);
    }
  };

  const watch = setInterval(() => {
    const now = Date.now();
    if (!startedAt) return; // still asking for permission
    if (heardAt ? now - heardAt > PAUSE_MS || now - startedAt > LONGEST_MS : false) stop();
    else if (!heardAt && now - startedAt > NO_SPEECH_MS) {
      const name = stream.getAudioTracks()[0]?.label;
      end(`I heard nothing from ${name ? `"${name}"` : 'your microphone'}. Check that it is not muted and is the right one, then tap the microphone and speak.`);
    }
  }, 200);

  audio.resume().catch(() => {});
  askForMic()
    .then((granted) => {
      stream = granted;
      if (closed) {
        stream.getTracks().forEach((track) => track.stop());
        return undefined;
      }
      startedAt = Date.now();
      on.open(stream);
      return readMic(
        audio,
        stream,
        (piece) => {
          const samples = new Int16Array(piece);
          if (isSpeech(Math.sqrt(samples.reduce((sum, v) => sum + (v / 32768) ** 2, 0) / samples.length))) heardAt = Date.now();
          pieces.push(piece);
        },
        (problem) => {
          if (problem && !heardAt) end(`${problem} Then tap the microphone again.`);
        },
      );
    })
    .catch((err) => end(micProblem(err) || 'The microphone could not be started.'));
  return { stop, abort: () => end() };
}

/**
 * Starts one live voice call. The model hears the voice itself, so it can react to tone as well as words, and the
 * user can talk over it at any time. Must be called from a click or key press, or the browser keeps it silent.
 * `on`: state(name, stream), silent(text), heard(text), said(text), mood(name), task(args), stopTask(), notSaved(), end(message).
 * Returns end() and tell(text), which lets the voice know how the work it started is going.
 */
export function startTalk(on) {
  stopSpeaking();
  voiceCall.on = true;
  const audio = new (window.AudioContext || window.webkitAudioContext)();
  const beforeOpen = []; // what is said while the line is being opened
  const playing = new Set();
  let playAt = 0;
  let stream = null;
  let ws = null;
  let model = '';
  let ready = false;
  let openedAt = 0;
  let ended = false;
  let lastVoice = Date.now();
  let turn = { user: '', reply: '', mood: '' };
  let nudge = null;
  let conversationId = null;
  let saving = Promise.resolve();

  const send = (message) => {
    const text = JSON.stringify(message);
    if (ready && ws.readyState === WebSocket.OPEN) ws.send(text);
    else if (beforeOpen.push(text) > 750) beforeOpen.shift(); // the last 30 seconds
  };

  const hush = () => {
    for (const source of playing) {
      source.onended = null;
      source.stop();
    }
    playing.clear();
    playAt = 0;
  };

  const finishTurn = () => {
    if (!turn.user.trim() || !turn.reply.trim()) return; // the user only paused, or was still talking
    const done = turn;
    turn = { user: '', reply: '', mood: '' };
    saving = saving
      .then(() => api.post('/voice/turn', { ...done, model, conversationId }))
      .then((saved) => {
        conversationId = saved.conversationId;
        window.dispatchEvent(new CustomEvent('bb:conversations-changed'));
      })
      .catch(() => on.notSaved());
  };

  const end = (message = '') => {
    if (ended) return;
    ended = true;
    voiceCall.on = false;
    clearInterval(quiet);
    clearTimeout(nudge);
    finishTurn();
    hush();
    ws?.close();
    stream?.getTracks().forEach((track) => track.stop());
    audio.close().catch(() => {});
    on.end(message);
  };

  const quiet = setInterval(() => {
    if (Date.now() - lastVoice > QUIET_MS && !playing.size) end('The call ended after 3 quiet minutes. Tap Talk to go on.');
  }, 5000);

  const play = (base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const pcm = new Int16Array(bytes.buffer, 0, bytes.length >> 1);
    if (!pcm.length) return;
    clearTimeout(nudge);
    const buffer = audio.createBuffer(1, pcm.length, 24000);
    buffer.copyToChannel(Float32Array.from(pcm, (v) => v / 32768), 0);
    const source = audio.createBufferSource();
    source.buffer = buffer;
    source.connect(audio.destination);
    playAt = Math.max(playAt, audio.currentTime + 0.03);
    source.start(playAt);
    playAt += buffer.duration;
    playing.add(source);
    source.onended = () => {
      playing.delete(source);
      if (!playing.size) on.state('listening', stream);
    };
    on.state('speaking', stream);
  };

  const runTool = async ({ id, name, args = {} }) => {
    let response;
    if (name === 'note_mood') {
      turn.mood = args.mood;
      on.mood(args.mood);
      response = { ok: true };
    } else if (name === 'start_task') {
      on.task(args);
      response = { ok: true, started: 'It is now running on screen in Karjak Live. You will get a report when it ends or needs the user.' };
    } else if (name === 'stop_task') {
      response = await on.stopTask();
    } else {
      on.state('thinking', stream);
      response = await api.post('/voice/tool', { name, args, timezone: localTimezone() }).catch((err) => ({ error: err.message }));
    }
    return { id, name, response };
  };

  const receive = async (message, line) => {
    if (message.setupComplete) {
      ready = true;
      openedAt = Date.now();
      if (turn.user.trim() && !turn.reply) send({ realtimeInput: { text: turn.user.trim() } }); // the last line broke before it answered this
      for (const piece of beforeOpen.splice(0)) ws.send(piece);
      on.state('listening', stream);
      return;
    }
    if (message.toolCall) {
      const functionResponses = await Promise.all(message.toolCall.functionCalls.map(runTool));
      if (line.readyState === WebSocket.OPEN) line.send(JSON.stringify({ toolResponse: { functionResponses } }));
      return;
    }
    const content = message.serverContent;
    if (!content || ended) return;
    if (content.interrupted) {
      hush();
      on.state('listening', stream);
    }
    for (const part of content.modelTurn?.parts || []) if (part.inlineData?.data) play(part.inlineData.data);
    if (content.inputTranscription?.text) {
      lastVoice = Date.now();
      clearTimeout(nudge);
      if (/[.?!।]$/.test(turn.user) && !/^\s/.test(content.inputTranscription.text)) turn.user += ' '; // a new sentence after a pause
      turn.user += content.inputTranscription.text;
      on.heard(turn.user.trim());
      window.dispatchEvent(new Event('bb:activity'));
    }
    if (content.outputTranscription?.text) {
      lastVoice = Date.now();
      turn.reply += content.outputTranscription.text;
      on.said(turn.reply.trim());
    }
    if (content.turnComplete && turn.user.trim() && !turn.reply && !playing.size) {
      // Now and then the model only notes the mood and ends its turn. Nobody should be left without an answer.
      clearTimeout(nudge);
      nudge = setTimeout(() => send({ realtimeInput: { text: 'Answer what I just said, out loud.' } }), NO_ANSWER_MS);
    }
    if (content.turnComplete || content.interrupted) finishTurn();
  };

  const connect = async (attempt) => {
    await saving; // a new line has to know what was said on the last one
    const pass = await api.post('/voice/session', { attempt, conversationId, timezone: localTimezone() });
    if (ended) return;
    model = pass.model;
    const line = new WebSocket(`${LIVE_URL}?access_token=${pass.token}`);
    ws = line;
    line.binaryType = 'arraybuffer';
    line.onopen = () => line.send(JSON.stringify({ setup: { model } }));
    line.onmessage = ({ data }) => receive(JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data)), line);
    line.onclose = () => {
      if (ended) return;
      const again = (next) => connect(next).catch((err) => end(err.message));
      if (!ready) {
        again(attempt + 1); // the next model, until the server has no other one
        return;
      }
      // Google cuts every line after a while. The call goes on over a new one, unless that one breaks at once as well.
      ready = false;
      finishTurn();
      if (Date.now() - openedAt < STEADY_MS) end('The voice line keeps breaking. Check your internet connection, then tap Talk to go on.');
      else {
        on.state('connecting', stream);
        again(0);
      }
    };
  };

  const listen = async () => {
    stream = await askForMic();
    if (ended) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    on.state('connecting', stream);
    const onPiece = (data) => send({ realtimeInput: { audio: { data: toBase64(data), mimeType: 'audio/pcm;rate=16000' } } });
    await readMic(audio, stream, onPiece, on.silent);
  };

  on.state('connecting', null);
  audio.resume().catch(() => {});
  Promise.all([listen(), connect(0)]).catch((err) => end(micProblem(err) || 'The voice call could not start.'));
  return { end, tell: (text) => send({ realtimeInput: { text } }) };
}
