import { api } from './api.js';
import { localTimezone, stopSpeaking, voiceCall } from './utils.js';

const LIVE_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
const QUIET_MS = 3 * 60 * 1000;
const NO_ANSWER_MS = 2000;

const MIC_PROBLEMS = {
  NotAllowedError: 'The microphone is blocked. Allow it with the icon next to the web address, then try again.',
  NotFoundError: 'No microphone was found. Connect one and try again.',
  NotReadableError: 'Another program is using the microphone. Close it and try again.',
};

function toBase64(buffer) {
  let text = '';
  for (const byte of new Uint8Array(buffer)) text += String.fromCharCode(byte);
  return btoa(text);
}

/**
 * Starts one live voice call. The model hears the voice itself, so it can react to tone as well as words, and the
 * user can talk over it at any time. Must be called from a click or key press, or the browser keeps it silent.
 * `on`: state(name, stream), heard(text), said(text), mood(name), task(args), notSaved(), end(message).
 */
export function startTalk(on) {
  stopSpeaking();
  voiceCall.on = true;
  const audio = new (window.AudioContext || window.webkitAudioContext)();
  const beforeOpen = []; // what the user says while the line is still being opened
  const playing = new Set();
  let playAt = 0;
  let stream = null;
  let ws = null;
  let model = '';
  let ready = false;
  let ended = false;
  let lastVoice = Date.now();
  let turn = { user: '', reply: '', mood: '' };
  let nudge = null;
  let conversationId = null;
  let saving = Promise.resolve();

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
      response = { ok: true, started: 'It is now running on screen in Karjak Live.' };
    } else {
      on.state('thinking', stream);
      response = await api.post('/voice/tool', { name, args, timezone: localTimezone() }).catch((err) => ({ error: err.message }));
    }
    return { id, name, response };
  };

  const receive = async (message) => {
    if (message.setupComplete) {
      ready = true;
      for (const piece of beforeOpen.splice(0)) ws.send(piece);
      on.state('listening', stream);
      return;
    }
    if (message.toolCall) {
      const functionResponses = await Promise.all(message.toolCall.functionCalls.map(runTool));
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ toolResponse: { functionResponses } }));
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
      nudge = setTimeout(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ realtimeInput: { text: 'Answer what I just said, out loud.' } }));
      }, NO_ANSWER_MS);
    }
    if (content.turnComplete || content.interrupted) finishTurn();
  };

  const connect = async (attempt) => {
    const pass = await api.post('/voice/session', { attempt, timezone: localTimezone() });
    if (ended) return;
    model = pass.model;
    ws = new WebSocket(`${LIVE_URL}?access_token=${pass.token}`);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => ws.send(JSON.stringify({ setup: { model } }));
    ws.onmessage = ({ data }) => receive(JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data)));
    ws.onclose = () => {
      if (ended) return;
      if (ready) end('The voice line was closed. Tap Talk to go on.');
      else connect(attempt + 1).catch((err) => end(err.message)); // the next model, until the server has no other one
    };
  };

  const listen = async () => {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot use the microphone.');
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    if (ended) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    on.state('connecting', stream);
    await audio.audioWorklet.addModule('/mic-worklet.js');
    const mic = new AudioWorkletNode(audio, 'mic', { numberOfOutputs: 0 });
    mic.port.onmessage = ({ data }) => {
      const piece = JSON.stringify({ realtimeInput: { audio: { data: toBase64(data), mimeType: 'audio/pcm;rate=16000' } } });
      if (!ready) {
        beforeOpen.push(piece);
        if (beforeOpen.length > 750) beforeOpen.shift(); // the last 30 seconds
      } else if (ws.readyState === WebSocket.OPEN) ws.send(piece);
    };
    audio.createMediaStreamSource(stream).connect(mic);
  };

  on.state('connecting', null);
  audio.resume().catch(() => {});
  Promise.all([listen(), connect(0)]).catch((err) => end(MIC_PROBLEMS[err.name] || err.message || 'The voice call could not start.'));
  return { end };
}
