// Request cognition: turns a short, messy, mixed-language order into an explicit interpretation
// (quantity, years, sites, format, timing, exclusions, language, links, multi-part intents) and
// resolves follow-ups / corrections / ellipsis against the user's earlier messages and orders.
// Pure and deterministic: same text + same history always gives the same interpretation.
import { detectLanguage } from './languageId.js';
import { understand } from './understand.js';

const NUM_MAP = new Map([
  ['one', 1], ['two', 2], ['three', 3], ['four', 4], ['five', 5], ['six', 6], ['seven', 7], ['eight', 8], ['nine', 9], ['ten', 10], ['twelve', 12], ['dozen', 12],
  ['do', 2], ['dui', 2], ['tin', 3], ['teen', 3], ['char', 4], ['chaar', 4], ['panch', 5], ['paanch', 5], ['chhe', 6], ['chhah', 6], ['che', 6], ['saat', 7], ['sat', 7], ['aath', 8], ['ath', 8], ['nau', 9], ['noy', 9], ['dosh', 10], ['das', 10],
  ['एक', 1], ['दो', 2], ['तीन', 3], ['चार', 4], ['पाँच', 5], ['पांच', 5], ['छह', 6], ['छः', 6], ['सात', 7], ['आठ', 8], ['नौ', 9], ['दस', 10],
  ['এক', 1], ['দুই', 2], ['তিন', 3], ['চার', 4], ['পাঁচ', 5], ['ছয়', 6], ['ছয়', 6], ['সাত', 7], ['আট', 8], ['নয়', 9], ['নয়', 9], ['দশ', 10],
]);

const NUMBER_WORDS = [...NUM_MAP.keys()].sort((a, b) => b.length - a.length).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
const ITEM_NOUN =
  '(?:links?|papers?|articles?|studies|videos?|songs?|gaana|gaane|gaan|geet|files?|books?|pdfs?|slides?|presentations?|images?|photos?|pics?|pictures?|examples?|questions?|results?|options?|sites?|websites?|apps?|applications?|games?|templates?|documents?|docs?|paragraphs?|pages?|lines?|items?|things?|ways?|points?|tips?|ideas?|cards?|posters?|charts?|diagrams?|notes?|essays?|letters?|poems?|stories?|quotes?|wishes?)';

const DIGIT_COUNT_RE = new RegExp(`(?:^|[^\\p{L}\\p{N}])(\\d{1,3})\\s+(?:\\p{L}[\\p{L}\\p{M}]*\\s+){0,2}?${ITEM_NOUN}`, 'iu');
const WORD_COUNT_RE = new RegExp(
  `(?:^|[^\\p{L}\\p{M}])(${NUMBER_WORDS})(?![\\p{L}\\p{M}])\\s+(?:\\p{L}[\\p{L}\\p{M}]*\\s+){0,2}?${ITEM_NOUN}`,
  'iu',
);
// Follow-up quantity changes ("only 3 of them", "just 2", "make it three", "3 of them").
const COUNT_GUARD = `(?!\\s*(?:%|percent\\b|am\\b|pm\\b|:|baje\\b|bje\\b|o'?clock\\b|years?\\b|months?\\b|days?\\b|hours?\\b|minutes?\\b|seconds?\\b|class\\b|grade\\b))`;
const FOLLOWUP_COUNT_LEAD_RE = new RegExp(
  `\\b(?:only|just|make\\s+it|make\\s+them|give\\s+me|show\\s+me|i\\s+(?:want|need)|top)\\s+(\\d{1,3}|${NUMBER_WORDS})\\b${COUNT_GUARD}`,
  'iu',
);
const FOLLOWUP_COUNT_TAIL_RE = new RegExp(
  `(?:^|[^\\p{L}\\p{N}])(\\d{1,3}|${NUMBER_WORDS})\\s+(?:of\\s+(?:them|those|these)|in\\s+total|total)\\b`,
  'iu',
);
const BARE_COUNT_RE = /^\s*(\d{1,3})\s*$/u;

const KNOWN_SITES = [
  ['google scholar', /\bgoogle\s+scholar\b/iu],
  ['semantic scholar', /\bsemantic\s+scholar\b/iu],
  ['ieee', /\bieee\b/iu],
  ['springer', /\bspringer(?:\s+link|\s+nature)?\b/iu],
  ['sciencedirect', /\bscience\s*direct\b/iu],
  ['elsevier', /\belsevier\b/iu],
  ['researchgate', /\bresearch\s*gate\b/iu],
  ['pubmed', /\bpub\s*med\b/iu],
  ['arxiv', /\barxiv\b/iu],
  ['acm', /\bacm\b/iu],
  ['mdpi', /\bmdpi\b/iu],
  ['scopus', /\bscopus\b/iu],
  ['wiley', /\bwiley\b/iu],
  ['youtube', /\byou\s*tube\b/iu],
  ['spotify', /\bspotify\b/iu],
  ['soundcloud', /\bsound\s*cloud\b/iu],
  ['netflix', /\bnetflix\b/iu],
  ['prime video', /\bprime\s+video\b/iu],
  ['hotstar', /\bhotstar\b/iu],
  ['amazon', /\bamazon\b/iu],
  ['flipkart', /\bflipkart\b/iu],
  ['swiggy', /\bswiggy\b/iu],
  ['zomato', /\bzomato\b/iu],
  ['irctc', /\birctc\b/iu],
  ['gmail', /\bgmail\b/iu],
  ['whatsapp', /\bwhats\s*app\b/iu],
  ['instagram', /\binsta(?:gram)?\b/iu],
  ['facebook', /\bface\s*book\b/iu],
  ['linkedin', /\blinked\s*in\b/iu],
  ['classroom', /\bgoogle\s+classroom\b/iu],
  ['github', /\bgit\s*hub\b/iu],
  ['stackoverflow', /\bstack\s*overflow\b/iu],
  ['wikipedia', /\bwiki\s*pedia\b/iu],
  ['coursera', /\bcoursera\b/iu],
  ['udemy', /\budemy\b/iu],
  ['nptel', /\bnptel\b/iu],
  ['khan academy', /\bkhan\s+academy\b/iu],
  ['ncert', /\bncert\b/iu],
  ['cbse', /\bcbse\b/iu],
  ['quora', /\bquora\b/iu],
  ['reddit', /\breddit\b/iu],
  ['twitter', /\btwitter\b/iu],
  ['telegram', /\btelegram\b/iu],
  ['discord', /\bdiscord\b/iu],
  ['paytm', /\bpaytm\b/iu],
  ['phonepe', /\bphone\s*pe\b/iu],
  ['gpay', /\bg\s*pay\b/iu],
];

