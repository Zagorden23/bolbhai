import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.GEMINI_API_KEY = 'test-key';
process.env.OPENAI_API_KEY = '';
const { createVoicePass, transcribe } = await import('./voice.js');
const { AiAccount } = await import('../models/AiAccount.js');
const { Device } = await import('../models/Device.js');
const { Memory } = await import('../models/Memory.js');
const { Message } = await import('../models/Message.js');
const { Schedule } = await import('../models/Schedule.js');
const { MODEL_CATALOG } = await import('./providers.js');
for (const m of MODEL_CATALOG) m.released = '2099-01-01'; // these tests are not about the age of a model

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const WAV = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(80)]).toString('base64');
const answer = (content) => Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
const transcript = (...texts) => Response.json({ steps: [{ type: 'model_output', content: texts.map((text) => ({ type: 'text', text })) }] });

/** No devices and no keys of the user's own, without a database. */
function newUser(t, account = null) {
  t.mock.method(Device, 'find', () => ({ sort: () => ({ lean: async () => [] }) }));
  t.mock.method(AiAccount, 'findOne', async () => account);
}

test('a call whose line broke goes on: the new line knows what was said, in order and only from this user', async (t) => {
  newUser(t);
  let asked, sent;
  const newestFirst = [{ role: 'assistant', content: 'Opening Chrome.' }, { role: 'user', content: 'Open Chrome' }];
  t.mock.method(Message, 'find', (query) => {
    asked = query;
    const chain = { sort: () => chain, limit: () => chain, select: () => chain, lean: async () => [...newestFirst] };
    return chain;
  });
  globalThis.fetch = async (_url, init) => {
    sent = JSON.parse(init.body).bidiGenerateContentSetup.systemInstruction.parts[0].text;
    return Response.json({ name: 'auth_tokens/x' });
  };
  const user = { _id: 'u1', name: 'Asha', prefs: { memoryEnabled: false } };
  await createVoicePass({ user, timezone: 'Asia/Kolkata', conversationId: 'c1' });
  assert.deepEqual(asked, { conversationId: 'c1', userId: 'u1' });
  assert.match(sent, /This call so far[\s\S]*- Asha: Open Chrome\n- You: Opening Chrome\./);
  await createVoicePass({ user, timezone: 'Asia/Kolkata' });
  assert.doesNotMatch(sent, /This call so far/, 'a new call starts fresh');
});

test('a call uses the next model, and the user\'s own Google key before ours, until nothing is left', async (t) => {
  const { seal } = await import('./cloudIdentity.js');
  newUser(t, { key: seal('own-key') });
  const asked = [];
  globalThis.fetch = async (_url, init) => {
    const { model, tools, generationConfig, systemInstruction, inputAudioTranscription } = JSON.parse(init.body).bidiGenerateContentSetup;
    assert.match(systemInstruction.parts[0].text, /The user's own rules[\s\S]*Call me captain\./);
    assert.equal(tools[0].functionDeclarations.find((f) => f.name === 'computer').behavior, 'NON_BLOCKING');
    assert.equal(generationConfig.mediaResolution, 'MEDIA_RESOLUTION_HIGH');
    assert.deepEqual(inputAudioTranscription, model === 'models/gemini-live-1' ? { languageCodes: ['en-IN', 'bn-IN', 'hi-IN'] } : {});
    asked.push(`${init.headers['x-goog-api-key']} ${model}`);
    return Response.json({ name: 'auth_tokens/x' });
  };
  const user = { _id: 'u1', name: 'Asha', prefs: { memoryEnabled: false, instructions: 'Call me captain.' } };
  for (const attempt of [0, 1, 2, 3]) await createVoicePass({ user, timezone: 'Asia/Kolkata', attempt });
  assert.deepEqual(asked, ['own-key models/gemini-4-live', 'own-key models/gemini-live-1', 'test-key models/gemini-4-live', 'test-key models/gemini-live-1']);
  await assert.rejects(createVoicePass({ user, timezone: 'Asia/Kolkata', attempt: 4 }), { code: 'voice_limit' });
});

test('the voice is told when the user speaks Bengali, because its short orders sound like Hindi', async (t) => {
  newUser(t);
  const found = (docs) => {
    const chain = { sort: () => chain, limit: () => chain, select: () => chain, lean: async () => docs };
    return () => chain;
  };
  t.mock.method(Message, 'find', found(['আজকের আবহাওয়া কেমন', 'একটা গান চালাও', 'বেঞ্চ ট্যাবটা খোলো'].map((content) => ({ content, mode: 'chat', createdAt: new Date() }))));
  t.mock.method(Message, 'findOne', found(null));
  t.mock.method(Schedule, 'find', found([]));
  t.mock.method(Memory, 'find', found([]));
  let sent;
  globalThis.fetch = async (_url, init) => {
    sent = JSON.parse(init.body).bidiGenerateContentSetup.systemInstruction.parts[0].text;
    return Response.json({ name: 'auth_tokens/x' });
  };
  const pass = await createVoicePass({ user: { _id: 'u1', name: 'Asha', prefs: {} }, timezone: 'Asia/Kolkata' });
  assert.match(sent, /This user speaks Bengali/);
  assert.equal(pass.speaks, 'Bengali', 'the page needs it for what Google misheard');
  await createVoicePass({ user: { _id: 'u1', name: 'Asha', prefs: { memoryEnabled: false } }, timezone: 'Asia/Kolkata' });
  assert.doesNotMatch(sent, /This user speaks Bengali/, 'nothing is learned from a user who has switched that off');
});

test('a recording goes to Gemini Transcribe 1 and is not stored', async () => {
  let url, sent;
  globalThis.fetch = async (u, init) => {
    url = u;
    sent = JSON.parse(init.body);
    return transcript('  Namaste, BolBhai kaise ho?\n');
  };
  assert.equal(await transcribe(WAV), 'Namaste, BolBhai kaise ho?');
  assert.match(url, /\/v1beta\/interactions$/);
  assert.equal(sent.model, 'gemini-transcribe-1');
  assert.equal(sent.store, false, 'the recording must not be kept');
  assert.deepEqual(sent.input, [{ type: 'audio', data: WAV, mime_type: 'audio/wav' }]);
});

test('a silent recording gives no text from the transcribe model', async () => {
  globalThis.fetch = async () => Response.json({ steps: [] });
  assert.equal(await transcribe(WAV), '');
});

test('when the transcribe model fails, a chat model writes it down instead', async () => {
  let sent;
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith('/interactions')) return new Response('quota', { status: 429 });
    sent = JSON.parse(init.body);
    return answer('  Hello, what is up?\n');
  };
  assert.equal(await transcribe(WAV), 'Hello, what is up?');
  assert.match(sent.model, /^gemini-/, 'only a model that can hear');
  assert.deepEqual(sent.messages[0].content[1], { type: 'input_audio', input_audio: { data: WAV, format: 'wav' } });
});

