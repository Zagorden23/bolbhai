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
    'set volume to 80%',
    'mute my pc',
    'unmute speakers',
    'brigtness kam karo',
    'check battery percentage',
    'pause the music',
    'lock my computer',
    'সাউন্ড ফুল করে দাও',
    'आवाज़ फुल कर दो',
  ]) {
    const got = understand(text);
    assert.equal(got?.kind, 'device', `${text} -> ${got?.kind}`);
  }
  assert.match(hintFor('increse thr sevice sound fully', every), /device_control/);
});

test('clearing temporary files is work for the file tool, also when File Explorer is named', () => {
  for (const text of [
    'open file explorer and remove all temp files and clear it asap', 'remove all temp files', 'clear temp files', 'delete the temporary files from my pc', 'clean %temp% folder',
    'temp files delete koro', 'temp file sab hata do', 'saare junk files saaf karo', 'টেম্প ফাইল মুছে দাও', 'टेंप फाइल हटा दो',
  ]) assert.match(hintFor(text, every), /`files`.*clear_temp/, text);
  for (const text of ['open file explorer', 'what is a temp file', 'write a poem about temporary things', 'delete the junk mails in my gmail', 'what is the temp in kolkata']) {
    assert.doesNotMatch(hintFor(text, every), /`files`/, text);
  }
});

test('stopping the music or skipping a song is for the device, asking for a song is not', () => {
  const kinds = (list) => Object.fromEntries(list.map((text) => [text, understand(text)?.kind]));
  const all = (list, kind) => Object.fromEntries(list.map((text) => [text, kind]));
  const device = [
    'stop the music', 'gaana band karo', 'music rok do', 'gaan bondho koro', 'gaan ta thamiye dao', 'गाना रोक दो', 'म्यूजिक बंद कर दो', 'ভিডিওটা থামিয়ে দাও', 'গানটা বন্ধ করো',
    'agla song lagao', 'porer gaan ta chalao', 'pichla gaana lagao', 'ager gaan ta dao', 'अगला गाना लगाओ', 'पिछला वीडियो चलाओ', 'পরের ভিডিওটা চালাও', 'আগের গানটা চালাও',
  ];
  const play = ['kishore kumar ka gaana chalao', 'ekta notun gaan chalao', 'play a song by shreya ghoshal', 'नया गाना सुनाओ', 'একটা পুরনো দিনের গান শোনাও', 'play the video of the last match'];
  assert.deepEqual(kinds(device), all(device, 'device'));
  assert.deepEqual(kinds(play), all(play, 'play'));
  const none = [
    'give me ideas for my next video', 'suggest a title for my next video', 'edit my next song lyrics', 'write a song about the previous song', 'play non stop music', 'non-stop music chalao',
    'how do i stop the video from buffering', 'mere agle video ke liye title do', 'আমার পরের ভিডিওর জন্য আইডিয়া দাও', 'আগের গানটার নাম কী ছিল', 'मेरे अगला वीडियो के लिए आइडिया दो',
  ];
  assert.deepEqual(none.filter((text) => /device_control/.test(hintFor(text, every))), []);
});

test('a sentence that only mentions a sound, a screen or a battery is no order to the device', () => {
  const others = [
    'what is a battery made of', 'why does my laptop battery drain so fast', 'laptop under 50000 with good screen', 'best phone under 15000 with good battery', 'who is the speaker of up assembly',
    'mute the class group on whatsapp', 'make a page where visitors can toggle dark mode', '5 papers on wifi security and how to check it', 'set a photo of my dog as my screen wallpaper',
    'give me the full audio book of the alchemist', 'bluetooth kaise kaam karta hai', 'amar phone er charge taratari sesh hoy keno', 'बैटरी का आविष्कार किसने किया', 'ফোনের চার্জ তাড়াতাড়ি শেষ হয় কেন',
  ];
  assert.deepEqual(others.filter((text) => /device_control/.test(hintFor(text, every))), []);
});

test('UnderstandNet v3 + rules accurately route taskbar app opening, taskbar icon naming, and app-vs-media disambiguation', () => {
  for (const [text, kind] of [
    ['open youtube app from the taskbar', 'screen'],
    ['launch the youtube windows app, not in chrome browser', 'screen'],
    ['open youtbe app from taskbr', 'screen'],
    ['open whatsapp app from my taskbar', 'screen'],
    ['what apps are pinned on my taskbar right now', 'screen'],
    ['which icon is next to youtube on the taskbar', 'screen'],
    ['tell me the exact names of all taskbar icons', 'screen'],
    ['টাস্কবার থেকে ইউটিউব অ্যাপটা খোলো', 'screen'],
    ['টাস্কবারে কোন কোন অ্যাপ পিন করা আছে বলো', 'screen'],
    ['टास्कबार से यूट्यूब ऐप खोलो', 'screen'],
    ['play arijit singh kesariya on youtube', 'play'],
    ['check my unread whatsapp messages', 'account'],
  ]) {
    assert.equal(understand(text)?.kind, kind, `${text} -> ${understand(text)?.kind}`);
  }
  assert.match(hintFor('open youtube app from the taskbar', every), /desktop.*taskbar|open/i);
});

test('device diagnostics (network connectivity, system specs, running apps) route to device and hint device_control across English, Bengali, and Hindi', () => {
  for (const text of [
    'have access to my device and tell me which network connectivity type is set and tell me all its details',
    'which network connectivity type is connected on my pc and what is my ip address',
    'check my ethernet link speed and network latency',
    'is my laptop on wifi or ethernet right now',
    'check my system specs cpu ram gpu and free disk space',
    'how much free disk space is left on my laptop',
    'which apps are currently running and using the most ram',
    'আমার কম্পিউটারে কোন নেটওয়ার্ক কানেক্টেড আছে আর স্পিড কত',
    'আমার ল্যাপটপের র‍্যাম সিপিইউ আর স্টোरेज কত আছে বলো',
    'मेरे लैपटॉप में कौन सा नेटवर्क कनेक्ट है और आईपी एड्रेस क्या है',
    'amar laptop e ethernet na wifi connected ache, ip address ar speed bolo',
  ]) {
    const got = understand(text);
    assert.equal(got?.kind, 'device', `${text} -> ${got?.kind}`);
  }
  const netHint = hintFor('tell me which network connectivity type is set and tell me all its details', every);
  assert.match(netHint, /device_control/);
  assert.match(netHint, /setting="network"/);
  const sysHint = hintFor('check my system specs cpu ram and storage', every);
  assert.match(sysHint, /device_control/);
  assert.match(sysHint, /setting="system"/);
  // Educational, shopping, paper, and build prompts must NOT trigger device_control.
  for (const nope of [
    'what is ipv4 and how does dns work',
    'difference between wifi and ethernet',
    'best laptop with 16gb ram under 50000',
    '5 papers on network latency in wireless systems',
    'build a network monitor dashboard app',
    'what is my wifi password',
  ]) {
    assert.doesNotMatch(hintFor(nope, every), /device_control/, nope);
  }
});