const FORMATS = [
  ['pdf', /\bpdfs?\b|पीडीएफ|পিডিএফ/iu],
  ['ppt', /\b(?:pptx?|power\s*point|powerpoint|slides?|presentations?)\b|स्लाइड|प्रस्तुति|স্লাইড|উপস্থাপনা/iu],
  ['docx', /\b(?:docx?|ms\s*word|word\s+(?:file|document|format|template))\b|वर्ड\s*फाइल|ওয়ার্ড\s*ফাইল/iu],
  ['xlsx', /\b(?:xlsx?|excel|spreadsheet)\b|एक्सेल|এক্সেল/iu],
  ['csv', /\bcsv\b/iu],
  ['html', /\bhtml\b/iu],
  ['markdown', /\bmarkdown\b|\bmd\s+file\b/iu],
  ['image', /\b(?:png|jpe?g|webp|svg)\b|इमेज\s*फाइल|ছবির\s*ফাইল/iu],
  ['poster', /\bposter\b|पोस्टर|পোস্টার/iu],
  ['video', /\bmp4\b|\bvideo\s*file\b/iu],
];

const LANGUAGE_NAMES = [
  ['hi', 'Hindi', /\b(?:hindi|हिंदी|हिन्दी)\b|হিন্দি/iu],
  ['bn', 'Bengali', /\b(?:bengali|bangla|বাংলা)\b|बांग्ला|बंगाली|বাংলায়/iu],
  ['en', 'English', /\b(?:english|अंग्रेजी|अंग्रेज़ी|ইংরেজি)\b/iu],
  ['ta', 'Tamil', /\b(?:tamil|தமிழ்)\b|तमिल|তামিল/iu],
  ['te', 'Telugu', /\b(?:telugu)\b|तेलुगु|তেলুগু/iu],
  ['mr', 'Marathi', /\b(?:marathi)\b|मराठी|মারাঠি/iu],
];

// Language detection is delegated to the dedicated multilingual classifier in services/languageId.js.

const STRONG_CLAUSE_RE =
  /\b(?:play|chalao|bajao|remind|schedule|create|make|build|banao|bana\s+do|design|find|search|download|check|open|kholo|write|likho|draft|explain|samjhao|bujhao|translate|summarize|summarise|calculate|compute|solve|save|remember|yaad\s+(?:rakho|rakhna|dila)|book|email|send|type|show\s+me|give\s+me|send\s+me|get\s+me|tell\s+me|list|compare|plan|screenshot)\b|(?:चलाओ|बजाओ|बनाओ|बना\s*दो|खोलो|लिखो|समझाओ|बताओ|भेजो|दिखाओ|खोजो|चालू|डाउनलोड|सुनाओ|याद\s*रखो|याद\s*दिलाओ)|(?:চালাও|বাজাও|বানাও|খোলো|লেখো|বোঝাও|বলো|পাঠাও|দেখাও|খুঁজে|ডাউনলোড|শোনাও|মনে\s*রাখো|মনে\s*করিয়ে)/iu;
const CONTINUATION_START_RE =
  /^(?:a|an|the|with|from|in|on|for|of|to|only|plus|and|or|सिर्फ|से|में|का|की|के|थे|থেকে|তে|এর|এবং)\b|^(?:pdf|pptx?|docx?|xlsx?|excel|word|html|csv|markdown|poster|slides?|presentation|image|photo|video)\b/iu;

const CORRECTION_RE =
  /^\s*(?:no\b[,!.:;-]|nope\b|nahi\b|nahin\b|na\b|wrong\b|galat\b|bhul\b|vul\b|not\s+(?:that|done|working|changed)\b|that'?s\s+(?:not|wrong)|it(?:'s|\s+is)?\s+not\s+done\b|it\s+didn'?t\s+(?:work|change|increase|decrease|happen)|nothing\s+(?:happened|changed)|still\s+(?:not\s+done|low|muted|off|on|same|unchanged)|i\s+(?:meant|asked|said|wanted)\b|instead\b|rather\b|actually\b|wait\b|sorry\b|मतलब|नहीं|गलत|भूल|না|ভুল|মানে)|(?:\bi\s+(?:meant|asked|said|wanted)\b|\bnot\s+what\s+i\s+(?:asked|meant|wanted)\b|\b(?:it\s+is\s+|still\s+)?not\s+done\b|\bdidn'?t\s+(?:work|change|increase|decrease)\b|\bnothing\s+(?:happened|changed)\b|\brandomly\s+clicking\b|\bdoing\s+(?:meaningless\s+)?wrong\s+things\b|\bgave\s+me\s+wrong\b|\bgalat\s+hai\b|\bbhul\s+hoyeche\b|\bkuch\s+nahi\s+hua\b|\bkichu\s+hoyni\b|मैंने\s+(?:कहा|बोला)|नहीं\s+हुआ|আমি\s+(?:বলেছি|চেয়েছি)|হয়নি)/iu;
