import { DateTime } from 'luxon';
import { GEMINI_API_KEY } from '../config.js';
import { Memory } from '../models/Memory.js';
import { Message } from '../models/Message.js';
import { HttpError } from '../utils/validate.js';
import { describeHabits, habitsOf } from './habits.js';
import { streamChat } from './providers.js';

export const VOICES = ['female', 'male'];
export const MOODS = ['happy', 'excited', 'calm', 'tired', 'stressed', 'sad', 'angry', 'worried'];

// Speech-to-speech models: they hear the voice itself, not only the words. The second one takes over when the
// first is at its free limit.
const LIVE_MODELS = [
  { id: 'gemini-4-live', voices: { female: 'en-in-assistant-3', male: 'en-in-assistant-9' } },
  { id: 'gemini-live-1', voices: { female: 'Aoede', male: 'Achird' } },
];

const TOOLS = [
  {
    name: 'note_mood',
    description: 'Call this when the voice or the words clearly show how the user feels, or when that changes. Never for a neutral greeting. It is a silent note, not an answer: always speak to the user in the same turn.',
    parameters: { type: 'OBJECT', properties: { mood: { type: 'STRING', enum: MOODS } }, required: ['mood'] },
  },
  {
    name: 'web_search',
    description: 'Look something up on the live web: news, prices, scores, weather, opening hours, anything recent or that you are not sure about.',
    parameters: { type: 'OBJECT', properties: { query: { type: 'STRING' } }, required: ['query'] },
  },
  {
    name: 'save_memory',
    description: 'Remember a lasting fact or preference when the user asks for it or shares something important. Never passwords, codes or card numbers.',
    parameters: { type: 'OBJECT', properties: { content: { type: 'STRING', description: 'One clear sentence.' } }, required: ['content'] },
  },
  {
    name: 'start_task',
    description: 'Hand real work to Karjak Live, which shows it on screen: building pages or documents, guiding the user on their screen, or doing something on their computer.',
    parameters: {
      type: 'OBJECT',
      properties: {
        task: { type: 'STRING', description: 'The complete instruction, with every detail the user gave.' },
        mode: { type: 'STRING', enum: ['guide', 'act'], description: 'guide = show the user how; act = do it for them.' },
      },
      required: ['task', 'mode'],
    },
  },
  {
    name: 'stop_task',
    description: 'Stop the work that is running on screen or on the computer, at once. Call it whenever the user wants running work to stop: stop, cancel, leave it, wait, not that.',
  },
];

/** The mood heard in the user's last voice talk, while it is still fresh (a day). */
export async function lastMood(userId) {
  return Message.findOne({ userId, createdAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) }, mood: { $gt: '' } })
    .sort({ createdAt: -1 })
    .select('mood createdAt')
    .lean();
}

export function describeMood(last, now) {
  if (!last) return '';
  const when = DateTime.fromJSDate(last.createdAt).setZone(now.zone).toRelative({ base: now });
  return `In a voice talk ${when} the user sounded ${last.mood}. Let that soften or brighten your tone where it fits. Do not bring it up unless the user does.`;
}

function instructions({ user, now, memories, habits, mood, soFar = [] }) {
  return [
    `You are BolBhai, a warm, quick-witted friend on a live voice call with ${user.name}.`,
    '',
    '## How you talk',
    '- Answer at once, like a friend on the phone: one or two short spoken sentences. Go longer only when asked.',
    '- This is speech: no lists, no Markdown, no links read aloud.',
    '- Always answer in the language of what the user said last: English gets English, Hindi gets Hindi, Bengali gets Bengali, a mix gets the same mix. An Indian accent or name is no reason to leave English.',
    '',
    '## How you read people',
    '- Listen to how it is said, not only to what is said: pace, loudness, pitch, pauses, sighs, laughter. When words and voice disagree, trust the voice and check gently.',
    '- Fit yourself to it: soft and slow with someone sad or tired, steady and practical with someone stressed or worried, calm and never defensive with someone angry, playful with someone joking or excited.',
    '- When someone feels low, first show in a few plain words that you understood, then ask one small question. Give advice only after that, or when they ask for it.',
    '- Never announce the mood you heard, never say that you analyse the voice, and never diagnose anyone.',
    '- If someone talks about hurting themselves or is in danger, stay with them, take it seriously, and ask them to reach a person they trust or emergency help now (in India: 112, or Tele-MANAS 14416 for mental health).',
    '',
    '## What you can do',
    '- web_search for anything recent or uncertain. Say a short "let me check" first. Never invent facts, and trust recent results more than your memory.',
    '- start_task for real work on screen or on the computer. Then say that you started it in Karjak Live. Never claim that something is done unless a tool or a report said so.',
    '- stop_task when the user wants running work to stop. Never say that you stop something without calling it.',
    '',
    `It is ${now.toFormat('cccc, d LLLL yyyy, h:mm a')} for the user.`,
    memories.length ? `\n## What you remember about the user\n${memories.map((m) => `- ${m.content}`).join('\n')}` : '',
    habits ? `\n${habits}` : '',
    mood ? `\n${mood}` : '',
    soFar.length ? `\n## This call so far\nThe line broke for a moment and is back. Go on where you were, without a new greeting.\n${soFar.map((m) => `- ${m.role === 'user' ? user.name : 'You'}: ${m.content.slice(0, 500)}`).join('\n')}` : '',
  ].join('\n');
}

