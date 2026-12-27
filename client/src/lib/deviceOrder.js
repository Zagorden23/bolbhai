// A plain order to the device itself, such as "volume full" or "আওয়াজ একটু কমাও", in English, Hindi or Bengali, also in
// Latin letters and with small typing mistakes. It is carried out without asking an AI, so it has to be sure: every word
// must be known here and fit to the others. One that does not ("papers about sound", "don't") leaves it all to the AI.

const WORDS = {
  volume: 'volume vol sound sounds audio speaker speakers loudness awaz aawaz awaaz aawaaz avaz awaj aoyaj आवाज वॉल्यूम वॉल्युम वोल्यूम साउंड साउन्ड ध्वनि स्पीकर সাউন্ড সাউণ্ড ভলিউম ভলিয়ুম আওয়াজ শব্দ স্পিকার',
  brightness: 'brightness backlight ब्राइटनेस चमक ব্রাইটনেস উজ্জ্বলতা',
  wifi: 'wifi वाईफाई वाइफाइ वाईफाइ ওয়াইফাই',
  bluetooth: 'bluetooth ब्लूटूथ ब्लुटूथ ব্লুটুথ',
  battery: 'battery charge बैटरी चार्ज ব্যাটারি চার্জ',
  media: 'music song songs track video media gaana gana gaan गाना गाने म्यूजिक वीडियो গান মিউজিক ভিডিও',
  screen: 'screen display स्क्रीन डिस्प्ले স্ক্রিন ডিসপ্লে',
  light: 'light लाइट रोशनी roshni alo লাইট আলো',
  dark: 'dark डार्क ডার্ক',
  mode: 'mode theme मोड थीम মোড থিম',
  phone: 'phone mobile tablet फोन मोबाइल ফোন মোবাইল',
  computer: 'computer pc laptop desktop mac windows कंप्यूटर कम्प्यूटर लैपटॉप पीसी কম্পিউটার ল্যাপটপ পিসি',
  device: 'device sevice system डिवाइस ডিভাইস',

  up: 'up increase raise boost more higher badhao badhado badha barhao barha barao bariye barie बढाओ बढा बढाना বাড়াও বাড়িয়ে বাড়ান',
  down: 'down decrease reduce lower less ghatao ghata komao komiye komie घटाओ घटा কমাও কমিয়ে কমান',
  more: 'tez तेज ज्यादा বেশি জোরে', // only with "do": "sound kom" can be a complaint, too
  less: 'kam kom कम धीमा धीमी धीरे কম আস্তে',
  do: `karo kar kardo karna karein do dijiye rakho koro kore kor dao den din करो कर करें दो दीजिए दीजिये रखो করো করে করুন কর দাও দিন দে রাখো`,
  louder: 'louder',
  quieter: 'quieter softer',
  brighter: 'brighter',
  dim: 'dim dimmer',
  full: 'full fully max maximum highest completely entirely puri pura poora poori puro purota फुल पूरा पूरी अधिकतम ফুল পুরো পুরোটা পুরোপুরি সম্পূর্ণ সর্বোচ্চ',
  min: 'min minimum lowest zero शून्य जीरो न्यूनतम জিরো শূন্য সর্বনিম্ন',
  half: 'half aadha adha आधा आधी অর্ধেক আধা',
  little: 'bit little slightly thoda thodi thora ektu थोडा थोडी একটু',
  lot: 'lot much bahut bohot onek बहुत অনেক',
  percent: 'percent प्रतिशत परसेंट পারসেন্ট শতাংশ',
  to: 'to at par pe tak पर तक পর্যন্ত',
  by: 'by',
  on: 'on enable activate chalu चालू ऑन চালু অন',
  off: 'off disable deactivate band bandh bondho bondo बंद बन्द ऑफ বন্ধ অফ',
  toggle: 'toggle',
  mute: 'mute silence म्यूट মিউট',
  unmute: 'unmute अनम्यूट আনমিউট',
  lock: 'lock लॉक লক',
  pause: 'pause resume stop roko rok thamao रोको रोक থামাও থামান',
  play: 'play chalao chala चलाओ चला চালাও চালিয়ে',
  next: 'next skip agla agle porer अगला अगले পরের',
  previous: 'previous prev pichla ager पिछला আগের',
  open: 'open kholo खोलो খোলো',
  settings: 'settings setting सेटिंग्स सेटिंग সেটিংস সেটিং',

  read: 'check status current left remaining kitna kitni kitne koto bachi bacha howmuch कितना कितनी कितने बची কত',
  level: 'level percentage bar slider',
  ask: 'what whats is show tell hai ache है বলো আছে बताओ batao bolo',
  my: 'the my mera meri mere amar मेरा मेरी मेरे আমার',
  free: `please pls plz kindly ok okay hey now just back me i want it of for in this set make put keep change turn adjust bring get switch
    ko ka ki ke bhai yaar zara abhi ekdom er ta ti ekhon karjak bolbhai को का की के जरा अभी भाई कृपया এখন ভাই প্লিজ একদম`,
};
const NUMBERS = { hundred: 100, sau: 100, eksho: 100, सौ: 100, একশো: 100, একশ: 100, ninety: 90, eighty: 80, seventy: 70, sixty: 60, fifty: 50, pachas: 50, पचास: 50, পঞ্চাশ: 50, forty: 40, thirty: 30, twenty: 20, ten: 10 };
// The names of the bridge (WINDOWS_PAGES), as people say them.
const PAGES = {
  storage: 'storage', apps: 'apps', notification: 'notifications', notifications: 'notifications', network: 'network', update: 'update', updates: 'update',
  mouse: 'mouse', touchpad: 'touchpad', camera: 'camera', language: 'language', time: 'date_time', about: 'about', power: 'power', themes: 'themes', personalization: 'themes', printer: 'printers', printers: 'printers',
};
const PAGE_OF = { volume: 'sound', brightness: 'display', screen: 'display', wifi: 'wifi', bluetooth: 'bluetooth', battery: 'battery' };
const PHRASES = [
  [/['’]/g, ''],
  [/\bwi[ -]fi\b/g, 'wifi'], [/\ball the way\b/g, 'fully'], [/\bhow much\b/g, 'howmuch'], [/\bdate and time\b/g, 'time'], [/%/g, ' percent '],
  [/\b(can|could|will|would|want) (you|u)\b/g, 'please'], [/\bright now\b/g, 'now'], [/\ba (?=(bit|little|lot)\b)/g, ''],
  [/\bon (?=((the|my|this) )?(laptop|computer|pc|phone|mobile|tablet|device|desktop|mac)\b)/g, 'of '],
];
const TYPED_WRONG = ['volume', 'sound', 'brightness', 'bluetooth', 'battery', 'increase', 'decrease', 'reduce', 'fully', 'maximum', 'device', 'computer', 'laptop', 'screen'];
const NOUNS = ['volume', 'brightness', 'wifi', 'bluetooth', 'battery', 'media', 'screen', 'light', 'phone', 'computer', 'device'];

/** One spelling for what people write in several ways: small letters, no dot below (ढ़ and ঢ় can be one character or two). */
const plain = (text) => String(text ?? '').toLowerCase().normalize('NFC').normalize('NFD').replace(/[\u093c\u09bc\u200c\u200d]/g, '').normalize('NFC');

const TAGS = new Map(Object.entries(WORDS).flatMap(([tag, words]) => plain(words).trim().split(/\s+/).map((word) => [word, tag])));
for (const [word, n] of Object.entries(NUMBERS)) TAGS.set(plain(word), n);
for (const [word, page] of Object.entries(PAGES)) TAGS.set(word, `page:${page}`);

/** Whether `a` is `b` with one letter missing, added, wrong or swapped with the next one. */
function oneSlip(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i += 1;
  const [x, y] = [a.slice(i), b.slice(i)];
  return x.slice(1) === y || x === y.slice(1) || x.slice(1) === y.slice(1) || (x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2));
}

function tagOf(word) {
  if (/^\d+$/.test(word)) return Number(word);
  const known = TAGS.get(word);
  if (known !== undefined) return known;
  const noun = TAGS.get(word.replace(/(টাকে|টার|টা|টি|ের|এর|র|কে|ta|ti|er)$/, '')); // সাউন্ডটা, laptoper
  if (NOUNS.includes(noun)) return noun;
  if (/^(thr|teh|hte)$/.test(word)) return 'my';
  const meant = new Set(TYPED_WRONG.filter((right) => right[0] === word[0] && oneSlip(word, right)).map((right) => TAGS.get(right)));
  return meant.size === 1 ? [...meant][0] : undefined;
}

/**
 * { setting, value | change, kind } for a plain order to the device, else null. Without value and change it is only read.
 * `kind` is 'phone' or 'computer' when the user named one, else ''.
 */
export function deviceOrder(text) {
  let said = plain(text).replace(/[०-९]/g, (d) => d.charCodeAt(0) - 0x966).replace(/[০-৯]/g, (d) => d.charCodeAt(0) - 0x9e6);
  for (const [as, to] of PHRASES) said = said.replace(as, to);
  const asks = said.includes('?') && !said.includes('please');
  const words = said.replace(/[.,!?।"“”]/g, ' ').trim().split(/\s+/);
  if (words.length > 14) return null;
  const found = words.map(tagOf);
  if (found.includes(undefined)) return null;
  const numbers = found.filter(Number.isFinite);
  const tags = new Set(found.filter((tag) => typeof tag === 'string'));
  const has = (...names) => names.some((name) => tags.has(name));
  if (numbers.length > 1 || (has('phone') && has('computer'))) return null;
  const [number] = numbers;
  const kind = has('phone') ? 'phone' : has('computer') ? 'computer' : '';
  const order = (setting, change) => (asks && change ? null : { setting, ...change, kind });
  /** Whether there is nothing in the sentence but these. */
  const only = (...names) => [...tags].every((tag) => names.includes(tag) || ['free', 'do', 'my', 'phone', 'computer', 'device'].includes(tag));
  const reads = has('read') || (has('ask') && has('my'));

  if (has('settings')) {
    const pages = [...tags].filter((tag) => PAGE_OF[tag] || tag.startsWith('page:'));
    return pages.length === 1 && number === undefined && only('settings', 'open', pages[0]) ? order('page', { value: PAGE_OF[pages[0]] || pages[0].slice(5) }) : null;
  }

  const themed = has('mode') && has('dark') !== has('light');
  const lit = has('brightness') || (has('screen') && has('light', 'brighter', 'dim'));
  const things = [has('volume', 'louder', 'quieter', 'mute', 'unmute') && 'volume', lit && 'brightness', themed && 'dark_mode', ...['wifi', 'bluetooth', 'battery', 'media', 'lock'].map((tag) => has(tag) && tag)].filter(Boolean);
  if (things.length !== 1) return null;
  const [thing] = things;

  if (thing === 'volume' || thing === 'brightness') {
    if (thing === 'volume' && number === undefined && has('mute', 'unmute', 'on', 'off')) {
      const [silent, loud] = [has('mute', 'off'), has('unmute', 'on')];
      return silent !== loud && only('volume', 'mute', 'unmute', 'on', 'off') ? order('mute', { value: silent ? 'on' : 'off' }) : null;
    }
    const own = thing === 'volume' ? ['volume', 'louder', 'quieter'] : ['brightness', 'screen', 'light', 'brighter', 'dim'];
    if (!only(...own, 'up', 'down', 'more', 'less', 'full', 'min', 'half', 'little', 'lot', 'percent', 'to', 'by', 'read', 'level', 'ask') || number > 100) return null;
    if (has('more', 'less') && !has('do')) return null;
    const [up, down] = [has('up', 'more', 'louder', 'brighter'), has('down', 'less', 'quieter', 'dim')];
    const sizes = ['full', 'min', 'half', 'little', 'lot'].filter((size) => has(size));
    if ((up && down) || sizes.length + (number !== undefined) > 1) return null;
    const way = up ? 1 : down ? -1 : 0;
    if (!way && !sizes.length && number === undefined) return reads || has('level') ? order(thing) : null;
    if (has('ask', 'read')) return null; // "is the volume full"
    if (number !== undefined) {
      const at = found.indexOf(number);
      const beside = (tag) => found[at - 1] === tag || found.slice(at + 1).find((next) => next !== 'percent') === tag; // "by 20", "50% tak"
      if (beside('by')) return way && number ? order(thing, { change: way * number }) : null;
      return way && !beside('to') ? null : order(thing, { value: number }); // "increase volume 80" can mean to 80 or by 80
    }
    if (has('full')) return order(thing, { value: down ? 0 : 100 });
    if (has('min')) return up ? null : order(thing, { value: 0 });
    if (has('half')) return has('by') || (way && !has('to')) ? null : order(thing, { value: 50 });
    return way ? order(thing, { change: way * (has('little') ? 10 : has('lot') ? 30 : 15) }) : null;
  }

  if (number !== undefined) return null;
  if (thing === 'lock') return has('screen', 'phone', 'computer', 'device') && only('lock', 'screen') ? order('lock', { value: 'on' }) : null;
  if (thing === 'battery') return only('battery', 'read', 'level', 'ask') && (reads || has('level')) ? order('battery') : null;
  if (thing === 'media') {
    const wishes = [has('pause', 'off') && 'play_pause', has('next') && 'next', has('previous') && 'previous'].filter(Boolean);
    return wishes.length === 1 && only('media', 'pause', 'off', 'next', 'previous', ...(wishes[0] === 'play_pause' ? [] : ['play', 'on', 'to'])) ? order('media', { value: wishes[0] }) : null;
  }
  // Wi-Fi, Bluetooth and dark mode
  if (!only(thing, 'dark', 'light', 'mode', 'on', 'off', 'toggle', 'to', 'read', 'ask')) return null;
  const [on, off] = [has('on'), has('off')];
  if (on && off) return null;
  if (reads || (has('ask') && (on || off))) return order(thing);
  if (has('ask')) return null;
  if (has('toggle')) return on || off ? null : order(thing, { value: 'toggle' });
  if (thing === 'dark_mode') return has('light') ? (off ? null : order(thing, { value: 'off' })) : order(thing, { value: off ? 'off' : 'on' });
  return on || off ? order(thing, { value: on ? 'on' : 'off' }) : null;
}
