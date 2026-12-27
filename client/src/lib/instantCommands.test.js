import { test } from 'node:test';
import assert from 'node:assert/strict';
import { laterOrder, matchInstant } from './instantCommands.js';

const NOW = 1_000_000;

test('plain screen wishes match at once, with no model', () => {
  assert.deepEqual(matchInstant('scroll down', { now: NOW }).steps, [{ action: 'scroll', target: 'Scroll down', direction: 'down', amount: 5 }]);
  assert.deepEqual(matchInstant('Please scroll up a bit!', { now: NOW }).steps[0].amount, 2);
  assert.equal(matchInstant('scroll up 99', { now: NOW }).steps[0].amount, 20);
  assert.equal(matchInstant('next tab', { now: NOW }).steps[0].keys, 'ctrl+tab');
  assert.equal(matchInstant('previous tab', { now: NOW }).steps[0].keys, 'ctrl+shift+tab');
  assert.equal(matchInstant('page down', { now: NOW }).steps[0].keys, 'pagedown');
  assert.equal(matchInstant('zoom in', { now: NOW }).steps[0].keys, 'ctrl+=');
  assert.equal(matchInstant('zoom out', { now: NOW }).steps[0].keys, 'ctrl+-');
  assert.equal(matchInstant('go back', { now: NOW }).steps[0].keys, 'alt+left');
  assert.deepEqual(matchInstant('wait 5 seconds', { now: NOW }).steps[0].ms, 5000);
  assert.equal(matchInstant('press ctrl l', { now: NOW }).steps[0].keys, 'ctrl+l');
});

test('open and type take a plain name or quoted words only', () => {
  assert.equal(matchInstant('open Notepad', { now: NOW }).steps[0].text, 'notepad');
  assert.equal(matchInstant('open https://example.com/news', { now: NOW }).steps[0].text, 'https://example.com/news');
  assert.equal(matchInstant('open my mail', { now: NOW }), null);
  assert.equal(matchInstant('type "Sunset Ridge"', { now: NOW }).steps[0].text, 'Sunset Ridge'.toLowerCase());
  assert.equal(matchInstant('type a reply to Anna', { now: NOW }), null);
});

test('a second job in the sentence, or a new place, goes to the model', () => {
  assert.equal(matchInstant('open the mail and read it', { now: NOW }), null);
  assert.equal(matchInstant('scroll down, then click save', { now: NOW }), null);
  assert.equal(matchInstant('click the blue button', { now: NOW }), null);
  assert.equal(matchInstant('press the big red button', { now: NOW }), null);
  assert.equal(matchInstant('', { now: NOW }), null);
  assert.equal(matchInstant('what is on my screen', { now: NOW }), null);
});

test('again repeats the last scroll while it is fresh, and only then', () => {
  const last = { direction: 'down', amount: 6, at: NOW };
  assert.equal(matchInstant('again', { now: NOW + 1000, lastScroll: last }).steps[0].amount, 6);
  assert.equal(matchInstant('a little more', { now: NOW + 1000, lastScroll: last }).steps[0].amount, 3);
  assert.equal(matchInstant('again', { now: NOW + 60_000, lastScroll: last }), null);
  assert.equal(matchInstant('again', { now: NOW }), null);
});

test('scroll back and undo scroll reverse the last fresh scroll', () => {
  const lastDown = { direction: 'down', amount: 7, at: NOW };
  for (const phrase of ['scroll back', 'undo scroll', 'undo last scroll', 'undo']) {
    const hit = matchInstant(phrase, { now: NOW + 1000, lastScroll: lastDown });
    assert.deepEqual(hit.steps, [{ action: 'scroll', target: 'Undo scroll (up)', direction: 'up', amount: 7 }], phrase);
  }
  const lastUp = { direction: 'up', amount: 4, at: NOW };
  assert.equal(matchInstant('scroll back', { now: NOW + 1000, lastScroll: lastUp }).steps[0].direction, 'down');
  assert.equal(matchInstant('scroll back', { now: NOW + 60_000, lastScroll: lastDown }), null);
  assert.equal(matchInstant('scroll back', { now: NOW }), null);
});

