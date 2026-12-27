import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deviceOrder } from './deviceOrder.js';

/** volume=100, volume+15, volume-20, battery? (only read) */
const short = (order) => order && `${order.setting}${order.change ? `${order.change > 0 ? '+' : ''}${order.change}` : order.value === undefined ? '?' : `=${order.value}`}`;
const all = (orders) => {
  for (const [said, want] of Object.entries(orders)) assert.equal(short(deviceOrder(said)), want, said);
};

test('a plain order to the device is understood in English, with small typing mistakes', () => {
  all({
    'increase the device sound fully': 'volume=100',
    'increse thr sevice sound fully': 'volume=100',
    'full volume': 'volume=100',
    'Max volume, please!': 'volume=100',
    'turn the volume all the way up': 'volume=100',
    'increase the sound bar fully': 'volume=100',
    'set volume to 65%': 'volume=65',
    'Set the volume of my laptop to 30 percent.': 'volume=30',
    'increase volume to 80': 'volume=80',
    'volume 40': 'volume=40',
    'put the sound at fifty': 'volume=50',
    'volume to half': 'volume=50',
    'reduce the sound completely': 'volume=0',
    'minimum volume': 'volume=0',
    'volume up': 'volume+15',
    'increase the volume on my laptop': 'volume+15',
    'turn up the volume a bit': 'volume+10',
    'make it a little louder': 'volume+10',
    'make it much louder': 'volume+30',
    'lower the sound by 20': 'volume-20',
    'can you decrease the volume': 'volume-15',
    'what is the volume?': 'volume?',
    'check the sound level': 'volume?',
    mute: 'mute=on',
    'mute my laptop': 'mute=on',
    'turn off the sound': 'mute=on',
    unmute: 'mute=off',
    'turn the sound back on': 'mute=off',
    'set brigtness to 80%': 'brightness=80',
    'dim the screen': 'brightness-15',
    'make the screen brighter': 'brightness+15',
    'increase the screen brightness to the max': 'brightness=100',
    'turn on dark mode': 'dark_mode=on',
    'switch to dark mode': 'dark_mode=on',
    'disable the dark theme': 'dark_mode=off',
    'light mode': 'dark_mode=off',
    'turn off wifi': 'wifi=off',
    'Turn the Wi-Fi back on': 'wifi=on',
    'enable blutooth': 'bluetooth=on',
    'is bluetooth on?': 'bluetooth?',
    'check battery level': 'battery?',
    'how much battery is left': 'battery?',
    "what's my battery percentage": 'battery?',
    'pause the music': 'media=play_pause',
    'stop the song': 'media=play_pause',
    'next track': 'media=next',
    'skip this song': 'media=next',
    'play the previous song': 'media=previous',
    'lock my pc': 'lock=on',
    'lock the screen': 'lock=on',
    'open sound settings': 'page=sound',
    'bluetooth settings': 'page=bluetooth',
    'open the storage settings on my computer': 'page=storage',
  });
});

test('the same orders in Hindi and Bengali, in their own letters and in Latin ones', () => {
  all({
    'आवाज़ बढ़ाओ': 'volume+15',
    'आवाज़ फुल कर दो।': 'volume=100',
    'वॉल्यूम ५० कर दो': 'volume=50',
    'साउंड थोड़ा कम करो': 'volume-10',
    'साउंड बंद करो': 'mute=on',
    'ब्राइटनेस कम कर दो': 'brightness-15',
    'स्क्रीन की रोशनी बढ़ा दो': 'brightness+15',
    'गाना रोको': 'media=play_pause',
    'अगला गाना चलाओ': 'media=next',
    'बैटरी कितनी है?': 'battery?',
    'ब्लूटूथ चालू करो': 'bluetooth=on',
    'मेरा लैपटॉप लॉक करो': 'lock=on',
    'डार्क मोड चालू करो': 'dark_mode=on',
    'awaz full kar do': 'volume=100',
    'awaz poori badha do': 'volume=100',
    'volume badhao': 'volume+15',
    'volume 50% tak badhao': 'volume=50',
    'sound thoda kam karo bhai': 'volume-10',
    'laptop ki awaz 70 kar do': 'volume=70',
    'gaana band karo': 'media=play_pause',
    'battery kitni bachi hai': 'battery?',
    'wifi chalu karo': 'wifi=on',
    'সাউন্ড ফুল করে দাও': 'volume=100',
    'ডিভাইসের সাউন্ডটা পুরো বাড়িয়ে দাও': 'volume=100',
    'ভলিউম ১০০ করে দাও।': 'volume=100',
    'ভলিউম বাড়াও': 'volume+15',
    'আওয়াজ একটু কমাও': 'volume-10',
    'সাউন্ড বন্ধ করো': 'mute=on',
    'স্ক্রিনের আলো কমিয়ে দাও': 'brightness-15',
    'ব্রাইটনেস ৬০ করো': 'brightness=60',
    'গানটা থামাও': 'media=play_pause',
    'পরের গানটা চালাও': 'media=next',
    'ব্যাটারি কত আছে?': 'battery?',
    'ব্লুটুথ চালু করো': 'bluetooth=on',
    'ওয়াইফাই অফ করে দাও': 'wifi=off',
    'ল্যাপটপটা লক করে দাও': 'lock=on',
    'ডার্ক মোড বন্ধ করো': 'dark_mode=off',
    'volume barao': 'volume+15',
    'sound ta ektu komao': 'volume-10',
    'awaj puro bariye dao': 'volume=100',
    'laptop er sound 30 koro': 'volume=30',
    'porer gaan ta chalao': 'media=next',
    'battery koto ache': 'battery?',
    'brightness komiye dao': 'brightness-15',
    'mute koro': 'mute=on',
  });
});

