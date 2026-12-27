// High-accuracy multilingual script + lexicon + character n-gram Language Identifier & ASR Drift Detector.
// Built specifically to separate Bengali (বাংলা), Banglish (Romanized Bengali), Hindi (हिन्दी), Hinglish
// (Romanized Hindi), English, Tamil, Telugu, Marathi — and to catch ASR hallucinations into Spanish,
// Chinese, Japanese, Korean, Arabic, or Russian when a Bengali/Hindi/English user speaks.

const SCRIPT_RANGES = [
  ['bn', /[\u0980-\u09FF]/gu],
  ['hi', /[\u0900-\u097F]/gu],
  ['ta', /[\u0B80-\u0BFF]/gu],
  ['te', /[\u0C00-\u0C7F]/gu],
  ['zh', /[\u4E00-\u9FFF\u3400-\u4DBF]/gu],
  ['ja', /[\u3040-\u309F\u30A0-\u30FF]/gu],
  ['ko', /[\uAC00-\uD7AF\u1100-\u11FF]/gu],
  ['ar', /[\u0600-\u06FF]/gu],
  ['ru', /[\u0400-\u04FF]/gu],
];

// Distinct Romanized Bengali (Banglish) vocabulary (high specificity, excluding ambiguous English words).
export const BN_ROMAN_STRONG = new Set(
  'ami amake amar amader tumi tomake tomar tomader apni apnake apnar amra tora tui toke tor eta ota sheta seta eita oita gulo gulo-ke ekta duto tinte charte pancha koto kobe kothay kotha keno kemon ekhon ekhoni ajke ajker kalke kalker sokal sokale bikel bikele sondhya raat rate ratre dupur gaan gan gaanta gaaner abohawa brishti gorom thanda khub onek ekdom shudhu sudhu sob shob kichu kichui kichu-na achhe ache achi acho achen nei nai chilo chilam chile hobe hoy hoyeche hoye geche gache asche ashche jacche korchi korcho korche koro kore korechi korbo korte parbo parbe parcho parchi parina pari bolchi bolcho bolche bolo bole bolechi bolbo shunbo shono shuno shonao dekhbo dekho dekhao dekhechi khulo khule kholo bondho lagao chaliye chalao bajao pathao lekho likhe likhbo bojhao bujhiye bujhte bujhina jani janina khuje khujo muche soriye namiye dao nao rekho rakho bosho asho jao cholo thako thakte thakbo jonno jonyo theke thekeo niye nie diye die sathe songe kache dure bhalo bhalobashi valo valobashi kharap notun purono boro choto sundor sohoj bhasha bhashay bangla banglay dada didi bondhu maa baba bhai bon bhalolage lagbe chai chaichi dorkar ki-kore kivabe kibhabe konta kon kintu ebong tahole jodi tobe ar aar abar aaro akhon chere phire fire hoyto mone rekho rakhbe korie koriye porikkha chithi golpo kobita rochona boi boita khobor dam daam khela somoy tarikh ghor desh manush jibon mon hridoy swopno akash nodi pahar bari dokan'.split(' '),
);

// Words that lean Bengali when paired with other Bengali cues (weak/shared with Hindi or English).
const BN_ROMAN_SHARED = new Set('ki na ta te ke er e ar ha hya hyaan accha thik chol bol kor de ne'.split(' '));

// Distinct Romanized Hindi (Hinglish) vocabulary.
export const HI_ROMAN_STRONG = new Set(
  'main mein mujhe mera meri mere hum humko hamara tum tumhe tumhara aap aapko aapka woh wo yeh ye iska uska inko unko hai hain hoon hu tha thi the hoga hogi honge raha rahi rahe gaya gayi gaye kar karo karna kardo karke karunga karungi kiya kiye kya kyun kyon kaise kitna kitne kab kahan kaha kaun kaunsa nahi nahin mat chahiye chahie batao bataiye batana dikhao dikhana bhejo bhejna chalao bajao sunao lagao kholo kholna band samjhao samjhana likho likhna banao banana dhundo dhund khojo yaad rakho rakhna dilana dilao hamesha abhi aaj kal parso subah shaam raat din baad pehle pahle wala wali wale bahut bohot zyada kam accha achha theek thik bilkul yaar bhai dost mummy papa gaana gane geet mausam barish baarish taapmaan khabar samachar daam kimat kitab pustak kahani kavita shayari chutkula nibandh bhasha mein se ko ka ki ke par pe aur lekin agar phir fir toh to bhi bas ab kuch koi sab apna apni apne bina saath sath'.split(' '),
);

