import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inputQueue, keyAction, packet, textChange } from './cloudScreen.js';

const key = (code, k, more = {}) => ({ code, key: k, ...more });

test('typed characters go as text in any language, shortcuts and special keys as keys', () => {
  assert.deepEqual(keyAction(key('KeyA', 'A', { shiftKey: true })), { text: 'A' });
  assert.deepEqual(keyAction(key('KeyK', 'ক')), { text: 'ক' });
  assert.deepEqual(keyAction(key('KeyE', '€', { ctrlKey: true, altKey: true, getModifierState: (m) => m === 'AltGraph' })), { text: '€' });
  assert.deepEqual(keyAction(key('KeyC', 'c', { ctrlKey: true })), { key: 6 });
  assert.deepEqual(keyAction(key('Digit0', '0', { ctrlKey: true })), { key: 0x27 });
  assert.deepEqual(keyAction(key('Enter', 'Enter')), { key: 0x28 });
  assert.deepEqual(keyAction(key('F5', 'F5')), { key: 0x3e });
  assert.equal(keyAction(key('AudioVolumeUp', 'AudioVolumeUp')), null);
});

test('Cmd on a Mac works as Ctrl', () => {
  assert.deepEqual(keyAction(key('MetaLeft', 'Meta'), true), { modifier: 0xe0 });
  assert.deepEqual(keyAction(key('MetaLeft', 'Meta'), false), { modifier: 0xe3 });
});

test('a phone keyboard: additions, deletions and corrected words', () => {
  assert.deepEqual(textChange('___', '___hi'), { remove: 0, add: 'hi' });
  assert.deepEqual(textChange('___', '__'), { remove: 1, add: '' });
  assert.deepEqual(textChange('___teh', '___the '), { remove: 2, add: 'he ' });
  assert.deepEqual(textChange('___🙂', '___'), { remove: 1, add: '' });
});

test('keys never overtake the text typed before them, even after a long paste', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sent = [];
  const queue = inputQueue((r) => sent.push(r));
  queue.add(['e', 'x']);
  queue.add(['Backspace']);
  assert.deepEqual(sent, ['e', 'x', 'Backspace']); // short input goes at once
  const paste = Array.from({ length: 250 }, (_, i) => i);
  queue.add(paste);
  queue.add(['Enter']);
  assert.equal(sent.length, 103);
  t.mock.timers.tick(400);
  assert.equal(sent.length, 203);
  t.mock.timers.tick(400);
  assert.deepEqual(sent.slice(3), [...paste, 'Enter']);
  queue.add(paste);
  queue.clear();
  t.mock.timers.tick(5000);
  assert.equal(sent.length, 354); // nothing of an old paste reaches a new connection
});

test('packets carry the NSL1 header', () => {
  const bytes = packet(2, 7, 258);
  assert.equal(new TextDecoder().decode(bytes.slice(0, 4)), 'NSL1');
  assert.deepEqual([...bytes.slice(4)], [1, 2, 0, 0, 0, 0, 0, 7, 0, 0, 1, 2, 0, 0, 0, 0]);
});
