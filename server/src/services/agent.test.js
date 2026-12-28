import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pastTurns, assetParts } from './agent.js';

const user = (content, more) => ({ role: 'user', content, status: 'done', ...more });
const reply = (content, status = 'done') => ({ role: 'assistant', content, status });
const past = (...messages) => pastTurns(messages.reverse(), 1000);

test('an order that was stopped, replaced or failed is marked for the model, and an answered one is not', async () => {
  const open = /stopped or failed before it was finished/;
  const [counting, half, capital, paris] = await past(user('Count to 400'), reply('one two', 'stopped'), user('Capital of France?'), reply('Paris'));
  assert.match(counting.content, open, 'stopped in the middle');
  assert.equal(half.content, 'one two');
  assert.equal(capital.content, 'Capital of France?');
  assert.equal(paris.content, 'Paris');

  assert.match((await past(user('Count to 400'), reply('', 'stopped')))[0].content, open, 'stopped before the first word');
  assert.match((await past(user('Count to 400')))[0].content, open, 'the stopped answer is not saved yet');
  assert.match((await past(user('Count to 400'), reply('Out of quota', 'error')))[0].content, open, 'failed');
  assert.equal((await past(user('Make a chart'), reply(''))).at(0).content, 'Make a chart', 'a finished answer can be without words');
});

test('what a failed or stopped run had already done stays known, so that "go on" does not start again', async () => {
  const blocks = [{ type: 'tool', label: 'Create artifact', status: 'done', preview: 'html · Quiz' }, { type: 'tool', label: 'Read page', status: 'error', preview: 'Failed' }, { type: 'text', text: '' }];
  const [order] = await past(user('Make a quiz and mail it'), { ...reply('', 'error'), blocks }, user('go on'));
  assert.match(order.content, /^Make a quiz and mail it\n\[.*Done before that:\n- Create artifact: html · Quiz\]$/s);
  const [asked, answered] = await past(user('Make a quiz'), { ...reply('Here it is.'), blocks });
  assert.deepEqual([asked.content, answered.content], ['Make a quiz', 'Here it is.']);
});

test('attached files reach the model: texts as they are, pictures as pictures, whatever type the browser names', async () => {
  const file = (name, mime, body, extra = {}) => ({ name, mime, data: Buffer.from(body), ...extra });
  const { text, images } = await assetParts([
    file('notes.txt', 'text/plain', 'milk and rice'),
    file('marks.csv', 'application/vnd.ms-excel', 'Asha,91'),
    file('run.PY', '', 'print(1)'),
    file('photo.png', 'image/png', 'pixels'),
    file('song.bin', 'application/octet-stream', 'xx'),
    file('app.py', 'application/octet-stream', 'def hi(): pass', { earlier: true }),
  ]);
  assert.match(text[0], /notes\.txt\n```\nmilk and rice\n```/);
  assert.match(text[1], /Asha,91/);
  assert.match(text[2], /print\(1\)/);
  assert.deepEqual(images, [{ mimeType: 'image/png', data: Buffer.from('pixels').toString('base64') }]);
  assert.match(text[4], /song\.bin \(application\/octet-stream, 2 bytes\)/);
  assert.match(text[5], /app\.py \(sent earlier in this chat\)\n```\ndef hi\(\): pass\n```/);
});

test('the oldest messages are left out when the chat is too long, and files are mentioned', async () => {
  const turns = await past(user('x'.repeat(900)), reply('old'), user('Read this', { attachments: [{}, {}] }), reply('y'.repeat(200)));
  assert.deepEqual(turns.map((t) => t.role), ['assistant', 'user', 'assistant']);
  assert.equal(turns[1].content, 'Read this\n[User attached 2 file(s)]');
});

test('what the user saw on cards stays known, so that "open the second one" works', async () => {
  const paper = (n) => ({ title: `Paper ${n}`, link: `https://doi.org/${n}`, authors: 'x' });
  const [, found] = await past(user('Papers on rice'), { ...reply('Here they are.'), blocks: [{ display: { files: '2 found' } }, { display: { papers: [paper(1), paper(2)] } }, {}] });
  assert.equal(found.content, 'Here they are.\n[The user saw these on cards:\n1. Paper 1 https://doi.org/1\n2. Paper 2 https://doi.org/2]');
});
