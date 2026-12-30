import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectLanguage, detectLanguageDetailed, isSuspiciousAsrDrift } from './languageId.js';

test('detectLanguage accurately separates Bengali, Banglish, Hindi, Hinglish, English, and Tamil', () => {
  assert.equal(detectLanguage('আজকের আবহাওয়া কেমন আছে কলকাতায়'), 'bn');
  assert.equal(detectLanguage('আমার location এর weather বলো'), 'bn-en');
  assert.equal(detectLanguage('amar location er abohawa kemon ache bolo'), 'bn-en');
  assert.equal(detectLanguage('eta kon gaan bolo to, amake youtube e chaliye dao'), 'bn-en');
  assert.equal(detectLanguage('aaj brishti hobe ki kolkatay'), 'bn-en');

  assert.equal(detectLanguage('आज का मौसम कैसा है दिल्ली में'), 'hi');
  assert.equal(detectLanguage('aaj ka mausam kaisa hai mere location me'), 'hi-en');
  assert.equal(detectLanguage('ye kaunsa gaana hai mujhe batao'), 'hi-en');

  assert.equal(detectLanguage('What is the weather in Salt Lake Kolkata right now?'), 'en');
  assert.equal(detectLanguage('Open Control Panel and uninstall Grok Bot'), 'en');
  for (const s of ['Send the main points of the report to the teacher', 'What is the dollar rate today', 'How did the fire at the dam start', 'When did he die']) assert.equal(detectLanguage(s), 'en', s);

  assert.equal(detectLanguage('oru nalla paattu podu'), 'ta-en');
});

test('detectLanguageDetailed provides high confidence and never confuses Banglish with Spanish or Chinese', () => {
  const bnRoman = detectLanguageDetailed('kemon acho dada, ajke khub gorom lagche');
  assert.equal(bnRoman.code, 'bn-en');
  assert.ok(bnRoman.confidence >= 0.7);

  const es = detectLanguageDetailed('Hola muchas gracias por favor como estas');
  assert.equal(es.code, 'es');
  assert.ok(es.confidence >= 0.7);

  const zh = detectLanguageDetailed('谢谢观看请订阅频道');
  assert.equal(zh.code, 'zh');
  assert.ok(zh.confidence >= 0.9);
});

test('isSuspiciousAsrDrift flags Spanish/Chinese/Japanese/Korean/Arabic/Russian hallucinations for Bengali/Hindi/English users', () => {
  assert.equal(isSuspiciousAsrDrift('Gracias por ver', ['en', 'bn', 'hi']), true);
  assert.equal(isSuspiciousAsrDrift('Hola amigo, muchas gracias por favor', ['en', 'bn', 'hi']), true);
  assert.equal(isSuspiciousAsrDrift('谢谢观看', ['en', 'bn', 'hi']), true);
  assert.equal(isSuspiciousAsrDrift('今天天气怎么样', ['en', 'bn', 'hi']), true);
  assert.equal(isSuspiciousAsrDrift('ご視聴ありがとうございます', ['en', 'bn', 'hi']), true);
  assert.equal(isSuspiciousAsrDrift('مرحبا كيف حالك', ['en', 'bn', 'hi']), true);

  // Legitimate Bengali, Banglish, Hindi, Hinglish, and English utterances must NEVER be flagged as drift
  assert.equal(isSuspiciousAsrDrift('আজকে কলকাতার আবহাওয়া কেমন', ['en', 'bn', 'hi']), false);
  assert.equal(isSuspiciousAsrDrift('amar location er weather bolo', ['en', 'bn', 'hi']), false);
  assert.equal(isSuspiciousAsrDrift('मुझे इस गाने का नाम बताओ', ['en', 'bn', 'hi']), false);
  assert.equal(isSuspiciousAsrDrift('Check my weather today', ['en', 'bn', 'hi']), false);

  // If the user explicitly prefers Spanish, valid Spanish is allowed
  assert.equal(isSuspiciousAsrDrift('Hola amigo, como estas hoy', ['es', 'en']), false);
});
