import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import mongoose from 'mongoose';

process.env.GEMINI_API_KEY = 'test-key';
mongoose.set('bufferCommands', false); // no database here: what is only nice to have fails at once
const { AiAccount } = await import('../models/AiAccount.js');
const { Artifact } = await import('../models/Artifact.js');
const { AuditEvent } = await import('../models/AuditEvent.js');
const { Device } = await import('../models/Device.js');
const { Memory } = await import('../models/Memory.js');
const { Message } = await import('../models/Message.js');
const { ModelRecord } = await import('../models/ModelRecord.js');
const { Routine } = await import('../models/Routine.js');
const { Schedule } = await import('../models/Schedule.js');
const { UserCognition } = await import('../models/UserCognition.js');
const { runAgent } = await import('./agent.js');
const { keepLesson, lessonIn, soundsLikeCorrection, soundsUnhappy } = await import('./lessons.js');
const { _setRecords, recordOf } = await import('./modelRecords.js');
const { MODEL_CATALOG } = await import('./providers.js');
const { resolveApproval } = await import('./safetyGate.js');
for (const m of MODEL_CATALOG) m.released = '2099-01-01'; // these tests are not about the age of a model

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const user = { _id: new mongoose.Types.ObjectId(), name: 'Asha', prefs: {} };
/** Stands in for a database query: any chain of calls on it ends in `rows`. */
const chain = (rows) => new Proxy({}, { get: (_, key) => (key === 'then' ? (done) => done(rows) : () => chain(rows)) });
const words = (delta, finish = 'stop') => new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });

