import { test } from 'node:test';
import assert from 'node:assert/strict';
import { languageOf, liveHands, requiresSave, saidNo, saidRedirect, saidStop, saidYes } from './liveHands.js';
import { difference, pickScreen } from './liveScreen.js';

/** What a device answers when its volume was at `before`, should go to 100 and is at `now`. */
const volume = (before, now) => ({
  did: 'Set volume to 100%',
  settings: [{ setting: 'volume', before, now, wanted: 100, reached: now === 100 }],
  settingsSummary: now === 100 ? `volume: ${before}% -> 100% (verified)` : `volume: NOT REACHED, wanted 100%, but it is still ${now}%`,
});

/** A talk with a fake screen and a fake voice. `run(ms, loud)` lets time pass, 40 ms at a time. */
function talk({ seen = true, act = async () => ({}) } = {}) {
  const log = [];
  let now = 1_000_000;
  const it = { log, covered: false, news: false, moved: false, playing: false, dry: false, target: { name: 'Laptop', cloud: false, seen }, act, set: async () => volume(40, 100), asked: null, answered: null, work: null, stops: 0 };
  const screen = {
    tick() {},
    covered: () => it.covered,
    news: () => it.news,
    take: () => 'PICTURE',
    forget() {},
    aim: () => it.target,
    open: async () => log.push(['open']),
    moved: async () => it.moved,
    act: async (body) => {
      log.push(['act', body]);
      return it.act(body);
    },
    set: async (body) => {
      log.push(['set', body]);
      return it.set(body);
    },
    kind: () => 'computer',
    zoom: async () => 'SHARP',
    mark: async (marks) => ({ annotations: marks, onScreen: true }),
  };
  const say = {
    turn: (picture, text) => log.push(['turn', picture, text]),
    frame: () => log.push(['frame']),
    answer: (call, response, scheduling) => {
      it.answered = response;
      log.push(['answer', response.error || 'ok', scheduling]);
    },
    playing: () => it.playing,
  };
  const hands = liveHands({ screen, say, on: { work: (w) => (it.work = w), ask: (q) => (it.asked = q), marks() {}, stop: () => (it.stops += 1), dryRun: () => it.dry, speaks: () => it.speaks } });
  it.run = async (ms, loud = false) => {
    for (let t = 0; t < ms; t += 40) {
      hands.tick((now += 40), loud);
      await new Promise(setImmediate);
    }
  };
  it.says = async (text) => {
    await it.run(200, true);
    hands.heard(text);
    await it.run(80);
  };
  it.computer = (steps = [{ action: 'click', target: 'New', x: 10, y: 10 }]) => hands.call({ id: '1', name: 'computer', args: { steps } });
  /** The voice makes a whole turn, in which it may speak. */
  it.turn = (speaks) => {
    if (speaks) hands.voice('speaks');
    hands.voice('made');
    hands.voice('over');
  };
  it.control = async (args) => {
    hands.call({ id: '9', name: 'device_control', args });
    await it.run(40);
    return it.answered;
  };
  it.sets = () => log.filter(([what]) => what === 'set').map(([, body]) => body.steps[0]);
  it.acts = () => log.filter(([what]) => what === 'act').map(([, body]) => body);
  it.turns = () => log.filter(([what]) => what === 'turn').map(([, , text]) => text);
  it.last = () => log.at(-1);
  return Object.assign(it, { hands });
}

test('the voice does steps, sees what came of them, and the order is over when it says so', async () => {
  const t = talk();
  await t.run(1000);
  await t.says('Open a new chat');
  t.computer();
  assert.deepEqual(t.last(), ['answer', 'ok', 'SILENT']);
  t.turn(true);
  await t.run(40);
  assert.equal(t.hands.working(), true);
  assert.deepEqual([t.work.device, t.work.steps, t.work.at.x], ['Laptop', ['Click New'], 10]);
  await t.run(3000);
  assert.match(t.turns()[0], /steps are done.*Open a new chat/);
  t.computer([{ action: 'type', target: 'name', text: 'Asha' }]);
  t.turn();
  await t.run(2000);
  t.hands.call({ id: '2', name: 'finish' });
  t.turn(true);
  assert.deepEqual([t.turns().length, t.hands.working(), t.work], [2, false, null]);
  assert.equal(t.acts()[0].run, t.acts()[1].run, 'one order');
  await t.says('Now close it');
  t.computer();
  await t.run(40);
  assert.notEqual(t.acts()[2].run, t.acts()[0].run, 'the next order, which the device takes even when the user had stopped the last one');
});