const REFERENCE_RE =
  /\b(?:it|that|this|these|those|them|same|more|again|another|continue|next|previous|earlier|first|second|third|fourth|fifth|last|one|ones|other|only|just|wahi|woh|wo|yeh|ye|iska|uska|inko|unko|aage|baaki|bhi|aaro|abar|ota|eta)\b|^(?:and|aur|also|plus|then)\b/iu;
const FOLLOWUP_REFINE_RE =
  /\b(?:make\s+it|turn\s+(?:it|this|that)|convert|change\s+(?:it|this|that|the)|reformat|format\s+it|shorten|summari[sz]e|translate|rewrite|simplify|only|just|instead|more|again|same\s+as|add|remove|include|exclude|with\s+(?:links?|sources?|citations?)|without\s+)\b/iu;
const LANGUAGE_FOLLOWUP_RE =
  /^\s*(?:(?:in|into|to|using|answer\s+in|reply\s+in|write\s+in|speak\s+in)\s+(?:simple\s+)?(?:hindi|bengali|bangla|english|tamil|telugu|marathi|हिंदी|हिन्दी|बांग्ला|बंगाली|अंग्रेजी|अंग्रेज़ी|ইংরেজি|বাংলা|বাংলায়|தமிழ்)|(?:hindi|bengali|bangla|english)\s+(?:me|mein|please|pls)|(?:हिंदी|हिन्दी|बांग्ला|বাংলা|বাংলায়|ইংরেজি)\s*(?:में|তে|ভাষায়)?)(?:\s+(?:please|pls|me|mein|only))?\s*[.!?]*$/iu;
// A short stand-alone quantity change ("give me 4", "only 3", "just 2") refines the previous order
// when it is the whole message; "give me 4 apples" stays an ordinary new request.
const COUNT_ONLY_FOLLOWUP_RE = new RegExp(
  `^\\s*(?:only|just|make\\s+it|make\\s+them|give\\s+me|show\\s+me|i\\s+(?:want|need)|top)\\s+(\\d{1,3}|${NUMBER_WORDS})\\s*[.!?]*$`,
  'iu',
);

const REQUEST_SCHEDULE_RE = /\b(?:remind|reminder|schedule|alarm|wake\s+me|ping\s+me|notify|calendar|yaad\s+dila|mone\s+koriye|रिमाइंडर|याद\s*दिला|মনে\s*করিয়ে|রিমাইন্ডার)\b/iu;
const REPEAT_WEEK_RE = /\b(?:every\s+week|weekly|every\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|every\s+(?:somvar|mangalvar|budhvar|guruvar|shukravar|shanivar|ravivar|itvar)|har\s+(?:somvar|mangalvar|budhvar|guruvar|shukravar|shanivar|ravivar|hafta|hafte)|proti\s+(?:saptaho|sombar|mongolbar|budhbar|brihospotibar|shukrobar|shonibar|robibar)|सोमवार|मंगलवार|बुधवार|गुरुवार|शुक्रवार|शनिवार|रविवार|সোমবার|মঙ্গলবার|বুধবার|বৃহস্পতিবার|শুক্রবার|শনিবার|রবিবার)\b/iu;
const REPEAT_MONTH_RE = /\b(?:every\s+month|monthly|har\s+(?:mahine|mahina|mas)|proti\s+mas|हर\s*(?:महीने|महीना|मास)|प्रति\s*माह|প্রতি\s*মাস)\b/iu;
const REPEAT_DAY_RE = /\b(?:every\s+day|daily|each\s+day|every\s+(?:morning|evening|night|afternoon)|roz|har\s+(?:din|subah|shaam|raat)|proti\s+(?:din|sokal|bikel|rat)|protidin|roj|रोज़|रोज|प्रतिदिन|हर\s*(?:दिन|सुबह|शाम|रात)|প্রতিদিন|রোজ|প্রতি\s*(?:দিন|সকাল|বিকেল|রাত))\b/iu;
const DATE_CUE_RE =
  /\b(?:tomorrow|today|tonight|next\s+(?:week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|this\s+(?:evening|morning|afternoon|week|weekend)|kal|aaj|parso|aaj\s+raat|kal\s+(?:subah|shaam|raat|morning|evening)|(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:january|february|march|april|may|june|july|august|september|october|november|december)|(?:jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)|(?:somvar|mangalvar|budhvar|guruvar|shukravar|shanivar|ravivar|itvar)|in\s+\d+\s+(?:minutes?|mins?|hours?|hrs?|days?)|din\s+(?:baad|me)|baad\s+me|(?:आज|कल|परसों|सुबह|शाम|रात|सोमवार|मंगलवार|बुधवार|गुरुवार|शुक्रवार|शनिवार|रविवार|जनवरी|फरवरी|मार्च|अप्रैल|मई|जून|जुलाई|अगस्त|सितंबर|अक्टूबर|नवंबर|दिसंबर)|(?:আজ|কাল|পরশু|সকাল|বিকেল|রাত|সোমবার|মঙ্গলবার|বুধবার|বৃহস্পতিবার|শুক্রবার|শনিবার|রবিবার))\b|\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/iu;

function toAsciiDigits(text) {
  return String(text || '').replace(/[\u0966-\u096F\u09E6-\u09EF\u0660-\u0669]/g, (ch) => {
    const code = ch.charCodeAt(0);
    if (code >= 0x0966 && code <= 0x096f) return String(code - 0x0966);
    if (code >= 0x09e6 && code <= 0x09ef) return String(code - 0x09e6);
    return String(code - 0x0660);
  });
}

const oneLine = (text, most) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, most);