test('a model that only goes on searching is stopped in time, and the user still gets an answer', async (t) => {
  t.mock.method(AiAccount, 'find', () => chain([]));
  t.mock.method(dns, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
  let calls = 0;
  const choices = [];
  globalThis.fetch = async (url, init) => {
    if (/keenable/.test(url)) return Response.json({ results: [{ title: 'Page', url: 'https://www.site.org/a', snippet: 'text' }] });
    if (/parallel/.test(url)) return new Response('', { status: 429 });
    if (/wikipedia/.test(url)) return Response.json({ query: { pages: [] } });
    const { tools, tool_choice: choice, messages } = JSON.parse(init.body);
    choices.push(choice);
    if (choice === 'none') {
      assert.match(messages.at(-1).content, /last step/);
      return words({ content: 'This is what I found.' });
    }
    const name = tools.some((tool) => tool.function.name === 'web_search') ? 'web_search' : 'run_javascript';
    calls += 1;
    return words({ tool_calls: [{ index: 0, id: `c${calls}`, function: { name, arguments: JSON.stringify({ query: `try ${calls}`, code: `${calls}` }) } }] });
  };
  const out = await runAgent({ user, conversationId: new mongoose.Types.ObjectId(), mode: 'chat', userText: 'Who won?', effort: 'low' });
  assert.equal(out.status, 'done');
  assert.equal(out.blocks.filter((b) => b.name === 'web_search').length, 8);
  assert.equal(out.blocks.at(-1).text, 'This is what I found.');
  assert.deepEqual([choices.filter((c) => c === 'none').length, choices.at(-1)], [1, 'none']);
});

test('the AI gets a first guess of what is wanted, which never names a computer that is not connected', async (t) => {
  t.mock.method(AiAccount, 'find', () => chain([]));
  let sent;
  globalThis.fetch = async (_url, init) => {
    sent = JSON.parse(init.body).messages.findLast((m) => m.role === 'user').content;
    return words({ content: 'Done.' });
  };
  const run = (userText, more) => runAgent({ user, conversationId: new mongoose.Types.ObjectId(), mode: 'agent', userText, effort: 'low', ...more });
  await run('check my gmail for unread mails');
  assert.match(sent, /^check my gmail for unread mails\n\n\[A first guess.*`ask_sign_in`/);
  assert.doesNotMatch(sent, /`desktop`/);
  await run('open notepad and type hello');
  assert.equal(sent, 'open notepad and type hello');
  await run('every morning send me a summary of the news', { unattended: true });
  assert.doesNotMatch(sent, /first guess/);
});

test('before a device is cut off, the user is asked in plain words', async (t) => {
  t.mock.method(AiAccount, 'find', () => chain([]));
  const orders = [{ setting: 'Wi-Fi', value: 'disable', device: 'Laptop' }];
  globalThis.fetch = async () => {
    const args = orders.shift();
    return words(args ? { tool_calls: [{ index: 0, id: 'c1', function: { name: 'device_control', arguments: JSON.stringify(args) } }] } : { content: 'OK.' });
  };
  let asked;
  const emit = (event) => {
    if (event.type !== 'approval_required') return;
    asked = event;
    setImmediate(() => resolveApproval(event.token, user._id, false));
  };
  await runAgent({ user, conversationId: new mongoose.Types.ObjectId(), mode: 'act', userText: 'turn off the wifi of my laptop', effort: 'low', emit });
  assert.deepEqual([asked?.title, asked?.detail], ['Turn Wi-Fi off', 'On Laptop']);
});

test('a link that the AI made up is opened first, and a dead one is put right before the run ends', async (t) => {
  t.mock.method(AiAccount, 'find', () => chain([]));
  t.mock.method(dns, 'lookup', async (host) => {
    if (host.endsWith('nowhere.org')) throw new Error('ENOTFOUND');
    return [{ address: '93.184.216.34', family: 4 }];
  });
  const opened = [];
  const told = [];
  let answers;
  globalThis.fetch = async (url, init) => {
    if (init?.body) {
      told.push(JSON.parse(init.body).messages.at(-1).content);
      const next = answers.shift();
      return next ? words({ content: next }) : new Response('', { status: 429 });
    }
    opened.push(String(url));
    if (/oembed/.test(url)) return new Response('Bad Request', { status: 400 });
    return new Response('', { status: /gone/.test(url) ? 404 : /shy/.test(url) ? 403 : 200 });
  };
  const run = async (...said) => {
    opened.length = 0;
    told.length = 0;
    answers = said;
    const out = await runAgent({ user, conversationId: new mongoose.Types.ObjectId(), mode: 'agent', userText: 'Give me the form, not https://user.org/old', effort: 'low' });
    return [out.status, ...out.blocks.map((b) => b.text)];
  };
  const good = 'See [the form](https://good.org/form_(new)), https://user.org/old and [this](https://shy.org/x). `https://gone.org/code` https://api.example.com/gone';
  assert.deepEqual(await run(good), ['done', good]);
  assert.deepEqual(opened, ['https://good.org/form_(new)', 'https://shy.org/x'], 'not the one from the user, and not the one in code');

  const bad = 'Here: [form](https://gone.org/f.pdf), https://nowhere.org/a and https://youtu.be/abcdefghijk.';
  assert.deepEqual(await run(bad, 'The form is at https://good.org/f.pdf'), ['done', bad, '**After checking:** The form is at https://good.org/f.pdf']);
  assert.match(told.at(-1), /do not open: https:\/\/gone\.org\/f\.pdf https:\/\/nowhere\.org\/a https:\/\/youtu\.be\/abcdefghijk \./);
  const short = 'Here: https://gone.org/f.pdf';
  const plain = ['done', short, '**After checking:** this link does not work: https://gone.org/f.pdf'];
  assert.deepEqual(await run(short, 'OK'), plain);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2099-01-02T12:00:00Z') });
  const cut = run(short); // then every model is at its limit
  for (let i = 0; i < 400; i += 1) {
    await new Promise(setImmediate);
    t.mock.timers.tick(1000);
  }
  assert.deepEqual(await cut, plain, 'the answer still counts');
});

/** A run in which the model gives these answers, one after the other. Each may be made from the messages it was sent. */
async function runWith(t, answers, more) {
  t.mock.method(AiAccount, 'find', () => chain([]));
  const docs = [];
  const keep = (doc) => {
    doc.save = async () => doc;
    docs.push(doc);
    return doc;
  };
  t.mock.method(Artifact, 'create', async (fields) => keep(new Artifact(fields)));
  t.mock.method(Artifact, 'findOne', async (where) => docs.find((d) => String(d._id) === String(where._id)) || null);
  const sent = [];
  globalThis.fetch = async (_url, init) => {
    sent.push(JSON.parse(init.body).messages);
    const next = answers[sent.length - 1];
    return typeof next === 'function' ? next(docs) : next;
  };
  let shown = '';
  const emit = (ev) => {
    if (ev.type === 'delta') shown += ev.text;
  };
  if (more?.seed) keep(new Artifact(more.seed));
  const out = await runAgent({ user, conversationId: new mongoose.Types.ObjectId(), mode: 'create', userText: 'Write a book', effort: 'low', emit });
  return { out, docs, sent, shown };
}
const use = (name, args, finish = 'tool_calls') => words({ tool_calls: [{ index: 0, id: 'c1', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } }] }, finish);
const BOOK = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the book tells a story.`).join('\n');

test('a long document that breaks off is saved as far as it came, and goes on from there', async (t) => {
  const { out, docs, sent } = await runWith(t, [
    use('create_artifact', JSON.stringify({ title: 'Book', kind: 'markdown', content: BOOK }).slice(0, 1500), 'length'),
    ([doc]) => use('update_artifact', { id: String(doc._id), append: BOOK.slice(doc.content.length) }),
    words({ content: 'Your book is ready.' }),
  ]);
  assert.equal(out.status, 'done');
  assert.equal(docs.length, 1);
  assert.equal(docs[0].content, BOOK);
  const [call, told] = sent[1].slice(-2);
  const { content } = JSON.parse(call.tool_calls[0].function.arguments);
  assert.ok(BOOK.startsWith(content) && content.length > 1300);
  assert.match(told.content, /broke off/);
  assert.ok(told.content.includes(String(docs[0]._id)) && told.content.includes(content.slice(-20)), 'it is told where to go on');
});

test('when every AI gives up after a document was saved, the user is told that it is there', async (t) => {
  const refused = Array.from({ length: 40 }, () => () => new Response('{"error":{"message":"no"}}', { status: 400 }));
  const { out, docs, shown } = await runWith(t, [use('create_artifact', { title: 'Book', kind: 'markdown', content: BOOK }), ...refused]);
  assert.equal(out.status, 'error');
  const text = out.blocks.at(-1).text;
  assert.ok(text.includes(`[Book](artifact:${docs[0]._id})`), text);
  assert.ok(shown.includes(text));
  const nothing = await runWith(t, refused);
  assert.equal(nothing.out.status, 'error');
  assert.ok(!nothing.out.blocks.some((b) => /Library/.test(b.text || '')));
});

test('a change that breaks off changes nothing, and the model is told to make it again', async (t) => {
  const seed = { userId: user._id, title: 'Book', kind: 'markdown', content: BOOK };
  const { docs, sent } = await runWith(t, [([doc]) => use('update_artifact', `{"id":"${doc._id}","content":"${'new text '.repeat(200)}`, 'length'), words({ content: 'Sorry.' })], { seed });
  assert.equal(docs[0].content, BOOK);
  assert.match(sent[1].at(-1).content, /broke off.*nothing was done/is);
  assert.ok(JSON.parse(sent[1].at(-2).tool_calls[0].function.arguments));
});

