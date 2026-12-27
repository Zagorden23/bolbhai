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

test('extracts typo-tolerant device control slots and recognizes action-failure pushbacks as corrections', () => {
  const vol = interpretRequest('increse thr sevice sound fully');
  assert.deepEqual(vol.deviceControl, { setting: 'volume', value: 100 });
  assert.match(describeInterpretation(vol), /device_control/);

  const bright = interpretRequest('set brigtness to 65%');
  assert.deepEqual(bright.deviceControl, { setting: 'brightness', value: 65 });

  const history = [
    { role: 'user', content: 'increase the device sound fully' },
    { role: 'assistant', content: 'I dragged the slider.' },
  ];
  const pushback = interpretRequest('no it is not done, nothing happened', { history });
  assert.equal(pushback.reference?.type, 'correction');
  assert.deepEqual(pushback.deviceControl, { setting: 'volume', value: 100 });
  assert.match(describeInterpretation(pushback), /Verify actual state first/);
});
