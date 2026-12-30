import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeInterpretation, interpretRequest } from './cognition.js';

test('pulls every explicit requirement out of a messy request', () => {
  const interp = interpretRequest('give me 8 links of research papers on climate change from 2024 to 2026 from IEEE, as a PDF, not blogs');
  assert.equal(interp.kind, 'papers');
  assert.equal(interp.count, 8);
  assert.deepEqual(interp.years, { from: 2024, to: 2026 });
  assert.ok(interp.sites.includes('ieee'));
  assert.equal(interp.format, 'pdf');
  assert.ok(interp.exclusions.includes('blogs'));

  const text = describeInterpretation(interp);
  assert.match(text, /Parsed from the current request/);
  assert.match(text, /Most likely kind: papers/);
  assert.match(text, /Quantity: exactly 8/);
  assert.match(text, /Years: 2024 to 2026 inclusive/);
  assert.match(text, /Websites\/sources named by the user: ieee/);
  assert.match(text, /Requested format: PDF/);
  assert.match(text, /excluded: blogs/);
});

test('handles open years, sites, links and the asked answer language', () => {
  const interp = interpretRequest('find 3 arxiv papers on llm agents after 2023, answer in bengali');
  assert.equal(interp.count, 3);
  assert.deepEqual(interp.years, { from: 2023, to: null });
  assert.ok(interp.sites.includes('arxiv'));
  assert.equal(interp.outputLanguage, 'bn');
  assert.equal(interp.outputLanguageLabel, 'Bengali');
  assert.match(describeInterpretation(interp), /Years: 2023 or newer\/after/);
  assert.match(describeInterpretation(interp), /Answer language requested: Bengali/);

  const withLinks = interpretRequest('summarize https://example.com/a/b and https://youtu.be/xyz');
  assert.deepEqual(withLinks.links, ['https://example.com/a/b', 'https://youtu.be/xyz']);
  assert.match(describeInterpretation(withLinks), /Links the user themselves gave: https:\/\/example\.com\/a\/b https:\/\/youtu\.be\/xyz/);
});

test('reads mixed languages and scripts without needing perfect spelling', () => {
  assert.equal(interpretRequest('howrah theke digha train er time ki').language, 'bn-en');
  assert.equal(interpretRequest('mujhe ek pdf book chahiye').language, 'hi-en');
  assert.equal(interpretRequest('मुझे किताब चाहिए').language, 'hi');
  assert.equal(interpretRequest('আমার একটা বই লাগবে').language, 'bn');

  const app = interpretRequest('ekta quiz app banao class 8 er biggan er opor');
  assert.equal(app.kind, 'build');
  assert.equal(app.count, null, '"ekta" is an article here, not a quantity');
  assert.equal(interpretRequest('a 2024-2026 paper only').years.from, 2024);
});

test('reads schedules only when the message really asks for one', () => {
  const weekly = interpretRequest('remind me tomorrow at 7 pm to call mom, every week');
  assert.equal(weekly.schedule.repeat, 'weekly');
  assert.equal(weekly.schedule.time, '19:00');
  assert.equal(weekly.schedule.date, 'tomorrow');
  assert.match(describeInterpretation(weekly), /Timing mentioned: tomorrow at 19:00 \(weekly\)/);

  const soon = interpretRequest('remind me in 10 minutes');
  assert.equal(soon.schedule.date, 'in 10 minutes');
  assert.equal(interpretRequest('look at 5 apps for me').schedule, null, '"at 5 apps" is not a time');
  assert.equal(interpretRequest('show me 5 apps at 9').schedule, null, 'no schedule cue or day');
});

test('splits a request that asks for more than one thing', () => {
  const interp = interpretRequest('search google scholar and youtube for physics videos, then make a ppt');
  assert.equal(interp.kind, 'build');
  assert.ok(interp.sites.includes('google scholar'));
  assert.ok(interp.sites.includes('youtube'));
  assert.equal(interp.format, 'ppt');
  assert.equal(interp.intents.length, 2);
  assert.equal(interp.intents[0].kind, 'web');
  assert.equal(interp.intents[1].kind, 'build');
  assert.match(describeInterpretation(interp), /Separate parts of the request/);
});

