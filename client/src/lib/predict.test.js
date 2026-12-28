import { test } from 'node:test';
import assert from 'node:assert/strict';
import { complete, predict, train } from './predict.js';

const model = train(['cricket score today', 'cricket score of India', 'explain the cricket rules', 'create a poster', 'token sk9x8 abc@mail.com hunter2']);

test('finishes a word with the most used one first', () => {
  assert.deepEqual(predict(model, 'cr'), ['cricket', 'create']);
  assert.deepEqual(predict(model, 'zzz'), []);
});

test('the word before changes what comes next', () => {
  assert.equal(predict(model, 'cricket ')[0], 'score');
  assert.equal(predict(model, 'the cricket r')[0], 'rules');
  assert.deepEqual(predict(model, ''), []);
});

test('newer texts weigh more', () => {
  const old = Array.from({ length: 30 }, () => 'something else');
  assert.equal(predict(train(['make poster', ...old, 'make page', 'make page']), 'make ')[0], 'poster');
});

test('never learns codes, addresses or passwords', () => {
  for (const typed of ['sk', 'abc', 'hun', 'mail']) assert.deepEqual(predict(model, typed), []);
});

test('works in Hindi and keeps names as they are written', () => {
  assert.deepEqual(predict(train(['मुझे खबर दिखाओ']), 'मुझे '), ['खबर']);
  assert.deepEqual(predict(model, 'in'), ['India']);
});

test('a chosen word replaces only the unfinished one, and replaces typos cleanly without garbling', () => {
  assert.equal(complete('latest Cri', 'cricket'), 'latest Cricket ');
  assert.equal(complete('cricket ', 'score'), 'cricket score ');
  assert.equal(complete('check wether', 'weather'), 'check weather ');
  assert.equal(complete('Wether', 'weather'), 'Weather ');
  assert.equal(complete('ajker abohwa', 'abohawa'), 'ajker abohawa ');
});

test('predicts Bengali, Banglish, and English via trigram context and 1-edit typo fallback', () => {
  const cold = train([]);
  assert.ok(predict(cold, 'আজকের ').includes('আবহাওয়া'));
  assert.ok(predict(cold, 'ajker ').includes('abohawa'));
  assert.ok(predict(cold, 'open control ').includes('panel'));
  // 1-edit typo recovery on >= 4 chars
  assert.ok(predict(cold, 'wether').includes('weather'));
  assert.ok(predict(cold, 'abohwa').includes('abohawa'));
  // Trigram outranks unigram when 2-word context matches
  const tri = train(['open youtube app', 'open youtube app', 'open control panel']);
  assert.equal(predict(tri, 'open youtube ')[0], 'app');
  assert.equal(predict(tri, 'open control ')[0], 'panel');
});