test('when the voice only says that it goes on, it is asked once to do it', async () => {
  const t = talk();
  await t.says('Add Asha and Bina');
  t.computer();
  t.hands.voice('made');
  await t.run(1000);
  assert.match(t.turns()[0], /steps are done/);
  t.hands.voice('over'); // Google tells late that the turn before was over
  t.turn(true);
  await t.run(1000);
  assert.deepEqual([t.turns().length, t.hands.working()], [2, true]);
  assert.match(t.turns()[1], /You called no tool/);
  t.turn(true);
  await t.run(1000);
  assert.deepEqual([t.turns().length, t.hands.working()], [2, false], 'but not again and again');
});

test('nothing is clicked blindly', async () => {
  const t = talk({ seen: false });
  await t.says('Press New');
  t.computer();
  await t.run(2000);
  assert.deepEqual([t.acts().length, /Nothing was done yet/.test(t.turns()[0])], [0, true], 'first the voice has to see that screen');
  t.target.seen = true;
  t.moved = true;
  t.computer();
  await t.run(3000);
  assert.deepEqual([t.acts().length, /has changed/.test(t.turns()[1])], [0, true], 'it aimed at an old picture');
  t.computer();
  await t.run(3000);
  assert.equal(t.acts().length, 1, 'a place that always moves is no reason to give up');
  t.covered = true;
  t.computer();
  assert.match(t.last()[1], /blindfold/);
  t.covered = false;
  t.target = null;
  t.computer();
  assert.match(t.last()[1], /No device/);
  assert.equal(t.acts().length, 1);
});

test('the voice hears how far its steps came, and in which language to speak', async () => {
  const t = talk({ act: async () => ({ left: 'Click Name; Type Name "Asha"' }) });
  const next = async (answer) => {
    if (answer) t.act = async () => answer;
    t.computer();
    t.turn(false);
    await t.run(1000);
    return t.turns().at(-1);
  };
  await t.says('Please add the contact Asha Roy');
  assert.match(await next(), /Only the first of your steps are done.*Click Name; Type Name "Asha".*Speak English\.\].*Never repeat a click/);
  t.turn(true);
  await t.run(1000);
  assert.match(t.turns().at(-1), /still not done this: Click Name; Type Name "Asha"/, 'it only said that it would');
  t.news = true;
  const failed = await next({ failed: 'Click Save', error: 'No such place.' });
  assert.match(failed, /"Click Save" did not work, and nothing after it was done: No such place\./);
  assert.doesNotMatch(await next({}), /Never repeat/, 'something has changed');
  const heard = ['Delete the contact Bina Sen', 'Bina Sen ka number batao', 'বিনার নম্বর বলো', 'बीना का नंबर बताओ', 'Ouvre la porte'].map(languageOf);
  assert.deepEqual(heard, ['English', 'the same mix of Hindi and English as the user', 'Bengali', 'Hindi', "the language of the user's last sentence"]);
});

test('steps never overlap, and an endless order ends', async () => {
  let done;
  const t = talk({ act: () => new Promise((resolve) => (done = resolve)) });
  await t.says('Do it');
  t.computer();
  await t.run(40);
  t.computer();
  assert.match(t.last()[1], /still running/);
  done({});
  t.act = async () => ({});
  for (let i = 0; i < 45; i += 1) {
    await t.run(40);
    t.computer();
  }
  await t.run(40);
  assert.equal(t.acts().length, 40);
  assert.match(t.log.findLast(([what]) => what === 'answer')[1], /Ask the user whether to go on/);

  const stuck = talk();
  await stuck.says('Open it');
  for (let i = 0; i < 4; i += 1) {
    stuck.computer();
    stuck.turn();
    await stuck.run(1000);
  }
  assert.equal(stuck.acts().length, 3);
  assert.match(stuck.log.findLast(([what]) => what === 'answer')[1], /changed nothing/);
});

const question = { held: { token: 'T', title: 'Click Send button' } };
/** Up to the point where the voice has asked. */
async function asking(t) {
  t.act = async (body) => (body.token ? (body.approved ? {} : { rejected: true }) : question);
  await t.says('Send it to Asha');
  t.computer();
  t.turn(true);
  await t.run(3000);
  t.turn(true);
  assert.equal(t.asked.title, 'Click Send button');
  assert.match(t.turns().at(-1), /needs the yes/);
}
const answers = (t) => t.acts().filter((b) => b.token).map((b) => b.approved);