test('resolves corrections, follow-ups and ellipses from earlier turns and orders', () => {
  const history = [
    { role: 'user', content: 'find 5 ieee research papers on crop disease from 2024 to 2026' },
    { role: 'assistant', content: 'Here are some papers.' },
  ];

  const correction = interpretRequest('wrong, I said IEEE papers not blogs', { history });
  assert.equal(correction.reference.type, 'correction');
  assert.equal(correction.count, 5);
  assert.deepEqual(correction.years, { from: 2024, to: 2026 });
  assert.ok(correction.sites.includes('ieee'));
  assert.ok(correction.exclusions.includes('blogs'));
  assert.match(describeInterpretation(correction), /Correction of the earlier request/);

  const followup = interpretRequest('make it a pdf', { history });
  assert.equal(followup.reference.type, 'followup');
  assert.equal(followup.format, 'pdf');
  assert.equal(followup.kind, 'papers', 'a short follow-up stays on the earlier kind');
  assert.equal(followup.count, 5);

  const more = interpretRequest('more', { history });
  assert.equal(more.reference.type, 'ellipsis');
  assert.equal(more.kind, 'papers');
  assert.equal(more.count, 5);
  assert.equal(more.years.from, 2024);

  const fromOrders = interpretRequest('again', { orders: [{ text: 'find 5 ieee research papers on crop disease from 2024 to 2026', kind: 'papers' }] });
  assert.equal(fromOrders.reference.type, 'ellipsis');
  assert.equal(fromOrders.kind, 'papers');
  assert.equal(fromOrders.count, 5);

  assert.equal(describeInterpretation(interpretRequest('')), '');
  assert.equal(interpretRequest('').reference, null);
});

test('follow-up fragments refine the earlier order without switching its kind', () => {
  const history = [
    { role: 'user', content: 'find 5 IEEE research papers on crop disease from 2024 to 2026' },
    { role: 'assistant', content: 'Here are some papers.' },
  ];

  const hindi = interpretRequest('in hindi please', { history });
  assert.equal(hindi.reference.type, 'followup');
  assert.equal(hindi.kind, 'papers');
  assert.equal(hindi.outputLanguage, 'hi');
  assert.equal(hindi.count, 5);
  assert.equal(hindi.intents[0].kind, 'papers', 'the single intent follows the refined kind');

  const bengali = interpretRequest('in bengali', { history });
  assert.equal(bengali.reference.type, 'followup');
  assert.equal(bengali.kind, 'papers');
  assert.equal(bengali.outputLanguage, 'bn');

  for (const [text, count] of [
    ['only 3 of them', 3],
    ['3 of them', 3],
    ['just 2', 2],
    ['make it three', 3],
    ['give me 4', 4],
  ]) {
    const changed = interpretRequest(text, { history });
    assert.equal(changed.count, count, text);
    assert.equal(changed.kind, 'papers', text);
    assert.equal(changed.intents[0].kind, 'papers', text);
  }
});

test('repeated joining words are cleaned out of split parts', () => {
  const interp = interpretRequest('find 5 papers and also make a ppt on the same');
  assert.equal(interp.intents.length, 2);
  for (const intent of interp.intents) {
    assert.doesNotMatch(intent.text, /^(?:and|also|aur|then)\b/iu, intent.text);
    assert.doesNotMatch(intent.text, /\b(?:and|also)\s+(?:and|also)\b/iu, intent.text);
  }
  assert.equal(interp.intents[0].kind, 'papers');
  assert.equal(interp.intents[1].kind, 'build');
  assert.equal(interpretRequest('open my resume and send it to my friend').intents.length, 2);
});

test('a request that only mentions sound or dark mode is no order to a device, and "it is not done" is a correction', () => {
  for (const said of ['find 10 research papers about sound pollution', 'best bluetooth speaker under 2000 rupees', 'make a poster about dark mode design']) {
    assert.doesNotMatch(describeInterpretation(interpretRequest(said)), /setting|device_control/i, said);
  }
  const history = [
    { role: 'user', content: 'increase the device sound fully' },
    { role: 'assistant', content: 'I dragged the slider.' },
  ];
  const pushback = interpretRequest('no it is not done, nothing happened', { history });
  assert.equal(pushback.reference?.type, 'correction');
  assert.match(describeInterpretation(pushback), /Correction of the earlier request "increase the device sound fully".*Verify actual state first/);
});

test('a number is a quantity only when it counts what is wanted', () => {
  const count = (text) => interpretRequest(text).count;
  for (const text of ['class 10 science book pdf', 'NCERT class 12 physics notes', 'chapter 3 notes', 'explain step 2 of my notes', 'कक्षा 10 books', 'how do websites work', 'what do the papers say', 'I do not want videos', 'which one of these websites is best']) {
    assert.equal(count(text), null, text);
  }
  assert.equal(count('10 slides for class 5 on the water cycle'), 10);
  assert.equal(count('find five songs under 3 minutes'), 5);
  assert.equal(count('mujhe do gaane sunao'), 2);
  assert.equal(count('a study website with a quiz of 20 questions, a table with 6 facts and 30 terms'), null, 'no single number holds for all of it');
  assert.match(describeInterpretation(interpretRequest('remember that I moved, then find me 3 good songs about winter')), /Quantity: exactly 3 good songs\./);
});

