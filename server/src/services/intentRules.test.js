import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ruleKind, rulePosterior } from './intentRules.js';

test('rule cues read English, Hindi, Bengali and romanized orders', () => {
  for (const [text, kind] of [
    ['kesariya gaana chalao', 'play'],
    ['একটা গান চালাও', 'play'],
    ['গবেষণা পত্র চাই', 'papers'],
    ['शोध पत्र चाहिए', 'papers'],
    ['मुझे किताब पीडीएफ चाहिए', 'file'],
    ['check my gmail for unread mails', 'account'],
    ['remind me tomorrow at 7 to call mom', 'remind'],
    ['ekta quiz app banao', 'build'],
    ['howrah theke digha train er time ki', 'web'],
    ['8 links of research papers on climate change from 2024 to 2026', 'papers'],
  ]) {
    const r = rulePosterior(text);
    assert.equal(r.active, true, text);
    assert.equal(r.top, kind, text);
  }
});

test('a fired posterior is normalized and keeps its matched cues', () => {
  const r = rulePosterior('kesariya gaana chalao');
  const total = Object.values(r.scores).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(total - 1) < 1e-6);
  assert.ok(r.cues.some((cue) => cue.name === 'music-noun'));
  assert.ok(r.score > 0.9);
  assert.ok(r.margin > 0.8);
  const convenience = ruleKind('check my gmail for unread mails');
  assert.deepEqual([convenience.kind, convenience.active], ['account', true]);
});

test('refinement fragments and empty input leave the decision to the neural model', () => {
  for (const text of ['', 'only from 2024 to 2026, with links', 'just class 8', 'make it pdf', 'i said ieee papers', 'from 2024 to 2026']) {
    const r = rulePosterior(text);
    assert.equal(r.active, false, `"${text}" should not overrule the previous order`);
    assert.equal(r.top, 'other');
    assert.equal(r.score, 0);
  }
  const full = rulePosterior('only ieee papers from 2024 to 2026');
  assert.equal(full.active, true, 'a full request that starts with "only" is still an order');
  assert.equal(full.top, 'papers');
});

test('structural cues separate similar-looking intents instead of firing on single words', () => {
  for (const [text, kind] of [
    // Google as a product brand is not a web-search keyword.
    ['convert this google sheet to excel file', 'file'],
    ['pay my electricity bill through google pay', 'account'],
    ['clean code ki official website do', 'web'],
    // Stable knowledge, greetings, translation and help are conversation, not live web lookups.
    ['What is the capital of Japan?', 'talk'],
    ['whats up', 'talk'],
    ['help me think', 'talk'],
    ['translate good morning into French', 'talk'],
    ['is line ko bengali me translate karo: aaj mausam accha hai', 'talk'],
    // Day arithmetic works across scripts.
    ['45 दिन पहले कौन सी तारीख होगी आज से', 'calc'],
    ['45 din baad kaunsi date hogi 24 december se', 'calc'],
    ['৩০ দিন আগে কী তারিখ ছিল', 'calc'],
    // A URL slash or a preposition is not an arithmetic operator.
    ['summarize this article https://example.com/a', 'web'],
    // A file on the user's own machine belongs to local files, not a web download.
    ['where is my resume.pdf saved on the computer', 'myfiles'],
    ['find the pdf I downloaded yesterday on my laptop', 'myfiles'],
    // Plural document nouns and slide-deck creation.
    ['find me 2 books by Rabindranath Tagore', 'file'],
    ['make a 10 slide ppt on air pollution in hindi', 'build'],
    // Camera capture is a desktop action.
    ['take a photo with my webcam', 'screen'],
    // A campus login changes a download into an account task.
    ['sciencedirect theke ye article ka pdf download karo, amar campus er login hai', 'account'],
  ]) {
    const r = rulePosterior(text);
    assert.equal(r.active, true, text);
    assert.equal(r.top, kind, text);
  }

  for (const text of ['summarize this article https://example.com/a', 'translate good morning into French']) {
    const r = rulePosterior(text);
    assert.ok(!r.cues.some((cue) => cue.name.startsWith('calc-')), `"${text}" must not look like math`);
  }
  assert.equal(rulePosterior('45 दिन पहले कौन सी तारीख होगी आज से').strong, true);
  assert.equal(rulePosterior('make a 10 slide ppt on air pollution in hindi').strong, true);
  assert.equal(rulePosterior('find the pdf I downloaded yesterday on my laptop').strong, true);
});

test('regression guards prevent cross-domain rule hijacks (air-quality papers, Devanagari substring, Banglish remind/remember)', () => {
  for (const [text, kind] of [
    ['what does the literature say about air quality, with papers', 'papers'],
    ['amar project er jonno air quality er paper lagbe', 'papers'],
    ['मेरे प्रोजेक्ट के लिए पोस्टर बना दो', 'build'],
    ['protidin news pathio', 'remind'],
    ['proti robibar amake abohawa dio', 'remind'],
    ['mone rekho ami class 12 e pori', 'remember'],
    ['locate my excel sheet in my hard disk', 'myfiles'],
    ['search for my setup files on pictures', 'myfiles'],
    ['i must not forget to recharge the wifi on 26 january', 'remind'],
    ['আমার ল্যাপটপে সেটিংস খুলে ওয়াইফাই বন্ধ করো', 'device'],
    ['post a new status on facebook saying that i am enjoying the nice weather', 'account'],
    ['email mom and ask how the weather is there', 'account'],
    ['एक दिन पहले मुझे याद दिलाएं मेरी कार बाकि है', 'remind'],
    ['वॉल्यूम को पैंतीस प्रतिशत में बदलें', 'device'],
    ['এক দিন আগে আমাকে মনে করিয়ে দিও বিল জমা দিতে হবে', 'remind'],
    ['tell me the weather in barcelona in two days from now', 'weather'],
    ['post a quick update on twitter saying the weather looks lovely today', 'account'],
    ['which track has the line we found love in a hopeless place', 'song_id'],
  ]) {
    const r = rulePosterior(text);
    assert.equal(r.active, true, text);
    assert.equal(r.top, kind, `${text} -> got ${r.top} (${r.cues.map((c) => c.name).join(',')})`);
  }

  for (const text of [
    'बैठक में भाग लेने वाले ग्राहकों पर शोध करें',
    'আমি কখনো কখনো মনোযোগ দিই',
    'বন্ধু আপনার ভালবাসার ইভেন্ট যোগ করছে',
    'what does turbulence mean',
    'মাসুদ হতে আমার কি কোনো নতুন ইমেইল আছে',
    'resume my audio book from karl pilkington',
    'ok google tweet what a jerk the owner is',
  ]) {
    const r = rulePosterior(text);
    assert.ok(!r.cues.some((c) => c.name.startsWith('calc-')), `${text} must not trigger calc (${r.cues.map((c) => c.name).join(',')})`);
    assert.ok(!r.cues.some((c) => c.name === 'doc-type'), `${text} must not trigger doc-type`);
    assert.ok(!r.cues.some((c) => c.name === 'web-entity' || c.name === 'web-search-verb'), `${text} must not trigger wake-word web cue`);
  }
});