// Distinct Romanized Tamil vocabulary.
export const TA_ROMAN_STRONG = new Set(
  'paatu paattu podu potu vidu venum vendum iruku irukku kaattu kattu padam enna epdi eppadi romba nalla oru pannu vaanga vandhu inniku vilai mazhai varuma thangam pathaam vaguppu sollu'.split(' '),
);

// Common Spanish / French / German / Portuguese markers to catch ASR hallucination drift.
const ES_WORDS = new Set(
  'hola gracias muchas por favor como estas estoy donde cuando porque quiero puedo tienes tengo esto esta este estos estas para pero con sin sobre entre todo todos toda todas muy mas bien mal bueno buena buenos buenas si no que quien cual cuales aqui alli ahora hoy manana noche dia dias tiempo clima cancion musica nombre abrir cerrar buscar encontrar dime dime-lo escucha escuchame perdon disculpa adios hasta luego'.split(' '),
);
const FR_WORDS = new Set(
  'bonjour merci salut comment allez vous suis ou quand pourquoi veux peux avec sans pour mais dans sur sous tout tous tres plus bien mal oui non que qui quel quelle ouvre porte musique chanson meteo temps demain aujourdhui'.split(' '),
);
const DE_WORDS = new Set(
  'hallo danke bitte wie gehts bin wo wann warum ich du wir sie das die der den dem ein eine nicht und oder aber mit von fuer musik lied wetter heute morgen oeffne'.split(' '),
);
const EN_WORDS = new Set(
  'the and for are you your with that this from have has had been will would could should can cant dont doesnt didnt what where when why who how which please open close play find search tell show give make create build weather forecast temperature rain song lyrics name uninstall delete remove control panel settings app apps device location screen click type send email file files folder paper papers today tomorrow morning night'.split(' '),
);

// Character trigram profiles distinguishing Banglish vs Hinglish vs Spanish vs English.
const BN_NGRAMS = ['chh', 'che', 'chi', 'cho', 'kor', 'hob', 'ach', 'ama', 'tom', 'ekt', 'jon', 'the', 'gul', 'bha', 'kem', 'kot', 'ekh', 'ajk', 'abo', 'bri', 'gor', 'sho', 'dek', 'bol', 'par', 'dor', 'shu', 'khu', 'sok', 'bik', 'bon', 'iye', 'oye', 'ash', 'jac', 'dao', 'nao', 'rek'];
const HI_NGRAMS = ['hai', 'nah', 'cha', 'hie', 'muj', 'kar', 'rah', 'gay', 'kyu', 'kai', 'kit', 'kah', 'bat', 'dik', 'bhe', 'sam', 'jha', 'lik', 'ban', 'dhu', 'yaa', 'rak', 'ham', 'abh', 'aaj', 'sub', 'sha', 'baa', 'mau', 'kha', 'wal', 'bah', 'ach', 'thi', 'bil', 'yaa'];
const ES_NGRAMS = ['cio', 'ion', 'que', 'por', 'gra', 'cia', 'est', 'par', 'con', 'muy', 'bie', 'bue', 'fue', 'qui', 'don', 'cua', 'ndo', 'ero', 'ado', 'ido', 'mos', 'nte', 'aci', 'esp', 'hol'];

function countNgrams(text, list) {
  let hits = 0;
  for (const ng of list) if (text.includes(ng)) hits += 1;
  return hits;
}