test('a language is asked for the answer only when the user says so', () => {
  const language = (text) => interpretRequest(text).outputLanguage;
  for (const text of ['best Hindi songs of 2026', '3 good songs about winter in Hindi or Bengali', 'a book in Bengali', 'who translated the Gita into English?', 'my English exam is tomorrow', 'play a song in Tamil', 'hindi me gaane sunao', 'বাংলা গান শোনাও']) {
    assert.equal(language(text), null, text);
  }
  for (const [text, code] of [
    ['explain photosynthesis in hindi', 'hi'],
    ['find 3 songs of Arijit, answer in simple English', 'en'],
    ['write a letter to my teacher in English', 'en'],
    ['translate this English text to Bengali', 'bn'],
    ['photosynthesis kya hai hindi me', 'hi'],
    ['हिंदी में समझाओ', 'hi'],
    ['বাংলায় বলো', 'bn'],
    ['ইংরেজিতে লেখো', 'en'],
  ]) {
    assert.equal(language(text), code, text);
  }
});

test('a list is no row of orders, and every real order of a long message is kept', () => {
  const parts = (text) => interpretRequest(text).intents.length;
  assert.equal(parts('Make notes from these chapters: Gravity; Friction; Work and energy; Sound; Light; Magnetism'), 1);
  assert.equal(parts('Compare: iPhone 15 | Pixel 9 | Galaxy S24'), 1);
  assert.equal(parts('Build a study website with a quiz that JavaScript checks and scores, a glossary with 30 terms, a dark design that works on phones'), 1);
  assert.deepEqual(
    interpretRequest('Write a history book with a timeline and an index of 40 names and places. Write everything out, do not shorten it. Then tell me what is in it.').intents.map((i) => i.text.slice(0, 20)),
    ['Write a history book', 'Write everything out', 'tell me what is in i'],
  );
  assert.equal(parts('search karo aur uska ek chhota sa quiz bana do'), 2, 'in Hindi the verb comes last');
  const long = interpretRequest('find a hotel in Goa; book a table for two; remind me at 5 pm; write a packing list; check the weather; make a budget; save all of it');
  assert.equal(long.intents.length, 7);
  assert.match(describeInterpretation(long), /"save all of it"/);
});

test('what does not work or is not known is nothing the user excluded', () => {
  const excluded = (text) => interpretRequest(text).exclusions;
  for (const text of ['my laptop is not working, how to fix it', 'I could not find the notes', 'I do not understand chapter 3', 'I have no idea how to start', 'there is no hurry', 'tell me if it rains or not tomorrow', 'no I want the pdf']) {
    assert.deepEqual(excluded(text), [], text);
  }
  assert.deepEqual(excluded('do not shorten anything and do not leave placeholders'), ['shorten anything', 'leave placeholders']);
  assert.deepEqual(excluded('I do not want videos'), ['videos']);
  assert.deepEqual(excluded('no blogs please'), ['blogs']);
});

test('cognition parses a.m./p.m. 12-hour times, Hindi/Bengali schedules, and wrong-app pushback corrections', () => {
  assert.equal(interpretRequest('remind me tomorrow at 5 p.m. to submit').schedule?.time, '17:00');
  assert.equal(interpretRequest('remind me at 12 a.m. to check the deploy').schedule?.time, '00:00');
  assert.equal(interpretRequest('remind me at 9:30 a.m.').schedule?.time, '09:30');
  const hi = interpretRequest('हर दिन सुबह 7 बजे पानी पीने की याद दिलाओ');
  assert.equal(hi.schedule?.repeat, 'daily');
  assert.equal(hi.schedule?.time, '07:00');
  const bn = interpretRequest('প্রতিদিন রাত ৯টা আমাকে মনে করিয়ে দিও');
  assert.equal(bn.schedule?.repeat, 'daily');
  assert.equal(bn.schedule?.time, '21:00');
  const history = [
    { role: 'user', content: 'open youtube app from the taskbar' },
    { role: 'assistant', content: 'Opened Google Chrome.' },
  ];
  const pushback = interpretRequest('you opened chrome browser instead of youtube windows app', { history });
  assert.equal(pushback.reference?.type, 'correction');
});