test('a held step happens only after a clear yes of the user', async () => {
  const t = talk();
  await asking(t);
  t.computer();
  assert.match(t.last()[1], /needs the yes/, 'the voice cannot press the button itself');
  await t.says('What does it say?');
  await t.run(2000);
  assert.deepEqual(answers(t), []);

  const yes = talk();
  await asking(yes);
  await yes.says('Yes, ');
  await yes.run(200, true);
  assert.deepEqual(answers(yes), [], 'they are still talking');
  yes.hands.heard('send it.');
  await yes.run(1000);
  assert.deepEqual([answers(yes), yes.asked], [[true], null]);
  await yes.run(3000);
  assert.match(yes.turns().at(-1), /steps are done/);

  const no = talk();
  await asking(no);
  await no.says('No, not yet');
  await no.run(1000);
  assert.deepEqual(answers(no), [false]);

  const echo = talk();
  await asking(echo);
  echo.playing = true;
  await echo.says('Okay');
  await echo.run(2000);
  assert.deepEqual(answers(echo), [], 'that was the voice itself, from the loudspeaker');
});

test('a yes before the question counts for nothing, and one that comes too late neither', async () => {
  const t = talk({ act: async () => question });
  await t.says('Yes');
  t.computer();
  await t.run(400);
  assert.equal(t.asked.title, 'Click Send button');
  await t.says('Yes');
  await t.run(1000);
  assert.deepEqual(answers(t), []);
  await t.run(90_000);
  assert.equal(t.asked, null);
  assert.match(t.turns().at(-1), /did not answer in time/);
});

test('another wish instead of a yes takes the question back', async () => {
  const t = talk();
  await asking(t);
  await t.says('Write Rahul at the end');
  t.computer([{ action: 'type', target: 'message', text: ' Rahul' }]);
  await t.run(400);
  assert.deepEqual([answers(t), t.acts().at(-1).steps.length], [[false], 1]);
});

test('"stop" ends the steps at once, and nothing more is told about them', async () => {
  let done;
  const t = talk({ act: () => new Promise((resolve) => (done = resolve)) });
  await t.says('Delete the old ones');
  t.computer();
  await t.run(400);
  await t.says('Stop!');
  assert.deepEqual([t.stops, t.hands.working(), t.work], [1, false, null]);
  done({});
  await t.run(3000);
  assert.deepEqual(t.turns(), []);

  const thinking = talk(); // about its next step
  await thinking.says('Delete the old ones');
  thinking.computer();
  thinking.turn();
  await thinking.run(1000);
  await thinking.says('Stop!');
  thinking.turn(true);
  await thinking.run(3000);
  assert.deepEqual([thinking.stops, thinking.hands.working(), thinking.turns().length], [1, false, 1]);
});

test('the voice sees a changed screen while the user talks, and is not cut off by the next picture', async () => {
  const t = talk();
  t.news = true;
  await t.run(3000);
  assert.equal(t.log.length, 0, 'nobody talks: no picture leaves this browser');
  await t.run(2000, true);
  assert.ok(t.log.length >= 2 && t.log.length <= 3 && t.log.every(([what]) => what === 'frame'), `${t.log.length} pictures in 2 seconds`);

  const busy = talk();
  await busy.says('Go on');
  await busy.run(600);
  busy.computer();
  busy.hands.voice('speaks');
  await busy.run(1000);
  assert.deepEqual(busy.turns(), [], 'it is in the middle of a sentence');
  busy.hands.voice('made');
  await busy.run(40);
  assert.equal(busy.turns().length, 1);
});

test('waiting for something costs a picture only when the screen changes, and ends when the voice tells of it', async () => {
  const t = talk();
  const wait = () => t.hands.call({ id: '2', name: 'wait_for', args: { what: 'the download' } });
  await t.says('Tell me when it is done');
  wait();
  t.turn(true);
  await t.run(60_000);
  assert.deepEqual([t.turns(), t.hands.working()], [[], true]);
  t.news = true;
  await t.run(1000);
  assert.match(t.turns()[0], /the download/);
  wait();
  t.turn();
  await t.run(4000);
  assert.equal(t.turns().length, 1, 'the pictures get rarer');
  await t.run(3000);
  assert.equal(t.turns().length, 2);
  t.turn(true);
  await t.run(60_000);
  assert.deepEqual([t.turns().length, t.hands.working()], [2, false]);
});

