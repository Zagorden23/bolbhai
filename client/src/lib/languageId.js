// Browser-safe multilingual language identifier & ASR drift guard (mirrors server/src/services/languageId.js).
// Distinguishes Bengali (বাংলা), Banglish (Romanized Bengali), Hindi (हिन्दी), Hinglish (Romanized Hindi),
// English, and catches sudden ASR drift into Spanish/Chinese/Japanese/Korean/Arabic/Russian.

const BN_ROMAN_STRONG = new Set(
  'ami amake amar amader tumi tomake tomar tomader apni apnake apnar amra tora tui toke tor eta ota sheta seta eita oita gulo ekta duto tinte charte koto kobe kothay kotha keno kemon ekhon ekhoni ajke ajker kalke kalker sokal sokale bikel bikele sondhya raat rate ratre dupur gaan gan gaanta gaaner abohawa brishti gorom thanda khub onek ekdom shudhu sudhu sob shob kichu kichui achhe ache achi acho achen nei nai chilo chilam chile hobe hoy hoyeche hoye geche gache asche ashche jacche korchi korcho korche koro kore korechi korbo korte parbo parbe parcho parchi parina pari bolchi bolcho bolche bolo bole bolechi bolbo shunbo shono shuno shonao dekhbo dekho dekhao dekhechi khulo khule bondho lagao chaliye chalao bajao pathao lekho likhe likhbo bojhao bujhiye bujhte bujhina jani janina khuje khujo muche soriye namiye dao nao rekho rakho bosho asho jao cholo thako thakte thakbo jonno jonyo theke niye nie diye die sathe songe kache dure bhalo bhalobashi valo valobashi kharap notun purono boro choto sundor sohoj bhasha bhashay bangla banglay dada didi bondhu maa baba bon lagbe chai dorkar kivabe kibhabe konta kintu ebong tahole jodi tobe abar aaro hoyto mone rakhbe koriye porikkha chithi golpo kobita rochona boi boita khobor khela somoy tarikh ghor desh manush jibon mon hridoy bari dokan'.split(' '),
);

const HI_ROMAN_STRONG = new Set(
  'hai hain hoon hu ka ki ke ko kar karo kardo karna kya kyun kyon nahi nahin mein main mera meri mere mujhe aur yeh ye woh wo raha rahi rahe gaya gayi gaye dikhao batao kholo chahiye chahie theek thik accha achha abhi aaj kal parso subah shaam bahut zyada yaar bhai gaana mausam barish baarish taapmaan khabar samachar samjhao likho banao dhundo bhejo yaad rakho hamesha apna apni apne kitna kitne kab kahan kaun mat sunao'.split(' '),
);

const ENGLISH_STRONG = /\b(the|and|are|my|what|how|where|who|this|that|with|please|for|open|click|show|add|delete|write|send|weather|song|play|uninstall|find|search|close|scroll|check)\b/i;
const DRIFT_SCRIPT = /[\u4E00-\u9FFF\u3400-\u4DBF\u3040-\u30FF\uAC00-\uD7AF\u0600-\u06FF\u0400-\u04FF]/u;
const ES_DRIFT = /(?:[¿¡ñáéíóú]|\b(?:hola|gracias|muchas|por favor|como estas|donde esta|quiero|puedo|subtitulos|cancion|tiempo|ahora|manana)\b)/i;

/**
 * Returns the exact spoken-language instruction for Live Voice based on the user's utterance.
 * Recognizes Bengali (বাংলা), Banglish, Hindi (हिन्दी), Hinglish, and English without letting
 * Banglish get misclassified as Hindi, and prevents ASR drift glitches from flipping language to Spanish/Chinese.
 */
export function spokenLanguageOf(text, fallbackLang = '') {
  const fallback = typeof fallbackLang === 'string' ? fallbackLang : '';
  const raw = String(text || '').trim();
  if (!raw) return fallback || "the language of the user's last sentence";
  if (/[\u0980-\u09FF]/.test(raw)) return 'Bengali';
  if (/[\u0900-\u097F]/.test(raw)) return 'Hindi';

  // If ASR suddenly emitted CJK/Arabic/Cyrillic or Spanish noise during a Bengali/Hindi/English session, hold steady.
  if (fallback && (DRIFT_SCRIPT.test(raw) || ES_DRIFT.test(raw))) {
    return fallback;
  }

  const words = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .match(/[a-z]+/g) || [];
  let bn = 0;
  let hi = 0;
  for (const w of words) {
    if (BN_ROMAN_STRONG.has(w)) bn += 1;
    if (HI_ROMAN_STRONG.has(w)) hi += 1;
  }
  if (bn >= 1 && bn >= hi) return 'the same mix of Bengali and English as the user';
  if (hi >= 1) return 'the same mix of Hindi and English as the user';
  return ENGLISH_STRONG.test(raw) ? 'English' : fallback || "the language of the user's last sentence";
}