test('arguments that are no JSON go back to the model as JSON: some companies refuse the whole request otherwise', async (t) => {
  const { sent } = await runWith(t, [use('create_artifact', '{"title": Book}'), words({ content: 'Sorry.' })]);
  assert.match(sent[1].at(-1).content, /not valid JSON/);
  assert.ok(JSON.parse(sent[1].at(-2).tool_calls[0].function.arguments));
});

test('an answer that breaks off goes on in the same place, as one text', async (t) => {
  const { out, sent, shown } = await runWith(t, [words({ content: 'The capital of Fra' }, 'length'), words({ content: 'nce is Par' }, 'length'), words({ content: 'is.' })]);
  assert.deepEqual(out.blocks.map((b) => b.text), ['The capital of France is Paris.']);
  assert.equal(shown, 'The capital of France is Paris.');
  assert.deepEqual(sent[2].slice(-2).map((m) => m.role), ['assistant', 'user']);
  assert.equal(sent[2].at(-2).content, 'The capital of France is Par');
  assert.equal(sent[2].length, sent[0].length + 2, 'the first half is not there twice');
});

test('a model that never comes to an end is stopped', async (t) => {
  const { out, sent } = await runWith(t, Array.from({ length: 30 }, () => () => words({ content: 'and so on, ' }, 'length')));
  assert.equal(out.status, 'done');
  assert.ok(sent.length <= 8, `${sent.length} requests`);
});

test('a correction is recognised in English, Hindi and Bengali, and an ordinary request is not', () => {
  for (const said of ['this is wrong', 'I asked for 2024-2026 papers, these are old papers', "the link doesn't work", 'From now on answer in Bengali', 'galat hai yeh', 'यह गलत है', 'এটা ভুল', 'এটা হয়নি', 'why are you telling me to search'])
    assert.equal(soundsLikeCorrection(said), true, said);
  for (const said of ['Play Kesariya', 'What is the capital of Japan?', 'মৌসুমি বায়ু কী?', 'Give me the NCERT book', `This is wrong ${'x'.repeat(1500)}`])
    assert.equal(soundsLikeCorrection(said), false, said);
});