test('typed words go to the voice too, and a broken line goes on with the order', async () => {
  const t = talk({ act: async () => ({ did: 'Open the mail app' }) });
  await t.run(40);
  t.hands.typed('open the mail and read it');
  assert.deepEqual(t.last(), ['turn', 'PICTURE', 'open the mail and read it [Speak English.]']);
  t.computer();
  await t.run(400);
  t.act = async () => ({ did: 'Click the first mail' });
  t.computer();
  await t.run(400);
  t.hands.resume();
  await t.run(3000);
  assert.match(t.turns().at(-1), /open the mail and read it.*steps so far: Open the mail app; Click the first mail\./, 'or the new voice would do it all again');
  t.hands.halt();
  await t.says('Now close it');
  t.computer();
  await t.run(3000);
  assert.match(t.turns().at(-1), /said: "Now close it".*steps so far: Click the first mail\./, 'a new order has a list of its own');
  await asking(t);
  t.hands.typed('yes');
  await t.run(400);
  assert.deepEqual(answers(t), [true]);
});

test('yes, no and stop are understood in several languages, and nothing else is taken for a yes', () => {
  for (const yes of ['Yes.', 'yeah, do it', 'OK, go ahead!', 'send it', 'haan bhej do', 'हाँ, भेज दो।', 'হ্যাঁ, পাঠাও', 'Hain, koro.', 'Sí']) assert.equal(saidYes(yes), true, yes);
  for (const other of ['', 'hmm', 'yes but not now', "don't send it", 'mat bhejo', 'हाँ नहीं', 'না', 'yes yes yes yes yes yes yes', 'do you see it', 'say yes to send', 'yes or no']) assert.equal(saidYes(other), false, other);
  for (const no of ['No', 'nahi, ruko', 'नहीं', "don't send it", 'না']) assert.equal(saidNo(no), true, no);
  assert.equal(saidNo('yes'), false);
  for (const stop of ['Stop!', 'stop it please', 'no no', 'ruko', 'रुको', 'থামো', 'wait a minute']) assert.equal(saidStop(stop), true, stop);
  for (const go of ['stop the music in the kitchen', 'go on', '']) assert.equal(saidStop(go), false, go);
});

test('the right screen is chosen', () => {
  const devices = [{ id: 'a', name: 'Laptop', online: true }, { id: 'b', name: 'Asha’s phone', online: true, active: true }, { id: 'c', name: 'Old PC', online: false }];
  const cloud = { available: true, state: 'off' };
  const pick = (status, wanted) => pickScreen(status, wanted)?.id;
  assert.equal(pick({ mode: 'physical', devices, cloud }), 'b');
  assert.equal(pick({ mode: 'cloud', devices, cloud }), 'cloud');
  assert.equal(pick({ mode: 'cloud', devices, cloud: { available: false } }), 'b');
  assert.equal(pick({ mode: 'physical', devices, cloud }, 'laptop'), 'a');
  assert.equal(pick({ mode: 'physical', devices, cloud }, 'my phone'), undefined);
  assert.equal(pick({ mode: 'physical', devices, cloud }, 'phone'), 'b');
  assert.equal(pick({ mode: 'physical', devices, cloud }, 'cloud'), 'cloud');
  assert.equal(pick({ mode: 'physical', devices, cloud }, 'old pc'), undefined);
  assert.equal(pick(null), undefined);
});

test('a change is seen where it is, and a blinking cursor is none', () => {
  const size = { width: 320, height: 180 };
  const black = () => new Uint8ClampedArray(size.width * size.height * 4);
  const box = (x, y, w, h) => {
    const p = black();
    for (let j = y; j < y + h; j += 1) for (let i = x; i < x + w; i += 1) p.fill(255, (j * size.width + i) * 4, (j * size.width + i) * 4 + 3);
    return p;
  };
  assert.equal(difference(black(), black()), 0);
  assert.equal(difference(black(), box(100, 90, 1, 4)), 4);
  assert.equal(difference(black(), box(150, 85, 20, 10)), 200);
  assert.ok(difference(black(), box(150, 85, 20, 10), { x: 500, y: 500 }) > 100);
  assert.equal(difference(black(), box(150, 85, 20, 10), { x: 0, y: 1000 }), 0);
});