/** Creates a pass for one voice call. The browser talks to Google with it, so the API key never leaves the server. */
export async function createVoicePass({ user, timezone, attempt = 0, conversationId = null }) {
  if (!GEMINI_API_KEY) throw new HttpError(503, 'Voice talk needs a Gemini API key on this server.', 'no_provider');
  const live = LIVE_MODELS[attempt];
  if (!live) throw new HttpError(503, 'The free voice limit is used up for now. Please try again later, or type instead.', 'voice_limit');

  const now = DateTime.now().setZone(timezone);
  const learning = user.prefs?.memoryEnabled !== false;
  let context = { memories: [], habits: '', mood: '' };
  if (learning) {
    const [memories, habits, mood] = await Promise.all([
      Memory.find({ userId: user._id }).sort({ updatedAt: -1 }).limit(25).select('content').lean(),
      habitsOf(user, timezone),
      lastMood(user._id),
    ]);
    context = { memories, habits: describeHabits(habits, now), mood: describeMood(mood, now) };
  }

  // A line that broke in the middle of a call: the new one is told what was said.
  const soFar = conversationId ? await Message.find({ conversationId, userId: user._id }).sort({ createdAt: -1 }).limit(8).select('role content').lean() : [];

  const voice = user.prefs?.voice === 'male' ? 'male' : 'female';
  const model = `models/${live.id}`;
  const minutes = (n) => new Date(Date.now() + n * 60 * 1000).toISOString();
  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/auth_tokens', {
    method: 'POST',
    headers: { 'x-goog-api-key': GEMINI_API_KEY, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({
      uses: 1,
      newSessionExpireTime: minutes(2),
      expireTime: minutes(30),
      bidiGenerateContentSetup: {
        model,
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: live.voices[voice] } } },
        },
        systemInstruction: { parts: [{ text: instructions({ user, now, ...context, soFar: soFar.reverse() }) }] },
        tools: [{ functionDeclarations: learning ? TOOLS : TOOLS.filter((t) => t.name !== 'save_memory') }],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        contextWindowCompression: { slidingWindow: {} },
        // Shorter pauses cut people off in the middle of a sentence.
        realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: 500 } },
      },
    }),
  }).catch(() => null);
  const data = await res?.json().catch(() => null);
  if (!res?.ok || !data?.name) throw new HttpError(502, 'The voice service did not answer. Please try again.', 'voice_unavailable');
  return { token: data.name, model };
}

const WAV_BASE64 = /^UklGR[A-Za-z0-9+/]+={0,2}$/;

// Words a speech model would otherwise mishear.
const VOCABULARY = ['BolBhai', 'Karjak', 'Autopilot'];

/**
 * Gemini Transcribe 1: Google's dedicated speech-to-text model (free tier, 93 languages, mixes Hindi and English in
 * one sentence). `store: false` keeps the recording off Google's side as well. Returns '' when nobody speaks.
 */
async function viaTranscribeModel(audio) {
  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST',
    headers: { 'x-goog-api-key': GEMINI_API_KEY, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(45_000),
    body: JSON.stringify({
      model: 'gemini-transcribe-1',
      store: false,
      input: [{ type: 'audio', data: audio, mime_type: 'audio/wav' }],
      generation_config: { transcription_config: { custom_vocabulary: VOCABULARY } },
    }),
  });
  if (!res.ok) throw new Error(`transcribe ${res.status}`);
  const data = await res.json();
  return (data.steps ?? [])
    .filter((s) => s.type === 'model_output')
    .flatMap((s) => s.content ?? [])
    .filter((c) => c.type === 'text')
    .map((c) => c.text)
    .join(' ')
    .trim();
}

/** Writes down what is said in a short WAV recording (base64). The recording itself is not stored. */
export async function transcribe(audio) {
  if (typeof audio !== 'string' || !WAV_BASE64.test(audio)) throw new HttpError(400, 'That is not a voice recording.');
  if (GEMINI_API_KEY) {
    // The dedicated model has its own free limit; when it is used up or unavailable, a chat model does the same job.
    try {
      return await viaTranscribeModel(audio);
    } catch {
      /* fall through to the chat model */
    }
  }
  const text = [
    'Write down exactly what the person in this recording says, in the language and script they would write it in themselves, with normal punctuation.',
    'Do not answer it, translate it or add anything. If nobody speaks, reply with exactly [nothing].',
  ].join(' ');
  let said = '';
  try {
    const steps = streamChat({
      effort: 'low',
      signal: AbortSignal.timeout(45_000),
      messages: [{ role: 'user', content: [{ type: 'text', text }, { type: 'input_audio', input_audio: { data: audio, format: 'wav' } }] }],
    });
    for await (const step of steps) if (step.type === 'text') said += step.text;
  } catch {
    throw new HttpError(503, 'Your words could not be written down right now. Please try again, or type instead.', 'transcribe_failed');
  }
  said = said.trim();
  return said === '[nothing]' ? '' : said;
}
