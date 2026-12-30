import { api } from './api.js';
import { hostPlatform } from './deviceControl.js';
import { liveHands } from './liveHands.js';
import { liveScreen } from './liveScreen.js';
import { cachedLocation, requestBrowserLocation } from './location.js';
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

/** How loud one piece of microphone sound is (0 to 1). */
function loudness(piece) {
  const samples = new Int16Array(piece);
  return Math.sqrt(samples.reduce((sum, v) => sum + (v / 32768) ** 2, 0) / samples.length);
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
    if (!track) return;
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

/** Trims long leading/trailing room silence from PCM 40ms frames so ASR doesn't hallucinate phrases on silence. */
export function trimSilence(pieces, padFrames = 6) {
  if (!Array.isArray(pieces) || !pieces.length) return [];
  const levels = pieces.map((p) => loudness(p));
  const peak = Math.max(...levels, 0);
  if (peak < 0.0025) return [];
  if (pieces.length <= padFrames * 2 + 2) return pieces;
  const threshold = Math.max(0.0035, peak * 0.08);
  const first = levels.findIndex((lv) => lv >= threshold);
  if (first < 0) return [];
  let last = levels.length - 1;
  while (last > first && levels[last] < threshold) last -= 1;
  const from = Math.max(0, first - padFrames);
  const to = Math.min(pieces.length, last + padFrames + 1);
  return pieces.slice(from, to);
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
      const trimmed = trimSilence(pieces);
      if (!trimmed.length) {
        end();
        return;
      }
      const languages = [...new Set((navigator.languages || [navigator.language || '']).map((l) => String(l || '').split('-')[0].toLowerCase()).filter(Boolean))].slice(0, 6);
      const { text } = await api.post('/voice/transcribe', { audio: toBase64(wavOf(trimmed)), languages });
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
          if (isSpeech(loudness(piece))) heardAt = Date.now();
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

const MINE_MS = 1500;

/** A picture (data URL) in the form Google takes. */
const inline = (url) => ({ mimeType: url.slice(5, url.indexOf(';')), data: url.slice(url.indexOf(',') + 1) });

/**
 * Starts one live voice call. The model hears the voice itself, so it can react to tone as well as words, and the
 * user can talk over it at any time. It also sees the user's screen (liveScreen.js) and can use it (liveHands.js).
 * Must be called from a click or key press, or the browser keeps it silent.
 * `on`: state(name, stream), silent(text), heard(text), said(text), mood(name), task(args), stopTask(), notSaved(),
 * end(message), picture(screen or null), work(what it does on the screen, or null), ask(question or null), marks(list).
 * Returns end(), tell(text), which lets the voice know how the work it started is going, type(text), answer(yes),
 * stop(), which ends the work but not the call, and mute(on).
 */
export function startTalk(on, { audio: preAudio } = {}) {
  stopSpeaking();
  voiceCall.on = true;
  const audio = preAudio || new (window.AudioContext || window.webkitAudioContext)();
  const beforeOpen = []; // what is said while the line is being opened
  const playing = new Set();
  let playAt = 0;
  let stream = null;
  let ws = null;
  let model = '';
  let ready = false;
  let openedAt = 0;
  let breaks = 0; // lines in a row that broke soon
  let ended = false;
  let lastVoice = Date.now();
  let turn = { user: '', reply: '', mood: '' };
  let paused = false; // the voice has finished what it said last
  let muted = false;
  let shownAt = 0; // a picture was sent, which makes the voice start anew
  let heardAt = 0;
  let nudge = null;
  let conversationId = null;
  let speaks = ''; // the language the user is known for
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

  const screen = liveScreen(on.picture);
  const hands = liveHands({
    screen,
    on: { work: on.work, ask: on.ask, marks: on.marks, stop: on.stopTask, dryRun: on.dryRun, speaks: () => speaks },
    say: {
      turn(picture, text) {
        shownAt = Date.now();
        send({ clientContent: { turns: [{ role: 'user', parts: [...(picture ? [{ inlineData: inline(picture) }] : []), { text }] }], turnComplete: true } });
      },
      frame: (picture) => send({ realtimeInput: { video: inline(picture) } }),
      answer: ({ id, name }, response, scheduling) => ready && send({ toolResponse: { functionResponses: [{ id, name, response, scheduling }] } }),
      playing: () => playing.size > 0,
    },
  });

  const finishTurn = () => {
    if (!turn.reply.trim()) return; // the user only paused, or was still talking
    const done = turn;
    turn = { user: '', reply: '', mood: '' };
    saving = saving
      .then(async () => {
        if (!done.user.trim() && !conversationId) return; // a talk begins with the user
        ({ conversationId } = await api.post('/voice/turn', { ...done, model, conversationId }));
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
    hands.halt();
    screen.close();
    finishTurn();
    hush();
    ws?.close();
    stream?.getTracks().forEach((track) => track.stop());
    audio.close().catch(() => {});
    on.end(message);
  };

  const quiet = setInterval(() => {
    if (Date.now() - lastVoice > QUIET_MS && !playing.size && !hands.working()) end('The call ended after 3 quiet minutes. Tap Talk to go on.');
  }, 5000);

  let looking = 0; // searches that are still running, also while the voice says "one moment"
  const rest = () => on.state(looking ? 'thinking' : 'listening', stream);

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
      if (!playing.size) rest();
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
      hands.halt();
      response = await on.stopTask();
    } else if (name === 'show_on_screen') {
      response = await hands.show(args).catch((err) => ({ error: err.message }));
    } else {
      looking += 1;
      on.state('thinking', stream);
      const wantsGeo = name === 'get_weather';
      const freshLoc = await requestBrowserLocation({ prompt: wantsGeo, forceRefresh: wantsGeo, timeoutMs: wantsGeo ? 4000 : 1800 }).catch(() => null);
      const loc = (freshLoc && !freshLoc.error ? freshLoc : null) || cachedLocation();
      const { display, ...told } = await api
        .post('/voice/tool', { name, args, timezone: localTimezone(), ...(loc ? { location: loc } : {}) })
        .catch((err) => ({ error: err.message }));
      looking -= 1;
      if (ended) return { id, name, response: {} };
      if (display) on.found?.(display);
      if (!looking && !playing.size) rest();
      response = told;
    }
    return { id, name, response };
  };

  const receive = async (message, line) => {
    if (message.setupComplete) {
      ready = true;
      if (openedAt) hands.resume();
      openedAt = Date.now();
      if (turn.user.trim() && !turn.reply && !hands.working()) hands.write(turn.user.trim()); // the last line broke before it answered this
      for (const piece of beforeOpen.splice(0)) ws.send(piece);
      on.state('listening', stream);
      return;
    }
    if (message.toolCall) {
      const calls = message.toolCall.functionCalls.filter((call) => !hands.call(call)); // the hands answer theirs themselves
      if (!calls.length) return;
      const functionResponses = await Promise.all(calls.map(runTool));
      if (line.readyState === WebSocket.OPEN) line.send(JSON.stringify({ toolResponse: { functionResponses } }));
      return;
    }
    const content = message.serverContent;
    if (!content || ended) return;
    // A new picture interrupts the voice too, but only the user may cut its sentence off.
    if (content.interrupted && (Date.now() - shownAt > MINE_MS || Date.now() - heardAt < MINE_MS)) {
      hush();
      rest();
    }
    for (const part of content.modelTurn?.parts || []) {
      if (!part.inlineData?.data) continue;
      hands.voice('speaks');
      play(part.inlineData.data);
    }
    if (content.inputTranscription?.text) {
      if (paused) finishTurn();
      lastVoice = Date.now();
      heardAt = lastVoice;
      clearTimeout(nudge);
      hands.heard(content.inputTranscription.text);
      if (/[.?!।]$/.test(turn.user) && !/^\s/.test(content.inputTranscription.text)) turn.user += ' '; // a new sentence after a pause
      turn.user += content.inputTranscription.text;
      on.heard(turn.user.trim());
      window.dispatchEvent(new Event('bb:activity'));
    }
    if (content.outputTranscription?.text) {
      lastVoice = Date.now();
      turn.reply += `${paused && turn.reply ? ' ' : ''}${content.outputTranscription.text}`;
      paused = false;
      on.said(turn.reply.trim());
    }
    const over = content.turnComplete || content.interrupted;
    if (over) hands.voice('over');
    else if (content.generationComplete) hands.voice('made');
    if (content.turnComplete && turn.user.trim() && !turn.reply && !playing.size && !hands.working()) {
      // Now and then the model only notes the mood and ends its turn. Nobody should be left without an answer.
      clearTimeout(nudge);
      nudge = setTimeout(() => send({ realtimeInput: { text: 'Answer what I just said, out loud.' } }), NO_ANSWER_MS);
    }
    if (over) {
      paused = true;
      if (!hands.working()) finishTurn();
    }
  };

  const connect = async (attempt) => {
    await saving; // a new line has to know what was said on the last one
    const freshLoc = await requestBrowserLocation({ prompt: false, timeoutMs: 2500 }).catch(() => null);
    const loc = (freshLoc && !freshLoc.error ? freshLoc : null) || cachedLocation();
    const pass = await api.post('/voice/session', { attempt, conversationId, timezone: localTimezone(), ...(loc ? { location: loc } : {}) });
    if (ended) return;
    ({ model, speaks } = pass);
    const line = new WebSocket(`${LIVE_URL}?access_token=${encodeURIComponent(pass.token)}`);
    ws = line;
    line.binaryType = 'arraybuffer';
    line.onopen = () => line.send(JSON.stringify({ setup: { model } }));
    line.onmessage = ({ data }) => {
      try {
        const parsed = JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data));
        receive(parsed, line).catch(() => {});
      } catch {
        /* ignore malformed frame */
      }
    };
    line.onclose = ({ reason }) => {
      if (ended) return;
      const refused = !ready || /quota/i.test(reason); // it does not answer, or its free limit is used up
      ready = false;
      finishTurn();
      // Google cuts every line after a while. The call goes on over a new one, unless that one breaks at once as well.
      if (!refused) breaks = Date.now() - openedAt < STEADY_MS ? breaks + 1 : 0;
      if (breaks > 1) {
        end('The voice line keeps breaking. Check your internet connection, then tap Talk to go on.');
        return;
      }
      on.state('connecting', stream);
      connect(refused ? attempt + 1 : 0).catch((err) => end(err.message)); // the next model, until the server has no other one
    };
  };

  const listen = async () => {
    stream = await askForMic();
    if (ended) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    on.state('connecting', stream);
    const isSpeech = speechSpotter();
    const onPiece = (data) => {
      const piece = muted ? new ArrayBuffer(data.byteLength) : data;
      send({ realtimeInput: { audio: { data: toBase64(piece), mimeType: 'audio/pcm;rate=16000' } } });
      const loud = isSpeech(loudness(piece)) && !playing.size; // else it may be the voice itself, from the loudspeaker
      if (loud) heardAt = Date.now();
      hands.tick(Date.now(), loud);
    };
    await readMic(audio, stream, onPiece, on.silent);
  };

  on.state('connecting', null);
  audio.resume().catch(() => {});
  Promise.all([listen(), connect(0)]).catch((err) => end(micProblem(err) || 'The voice call could not start.'));
  return {
    end,
    tell: (text) => send({ realtimeInput: { text } }),
    type(text) {
      hush(); // the user comes first
      if (paused) finishTurn();
      lastVoice = Date.now();
      turn.user = `${turn.user} ${text}`.trim();
      on.heard(turn.user);
      hands.typed(text);
    },
    answer: hands.answer,
    stop() {
      hands.halt();
      return on.stopTask();
    },
    mute: (off) => (muted = off),
  };
}
