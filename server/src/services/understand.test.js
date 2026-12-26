import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hintFor, understand } from './understand.js';

const every = () => true;

test('the network knows what an order is about, in the languages people mix', () => {
  for (const [text, kind] of [
    ['give me 8 links of research papers on climate change', 'papers'],
    ['kesariya gaana chalao', 'play'],
    ['open notepad and type hello', 'screen'],
    ['remind me tomorrow at 7 to call mom', 'remind'],
    ['একটা গান চালাও', 'play'],
  ]) assert.equal(understand(text)?.kind, kind, text);
  assert.equal(understand('x '.repeat(300)), null, 'a long text is not a short order');
});

test('the hint names only a tool that can be used now, and is silent when unsure', () => {
  const order = 'give me 8 links of research papers on climate change';
  assert.match(hintFor(order, every), /find_papers/);
  assert.equal(hintFor(order, () => false), '');
  const mail = 'check my gmail for unread mails';
  assert.match(hintFor(mail, every), /`desktop` first/);
  assert.doesNotMatch(hintFor(mail, (tool) => tool === 'ask_sign_in'), /desktop/);
  assert.equal(hintFor('', every), '');
});

test('explicit structural cues can correct a confidently wrong neural guess', () => {
  for (const [text, kind] of [
    ['make a 10 slide ppt on air pollution in hindi', 'build'],
    ['45 दिन पहले कौन सी तारीख होगी आज से', 'calc'],
    ['summarize this article https://example.com/a', 'web'],
    ['where is my resume.pdf saved on the computer', 'myfiles'],
    ['find the pdf I downloaded yesterday on my laptop', 'myfiles'],
    ['translate good morning into French', 'talk'],
    ['take a photo with my webcam', 'screen'],
    ['pay my electricity bill through google pay', 'account'],
    ['clean code ki official website do', 'web'],
    ['What is the capital of Japan?', 'talk'],
  ]) {
    assert.equal(understand(text)?.kind, kind, text);
  }
});