test('a recording without words gives no text from the chat fallback either', async () => {
  globalThis.fetch = async (url) => (String(url).endsWith('/interactions') ? new Response('', { status: 503 }) : answer('[nothing]'));
  assert.equal(await transcribe(WAV), '');
});

test('anything that is not a WAV recording is refused before it reaches Google', async () => {
  globalThis.fetch = async () => assert.fail('asked Google');
  for (const bad of [undefined, {}, '', 'hello', Buffer.from('%PDF-1.7').toString('base64'), `${WAV}<script>`]) {
    await assert.rejects(transcribe(bad), { status: 400 });
  }
});

test('when transcribe drifts into Spanish or Chinese hallucination, it automatically re-transcribes with the audio chat model', async () => {
  let fellBack = false;
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith('/interactions')) return transcript('Gracias por ver');
    fellBack = true;
    const body = JSON.parse(init.body);
    assert.match(body.messages[0].content[0].text, /Bengali/i);
    return answer('আজকের আবহাওয়া কেমন আছে');
  };
  const out = await transcribe(WAV, { preferredLanguages: ['bn', 'en', 'hi'] });
  assert.equal(fellBack, true);
  assert.equal(out, 'আজকের আবহাওয়া কেমন আছে');
});

test('Live Voice exposes identify_song, get_weather, find_ui/installed_apps guidance, and 850ms silence tolerance', async (t) => {
  newUser(t);
  let setup;
  globalThis.fetch = async (_url, init) => {
    setup = JSON.parse(init.body).bidiGenerateContentSetup;
    return Response.json({ name: 'auth_tokens/x' });
  };
  const user = { _id: 'u1', name: 'Asha', prefs: { memoryEnabled: false } };
  await createVoicePass({ user, timezone: 'Asia/Kolkata' });
  const decls = setup.tools[0].functionDeclarations;
  assert.ok(decls.some((f) => f.name === 'identify_song'), 'identify_song must be registered in Live Voice');
  assert.ok(decls.some((f) => f.name === 'get_weather'), 'get_weather must be registered in Live Voice');
  const computerDecl = decls.find((f) => f.name === 'computer');
  const actionEnum = computerDecl.parameters.properties.steps.items.properties.action.enum;
  assert.ok(actionEnum.includes('taskbar'));
  assert.ok(actionEnum.includes('find_ui'));
  assert.ok(actionEnum.includes('installed_apps'));
  const { setting, value, change } = computerDecl.parameters.properties.steps.items.properties;
  assert.deepEqual([actionEnum.includes('setting'), setting, value, change], [false, undefined, undefined, undefined], 'one way to set the volume, not two');
  const control = decls.find((f) => f.name === 'device_control');
  assert.equal(control.behavior, undefined, 'the voice waits for what the device measured before it says anything about it');
  assert.ok(control.parameters.properties.setting.enum.includes('volume'));
  assert.equal(setup.realtimeInputConfig.automaticActivityDetection.silenceDurationMs, 850);
  assert.match(setup.systemInstruction.parts[0].text, /NEVER drift into Spanish, Chinese/i);
});
