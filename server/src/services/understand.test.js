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

test('UnderstandNet v3 + rules accurately route weather, song identification, and Control Panel app uninstall across English, Bengali, and Hindi', () => {
  for (const [text, kind] of [
    ['what is the weather in my location right now', 'weather'],
    ['আজকের আবহাওয়া কেমন আছে কলকাতায়', 'weather'],
    ['amar location er weather data bolo', 'weather'],
    ['aaj ka mausam kaisa hai', 'weather'],
    ['which song is this: kajal ki siyahi se likhi hai', 'song_id'],
    ['eta kon gaan bolo to: amake amar moto thakte dao', 'song_id'],
    ['এই লাইনটা কোন গানের বলো', 'song_id'],
    ['tell me the original song name from these lyrics and open it in youtube', 'song_id'],
    ['open control panel find grok bot app and uninstall it', 'screen'],
    ['control panel kholo ar grok bot app ta uninstall koro', 'screen'],
  ]) {
    assert.equal(understand(text)?.kind, kind, text);
  }
  assert.match(hintFor('what is the weather in my location right now', every), /get_weather/);
  assert.match(hintFor('which song is this: kajal ki siyahi se likhi', every), /identify_song/);
  assert.match(hintFor('open control panel and uninstall grok bot', every), /installed_apps|find_ui|desktop/);
});

test('16-class UnderstandNet v3 routes native device controls (including typos & multilingual) to device and hints device_control', () => {
  for (const text of [
    'increase the device sound fully',
    'increse thr sevice sound fully',
    'mute my laptop',
    'set screen brightness to 70 percent',
    'turn on dark mode',
    'how much battery is left on my laptop',
    'pause the music playback',
    'awaz full kar do laptop ka',
    'সাউন্ড একদম ফুল করে দাও',
    'ब्राइटनेस कम करो',
  ]) {
    const got = understand(text);
    assert.equal(got?.kind, 'device', `${text} -> ${got?.kind}`);
  }
  assert.match(hintFor('increse thr sevice sound fully', every), /device_control/);
});