test('one word that does not fit, and the whole sentence is left to the AI', () => {
  for (const said of [
    '', 'volume', 'sound', 'full', 'increase', 'turn it up', 'turn up', 'stop', 'pause', 'next', 'dim', 'open settings', 'change the volume',
    'find 10 research papers about sound pollution', 'best bluetooth speaker under 2000 rupees', 'play full volume song by arijit', 'play Arijit Singh songs on YouTube', 'make a poster about dark mode',
    'sales volume up', 'brightness of the sun', 'sound of music', 'increase the sound quality', 'increase my salary fully', 'full song', 'full screen', 'make the screen full', 'dark chocolate',
    'what is sound', 'what is bluetooth', 'how do i increase the volume', 'how to mute my laptop', 'why is the sound off', 'what is the maximum volume', 'is the volume full', 'tell me about the battery', 'my battery is full', 'the volume is low',
    "don't increase the volume", 'do not mute', 'never lock my pc', 'volume mat badhao', 'awaz band mat karo', 'आवाज़ मत बढ़ाओ', 'আওয়াজ বাড়িও না', 'সাউন্ড বন্ধ করো না',
    'increase the youtube volume', 'set the tv volume to 20', 'mute the mic', 'mute the video', 'mute notifications', 'turn on the light', 'dim the lights', 'light jalao', 'lock the door', 'look at the screen',
    'turn off the computer', 'shut down the pc', 'laptop band karo', 'turn off the screen', 'turn on the battery saver', 'wifi password', 'connect to wifi', 'find my phone', 'call my wife',
    'increase the volume and open youtube', 'turn off wifi and bluetooth', 'set brightness and volume to 50', 'set volume to 150', 'volume 20 30', 'increase volume from 20 to 50', 'turn the volume up down',
    'next page', 'next slide', 'play music', 'play the song', 'gaana chalao', 'গান চালাও', 'গান শোনাও', 'गाना सुनाओ', 'turn the page', 'increase font size', 'make the screen bigger', 'move the volume slider away',
    'volume 50?!: 3', 'ভলিউম', 'আলো জ্বালাও', 'আলো বাড়াও',
  ]) assert.equal(deviceOrder(said), null, said);
});

test('what can be meant in two ways is left to the AI as well', () => {
  for (const said of [
    'awaz na badhao', 'volume kom koro na', 'awaaz badha do na', // "na" forbids in Bengali and asks kindly in Hindi
    'increase the volume 80%', 'volume badhao 80', 'change the volume by 20', 'volume 50 se kam karo', 'reduce the volume half', // to 80 or by 80
    'আওয়াজ বেশি', 'sound kom', 'आवाज़ ज्यादा', // too loud, or make it louder
    'wifi ki on?', 'can i turn off wifi', 'will bluetooth turn on', 'do i need wifi on', 'mute?',
    'make a dark theme', 'turn off the right speaker',
  ]) assert.equal(deviceOrder(said), null, said);
  all({
    'can you turn off wifi?': 'wifi=off',
    'could you please mute my laptop?': 'mute=on',
    'I want you to increase the volume': 'volume+15',
    'mute it right now': 'mute=on',
    'increase the volume by 20%': 'volume+20',
    'turn the volume up to 60': 'volume=60',
    'সাউন্ড বেশি করো': 'volume+15',
    'আওয়াজ জোরে করে দাও': 'volume+15',
    'sound kom koro': 'volume-15',
    'awaz tez karo': 'volume+15',
  });
});

test('it says whether a phone or a computer was meant', () => {
  assert.deepEqual(['mute my phone', 'lock my pc', 'volume up', 'ফোনের সাউন্ড বাড়াও'].map((said) => deviceOrder(said).kind), ['phone', 'computer', '', 'phone']);
  assert.equal(deviceOrder('mute my phone laptop'), null);
});