test('a plain wish typed in the talk is done at once, without the voice round-trip', async () => {
  const t = talk();
  t.hands.typed('scroll down');
  await t.run(2000);
  assert.equal(t.acts().length, 1);
  assert.deepEqual(t.acts()[0].steps, [{ action: 'scroll', target: 'Scroll down', direction: 'down', amount: 5 }]);
  assert.match(t.turns()[0], /steps are done/);
  t.hands.typed('again');
  await t.run(2000);
  assert.equal(t.acts()[1].steps[0].amount, 5, 'again repeats the last typed scroll');
});

test('a typed wish with a second job still goes to the voice', async () => {
  const t = talk();
  t.hands.typed('open the mail and read it');
  await t.run(200);
  assert.equal(t.acts().length, 0);
  assert.match(t.turns()[0], /open the mail and read it/);
});

test('a change of mind while steps run takes them back at once', async () => {
  assert.equal(saidRedirect('no wait the other one'), true);
  assert.equal(saidRedirect('yes that one is fine'), false);
  assert.equal(saidRedirect('open the other window please'), true);
  const t = talk({ act: () => new Promise(() => {}) });
  t.computer();
  await t.run(40);
  assert.equal(t.hands.working(), true);
  t.hands.heard('yes that one is fine');
  assert.equal(t.stops, 0, 'an answer to the voice is not a redirect');
  t.hands.heard(' no actually the other one');
  assert.equal(t.stops, 1);
  assert.equal(t.hands.working(), false);
});

test('in a dry run the steps are only shown, and the voice says nothing was done', async () => {
  const t = talk({ act: async () => ({ dryRun: true, wouldDo: 'Click New' }) });
  t.dry = true;
  await t.says('Click New');
  t.computer();
  await t.run(3000);
  assert.equal(t.acts()[0].dryRun, true);
  assert.match(t.turns()[0], /dry run.*Click New/s);
});

test('requiresSave detects save intent in English, Hindi, and Bengali while honoring negations', () => {
  assert.equal(requiresSave('Edit the note and save it'), true);
  assert.equal(requiresSave('फाइल सेव करो'), true);
  assert.equal(requiresSave('নোটটা সেভ করো'), true);
  assert.equal(requiresSave('Close the tab without saving'), false);
  assert.equal(requiresSave("Don't save the changes"), false);
  assert.equal(requiresSave('Open Notepad and write hello'), false);
});

test('finish nudges once when the user asked to save and no save step ran yet', async () => {
  const t = talk();
  await t.says('Write hello and save the file');
  t.computer([{ action: 'type', target: 'editor', text: 'hello' }]);
  t.turn();
  await t.run(2000);
  t.hands.call({ id: '2', name: 'finish' });
  assert.match(t.last()[1], /asked to save/i);
  assert.equal(t.hands.working(), true, 'first finish nudge keeps the order open');
  t.hands.call({ id: '3', name: 'finish' });
  assert.equal(t.last()[1], 'ok', 'second finish is never blocked forever');
  assert.equal(t.hands.working(), false);
});

test('languageOf recognizes Banglish distinctly from Hindi and resists Spanish/Chinese ASR drift', () => {
  assert.equal(languageOf('amar location er weather bolo'), 'the same mix of Bengali and English as the user');
  assert.equal(languageOf('eta kon gaan bolo to'), 'the same mix of Bengali and English as the user');
  // When session language is Bengali, sudden Spanish or Chinese ASR hallucination holds Bengali steady
  assert.equal(languageOf('Gracias por ver', 'Bengali'), 'Bengali');
  assert.equal(languageOf('谢谢观看', 'Bengali'), 'Bengali');
  // Google wrote a Bengali "Bench tab e click koro" down in these letters, and no word in them proves a language
  for (const s of ['벤치 타베 클릭 करो।', 'Benç tabı click કરો.']) assert.equal(languageOf(s), "the language of the user's last sentence", s);
  assert.equal(languageOf('벤치 타베 클릭 करो।', 'Bengali'), 'Bengali');
  // Hindi, or how a Bengali "koro" and "kholo" are written down: it depends on who says it
  for (const s of ['bench tab click karo.', 'Chrome kholo', 'Weather ki?']) {
    for (const before of ['', 'English']) assert.equal(languageOf(s, before), 'the same mix of Hindi and English as the user', s);
    assert.equal(languageOf(s, 'Bengali'), 'Bengali', s);
    assert.equal(languageOf(s, 'English', 'Bengali'), 'Bengali', s);
  }
  assert.equal(languageOf('Bench tab par click karo.', 'Bengali', 'Bengali'), 'the same mix of Hindi and English as the user', 'only Hindi has "par"');
  for (const s of ['What is the main reason for the dollar rate?', 'What is the value of π?']) assert.equal(languageOf(s, 'Bengali', 'Bengali'), 'English', s);
});