test('a complaint about the last answer is told from a wish for the future and from a question about mistakes', () => {
  for (const said of ['this is wrong', "the link doesn't work", 'galat hai yeh', 'यह गलत है', 'এটা হয়নি', 'too long', 'I asked for 2024 papers'])
    assert.equal(soundsUnhappy(said), true, said);
  for (const said of ['From now on answer in Bengali', 'always give me links', "what's wrong with my code?", "if you don't mind, make it blue", 'hamesha hindi mein bolo'])
    assert.equal(soundsUnhappy(said), false, said);
});

test('a correction becomes one short rule, made only from the words of the user', async (t) => {
  t.mock.method(Memory, 'find', () => chain([{ content: 'Answer in English.' }]));
  let answer = '"Rule: Give only papers from the years the user asks for."';
  let sent;
  globalThis.fetch = async (_url, init) => {
    sent = JSON.parse(init.body).messages;
    return words({ content: answer });
  };
  const ask = (more) => lessonIn({ user, said: 'wrong, I said 2024-2026', before: ['Papers on rice from 2024 to 2026'], ...more });
  assert.equal(await ask(), 'Give only papers from the years the user asks for.');
  assert.match(sent[0].content, /- Answer in English\./, 'it knows the rules there are');
  assert.equal(sent[1].content, 'EARLIER: Papers on rice from 2024 to 2026\n\nNEWEST: wrong, I said 2024-2026');
  answer = 'NONE';
  assert.equal(await ask(), '');
  sent = null;
  assert.equal(await ask({ user: { ...user, prefs: { memoryEnabled: false } } }), '');
  assert.equal(await ask({ said: 'Thanks!' }), '');
  assert.equal(sent, null);
  await ask({ said: 'only from 2024', marked: true });
  assert.match(sent[1].content, /NEWEST: only from 2024$/, 'they had marked the answer as bad');
  sent = null;
  assert.equal(sent, null, 'nothing is sent when memory is off or there is nothing to learn');

  const saved = [];
  t.mock.method(Memory, 'create', async (doc) => saved.push(doc));
  t.mock.method(Memory, 'countDocuments', async () => 5);
  await keepLesson(user._id, '');
  await keepLesson(user._id, 'Give working links only.');
  assert.deepEqual(saved.map((m) => [m.content, m.category, m.source]), [['Give working links only.', 'instruction', 'agent']]);
});

/** Runs a test against a mocked ready database so adaptive cognition and model stats are exercised. */
async function readyDb(t, profile = null) {
  const previousReady = mongoose.connection.readyState;
  mongoose.connection.readyState = 1;
  const writes = { cognition: [], records: [] };
  t.after(() => {
    mongoose.connection.readyState = previousReady;
    _setRecords(new Map());
  });
  t.mock.method(AiAccount, 'find', () => chain([]));
  t.mock.method(Device, 'find', () => chain([]));
  t.mock.method(Message, 'find', () => chain([]));
  t.mock.method(Message, 'findOne', () => chain(null));
  t.mock.method(Schedule, 'find', () => chain([]));
  t.mock.method(Memory, 'find', () => chain([]));
  t.mock.method(Artifact, 'find', () => chain([]));
  t.mock.method(Routine, 'find', () => chain([]));
  t.mock.method(AuditEvent, 'create', async () => ({}));
  t.mock.method(ModelRecord, 'updateOne', async (where, what) => {
    writes.records.push([where._id, what]);
    return {};
  });
  t.mock.method(UserCognition, 'findOne', () => chain(profile));
  t.mock.method(UserCognition, 'updateOne', async (where, what, options) => {
    writes.cognition.push([where, what, options]);
    return {};
  });
  return writes;
}

const weakPapersProfile = () => ({
  lastKind: 'build',
  kindStats: { papers: { ok: 1, bad: 4 } },
  kindDiag: { papers: { tool_failure: 1, dead_link: 2 } },
  transitions: {},
});
const PAPERS_ASK = 'Give me 5 IEEE papers on crop disease detection from 2024 to 2026';

