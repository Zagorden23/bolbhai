/* Local API smoke test. Run with the dev server on :5000 and BREVO_API_KEY disabled. */
import zlib from 'node:zlib';

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5000';
let cookie = '';
let passed = 0;
let failed = 0;

function ok(name, cond, extra = '') {
  if (cond) {
    passed += 1;
    console.log(`PASS ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL ${name} ${extra}`);
  }
}

async function api(path, { method = 'GET', body, form, raw = false, headers = {} } = {}) {
  const h = { ...headers };
  if (cookie) h.Cookie = cookie;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    h['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BASE}${path}`, { method, headers: h, body: payload });
  const sc = res.headers.getSetCookie?.() || [];
  if (sc.length) cookie = sc.map((c) => c.split(';')[0]).join('; ');
  if (raw) return res;
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data, headers: res.headers };
}

const NUMBERS = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');

/** Signs up or in like the pages do: the captcha (its question in words), the password, then the code, which the answer shows without a mail service. */
async function enter(path, body) {
  const { id, question } = (await api('/api/auth/captcha?kind=words')).data;
  const match = /(\w+) plus (\w+)/.exec(question || '');
  if (!match) throw new Error(`Captcha words unavailable: ${JSON.stringify(question)}`);
  const [, a, b] = match.map((word) => NUMBERS.indexOf(word));
  const { pass } = (await api('/api/auth/captcha', { method: 'POST', body: { id, answer: String(a + b) } })).data;
  const step = await api(path, { method: 'POST', body: { ...body, captcha: pass } });
  if (!step.data.ticket) return step;
  return api('/api/auth/code', { method: 'POST', body: { ticket: step.data.ticket, code: step.data.devCode } });
}