function countFromToken(token) {
  if (!token) return null;
  const t = String(token).toLowerCase();
  const n = /^\d+$/.test(t) ? Number(t) : NUM_MAP.get(t);
  return Number.isInteger(n) && n >= 1 && n <= 100 ? n : null;
}

function extractCount(text) {
  const ascii = toAsciiDigits(text).toLowerCase();
  const d = DIGIT_COUNT_RE.exec(ascii);
  if (d) {
    const n = Number(d[1]);
    if (n >= 1 && n <= 100) return n;
  }
  const w = WORD_COUNT_RE.exec(ascii);
  if (w) {
    const n = NUM_MAP.get(w[1].toLowerCase());
    if (n) return n;
  }
  for (const re of [FOLLOWUP_COUNT_LEAD_RE, FOLLOWUP_COUNT_TAIL_RE, BARE_COUNT_RE]) {
    const m = re.exec(ascii);
    const n = m ? countFromToken(m[1]) : null;
    if (n) return n;
  }
  return null;
}

function extractYears(text) {
  const ascii = toAsciiDigits(text);
  const yr = '(?:19|20)\\d{2}';
  const range = new RegExp(`\\b(${yr})\\s*(?:-|–|—|\\bto\\b|\\bse\\b|से|থেকে|\\bthrough\\b|\\btill\\b|\\btak\\b|\\buntil\\b)\\s*(${yr})\\b`, 'iu').exec(ascii);
  if (range) {
    const a = Number(range[1]);
    const b = Number(range[2]);
    return { from: Math.min(a, b), to: Math.max(a, b) };
  }
  const lowerCue = new RegExp(
    `(?:\\b(?:after|since|from|greater\\s+than|newer\\s+than|above|later\\s+than)\\b|\\b(?:ke\\s+baad|baad|se\\s+aage|se\\s+upar|se\\s+baad)\\b|(?:के\\s*बाद|से\\s*आगे|से\\s*बाद)|(?:এর\\s*পর|থেকে|পরে))\\s*(${yr})\\b`,
    'iu',
  ).exec(ascii) || new RegExp(`\\b(${yr})\\s*(?:\\b(?:ke\\s+baad|baad|se\\s+aage|se\\s+upar|onwards?|and\\s+after|to\\s+now|till\\s+now)\\b|(?:से\\s*आगे|के\\s*बाद)|(?:এর\\s*পর|থেকে))`, 'iu').exec(ascii);
  if (lowerCue) return { from: Number(lowerCue[1]), to: null };
  const upperCue = new RegExp(
    `(?:\\b(?:before|until|till|upto|up\\s+to|less\\s+than|older\\s+than|by)\\b|\\b(?:se\\s+pehle|se\\s+pahle|se\\s+nichhe|ke\\s+pehle|tak)\\b|(?:से\\s*पहले|से\\s*पूर्व|तक)|(?:এর\\s*আগে|পর্যন্ত))\\s*(${yr})\\b`,
    'iu',
  ).exec(ascii) || new RegExp(`\\b(${yr})\\s*(?:\\b(?:se\\s+pehle|se\\s+pahle|se\\s+nichhe|ke\\s+pehle|tak)\\b|(?:से\\s*पहले|तक)|(?:এর\\s*আগে|পর্যন্ত))`, 'iu').exec(ascii);
  if (upperCue) return { from: null, to: Number(upperCue[1]) };
  const all = [...ascii.matchAll(new RegExp(`\\b(${yr})\\b`, 'gu'))].map((m) => Number(m[1]));
  if (!all.length) return null;
  const min = Math.min(...all);
  const max = Math.max(...all);
  return { from: min, to: max };
}