const LABELS = {
  bn: 'Bengali',
  'bn-en': 'Bengali-English',
  hi: 'Hindi',
  'hi-en': 'Hindi-English',
  'ta-en': 'Tamil-English',
  ta: 'Tamil',
  te: 'Telugu',
  en: 'English',
  es: 'Spanish',
  fr: 'French',
  de: 'German',
  zh: 'Chinese',
  ja: 'Japanese',
  ko: 'Korean',
  ar: 'Arabic',
  ru: 'Russian',
  mixed: 'Mixed',
};

/**
 * Classifies text into its language/mix with script & confidence breakdown.
 * Returns { code, label, script, confidence, scores }.
 */
export function detectLanguageDetailed(text) {
  const raw = String(text || '').normalize('NFC').trim();
  if (!raw) return { code: 'en', label: 'English', script: 'latin', confidence: 0, scores: {} };

  const scriptCounts = {};
  for (const [code, re] of SCRIPT_RANGES) {
    const m = raw.match(re);
    if (m?.length) scriptCounts[code] = m.length;
  }
  const latinWords = raw.toLowerCase().match(/[a-z]{2,}/g) || [];
  const hasLatin = latinWords.length > 0;

  // 1. Native non-Latin script classification (exact & unambiguous)
  if (scriptCounts.bn && scriptCounts.hi) {
    return { code: 'mixed', label: 'Mixed', script: 'indic-mixed', confidence: 0.9, scores: scriptCounts };
  }
  if (scriptCounts.bn >= 2 || (scriptCounts.bn && !scriptCounts.hi)) {
    const code = latinWords.length >= 2 ? 'bn-en' : 'bn';
    return { code, label: LABELS[code], script: 'bengali', confidence: 0.97, scores: scriptCounts };
  }
  if (scriptCounts.hi >= 2 || scriptCounts.hi) {
    const code = latinWords.length >= 2 ? 'hi-en' : 'hi';
    return { code, label: LABELS[code], script: 'devanagari', confidence: 0.97, scores: scriptCounts };
  }
  for (const sc of ['ta', 'te', 'zh', 'ja', 'ko', 'ar', 'ru']) {
    if (scriptCounts[sc] >= 1) {
      return { code: sc, label: LABELS[sc], script: sc, confidence: 0.96, scores: scriptCounts };
    }
  }

  // 2. Latin-script multilingual classification (English vs Banglish vs Hinglish vs Tamil vs Spanish/French/German)
  const ascii = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const hasSpanishMarks = /[¿¡ñáéíóúü]/i.test(raw);
  const words = ascii.match(/[a-z]+/g) || [];
  if (!words.length) return { code: 'en', label: 'English', script: 'latin', confidence: 0.3, scores: {} };

  let bnStrong = 0;
  let bnShared = 0;
  let hiStrong = 0;
  let taStrong = 0;
  let enHits = 0;
  let esHits = hasSpanishMarks ? 2.2 : 0;
  let frHits = 0;
  let deHits = 0;

  for (const w of words) {
    if (BN_ROMAN_STRONG.has(w)) bnStrong += 1;
    else if (BN_ROMAN_SHARED.has(w)) bnShared += 1;
    if (HI_ROMAN_STRONG.has(w)) hiStrong += 1;
    if (TA_ROMAN_STRONG.has(w)) taStrong += 1;
    if (EN_WORDS.has(w)) enHits += 1;
    if (ES_WORDS.has(w)) esHits += 1;
    if (FR_WORDS.has(w)) frHits += 1;
    if (DE_WORDS.has(w)) deHits += 1;
  }

  const padded = ` ${words.join(' ')} `;
  const bnNg = countNgrams(padded, BN_NGRAMS);
  const hiNg = countNgrams(padded, HI_NGRAMS);
  const esNg = countNgrams(padded, ES_NGRAMS);

  const scores = {
    'bn-en': bnStrong * 2.6 + (bnStrong > 0 ? bnShared * 0.9 : bnShared * 0.25) + bnNg * 0.35,
    'hi-en': hiStrong * 2.4 + hiNg * 0.35,
    'ta-en': taStrong * 2.6,
    en: enHits * 1.4,
    es: esHits * 2.1 + (esHits >= 1 ? esNg * 0.45 : 0),
    fr: frHits * 2.1,
    de: deHits * 2.1,
  };

  // Explicit disambiguation when Bengali & Hindi share a word (e.g., "ki", "kholo", "accha"):
  // Any strong Banglish marker tilts shared words toward bn-en.
  if (bnStrong >= 1 && scores['bn-en'] >= scores['hi-en']) {
    return { code: 'bn-en', label: LABELS['bn-en'], script: 'latin', confidence: Math.min(0.95, 0.6 + bnStrong * 0.12), scores };
  }
  if (hiStrong >= 1 && (hiStrong >= 2 || (hiStrong >= 1 && words.length <= 8)) && scores['hi-en'] > scores['bn-en'] && scores['hi-en'] >= scores.es) {
    return { code: 'hi-en', label: LABELS['hi-en'], script: 'latin', confidence: Math.min(0.95, 0.58 + hiStrong * 0.12), scores };
  }
  if (taStrong >= 1 && scores['ta-en'] >= scores['hi-en'] && scores['ta-en'] >= scores['bn-en']) {
    return { code: 'ta-en', label: LABELS['ta-en'], script: 'latin', confidence: Math.min(0.92, 0.6 + taStrong * 0.12), scores };
  }
  if (esHits >= 2 && scores.es > scores.en * 1.15 && scores.es > scores['bn-en'] && scores.es > scores['hi-en']) {
    return { code: 'es', label: 'Spanish', script: 'latin', confidence: Math.min(0.94, 0.55 + esHits * 0.12), scores };
  }
  if (frHits >= 2 && scores.fr > scores.en * 1.15) {
    return { code: 'fr', label: 'French', script: 'latin', confidence: Math.min(0.92, 0.55 + frHits * 0.12), scores };
  }
  if (deHits >= 2 && scores.de > scores.en * 1.15) {
    return { code: 'de', label: 'German', script: 'latin', confidence: Math.min(0.92, 0.55 + deHits * 0.12), scores };
  }
  if (enHits >= 1 || hasLatin) {
    return { code: 'en', label: 'English', script: 'latin', confidence: enHits >= 1 ? Math.min(0.92, 0.55 + enHits * 0.1) : 0.45, scores };
  }
  return { code: 'en', label: 'English', script: 'latin', confidence: 0.3, scores };
}