test('a weak task kind auto-escalates effort, forces a self-check and injects learned hints', async (t) => {
  const writes = await readyDb(t, weakPapersProfile());
  const bodies = [];
  globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return bodies.length === 1 ? words({ content: 'Here are five IEEE papers.' }) : words({ content: 'OK' });
  };
  const out = await runAgent({
    user,
    conversationId: new mongoose.Types.ObjectId(),
    mode: 'chat',
    userText: PAPERS_ASK,
    effort: 'auto',
  });

  assert.equal(out.status, 'done');
  assert.equal(out.kind, 'papers');
  assert.equal(out.effort, 'high');
  assert.equal(out.steps, 2);
  assert.deepEqual(out.blocks.filter((b) => b.type === 'text').map((b) => b.text), ['Here are five IEEE papers.']);
  assert.equal(bodies.length, 2);
  const system = bodies[0].messages[0].content;
  assert.match(system, /Effort: high/);
  assert.match(system, /## Learned adjustments for this task/);
  assert.match(system, /has been unreliable before/);
  assert.match(system, /Tool calls on this task kind failed before/);
  assert.match(system, /dead links/);
  assert.match(bodies[1].messages.at(-1).content, /Before this goes out, check your last answer/);

  assert.equal(writes.cognition.length, 1);
  const [cogWhere, cogUpdate, cogOptions] = writes.cognition[0];
  assert.equal(cogWhere.userId, user._id);
  assert.deepEqual(cogOptions, { upsert: true });
  assert.deepEqual(cogUpdate, {
    $inc: { adaptations: 1, 'kindStats.papers.ok': 1, 'transitions.build.papers': 1 },
    $set: { lastKind: 'papers' },
  });

  const month = new Date().toISOString().slice(0, 7);
  assert.deepEqual(recordOf(out.model).byKind?.papers?.[month], { asked: 2, runs: 1 });
  assert.equal(writes.records.length, 3);
  const merged = {};
  for (const [, what] of writes.records) for (const [key, n] of Object.entries(what.$inc)) merged[key] = (merged[key] || 0) + n;
  assert.equal(merged[`counts.${month}.asked`], 2);
  assert.equal(merged[`counts.${month}.runs`], 1);
  assert.equal(merged[`byKind.papers.${month}.asked`], 2);
  assert.equal(merged[`byKind.papers.${month}.runs`], 1);
});

test('an explicit effort is never escalated or forced to self-check, while learned hints still apply', async (t) => {
  const writes = await readyDb(t, weakPapersProfile());
  const bodies = [];
  globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return words({ content: 'A direct answer.' });
  };
  const out = await runAgent({
    user,
    conversationId: new mongoose.Types.ObjectId(),
    mode: 'chat',
    userText: PAPERS_ASK,
    effort: 'low',
  });

  assert.equal(out.status, 'done');
  assert.equal(out.kind, 'papers');
  assert.equal(out.effort, 'low');
  assert.equal(out.steps, 1);
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].messages.some((m) => /Before this goes out, check your last answer/.test(String(m.content))), false);
  const system = bodies[0].messages[0].content;
  assert.match(system, /Effort: low/);
  assert.match(system, /## Learned adjustments for this task/);
  assert.match(system, /has been unreliable before/);
  assert.deepEqual(out.blocks.filter((b) => b.type === 'text').map((b) => b.text), ['A direct answer.']);
  assert.equal(writes.cognition.length, 1);
  assert.equal(writes.cognition[0][1].$inc['kindStats.papers.ok'], 1);
});

test('run reflection records tool_failure and slipped signals and per-kind model stats', async (t) => {
  const writes = await readyDb(t, null);
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return calls === 1 ? use('not_a_tool', {}) : words({ content: 'The tool was not available, so here is the answer.' });
  };
  const out = await runAgent({
    user,
    conversationId: new mongoose.Types.ObjectId(),
    mode: 'chat',
    userText: PAPERS_ASK,
    effort: 'low',
  });

  assert.equal(out.status, 'done');
  assert.equal(out.kind, 'papers');
  assert.equal(out.effort, 'low');
  assert.equal(calls, 2);
  const toolBlock = out.blocks.find((b) => b.name === 'not_a_tool');
  assert.equal(toolBlock?.status, 'error');
  assert.match(toolBlock?.error || '', /Unknown tool/);

  assert.equal(writes.cognition.length, 1);
  const cogUpdate = writes.cognition[0][1];
  assert.equal(cogUpdate.$inc.adaptations, 1);
  assert.equal(cogUpdate.$inc['kindStats.papers.ok'], 1);
  assert.equal(cogUpdate.$inc['kindDiag.papers.tool_failure'], 1);
  assert.equal(cogUpdate.$inc['kindDiag.papers.slipped'], 1);
  assert.equal(cogUpdate.$set.lastKind, 'papers');

  const month = new Date().toISOString().slice(0, 7);
  const merged = Object.assign({}, ...writes.records.map(([, what]) => what.$inc));
  assert.equal(merged[`counts.${month}.calls`], 1);
  assert.equal(merged[`counts.${month}.slips`], 1);
  assert.equal(merged[`counts.${month}.runs`], 1);
  assert.equal(merged[`byKind.papers.${month}.calls`], 1);
  assert.equal(merged[`byKind.papers.${month}.slips`], 1);
  assert.equal(merged[`byKind.papers.${month}.runs`], 1);
});