function extractSites(text) {
  const found = [];
  const add = (site) => {
    if (site && !found.includes(site)) found.push(site);
  };
  for (const [name, re] of KNOWN_SITES) if (re.test(text)) add(name);
  const domainRe = /\b([a-z0-9][a-z0-9-]{1,40}\.(?:com|org|net|in|io|edu|gov|co|ai|dev|app))\b/giu;
  for (const m of text.matchAll(domainRe)) add(m[1].toLowerCase());
  const urlRe = /https?:\/\/(?:www\.)?([^/\s?#]+)/giu;
  for (const m of text.matchAll(urlRe)) add(m[1].toLowerCase());
  return found;
}

function extractFormats(text) {
  const found = [];
  for (const [name, re] of FORMATS) {
    const m = re.exec(text);
    if (m) found.push({ name, index: m.index });
  }
  found.sort((a, b) => a.index - b.index);
  const formats = [...new Set(found.map((f) => f.name))];
  return { format: formats[0] || null, formats };
}

function extractSchedule(text) {
  const ascii = toAsciiDigits(text);
  const lower = ascii.toLowerCase();
  let repeat = null;
  if (REPEAT_WEEK_RE.test(lower)) repeat = 'weekly';
  else if (REPEAT_MONTH_RE.test(lower)) repeat = 'monthly';
  else if (REPEAT_DAY_RE.test(lower)) repeat = 'daily';

  let time = null;
  let timeText = '';
  const dateHit = DATE_CUE_RE.exec(ascii);
  const dateText = dateHit ? dateHit[0].trim() : '';
  const asksSchedule = REQUEST_SCHEDULE_RE.test(lower);

  const explicit = /(?:\b(?:at|@|by|around)\s*)?\b(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?|baje|bje|o'?clock|টা|टा|बजे)\b/iu.exec(ascii);
  const clockOnly = explicit ? null : /\b(?:at|@|by|around)\s*(\d{1,2})(?::(\d{2}))?\b/iu.exec(ascii);
  // A bare "at 5" is only a time when the message really asks for a schedule or names a day.
  const hit = explicit || (asksSchedule || dateText ? clockOnly : null);
  if (hit) {
    let hour = Number(hit[1]);
    const minute = hit[2] ? Number(hit[2]) : 0;
    const suffix = (hit[3] || '').toLowerCase();
    if (hour <= 23 && minute <= 59) {
      const evening = /(?:shaam|raat|evening|night|sandhya|bikel|রাত|বিকেল|शाम|रात)/iu.test(lower);
      if (/pm/.test(suffix) && hour < 12) hour += 12;
      else if (/am/.test(suffix) && hour === 12) hour = 0;
      else if (evening && hour < 12 && !/am/.test(suffix)) hour = (hour % 12) + 12;
      time = `${String(hour % 24).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
      timeText = hit[0].trim();
    }
  }

  const wantsSchedule = Boolean(repeat || (time && (asksSchedule || dateText || explicit)) || (dateText && asksSchedule));
  if (!wantsSchedule) return null;
  const raw = [dateText, timeText].filter(Boolean).join(' ').trim() || (repeat ? repeat : '');
  return { raw, repeat, time, date: dateText || null };
}

function cleanExclusion(text) {
  let t = oneLine(text, 60).toLowerCase();
  t = t.replace(/^(?:any|the|a|an|from|on|in|using|use|include|including|of|about)\s+/i, '');
  t = t.replace(/^(?:any|the|a|an|from|on|in|using|use|include|including|of|about)\s+/i, '');
  t = t.replace(/[.,!?;:]+$/g, '').trim();
  if (!t || t.length < 2 || t.length > 48) return '';
  if (/^(?:only|ask|tell|say|worry|bother|mind|forget|stop|be|feel|waste)\b/i.test(t)) return '';
  return t;
}

function extractExclusions(text) {
  const found = [];
  const add = (raw) => {
    for (const piece of String(raw || '').split(/,|\s+(?:and|or|but|with|from)\s+/iu)) {
      const t = cleanExclusion(piece);
      if (t && !found.includes(t)) found.push(t);
    }
  };
  const re = /\b(?:not|no|never|without|except|excluding|other\s+than|instead\s+of|rather\s+than)\s+(?:any\s+|the\s+|a\s+|an\s+)?(?:from\s+|on\s+|in\s+|using\s+)?([\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}\s'’-]{0,48})/giu;
  for (const m of text.matchAll(re)) add(m[1]);
  const dontRe = /\b(?:don'?t|dont|do\s+not)\s+(?:use|include|give|show|send|add|want|take)\s+([\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}\s'’-]{0,42})/giu;
  for (const m of text.matchAll(dontRe)) add(m[1]);
  const hiMat = /([\p{L}\p{M}]{2,20})\s+(?:mat|nahi|na)\s+(?:do|dao|dikhao|bhejo|chahiye|karo|dena|kijiye)\b/giu.exec(text);
  if (hiMat) add(hiMat[1]);
  const matDo = /\b(?:mat|nahi|na)\s+(?:do|dao|dikhao|bhejo)\s+([\p{L}\p{M}]{2,20})/giu.exec(text);
  if (matDo) add(matDo[1]);
  const scriptNo = /(?:बिना|ছাড়া)\s+([\p{L}\p{M}\s]{2,28})/u.exec(text);
  if (scriptNo) add(scriptNo[1]);
  const scriptMat = /([\p{L}\p{M}]{2,20})\s+(?:मत|नहीं|না)\s+(?:दो|दिखाओ|भेजो|চাই|দাও|দিও)/u.exec(text);
  if (scriptMat) add(scriptMat[1]);
  return found.slice(0, 5);
}

function extractLinks(text) {
  const found = [];
  for (const m of String(text || '').matchAll(/https?:\/\/[^\s<>"']+/giu)) {
    const url = m[0].replace(/[)\]}>,.;!?]+$/g, '');
    if (url && !found.includes(url)) found.push(url);
  }
  return found;
}

function extractOutputLanguage(text) {
  const raw = String(text || '');
  for (const [code, label, re] of LANGUAGE_NAMES) {
    const asks =
      new RegExp(`(?:\\b(?:in|into|to|using|answer\\s+in|reply\\s+in|speak\\s+in|write\\s+in|translate\\s+to)\\s+(?:simple\\s+)?${re.source}|${re.source}\\s*(?:me|mein|में|তে|লিখে|ভাষায়|language)|(?:हिंदी|हिन्दी|बांग्ला|बंगाली|ইংরেজি|বাংলা|हिंदी में|বাংলায়)\\s*(?:में|তে|লিখো|বলো|উত্তর))`, 'iu');
    if (asks.test(raw)) return { code, label };
  }
  return null;
}

function clauseIsOwnRequest(part) {
  if (!part || CONTINUATION_START_RE.test(part)) return false;
  const words = part.split(/\s+/).filter(Boolean).length;
  return STRONG_CLAUSE_RE.test(part) && (words >= 2 || /[\u0900-\u09FF]/.test(part));
}

function splitClauses(text) {
  const clean = String(text || '').trim();
  if (!clean) return [];
  const strong = clean
    .split(/\s*(?:\n+|;|\||\band\s+then\b|\bthen\b|\bafter\s+that\b|\bphir\b|\bfer\b)\s*/iu)
    .map((s) => s.trim())
    .filter(Boolean);
  const clauses = [];
  for (const part of strong) {
    const trimmed = part.replace(/^(?:(?:and|also|aur|plus|then)\s+)+/iu, '').trim();
    const pieces = (trimmed || part)
      .split(/\s+(?:and|aur|also)\s+/iu)
      .map((s) => s.replace(/^(?:(?:and|also|aur|plus|then)\s+)+/iu, '').trim())
      .filter(Boolean);
    let current = '';
    for (const piece of pieces) {
      if (current && !clauseIsOwnRequest(piece)) current = `${current} and ${piece}`;
      else if (current) {
        clauses.push(current.trim());
        current = piece;
      } else current = piece;
    }
    if (current.trim()) clauses.push(current.trim());
  }
  const compact = clauses.filter((c) => c.replace(/\s+/g, ' ').length >= 2).slice(0, 5);
  return compact.length ? compact : [clean];
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (typeof c === 'string' ? c : c?.text || '')).join(' ').trim();
  return '';
}

function previousText(history, orders) {
  if (Array.isArray(history)) {
    for (let i = history.length - 1; i >= 0; i -= 1) {
      const m = history[i];
      if (m?.role === 'user') {
        const t = contentText(m.content);
        if (t && t.length <= 1200) return t;
      }
    }
  }
  if (Array.isArray(orders)) {
    for (const o of orders) {
      const t = typeof o === 'string' ? o : o?.text;
      if (t && String(t).trim()) return String(t).trim();
    }
  }
  return null;
}

const DEV_TYPO_RE = [
  [/\bincre+s[ei]?d?\b|\bincrase\b/gi, 'increase'],
  [/\bdecre+s[ei]?d?\b|\bdecrase\b/gi, 'decrease'],
  [/\b(?:sevice|devce|devic|deivce)\b/gi, 'device'],
  [/\b(?:volum|volme|valume|voulme)\b/gi, 'volume'],
  [/\b(?:soud|soung|sond)\b/gi, 'sound'],
  [/\b(?:brightnes|brigtness|brighness)\b/gi, 'brightness'],
  [/\b(?:blutooth|bluethooth|bluetoth)\b/gi, 'bluetooth'],
  [/\b(?:batery|battary|battry)\b/gi, 'battery'],
  [/\b(?:fuly|fullly|maxium|maximun)\b/gi, 'fully'],
  [/\b(?:unmut|unmutee)\b/gi, 'unmute'],
];

function extractDeviceControl(text) {
  let s = toAsciiDigits(String(text || '').normalize('NFC').toLowerCase()).trim();
  for (const [re, to] of DEV_TYPO_RE) s = s.replace(re, to);
  const up = /\b(?:up|increase|raise|boost|higher|louder|turn\s+up|brighter|more|badhao|badao|barao|bariye)\b|বাড়াও|বাড়িয়ে|बढ़ाओ/iu.test(s);
  const down = /\b(?:down|decrease|lower|reduce|quieter|dim|dimmer|turn\s+down|less|kam|komao|komiye|ghatao)\b|কমাও|কমিয়ে|कम\s*कर|घटाओ/iu.test(s);
  const max = /\b(?:full|fully|max|maximum|100\s*%|100|highest|all\s+the\s+way|ekdom\s+full|pura|poora)\b|ফুল|ফুলে|पूरा|फुल/iu.test(s);
  const min = /\b(?:min|minimum|zero|lowest|0\s*%)\b|জিরো|শূন্য|ज़ीरो/iu.test(s);
  const on = /\b(?:on|enable|activate|turn\s+on|switch\s+on|chalu)\b|চালু|অন|ऑन|चालू/iu.test(s);
  const off = /\b(?:off|disable|deactivate|turn\s+off|switch\s+off|band|bondho)\b|বন্ধ|অফ|ऑफ|बंद/iu.test(s);
  const pct = /\b(\d{1,3})\s*%?/.exec(s);
  const byDelta = /\b(?:by|plus|\+)\s*(\d{1,3})\b/.exec(s);

  if (/\b(?:unmute|sound\s+on|volume\s+on)\b|আনমিউট|अनम्यूट/iu.test(s)) return { setting: 'mute', value: 'off' };
  if (/\bmute\b|মিউট|म्यूट/iu.test(s)) return { setting: 'mute', value: 'on' };
  if (/\b(?:volume|sound|audio|speaker|speakers|awaz|aawaz|awaaz)\b|সাউন্ড|ভলিউম|আওয়াজ|आवाज़|आवाज|साउंड|वॉल्यूम/iu.test(s) && (up || down || max || min || pct || /\b(?:check|current|level|koto|kitna)\b|কত|कितना/iu.test(s))) {
    if (max && !down) return { setting: 'volume', value: 100 };
    if (min && !up) return { setting: 'volume', value: 0 };
    if (byDelta && (up || down)) return { setting: 'volume', change: (down ? -1 : 1) * Math.max(1, Math.min(100, Number(byDelta[1]))) };
    if (pct && !/\b(?:by|plus)\b/.test(s)) return { setting: 'volume', value: Math.max(0, Math.min(100, Number(pct[1]))) };
    if (up) return { setting: 'volume', change: 15 };
    if (down) return { setting: 'volume', change: -15 };
    return { setting: 'volume' };
  }
  if (/\b(?:brightness|backlight)\b|\bdim\s+(?:the\s+|my\s+)?screen\b|ব্রাইটনেস|ब्राइटनेस/iu.test(s)) {
    if (max && !down) return { setting: 'brightness', value: 100 };
    if (min && !up) return { setting: 'brightness', value: 10 };
    if (byDelta && (up || down)) return { setting: 'brightness', change: (down ? -1 : 1) * Math.max(1, Math.min(100, Number(byDelta[1]))) };
    if (pct && !/\b(?:by|plus)\b/.test(s)) return { setting: 'brightness', value: Math.max(0, Math.min(100, Number(pct[1]))) };
    if (up) return { setting: 'brightness', change: 15 };
    if (down) return { setting: 'brightness', change: -15 };
    return { setting: 'brightness' };
  }
  if (/\b(?:dark\s*mode|dark\s+theme)\b|ডার্ক\s*মোড|डार्क\s*मोड/iu.test(s)) return { setting: 'dark_mode', value: off ? 'off' : 'on' };
  if (/\b(?:light\s*mode|light\s+theme)\b|লাইট\s*মোড|लाइट\s*मोड/iu.test(s)) return { setting: 'dark_mode', value: 'off' };
  if (/\bwi-?fi\b|ওয়াইফাই|वाईफाई/iu.test(s) && (on || off)) return { setting: 'wifi', value: off ? 'off' : 'on' };
  if (/\bbluetooth\b|ব্লুটুথ|ब्लूटूथ/iu.test(s) && (on || off)) return { setting: 'bluetooth', value: off ? 'off' : 'on' };
  if (/\bbattery\b|ব্যাটারি|बैटरी/iu.test(s) && /\b(?:check|how\s+much|level|percent|status|left|charging|koto|kitna)\b|কত|कितन/iu.test(s)) return { setting: 'battery' };
  if (/\b(?:pause|resume|play\s*\/?\s*pause)\s+(?:the\s+)?(?:music|song|video|media|playback)\b/iu.test(s)) return { setting: 'media', value: 'play_pause' };
  if (/\b(?:next|skip)\s+(?:the\s+)?(?:song|track|music)\b/iu.test(s)) return { setting: 'media', value: 'next' };
  if (/\b(?:previous|prev)\s+(?:the\s+)?(?:song|track|music)\b/iu.test(s)) return { setting: 'media', value: 'previous' };
  if (/\block\s+(?:the\s+|my\s+)?(?:pc|laptop|computer|screen|device|system)\b/iu.test(s)) return { setting: 'lock', value: 'on' };
  return null;
}

function extractDetails(text, { multiIntent = true } = {}) {
  const raw = String(text || '').trim();
  const count = extractCount(raw);
  const years = extractYears(raw);
  const sites = extractSites(raw);
  const { format, formats } = extractFormats(raw);
  const schedule = extractSchedule(raw);
  const exclusions = extractExclusions(raw);
  const links = extractLinks(raw);
  const deviceControl = extractDeviceControl(raw);
  const language = detectLanguage(raw);
  const outputLang = extractOutputLanguage(raw);
  const guess = understand(raw);
  const primary = guess ? { kind: guess.kind, sure: guess.sure, candidates: guess.candidates } : null;
  let intents = [];
  if (multiIntent) {
    const parts = splitClauses(raw);
    intents = parts.map((part) => {
      const clean = part.replace(/[,;:.!?]+$/g, '').trim();
      const g = understand(clean);
      return { text: oneLine(clean, 160), kind: g?.kind || null, sure: g?.sure ?? 0 };
    });
  }
  return {
    text: raw,
    language,
    outputLanguage: outputLang ? outputLang.code : null,
    outputLanguageLabel: outputLang ? outputLang.label : null,
    primary,
    kind: primary?.kind || null,
    intents,
    count,
    years,
    sites,
    format,
    formats,
    schedule,
    exclusions,
    links,
    deviceControl,
  };
}

/**
 * Interprets a request and resolves follow-ups, ellipses and corrections against earlier turns.
 * Returns a plain object; every extracted field is null / [] when absent.
 */
export function interpretRequest(text, { history = [], orders = [] } = {}) {
  const raw = String(text || '').trim();
  const current = extractDetails(raw);
  if (!raw) return { ...current, reference: null, inherited: [] };

  const prev = previousText(history, orders);
  let reference = null;
  const inherited = [];
  if (prev && prev.trim() && prev.trim().toLowerCase() !== raw.toLowerCase()) {
    let type = null;
    const asksFollowup =
      REFERENCE_RE.test(raw) || LANGUAGE_FOLLOWUP_RE.test(raw) || COUNT_ONLY_FOLLOWUP_RE.test(raw);
    if (CORRECTION_RE.test(raw)) type = 'correction';
    else if (asksFollowup) {
      const words = raw.split(/\s+/).filter(Boolean);
      const ownVerb = STRONG_CLAUSE_RE.test(raw);
      const fragmentOnly = LANGUAGE_FOLLOWUP_RE.test(raw) || COUNT_ONLY_FOLLOWUP_RE.test(raw);
      const ellipsis = !fragmentOnly && !ownVerb && words.length <= 2;
      type = ellipsis ? 'ellipsis' : 'followup';
    }
    if (type) {
      const before = extractDetails(prev, { multiIntent: false });
      const oldPrimaryKind = current.primary?.kind || null;
      const carry = (field, emptyCheck) => {
        if (emptyCheck(current[field]) && !emptyCheck(before[field])) {
          current[field] = before[field];
          inherited.push(field);
        }
      };
      const absent = (v) => v === null || v === undefined || (Array.isArray(v) && v.length === 0);
      carry('count', absent);
      carry('years', absent);
      carry('sites', absent);
      carry('format', absent);
      carry('formats', absent);
      carry('schedule', absent);
      carry('exclusions', absent);
      carry('deviceControl', absent);
      carry('outputLanguage', absent);
      // A short follow-up ("more", "make it a pdf", "only 3 of them", "in hindi please") is a
      // refinement of the earlier order, so it keeps that order's kind even when the fragment
      // alone looks confident (or like a different task).
      const refines =
        FOLLOWUP_REFINE_RE.test(raw) ||
        (current.format !== null && asksFollowup) ||
        (current.count !== null && asksFollowup);
      if (
        type !== 'correction' &&
        before.primary &&
        (current.kind === 'other' || (current.primary?.sure ?? 1) < 0.55 || refines)
      ) {
        current.primary = before.primary;
        current.kind = before.kind;
        inherited.unshift('kind');
        if (
          oldPrimaryKind &&
          current.intents?.length === 1 &&
          current.intents[0].kind === oldPrimaryKind
        ) {
          current.intents[0].kind = current.kind;
        }
      }
      if (!current.format && current.formats.length) current.format = current.formats[0];
      if (current.outputLanguage && !current.outputLanguageLabel) {
        const hit = LANGUAGE_NAMES.find(([code]) => code === current.outputLanguage);
        current.outputLanguageLabel = hit?.[1] || null;
      }
      reference = { type, previous: oneLine(prev, 200), inherited };
    }
  }
  return { ...current, reference, inherited };
}

const FORMAT_LABEL = { pdf: 'PDF', ppt: 'PowerPoint/slides', docx: 'Word document', xlsx: 'Excel/spreadsheet', csv: 'CSV', html: 'HTML page', markdown: 'Markdown', image: 'image file', poster: 'poster', video: 'video file' };

/** Compact system-prompt block with the explicit requirements read from the request, or ''. */
export function describeInterpretation(interp) {
  if (!interp || !interp.text) return '';
  const lines = [];
  if (interp.primary) lines.push(`- Most likely kind: ${interp.primary.kind} (${Math.round(interp.primary.sure * 100)}% sure).`);
  if (Array.isArray(interp.intents) && interp.intents.length > 1) {
    lines.push(`- Separate parts of the request: ${interp.intents.map((i) => `"${oneLine(i.text, 70)}"${i.kind ? ` (${i.kind})` : ''}`).join('; ')}. Handle every part.`);
  }
  if (interp.count) lines.push(`- Quantity: exactly ${interp.count}. Give that many unless the request cannot be met, and then say so.`);
  if (interp.years) {
    if (interp.years.from != null && interp.years.to != null && interp.years.from === interp.years.to) lines.push(`- Year: ${interp.years.from} (only that year unless impossible).`);
    else if (interp.years.from != null && interp.years.to != null) lines.push(`- Years: ${interp.years.from} to ${interp.years.to} inclusive.`);
    else if (interp.years.from != null) lines.push(`- Years: ${interp.years.from} or newer/after.`);
    else if (interp.years.to != null) lines.push(`- Years: up to ${interp.years.to}.`);
  }
  if (interp.sites?.length) lines.push(`- Websites/sources named by the user: ${interp.sites.join(', ')}. Prefer these.`);
  if (interp.format && interp.format !== 'poster') lines.push(`- Requested format: ${FORMAT_LABEL[interp.format] || interp.format}${interp.formats?.length > 1 ? ` (also mentioned: ${interp.formats.slice(1).join(', ')})` : ''}.`);
  else if (interp.format === 'poster') lines.push('- Wants a poster.');
  if (interp.outputLanguage) lines.push(`- Answer language requested: ${interp.outputLanguageLabel || interp.outputLanguage}.`);
  if (interp.schedule) {
    const parts = [];
    if (interp.schedule.date) parts.push(interp.schedule.date);
    if (interp.schedule.time) parts.push(`at ${interp.schedule.time}`);
    if (interp.schedule.repeat) parts.push(`(${interp.schedule.repeat})`);
    lines.push(`- Timing mentioned: ${parts.join(' ') || interp.schedule.raw}.`);
  }
  if (interp.exclusions?.length) lines.push(`- The user excluded: ${interp.exclusions.join(', ')}. Do not deliver these.`);
  if (interp.links?.length) lines.push(`- Links the user themselves gave: ${interp.links.slice(0, 4).join(' ')}. Use only these exact links from them.`);
  if (interp.deviceControl) {
    const d = interp.deviceControl;
    const unit = d.setting === 'volume' || d.setting === 'brightness' ? '%' : '';
    const detail = d.change !== undefined ? `${d.change > 0 ? '+' : ''}${d.change}%` : d.value !== undefined ? `${d.value}${unit}` : 'read current value';
    lines.push(`- Native device setting requested: ${d.setting} (${detail}). Call \`device_control\` directly and report the exact verified before -> now reading — NEVER drag sliders or click taskbar icons!`);
  }
  if (interp.reference) {
    const kind = interp.reference.type === 'correction' ? 'Correction of' : interp.reference.type === 'ellipsis' ? 'Ellipsis continuing' : 'Follow-up on';
    const carried = interp.inherited?.length ? ` Carried over from it: ${interp.inherited.join(', ')}.` : '';
    const fixNote = interp.reference.type === 'correction' ? ' Verify actual state first (e.g. `device_control` or `controls`) and use a different, direct method — NEVER repeat blind clicks or claim success without measured proof.' : '';
    lines.push(`- ${kind} the earlier request "${oneLine(interp.reference.previous, 120)}".${carried}${fixNote}`);
  }
  if (!lines.length) return '';
  return [
    '## Parsed from the current request (verify against their words; their exact words always win)',
    ...lines,
    'Meet every explicit requirement before answering; the kind guess above is only a hint, not a substitute for reading the request.',
  ].join('\n');
}