/** Concise language code compatible with cognition.js ('bn', 'bn-en', 'hi', 'hi-en', 'ta-en', 'en', 'mixed', ...). */
export function detectLanguage(text) {
  return detectLanguageDetailed(text).code;
}

const DRIFT_CODES = new Set(['zh', 'ja', 'ko', 'ar', 'ru', 'es', 'fr', 'de']);
const HALLUCINATED_SUBTITLE_RE =
  /^(?:gracias(?:\s+por\s+ver)?|muchas\s+gracias|subt[ií]tulos|suscr[ií]bete|谢谢观看|感谢收看|请不吝点赞|字幕|ご視聴ありがとう|시청해\s*주셔서|merci\s+d'avoir\s+regard[eé]|amara\.org)[.!?\s]*$/iu;

/**
 * Returns true when speech-to-text output looks like a classic ASR language-drift hallucination
 * (e.g. Bengali/Hindi audio mis-transcribed as Chinese, Spanish, Japanese, Korean, Arabic, or Russian)
 * given the user's preferred spoken languages (default: English, Bengali, Hindi).
 */
export function isSuspiciousAsrDrift(text, preferredLanguages = ['en', 'bn', 'hi']) {
  const clean = String(text || '').trim();
  if (!clean) return false;
  const allowed = new Set((Array.isArray(preferredLanguages) && preferredLanguages.length ? preferredLanguages : ['en', 'bn', 'hi']).map((l) => String(l).slice(0, 2).toLowerCase()));
  if (HALLUCINATED_SUBTITLE_RE.test(clean)) return true;
  const det = detectLanguageDetailed(clean);
  const base = det.code.slice(0, 2);
  if (DRIFT_CODES.has(base) && !allowed.has(base) && det.confidence >= 0.65) {
    return true;
  }
  return false;
}