test('a click needs a known pointer place', () => {
  assert.equal(matchInstant('click here', { now: NOW }), null);
  const hit = matchInstant('click here', { now: NOW, pointer: { x: 250, y: 750 } });
  assert.deepEqual([hit.steps[0].action, hit.steps[0].x, hit.steps[0].y], ['click', 250, 750]);
});

test('"then ..." is an order for after the running one, in the languages people mix', () => {
  for (const [said, order] of [
    ['then open youtube', 'open youtube'],
    ['After that, send it to Rahul', 'send it to Rahul'],
    ["when you're done close the tab", 'close the tab'],
    ['uske baad gaana chalao', 'gaana chalao'],
    ['aur phir chrome kholo', 'chrome kholo'],
    ['उसके बाद नोटपैड खोलो', 'नोटपैड खोलो'],
    ['tarpor gaan chalao', 'gaan chalao'],
    ['তারপর একটা গান চালাও', 'একটা গান চালাও'],
  ]) assert.equal(laterOrder(said), order, said);
  for (const said of ['open youtube', 'fir se chalao', 'फिर से चलाओ', 'thenga', 'firefox kholo', 'open it and then close it', 'then', '']) assert.equal(laterOrder(said), '', said);
});

test('typo-tolerant multilingual native device controls match directly without a model', () => {
  for (const [said, expected] of [
    ['increase the device sound fully', { action: 'setting', setting: 'volume', value: 100 }],
    ['increse thr sevice sound fully', { action: 'setting', setting: 'volume', value: 100 }],
    ['full volume', { action: 'setting', setting: 'volume', value: 100 }],
    ['awaz full kar do', { action: 'setting', setting: 'volume', value: 100 }],
    ['সাউন্ড ফুল করে দাও', { action: 'setting', setting: 'volume', value: 100 }],
    ['set volume to 65%', { action: 'setting', setting: 'volume', value: 65 }],
    ['volume up', { action: 'setting', setting: 'volume', change: 15 }],
    ['lower the sound by 20', { action: 'setting', setting: 'volume', change: -20 }],
    ['mute my laptop', { action: 'setting', setting: 'mute', value: 'on' }],
    ['unmute', { action: 'setting', setting: 'mute', value: 'off' }],
    ['set brigtness to 80%', { action: 'setting', setting: 'brightness', value: 80 }],
    ['dim the screen', { action: 'setting', setting: 'brightness', change: -15 }],
    ['turn on dark mode', { action: 'setting', setting: 'dark_mode', value: 'on' }],
    ['light mode', { action: 'setting', setting: 'dark_mode', value: 'off' }],
    ['turn off wifi', { action: 'setting', setting: 'wifi', value: 'off' }],
    ['check battery level', { action: 'setting', setting: 'battery' }],
    ['pause the music', { action: 'setting', setting: 'media', value: 'play_pause' }],
    ['next track', { action: 'setting', setting: 'media', value: 'next' }],
    ['lock my pc', { action: 'setting', setting: 'lock', value: 'on' }],
    ['open sound settings', { action: 'setting', setting: 'page', value: 'sound' }],
  ]) {
    const hit = matchInstant(said, { now: NOW });
    assert.ok(hit, `expected match for: ${said}`);
    const step = hit.steps[0];
    assert.equal(step.action, expected.action, said);
    assert.equal(step.setting, expected.setting, said);
    if ('value' in expected) assert.equal(step.value, expected.value, said);
    if ('change' in expected) assert.equal(step.change, expected.change, said);
  }
  assert.equal(matchInstant('play Arijit Singh songs on YouTube', { now: NOW }), null);
});