async function sseChat(body) {
  const res = await fetch(`${BASE}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    return { status: res.status, error: await res.text(), events: [] };
  }
  const text = await res.text();
  const events = [];
  for (const block of text.split('\n\n')) {
    for (const line of block.split('\n')) {
      if (line.startsWith('data: ')) {
        try {
          events.push(JSON.parse(line.slice(6)));
        } catch {
          /* ignore */
        }
      }
    }
  }
  return { status: res.status, events };
}

function pngPixel(r, g, b) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const w = 64;
  const hgt = 64;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(hgt, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rows = [];
  for (let y = 0; y < hgt; y += 1) {
    const row = Buffer.alloc(1 + w * 3);
    row[0] = 0;
    for (let x = 0; x < w; x += 1) {
      const inside = x > 16 && x < 48 && y > 16 && y < 48;
      row[1 + x * 3] = inside ? r : 8;
      row[2 + x * 3] = inside ? g : 16;
      row[3 + x * 3] = inside ? b : 48;
    }
    rows.push(row);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function main() {
  const email = `pilot${Date.now()}@example.com`;
  const password = 'Testpass123';

  const health = await api('/api/health');
  ok('health', health.status === 200 && health.data.db === 'connected');

  const cfg = await api('/api/auth/config');
  ok('auth config', cfg.status === 200 && cfg.data.mailConfigured === false, JSON.stringify(cfg.data));

  const meta = await api('/api/meta/models');
  const scores = meta.data.models.map((m) => m.score || 0);
  ok('models catalog, best first', scores[0] > 0 && scores.every((s, i) => !i || s <= scores[i - 1]) && meta.data.efforts.length === 6, JSON.stringify(meta.data).slice(0, 200));

  const noCaptcha = await api('/api/auth/register', { method: 'POST', body: { name: 'Test Pilot', email, password } });
  ok('no account without the captcha', noCaptcha.status === 400 && noCaptcha.data.code === 'captcha', JSON.stringify(noCaptcha.data));
  const reg = await enter('/api/auth/register', { name: 'Test Pilot', email, password });
  ok('sign up with captcha and code', reg.status === 200 && reg.data.user?.email === email, JSON.stringify(reg.data));

  const me = await api('/api/auth/me');
  ok('me', me.status === 200 && me.data.user?.email === email);

  const prefs = await api('/api/account/prefs', { method: 'PATCH', body: { memoryEnabled: true, defaultMode: 'agent' } });
  ok('prefs patch', prefs.status === 200 && prefs.data.user.prefs.memoryEnabled === true);
  const effortPref = await api('/api/account/prefs', { method: 'PATCH', body: { effort: 'high', defaultModel: 'opencode:opencode/big-pickle' } });
  ok('prefs keep effort and a PC model', effortPref.data.user?.prefs.effort === 'high' && effortPref.data.user.prefs.defaultModel === 'opencode:opencode/big-pickle', JSON.stringify(effortPref.data).slice(0, 300));
  const badModel = await api('/api/account/prefs', { method: 'PATCH', body: { defaultModel: 'no-such-model' } });
  ok('unknown model is not saved', badModel.data.user?.prefs.defaultModel !== 'no-such-model', JSON.stringify(badModel.data).slice(0, 300));
  await api('/api/account/prefs', { method: 'PATCH', body: { effort: 'auto', defaultModel: '' } });

  const profile = await api('/api/account/profile', { method: 'PATCH', body: { name: 'Test Pilot Pro', avatarColor: '#7cf5c4' } });
  ok('profile patch', profile.status === 200 && profile.data.user.name === 'Test Pilot Pro');

  const form = new FormData();
  const png = pngPixel(255, 140, 20);
  form.append('file', new Blob([png], { type: 'image/png' }), 'orange-square.png');
  const up = await api('/api/assets', { method: 'POST', form });
  ok('asset upload', up.status === 201 && up.data.asset?.kind === 'image' && up.data.asset.width === 64, JSON.stringify(up.data));
  const assetId = up.data.asset?.id;

  const assetRes = await api(`/api/assets/${assetId}`, { raw: true });
  const assetBuf = Buffer.from(await assetRes.arrayBuffer());
  ok('asset stream', assetRes.status === 200 && assetRes.headers.get('content-type') === 'image/png' && assetBuf.length === png.length);

  const hindi = new FormData();
  hindi.append('file', new Blob(['नमस्ते'], { type: 'text/plain' }), 'सूची.txt');
  const upHindi = await api('/api/assets', { method: 'POST', form: hindi });
  ok('upload keeps a Hindi file name', upHindi.data.asset?.name === 'सूची.txt', JSON.stringify(upHindi.data));

  const art = await api('/api/artifacts', {
    method: 'POST',
    body: { title: 'Smoke Artifact', kind: 'html', description: 'Testing CRUD', content: '<!doctype html><h1>Hello</h1>' },
  });
  ok('artifact create', art.status === 201 && art.data.artifact?.content?.includes('Hello'), JSON.stringify(art.data));
  const artId = art.data.artifact?.id;
  const artGet = await api(`/api/artifacts/${artId}`);
  ok('artifact get', artGet.status === 200 && artGet.data.artifact.title === 'Smoke Artifact');
  const artPatch = await api(`/api/artifacts/${artId}`, { method: 'PATCH', body: { title: 'Smoke Artifact v2', content: '<h1>Updated</h1>' } });
  ok('artifact patch', artPatch.status === 200 && artPatch.data.artifact.title === 'Smoke Artifact v2');
  const artList = await api('/api/artifacts?q=Smoke');
  ok('artifact list search', artList.status === 200 && artList.data.artifacts.length === 1);
  const artDel = await api(`/api/artifacts/${artId}`, { method: 'DELETE' });
  ok('artifact delete', artDel.status === 200 && artDel.data.ok === true);

  const mem = await api('/api/memories', { method: 'POST', body: { content: 'Prefers concise answers with concrete examples.', category: 'preference' } });
  ok('memory create', mem.status === 201 && mem.data.memory?.category === 'preference', JSON.stringify(mem.data));
  const memId = mem.data.memory?.id;
  const memList = await api('/api/memories?q=concise');
  ok('memory list/search', memList.status === 200 && memList.data.memories.length === 1);
  const memDel = await api(`/api/memories/${memId}`, { method: 'DELETE' });
  ok('memory delete', memDel.status === 200);

  // SSE chat: vision + tool use + artifact creation in a single run.
  const chat = await sseChat({
    message: 'What color is the small square in this image? Reply in one short sentence. Also remember via save_memory that I love filter coffee, and create an HTML artifact titled "Smoke Dashboard" with a dark page that says "Live". Do web search only if needed.',
    mode: 'agent',
    model: '', // Auto: the strongest free model that still has quota
    effort: 'medium',
    attachments: [assetId],
    timezone: 'Asia/Kolkata',
  });
  const types = chat.events.map((e) => e.type);
  const doneEv = chat.events.find((e) => e.type === 'done');
  const toolEnds = chat.events.filter((e) => e.type === 'tool_end');
  const deltas = chat.events.filter((e) => e.type === 'delta').map((e) => e.text).join('');
  ok('chat SSE done', chat.status === 200 && doneEv?.status === 'done', JSON.stringify({ status: chat.status, doneEv, error: chat.error, types }).slice(0, 1200));
  ok('chat streamed text', deltas.length > 10, deltas.slice(0, 200));
  ok('chat used tools', toolEnds.length >= 1, JSON.stringify(toolEnds.map((t) => [t.name, t.status, t.error])));
  ok('vision answered orange', /orange/i.test(deltas), deltas.slice(0, 400));
  const conversationId = chat.events.find((e) => e.type === 'meta')?.conversationId;
  ok('conversation id emitted', Boolean(conversationId));
  const metaEv = chat.events.find((e) => e.type === 'meta');
  ok('run reports its model and effort', metaEv?.effort === 'medium' && Boolean(metaEv.modelName), JSON.stringify(metaEv).slice(0, 300));
  console.log(`     answered by ${doneEv?.model}`);

  const arts = await api('/api/artifacts?q=Smoke Dashboard');
  ok('agent created artifact', arts.status === 200 && arts.data.artifacts.length >= 1, JSON.stringify(arts.data).slice(0, 300));
  const mems = await api('/api/memories?q=filter coffee');
  ok('agent saved memory', mems.status === 200 && mems.data.memories.length >= 1, JSON.stringify(mems.data).slice(0, 300));

  const convo = await api(`/api/conversations/${conversationId}`);
  ok('chat remembers Auto and its effort', convo.data.conversation?.model === '' && convo.data.conversation.effort === 'medium', JSON.stringify(convo.data.conversation));
  ok('conversation detail', convo.status === 200 && convo.data.messages.length >= 2 && convo.data.messages.at(-1).role === 'assistant', JSON.stringify(convo.data).slice(0, 300));
  ok('assistant blocks persisted', Array.isArray(convo.data.messages.at(-1)?.blocks) && convo.data.messages.at(-1).blocks.some((b) => b.type === 'tool'));

  const list = await api('/api/conversations');
  ok('conversation list', list.status === 200 && list.data.conversations.length >= 1);
  const rename = await api(`/api/conversations/${conversationId}`, { method: 'PATCH', body: { title: 'Renamed Smoke Chat', pinned: true } });
  ok('conversation patch', rename.status === 200 && rename.data.conversation.title === 'Renamed Smoke Chat' && rename.data.conversation.pinned === true);

  // Schedule CRUD + manual run.
  const future = new Date(Date.now() + 3600_000).toISOString();
  const sched = await api('/api/schedules', {
    method: 'POST',
    body: { title: 'Smoke Autopilot', prompt: 'Reply with exactly: Autopilot check OK. Do not call any tools.', type: 'once', runAt: future, timezone: 'Asia/Kolkata', mode: 'chat', model: 'gemini-helium' },
  });
  ok('schedule create', sched.status === 201 && sched.data.schedule?.nextRunAt, JSON.stringify(sched.data));
  const schedId = sched.data.schedule?.id;
  const schedPatch = await api(`/api/schedules/${schedId}`, { method: 'PATCH', body: { title: 'Smoke Autopilot Edited', notifyEmail: false } });
  ok('schedule patch', schedPatch.status === 200 && schedPatch.data.schedule.title === 'Smoke Autopilot Edited', JSON.stringify(schedPatch.data));
  const run = await api(`/api/schedules/${schedId}/run`, { method: 'POST' });
  ok('schedule manual run accepted', run.status === 202 && run.data.run?.id, JSON.stringify(run.data));
  let runDone = null;
  for (let i = 0; i < 40; i += 1) {
    await new Promise((r) => setTimeout(r, 1500));
    const runs = await api(`/api/schedules/${schedId}/runs`);
    const r = runs.data.runs?.[0];
    if (r && ['done', 'failed'].includes(r.status)) {
      runDone = r;
      break;
    }
  }
  ok('schedule run completed', runDone?.status === 'done' && /Autopilot check OK/i.test(runDone.summary || ''), JSON.stringify(runDone).slice(0, 500));
  ok('schedule run created conversation', Boolean(runDone?.conversationId));
  const overview = await api('/api/meta/overview');
  ok('overview', overview.status === 200 && overview.data.counts.conversations >= 2, JSON.stringify(overview.data));

  // Second SSE chat: web search + JavaScript sandbox; then test stop? (skip stop)
  const chat2 = await sseChat({
    message: 'Use web_search for "ISRO latest mission 2026" and then use run_javascript to compute 17*23. Reply with the number and one cited line about ISRO.',
    mode: 'agent',
    model: 'gemini-helium',
    effort: 'low',
    timezone: 'UTC',
  });
  const done2 = chat2.events.find((e) => e.type === 'done');
  const tools2 = chat2.events.filter((e) => e.type === 'tool_end').map((t) => `${t.name}:${t.status}`);
  const text2 = chat2.events.filter((e) => e.type === 'delta').map((e) => e.text).join('');
  ok('chat2 web_search+js done', chat2.status === 200 && done2?.status === 'done' && tools2.some((t) => t.startsWith('web_search')) && tools2.some((t) => t.startsWith('run_javascript')), JSON.stringify({ done2, tools2, text: text2.slice(0, 300) }));
  ok('chat2 answer contains 391', text2.includes('391'), text2.slice(0, 400));

  // Export + password + account erase.
  const exp = await api('/api/account/export');
  ok('account export', exp.status === 200 && exp.data.user?.email === email && Array.isArray(exp.data.messages));
  const thisDevice = cookie;
  await enter('/api/auth/login', { email, password });
  const otherDevice = cookie;
  cookie = thisDevice;
  const pw = await api('/api/account/password', { method: 'POST', body: { currentPassword: password, newPassword: 'Newpass456' } });
  ok('password change', pw.status === 200);
  ok('password change keeps this device signed in', (await api('/api/auth/me')).status === 200);
  cookie = otherDevice;
  ok('password change signs out the other devices', (await api('/api/auth/me')).status === 401);
  await api('/api/auth/logout', { method: 'POST' });
  cookie = '';
  const loginOld = await enter('/api/auth/login', { email, password });
  ok('old password rejected', loginOld.status === 401);
  const loginNew = await enter('/api/auth/login', { email, password: 'Newpass456' });
  ok('new password login', loginNew.status === 200 && loginNew.data.user?.email === email);
  const delSched = await api(`/api/schedules/${schedId}`, { method: 'DELETE' });
  ok('schedule delete', delSched.status === 200);
  const delConvo = await api(`/api/conversations/${conversationId}`, { method: 'DELETE' });
  ok('conversation delete', delConvo.status === 200);
  const eraseBad = await api('/api/account', { method: 'DELETE', body: { password: 'wrong', confirm: 'DELETE' } });
  ok('erase rejects bad password', eraseBad.status === 400);
  const erase = await api('/api/account', { method: 'DELETE', body: { password: 'Newpass456', confirm: 'DELETE' } });
  ok('account erase', erase.status === 200 && erase.data.ok === true, JSON.stringify(erase.data));

  console.log(`\nRESULT ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error('SMOKE CRASH', err);
  process.exit(1);
});