test('a misheard order is answered in the language that the user is known to speak, and an English one in English', async () => {
  const t = talk();
  t.speaks = 'Bengali';
  const spoken = async (sentence) => {
    await t.says(sentence);
    t.computer();
    t.turn(false);
    await t.run(1000);
    return /Speak ([^\]]+)\.\]/.exec(t.turns().at(-1))[1];
  };
  assert.equal(await spoken('Volume up on it'), "the language of the user's last sentence", 'nothing was misheard here');
  assert.equal(await spoken('Click on the Bench tab'), 'English');
  assert.equal(await spoken('벤치 타베 클릭 करो।'), 'Bengali', 'also after an English order');
  assert.equal(await spoken('bench tab click karo'), 'Bengali');
  assert.equal(await spoken('रुको और मत करो।'), 'Hindi');
  t.hands.write('벤치 타베 클릭 करो।'); // the line broke before the voice could answer, and the new one has not heard it
  assert.match(t.turns().at(-1), /Speak Bengali/);
});

test('the voice waits for what the device measured, and what was not reached is no success', async () => {
  const t = talk({ seen: false });
  t.covered = true; // no picture is needed for it
  await t.says('Increase the device sound fully');
  assert.deepEqual(await t.control({ setting: 'volume', value: '100', device: 'Laptop' }), { measured: 'volume: 40% -> 100% (verified)' });
  assert.equal(t.last()[2], undefined, 'the answer itself, not news for later');
  const [{ device, steps }] = t.log.filter(([what]) => what === 'set').map(([, body]) => body);
  assert.deepEqual([device, steps], ['Laptop', [{ action: 'setting', setting: 'volume', value: '100' }]]);
  t.set = async () => volume(45, 45);
  await t.says('It is not done');
  assert.match((await t.control({ setting: 'volume', value: '100' })).error, /did not work.*NOT REACHED, wanted 100%, but it is still 45%/);
  t.set = async () => ({ error: 'No connected device is called "Phone".' });
  assert.match((await t.control({ setting: 'volume', value: '100', device: 'Phone' })).error, /did not work: No connected device/);
  assert.deepEqual([t.acts(), t.turns()], [[], []], 'nothing is clicked, and nothing more is told');
});

test('one wish for "louder" counts once, also when the voice asks for it twice', async () => {
  const t = talk();
  await t.says('Louder please');
  const louder = { setting: 'volume', change: 15 };
  const first = await t.control(louder);
  assert.deepEqual(await t.control(louder), first);
  assert.equal(t.sets().length, 1);
  await t.says('More');
  await t.control(louder);
  assert.equal(t.sets().length, 2, 'a new wish');
});

test('it counts once also while a slow device is still busy with it, and both get the same answer', async () => {
  let done;
  const t = talk();
  t.set = () => new Promise((resolve) => (done = resolve));
  await t.says('Louder please');
  for (const wait of [0, 9000]) {
    t.hands.call({ id: '9', name: 'device_control', args: { setting: 'volume', change: 15 } });
    await t.run(wait);
  }
  done(volume(40, 100));
  await t.run(40);
  assert.equal(t.sets().length, 1);
  assert.deepEqual(t.log.filter(([what]) => what === 'answer').map(([, error]) => error), ['ok', 'ok']);
});

test('a setting does not wait for running steps, and does not end them either', async () => {
  let done;
  const t = talk({ act: () => new Promise((resolve) => (done = resolve)) });
  await t.says('Add Asha');
  t.computer();
  await t.run(40);
  await t.says('and make it louder');
  await t.control({ setting: 'volume', change: 15 });
  const runs = t.log.filter(([what]) => what === 'act' || what === 'set').map(([, body]) => body.run);
  assert.deepEqual([runs.length, runs[0]], [2, runs[1]], 'another run would end the first one');
  done({});
  t.turn(true);
  await t.run(2000);
  assert.match(t.turns().at(-1), /steps are done/);
});

