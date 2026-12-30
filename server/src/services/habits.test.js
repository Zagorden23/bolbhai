import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { describeHabits, keyWords, learnHabits } from './habits.js';

const timezone = 'Asia/Kolkata';
const now = new Date('2026-12-22T12:00:00Z'); // a Tuesday
const said = (day, time, content, mode = 'research') => ({ content, mode, createdAt: DateTime.fromISO(`2026-12-${day}T${time}`, { zone: timezone }).toJSDate() });
const learn = (messages, more = {}) => learnHabits({ messages, timezone, now, ...more });

const news = [
  said('17', '21:05', 'give me the cricket news of today'),
  said('18', '20:50', 'Cricket news today please'),
  said('19', '21:20', "today's cricket news"),
  said('20', '21:10', 'Show me the cricket news for today'),
  said('21', '09:00', 'write a poem about rain', 'chat'),
];

test('a request repeated at the same time of day becomes a suggestion in the local time zone', () => {
  const { suggestions, busyFrom, mode } = learn(news);
  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0].days, 4);
  assert.equal(suggestions[0].mode, 'research');
  assert.equal(suggestions[0].type, 'daily');
  assert.equal(suggestions[0].time, '21:00');
  assert.equal(busyFrom, 20); // the window that holds all of them and starts with activity
  assert.equal(mode, 'research');
});

test('nothing is suggested without a steady rhythm', () => {
  const scattered = ['02:00', '08:00', '14:00', '20:00'].map((time, i) => said(`1${i + 5}`, time, 'cricket news today'));
  assert.deepEqual(learn([...scattered, news[4]]).suggestions, []);
  assert.deepEqual(learn(news.slice(0, 2)).suggestions, []); // two days are not a habit yet
});

test('the same weekday gives a weekly plan, working days a weekday plan', () => {
  const fill = [said('01', '10:00', 'hello there'), said('02', '10:00', 'poster colours')];
  const weekly = learn([...fill, ...['06', '13', '20'].map((d) => said(d, '18:00', 'plan my study week'))]).suggestions[0];
  assert.deepEqual([weekly.type, weekly.weekday], ['weekly', 0]); // 6, 13 and 20 December 2026 are Sundays
  const workdays = learn([...fill, ...['10', '11', '14', '17', '18'].map((d) => said(d, '18:00', 'plan my study day'))]).suggestions[0];
  assert.equal(workdays.type, 'weekdays');
});

test('a time around midnight counts as one time', () => {
  const late = [said('17', '23:50', 'summarise my day'), said('19', '00:10', 'summarise my day'), said('20', '00:20', 'summarise my day')];
  assert.equal(learn([...late, news[3], news[4]]).suggestions[0].time, '00:00');
});

test('no repeat of what is refused, already planned, over, or needs a live screen', () => {
  assert.deepEqual(learn(news, { dismissed: [keyWords('cricket news today').join(' ')] }).suggestions, []);
  assert.deepEqual(learn(news, { schedules: [{ title: 'News', prompt: 'Cricket news of today' }] }).suggestions, []);
  assert.deepEqual(learn(news, { now: new Date('2027-01-10T12:00:00Z') }).suggestions, []);
  assert.deepEqual(learn(news.map((m) => ({ ...m, mode: 'act' }))).suggestions, []);
});

test('a few Bengali messages show that the user speaks it, also when some more were misheard as Hindi', () => {
  const learned = (...texts) => learn(texts.map((text, i) => said(String(10 + i), '10:00', text, 'chat'))).speaksBengali;
  const bengali = ['আজকের আবহাওয়া কেমন', 'amar location er weather bolo', 'বেঞ্চ ট্যাবটা খোলো'];
  const hindi = ['बेंच टैब पर क्लिक करो', 'थामो और करो ना', 'aaj ka mausam kaisa hai'];
  assert.equal(learned(...bengali), true);
  assert.equal(learned(...bengali, ...hindi), true);
  assert.equal(learned(...bengali.slice(1), 'open Chrome', 'play a song', 'what is the time'), false, 'two are not enough');
  assert.equal(learned(...bengali, ...hindi, ...hindi, hindi[0]), false, 'mostly Hindi');
  assert.equal(learned(...hindi), false);
  assert.equal(learned('Call dada', 'Play Bon Jovi', 'Train a gan model', 'Call Akash'), false, 'one word proves nothing');
  const english = ['Open the file in the folder', 'Send the report to the teacher', 'Compare the interest rate with the exchange rate', 'Write the main points of the book'];
  assert.equal(learned(...bengali, ...english, ...english), true, 'mostly English');
});

test('greetings teach nothing, and an empty history says nothing to the AI', () => {
  assert.deepEqual(keyWords('Hello bhai, how are you?'), []);
  const zoned = DateTime.fromJSDate(now).setZone(timezone);
  assert.equal(describeHabits(learn([]), zoned), '');
  assert.match(describeHabits(learn(news), zoned), /cricket/);
});