test('a device is cut off only after a clear yes of the user', async () => {
  const t = talk({ act: async (body) => (body.approved ? { settings: [{ setting: 'wifi', wanted: 'off' }], settingsSummary: 'Wi-Fi: on -> off (verified)' } : { rejected: true }) });
  t.set = async () => ({ held: { token: 'T', title: 'Turn Wi-Fi off' } });
  await t.says('Turn off the wifi');
  assert.match((await t.control({ setting: 'wifi', value: 'off' })).status, /Nothing was done yet.*Turn Wi-Fi off/);
  assert.equal(t.asked.title, 'Turn Wi-Fi off');
  assert.match((await t.control({ setting: 'wifi', value: 'off' })).error, /needs the yes/, 'the voice cannot agree for them');
  t.turn(true);
  await t.says('Yes, do it');
  await t.run(1000);
  assert.deepEqual([answers(t), t.asked], [[true], null]);
  assert.match(t.turns().at(-1), /device measured: Wi-Fi: on -> off \(verified\)/);
});

test('a plain typed order to the device is done at once, without a picture and without the AI', async () => {
  const t = talk({ seen: false });
  t.covered = true;
  t.hands.typed('increse thr sevice sound fully');
  await t.run(400);
  assert.deepEqual(t.sets(), [{ action: 'setting', setting: 'volume', value: 100 }]);
  assert.match(t.turns()[0], /device measured: volume: 40% -> 100% \(verified\)/);
  t.hands.typed('mute my phone');
  assert.equal(t.sets().length, 1, 'another device than the one in use: the voice knows their names');
  assert.match(t.turns().at(-1), /mute my phone/);
});

test('when the voice only says that it did a plain order, it is really done, once', async () => {
  const t = talk();
  await t.says('না। সাউন্ড ফুল করে দাও।');
  t.turn(true);
  await t.run(1500);
  assert.deepEqual(t.sets(), [{ action: 'setting', setting: 'volume', value: 100 }]);
  assert.match(t.turns()[0], /device measured: volume: 40% -> 100%/);
  t.turn(true);
  await t.run(3000);
  assert.deepEqual([t.sets().length, t.turns().length], [1, 1]);

  const good = talk();
  await good.says('Full volume');
  await good.control({ setting: 'volume', value: '100' });
  good.turn(true);
  await good.run(1500);
  assert.equal(good.sets().length, 1, 'it did it itself');

  const other = talk();
  await other.says('Find papers about sound pollution');
  other.turn(true);
  await other.run(1500);
  assert.equal(other.sets().length, 0);
});

test('an app that is not there is told to the user, instead of being looked for all over the screen', async () => {
  const t = talk({ act: async () => ({ did: [], failed: 'Spotify', error: 'There is no app called "Spotify" on this computer: it is not among the installed apps and not on the taskbar.' }) });
  t.news = true;
  await t.says('Open the Spotify app');
  t.computer([{ action: 'open', target: 'Spotify', text: 'Spotify' }]);
  t.turn(false);
  await t.run(1000);
  assert.match(t.turns()[0], /There is no app called "Spotify"/);
  assert.match(t.turns()[0], /tell the user/i);
  assert.doesNotMatch(t.turns()[0], /Try another way/);
  assert.match(t.turns()[0], /Gmail/, 'what is no app at all may be a website');
  t.act = async () => ({ did: [], matches: [] });
  t.computer([{ action: 'find_ui', target: 'Spotify', text: 'Spotify' }]);
  t.turn(false);
  await t.run(1000);
  assert.match(t.turns()[1], /not there.*click nothing/i);
});

test('a window that runs as administrator takes no clicks: the user hears why, and it is not clicked again', async () => {
  const t = talk({ act: async () => ({ did: '', failed: 'Click Bench tab', error: '"CPU-Z" runs as administrator, and Windows lets no normal program such as BolBhai click or type in it. Nothing was done.' }) });
  t.news = true;
  await t.says('Click on the Bench tab');
  t.computer([{ action: 'click', target: 'Bench tab', x: 547, y: 325 }]);
  t.turn(false);
  await t.run(1000);
  assert.match(t.turns()[0], /"CPU-Z" runs as administrator/);
  assert.match(t.turns()[0], /tell the user/i);
  assert.doesNotMatch(t.turns()[0], /Try another way/);
});

test('a window that gives no names is no proof: what the voice can read in the picture may still be clicked', async () => {
  const t = talk({ act: async () => ({ did: 'Find on screen Bench', matches: [], frontmostTitle: 'CPU-Z' }) });
  t.news = true;
  await t.says('Click on the Bench tab');
  t.computer([{ action: 'find_ui', target: 'Bench', text: 'Bench' }]);
  t.turn(false);
  await t.run(1000);
  assert.match(t.turns()[0], /can read .* in the picture.*click it there/i);
  assert.match(t.turns()[0], /otherwise .*not there: tell the user so, and click nothing in its place/i);
});

test('an app that is not in front is not open yet: the voice hears it, and cannot finish at once', async () => {
  const t = talk({ act: async () => ({ opened: '"YouTube" was started, but the window in front is "notes - Visual Studio Code".', notInFront: true, frontmostTitle: 'notes - Visual Studio Code' }) });
  t.news = true;
  await t.says('Open the YouTube app from the taskbar');
  const open = async () => {
    t.computer([{ action: 'open', target: 'YouTube', text: 'YouTube' }]);
    t.turn(false);
    await t.run(1000);
  };
  await open();
  assert.match(t.turns()[0], /"YouTube" was started, but the window in front is "notes/);
  t.hands.call({ id: '2', name: 'finish' });
  assert.match(t.last()[1], /not in front/);
  assert.equal(t.hands.working(), true);
  t.act = async () => ({ opened: '"YouTube" is open and in front now.', notInFront: false, frontmostTitle: 'YouTube' });
  await open();
  t.hands.call({ id: '3', name: 'finish' });
  assert.deepEqual([t.last()[1], t.hands.working()], ['ok', false]);
});

test('the voice hears the real names of the icons, in their order', async () => {
  const icon = (name, x, more) => ({ role: 'Button', name, x, y: 970, w: 20, h: 20, cx: x + 10, cy: 980, ...more });
  const t = talk({ act: async () => ({ taskbar: [icon('WhatsApp', 397), icon('YouTube', 426, { state: 'open' }), icon('Google Chrome', 455)] }) });
  await t.says('What is the icon next to YouTube?');
  t.computer([{ action: 'taskbar', target: 'taskbar' }]);
  t.turn(false);
  await t.run(1000);
  assert.match(t.turns()[0], /from left to right: "WhatsApp" \(x=407, y=980\); "YouTube", open \(x=436, y=980\); "Google Chrome" \(x=465, y=980\)/);
});

test('a slider that did not move is not done, whatever else has changed on the screen', async () => {
  const t = talk({ act: async () => ({ hitSummary: 'step 1 landed on the slider "Seek", state UNCHANGED at 45%', unmoved: true }) });
  t.news = true; // the picture of the screen in BolBhai's own page changes all the time
  await t.says('Go to the end of the video');
  const step = async () => {
    t.computer([{ action: 'drag', target: 'Seek' }]);
    t.turn(false);
    await t.run(1000);
  };
  await step();
  assert.match(t.turns()[0], /UNCHANGED at 45%.*did not work/);
  const finish = () => t.hands.call({ id: '2', name: 'finish' });
  finish();
  assert.match(t.last()[1], /did not move/);
  assert.equal(t.hands.working(), true);
  finish();
  assert.deepEqual([t.last()[1], t.hands.working()], ['ok', false], 'then it may tell the user that it cannot do it');
  await t.says('Try again');
  for (let i = 0; i < 4; i += 1) await step();
  assert.equal(t.acts().length, 4, 'three tries that move nothing are enough');
  assert.match(t.log.findLast(([what]) => what === 'answer')[1], /changed nothing/);
});

test('rich device diagnostics (network, system, processes) pass full measured details to Live Voice without Device Manager detours', async () => {
  const netSummary = 'network is Primary connectivity: Ethernet. Ethernet [Ethernet], Adapter: Realtek PCIe GbE Family Controller, Link speed: 1 Gbps, IPv4: 192.168.31.104 | Latency: gateway 2 ms, internet 54 ms (1.1.1.1)';
  const t = talk({
    act: async () => ({ settings: [{ setting: 'network', now: netSummary.slice(11) }], settingsSummary: netSummary }),
  });
  t.set = async () => ({ settings: [{ setting: 'network', now: netSummary.slice(11) }], settingsSummary: netSummary });
  await t.says('Tell me which network connectivity type is set and all its details');
  // Direct device_control tool call returns the full measured summary verbatim.
  assert.deepEqual(await t.control({ setting: 'network' }), { measured: netSummary });
  // Step-based setting report also instructs Live Voice to report every verified detail without opening Device Manager.
  t.computer([{ action: 'setting', setting: 'network' }]);
  t.turn(false);
  await t.run(1000);
  assert.match(t.turns().at(-1), /Primary connectivity: Ethernet/);
  assert.match(t.turns().at(-1), /do not open Device Manager/i);
});
