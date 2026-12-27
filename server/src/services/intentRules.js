// Pure deterministic multilingual intent cue layer (English / Hindi / Bengali / Hinglish / romanized).
// No imports: safe to use from understand.js, cognition.js and tests without cycles.
// It supplies calibrated prior probabilities that blend with the UnderstandNet neural posterior,
// letting strong multi-cue linguistic constructions correct uncertain neural guesses while never
// overruling a confident neural posterior on a single ambiguous keyword.

// Mirrors KINDS in understand.js (kept local so this module has zero imports and no cycle).
let KINDS_LIST = ['papers', 'file', 'play', 'web', 'screen', 'myfiles', 'account', 'build', 'talk', 'calc', 'remind', 'remember', 'other', 'weather', 'song_id', 'device'];

const CUES = [
  // ---------- papers ----------
  ['papers', 'research-paper', 4.4, /\b(?:research\s+papers?|journal\s+papers?|scientific\s+papers?|review\s+(?:papers?|articles?)|survey\s+papers?|scholarly\s+(?:articles?|papers?)|literature\s+(?:review|survey)|systematic\s+review)\b/iu],
  ['papers', 'paper-word', 2.4, /\bpapers?\b/iu],
  ['papers', 'research-word', 1.8, /\b(?:research|thesis|dissertation|peer[\s-]?reviewed|journal\s+article)\b/iu],
  ['papers', 'publisher', 1.2, /\b(?:ieee|springer|elsevier|scopus|arxiv|pubmed|sciencedirect|acm|mdpi|researchgate|wiley)\b/iu],
  ['papers', 'hi-paper', 4.0, /(?:शोध\s*पत्र|रिसर्च\s*पेपर|शोधपत्र|गবেষণা|गवेषणा)/u],
  ['papers', 'bn-paper', 4.0, /(?:গবেষণা\s*পত্র|রিসার্চ\s*পেপার|গবেষণাপত্র|গবেষণা|জার্নাল\s*আর্টিকেল)/u],

  // ---------- file ----------
  ['file', 'pdf', 3.6, /\bpdf\b/iu],
  ['file', 'doc-type', 3.2, /\b(?:pptx?|power\s?point|docx?|word\s+(?:file|template)|excel(?:\s+template)?|xlsx?|spreadsheet|e-?books?|ncert|textbook|syllabus|notes|worksheet|admit\s+card|hall\s+ticket|question\s+papers?|sample\s+papers?|previous\s+year\s+(?:paper|question)|books?|novels?|resume\s+template|biodata\s+format)\b/iu],
  ['file', 'file-convert', 4.4, /\bconvert\b[\s\S]{0,40}\b(?:google\s+(?:sheet|doc|slides?)|sheet|spreadsheet|document|file|doc|pdf|image|word|excel|pptx?)\b[\s\S]{0,20}\b(?:to|into|as)\b[\s\S]{0,20}\b(?:pdf|excel|word|pptx?|power\s?point|slides?|presentation|docx?|xlsx?|csv|html|markdown|image|png|jpe?g)\b/iu],
  ['file', 'template', 4.2, /\b(?:word|excel|ppt|resume|invoice|certificate|biodata|leave)\s+(?:template|format)\b/iu],
  ['file', 'doc-ask', 3.4, /\b(?:file|book|pdf|notes|syllabus|ppt|presentation|ebook|template)\b.*\b(?:chahiye|chahie|do|dao|de|bhejo|chai|lagbe|venum|kavali|download|find|send|get|dijiye)\b/iu],
  ['file', 'doc-ask-rev', 2.6, /\b(?:find|download|get|send|provide|bring|dhund|khoj)\b.*\b(?:file|book|pdf|notes|syllabus|ppt|presentation|template)\b/iu],
  ['file', 'hi-doc', 3.8, /(?:किताब|पीडीएफ|नोट्स|प्रश्न\s*पत्र|सिलेबस|फाइल|फ़ाइल|टेम्पलेट).*(?:चाहिए|दो|दीजिए|भेजो|डाउनलोड|खोजो)|(?:चाहिए|दो|दीजिए|भेजो|डाउनलोड|खोजो).*(?:किताब|पीडीएफ|नोट्स|प्रश्न\s*पत्र|सिलेबस|फाइल|फ़ाइल)/u],
  ['file', 'bn-doc', 3.8, /(?:বই|পিডিএফ|নোটস|প্রশ্নপত্র|সিলেবাস|ফাইল|উপন্যাস).*(?:চাই|দাও|লাগবে|খুঁজে|ডাউনলোড|পাঠাও|নামিয়ে)|(?:চাই|দাও|লাগবে|খুঁজে|ডাউনলোড|পাঠাও|নামিয়ে).*(?:বই|পিডিএফ|নোটস|প্রশ্নপত্র|সিলেবাস|ফাইল|উপন্যাস)/u],

  // ---------- play ----------
  ['play', 'music-noun', 3.4, /\b(?:gaana|gana|gaane|geet|sangeet|song|songs|music|bhajan|qawwali|ghazal|rap|album|playlist|radio|fm)\b/iu],
  ['play', 'video-noun', 2.4, /\b(?:movie|film|trailer|teaser|video|clip|episode|serial|anime|cartoon)\b/iu],
  ['play', 'play-verb', 2.8, /\b(?:chalao|chala|bajao|baja|shonao|sunao|lagao|laga\s+do|play\s+koro)\b/iu],
  ['play', 'play-en', 2.2, /\bplay\b(?!\s+(?:here|with|store|wright|station|ground|role))/iu],
  ['play', 'bn-music', 3.4, /(?:গান|সঙ্গীত|গানবাজনা|ভিডিও|সিনেমা|ছবি|ট্রেইলার)/u],
  ['play', 'bn-play-verb', 2.8, /(?:চালাও|চালান|বাজাও|শোনাও|শুনাও|দেখাও|লাগাও)/u],
  ['play', 'hi-music', 3.4, /(?:गाना|गाने|गीत|संगीत|म्यूजिक|फिल्म|मूवी|वीडियो|ट्रेलर)/u],
  ['play', 'hi-play-verb', 2.8, /(?:चलाओ|चला\s*दो|बजाओ|सुनाओ|दिखाओ|लगाओ)/u],

  // ---------- song_id ----------
  ['song_id', 'song-id-explicit', 7.2, /\b(?:which\s+song\s+is\s+(?:this|that)|what\s+song\s+is\s+(?:this|that)|identify\s+(?:this|the)\s+song|find\s+(?:the\s+)?(?:original\s+)?song\s+(?:name|from\s+lyrics)|(?:tell|give)\s+me\s+(?:the\s+)?(?:original\s+)?song\s+name|song\s+name\s+(?:for|of)\b|original\s+song(?:'s)?\s+name|name\s+of\s+(?:the|this)\s+song|song\s+from\s+(?:these\s+)?lyrics|what\s+is\s+(?:the\s+)?(?:original\s+)?song\s+name|guess\s+(?:this|the)\s+song|whose\s+song\s+is\s+this|which\s+song\s+has\s+(?:the\s+)?(?:line|lyrics))\b/iu],
  ['song_id', 'song-id-hi', 7.2, /\b(?:ye\s+kaunsa\s+gaana|kaunsa\s+gaana\s+hai|kis\s+gaane\s+ki\s+line|is\s+gaane\s+ka\s+(?:asli\s+|original\s+)?naam|gaane\s+ka\s+naam\s+batao|ye\s+line\s+kis\s+gaane)\b|(?:कौन\s*सा\s*गाना|गाने\s*का\s*(?:असली\s*)?नाम|किस\s*गाने\s*की\s*लाइन)/iu],
  ['song_id', 'song-id-bn', 7.2, /\b(?:eta\s+kon\s+gaan|kon\s+gaan\s+eta|ei\s+gaan(?:\s*ta|ta|er)?\s+(?:asli\s+|original\s+)?naam|gaan\s*tar\s+naam\s+ki|ei\s+line\s*ta\s+kon\s+gaan|gaan\s+ta\s+chinte|kon\s+gaan\s+er\s+line)\b|(?:কোন\s*গান\s*এটা|এটা\s*কোন\s*গান|গানটার\s*(?:আসল\s*)?নাম\s*কী|এই\s*লাইনটা\s*কোন\s*গানের|গানটা\s*খুঁজে\s*বের\s*করো)/iu],
  ['song_id', 'song-id-lyrics', 4.4, /\b(?:lyrics?\s+(?:goes?|says?|are)|sung\s+line|random\s+line\s+of\s+a\s+song|hummed\s+song)\b/iu],

  // ---------- weather ----------
  ['weather', 'weather-explicit', 6.8, /(?<!\b(?:make|build|create|design|develop|code|translate|write)\s+(?:me\s+)?(?:a\s+|an\s+)?)\b(?:weather(?:\s+(?:data|report|forecast|update|today|now|tomorrow|in|of|at|for))?|weather\s+forecast|temperature|taapmaan|mausam|abohawa|aqi|air\s+quality|humidity|uv\s+index|rain\s+forecast|will\s+it\s+rain|is\s+it\s+raining|barish\s+hogi|baarish\s+hogi|brishti\s+hobe)\b(?!\s+(?:app|website|dashboard|widget|page|game|tool|api|code|script|papers?|research|studies|articles?|report|ppt|pdf|slides?))/iu],
  ['weather', 'weather-hi', 6.8, /(?:आज\s*का\s*मौसम|मौसम\s*(?:कैसा|क्या|बताओ|रिपोर्ट)|बारिश\s*होगी|तापमान\s*कितना|हवा\s*की\s*गुणवत्ता)/u],
  ['weather', 'weather-bn', 6.8, /(?:আবহাওয়া|আজকের\s*আবহাওয়া|বৃষ্টি\s*হবে\s*কি|তাপমাত্রা\s*কত|এখন\s*গরম\s*কত|ওয়েদার\s*(?:কেমন|বলো|ডেটা|কী))/u],

  // ---------- web ----------
  // "google" is a search verb only when it is not naming one of Google's services/product brands
  // ("google sheet to excel", "google pay", "google classroom", "google play").
  ['web', 'web-entity', 3.0, /\b(?:google(?!\s+(?:sheet|sheets|doc|docs|document|documents|drive|classroom|forms?|slides?|maps|translate|meet|gmail|calendar|photos|keep|chrome|apps?\s+script|pay|play|workspace|home|assistant|one|fi|voice|lens|store|ads?)\b)|search|look\s+up|browse|internet|wikipedia|news|headlines?|sensex|nifty|bitcoin|crypto|stock\s+market|share\s+market|exchange\s+rate|gold\s+rate|silver\s+rate|price|prices|vilai|rate|dam|score|scores|match\s+result|election|results?|links?|websites?|official\s+site|site)\b/iu],
  // "search google scholar and youtube for physics videos" is a web search, even when the query
  // mentions videos; a play command or local-folder target in the same sentence does not belong to web.
  ['web', 'web-search-verb', 3.0, /\b(?:search|google(?!\s+(?:sheet|sheets|doc|docs|document|documents|drive|classroom|forms?|slides?|maps|translate|meet|gmail|calendar|photos|keep|chrome|apps?\s+script|pay|play|workspace|home|assistant|one|fi|voice|lens|store|ads?)\b)|browse|look\s+up)\b(?![\s\S]*\b(?:play|chalao|bajao|sunao|shonao|gaana|song|my\s+(?:pc|laptop|computer|hard\s+disk|files?|setup\s+files?|desktop|downloads|documents|pictures|videos)|on\s+(?:pictures|desktop|downloads|documents|videos))\b)/iu],
  ['web', 'web-url', 3.8, /https?:\/\/[^\s<>"']+/iu],
  ['web', 'web-live', 2.2, /\b(?:today|aaj|aja|inniku|abhi|right\s+now|nowadays|current|currently|latest|live|recent|ekhon|this\s+week|this\s+month|yesterday|kal\s+ka)\b/iu],
  ['web', 'web-question', 1.8, /\b(?:kitna|kitne|koto|kemon|how\s+much|who\s+won|kaun\s+jeeta|kab\s+hai|kobe|kobe\s+hobe|date\s+ki|date\s+kya|ghoshona|result\s+kya|vilai\s+enna)\b/iu],
  ['web', 'web-date', 3.4, /\b(?:exam|result|admit\s+card|application|form|merit\s+list|notification|date)\b.*\b(?:date|kobe|kab|when|aayega|ayega|niklega|berobe|debe)\b|\b(?:date|kobe|kab|when)\b.*\b(?:exam|result|admit\s+card|merit\s+list|ghoshona|form)\b/iu],
  ['web', 'transport-time', 3.8, /\b(?:train|bus|flight|metro)\b.*\b(?:time|timing|timings|schedule|fare)\b|\b(?:time|timing|schedule|fare)\b.*\b(?:train|bus|flight|metro)\b/iu],
  ['web', 'web-year', 1.4, /\b20[2-3]\d\b/u],
  ['web', 'hi-web', 2.8, /(?:खबर|समाचार|कीमत|दाम|रेट|शेयर|सेंसेक्स|निफ्टी|परिणाम|तारीख|कब|कितना|आज|अभी|ताज़ा|घोषणा|वेबसाइट|लिंक|साइट)/u],
  ['web', 'bn-web', 2.8, /(?:খবর|সংবাদ|দাম|রেট|শেয়ার|সেনসেক্স|নিফটি|ফলাফল|তারিখ|কবে|কত|আজ|এখন|সর্বশেষ|ঘোষণা|ওয়েবসাইট|লিংক)/u],

  // ---------- screen ----------
  ['screen', 'screen-cue', 3.6, /\b(?:screenshot|screen\s?shot|notepad|control\s+panel|programs\s+and\s+features|installed\s+apps?|task\s+manager|device\s+manager|type\s+(?:hello|this|the|in|into|here)|click\s+on|double\s?click|press\s+(?:enter|tab|ctrl|alt|win)|keyboard|mouse|desktop\s+screen|use\s+desktop|start\s+menu|close\s+all\s+(?:the\s+)?open\s+windows)\b/iu],
  ['screen', 'uninstall-app', 6.4, /\b(?:uninstall|remove\s+(?:the\s+)?(?:app|program|software)|delete\s+(?:the\s+)?(?:app|program|software))\b|(?:আনইনস্টল|অ্যাপ(?:টা)?\s*সরাও|অ্যাপ(?:টা)?\s*মুছে\s*দাও|अनइंस्टॉल|ऐप\s*हटाओ)/iu],
  ['screen', 'open-app', 3.4, /\b(?:open|launch|start|kholo|khol|chalu)\s+(?:the\s+)?(?:notepad|chrome|browser|spotify|youtube|vlc|excel|word|powerpoint|paint|calculator|control\s+panel|task\s+manager|terminal|cmd|explorer|vs\s*code|file\s+explorer|edge|whatsapp|telegram)\b|\b(?:notepad|chrome|browser|spotify|youtube|vlc|excel|word|powerpoint|paint|calculator|control\s+panel|task\s+manager|terminal|cmd|vs\s*code|file\s+explorer|edge|whatsapp|telegram)\b.{0,20}\b(?:kholo|khol|khule|khol\s+ke|chalu|open\s+karo|band\s+karo|band\s+kar)\b/iu],
  ['screen', 'shutdown', 3.2, /\b(?:shut\s*down|restart|sleep|log\s*off)\b.{0,18}\b(?:pc|laptop|computer|system)\b|\b(?:pc|laptop|computer|system)\b.{0,18}\b(?:band\s+kar|restart|shutdown|bondho)\b/iu],
  ['screen', 'hi-screen', 3.6, /(?:स्क्रीनशॉट|नोटपैड|क्लिक\s*करो|टाइप\s*करो|कीबोर्ड|माउस)|(?:कंप्यूटर|लैपटॉप|पीसी).{0,24}(?:खोलो|बंद\s+करो|चालू\s+करो|रीस्टार्ट)/u],
  ['screen', 'bn-screen', 3.6, /(?:স্ক্রিনশট|নোটপ্যাড|ক্লিক\s*করো|টাইপ\s*করো|কীবোর্ড|মাউস)|(?:কম্পিউটার|ল্যাপটপ|পিসি).{0,24}(?:খোলো|বন্ধ\s+করো|চালু\s+করো|রিস্টার্ট)/u],
  ['screen', 'camera-capture', 4.6, /\b(?:webcam|web\s?cam|take\s+a\s+(?:photo|picture|selfie)(?:\s+(?:with|from|on|using))?\s+(?:my\s+|the\s+)?(?:webcam|camera)|open\s+(?:the\s+)?camera(?:\s+app)?)\b/iu],

  // ---------- device (native OS / hardware controls: volume, mute, brightness, dark mode, Wi-Fi, Bluetooth, battery, media, lock, settings pages) ----------
  ['device', 'device-volume', 7.4, /\b(?:volume|volum|volme|valume|sound|soud|soung|audio|speakers?|awaz|aawaz|awaaz)\b.{0,30}\b(?:full|fuly|fully|max|maximum|100\s*%|0\s*%|min|minimum|half|\d{1,3}\s*%|up|down|badhao|badao|barao|bariye|komao|komiye|kam|kar\s+do|kore\s+dao|karo|koro|raise|lower|incre+s[ei]?d?|incrase|decre+s[ei]?d?|decrase|boost|turn\s+(?:up|down)|check|level|koto|kitna)\b|\b(?:incre+s[ei]?d?|incrase|decre+s[ei]?d?|decrase|raise|lower|boost|turn\s+(?:up|down)|set|crank\s+up|check|full|fuly|fully|max|maximum)\b.{0,30}\b(?:volume|volum|volme|sound|soud|soung|audio|speakers?|awaz|aawaz|awaaz)\b/iu],
  ['device', 'device-mute', 7.4, /\b(?:unmute|unmut|mute(?:\s+(?:the\s+|my\s+)?(?:device|sevice|pc|laptop|computer|system|sound|volume|audio|speakers?))?|silence\s+(?:the\s+|my\s+)?(?:device|pc|laptop|sound|volume))\b|^\s*mute\s*$|মিউট|আনমিউট|म्यूट|अनम्यूट/iu],
  ['device', 'device-brightness', 7.4, /\b(?:brightness|brightnes|brigtness|backlight)\b.{0,28}\b(?:full|fuly|fully|max|maximum|min|dim|\d{1,3}\s*%|up|down|badhao|badao|barao|bariye|komao|komiye|kam|kar\s+do|kore\s+dao|karo|koro|raise|lower|incre+s[ei]?d?|incrase|decre+s[ei]?d?|decrase|set|check|level|koto|kitna)\b|\b(?:incre+s[ei]?d?|incrase|decre+s[ei]?d?|decrase|raise|lower|dim|set|check|full|max)\b.{0,26}\b(?:brightness|brightnes|brigtness|screen\s+brightness|display\s+brightness|the\s+screen|my\s+screen)\b/iu],
  ['device', 'device-switch', 7.0, /\b(?:wi-?fi|bluetooth|blutooth|dark\s*mode|light\s*mode|night\s+light|airplane\s+mode)\b.{0,24}\b(?:on(?!\s+(?:\d|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december|my|the|this))|off|enable|disable|toggle|turn|switch|chalu|band|bondho|karo|koro|kar\s+do|kore\s+dao|status|check)\b|\b(?:turn\s+(?:on|off)|switch\s+(?:on|off)|enable|disable|toggle|set)\b.{0,24}\b(?:wi-?fi|bluetooth|blutooth|dark\s*mode|light\s*mode|night\s+light|airplane\s+mode)\b|^\s*(?:dark|light)\s+mode\s*$/iu],
  ['device', 'device-battery', 7.0, /\b(?:battery|batery|battary)\b.{0,24}\b(?:percent|percentage|level|status|check|left|remaining|charging|how\s+much|koto|kitna|kitni)\b|\b(?:check|how\s+much|what(?:'s|\s+is))\b.{0,20}\b(?:battery|batery|battary)\b/iu],
  ['device', 'device-media', 7.0, /\b(?:(?:pause|resume|play\s*\/?\s*pause)\s+(?:the\s+)?(?:music|song|video|media|audio|playback|track)|(?:next|skip|previous|prev)\s+(?:the\s+)?(?:song|track|music|video))\b/iu],
  ['device', 'device-lock-settings', 6.8, /\b(?:lock\s+(?:the\s+|my\s+)?(?:pc|laptop|computer|screen|device|system)|(?:pc|laptop|computer|screen)\s+lock\s*(?:karo?|koro?|kar\s*do|kore\s*dao)?|open\s+(?:the\s+|my\s+)?(?:wi-?fi|bluetooth|sound|audio|display|battery|power|storage|notifications?|update|network|touchpad|mouse|language)\s+settings?)\b/iu],
  ['device', 'device-hi', 7.2, /(?:आवाज़|आवाज|साउंड|वॉल्यूम|ब्राइटनेस|डार्क\s*मोड|वाईफाई|ब्लूटूथ|बैटरी).{0,24}(?:फुल|पूरा|बढ़ाओ|बढ़ा\s*दो|कम|घटाओ|म्यूट|बंद|ऑन|ऑफ|चालू|कितन|चेक|करो|कर\s*दो)|(?:बढ़ाओ|कम\s*करो|फुल\s*करो|ऑन\s*करो|ऑफ\s*करो).{0,20}(?:आवाज़|साउंड|वॉल्यूम|ब्राइटनेस|डार्क\s*मोड|वाईफाई|ब्लूटूथ)/u],
  ['device', 'device-bn', 7.2, /(?:সাউন্ড|ভলিউম|আওয়াজ|ব্রাইটনেস|ডার্ক\s*মোড|ওয়াইফাই|ব্লুটুথ|ব্যাটারি).{0,24}(?:ফুল|বাড়াও|বাড়িয়ে|কমাও|কমিয়ে|মিউট|বন্ধ|চালু|অন|অফ|কত|চেক|করো|করে\s*দাও)|(?:বাড়াও|কমাও|ফুল\s*করো|চালু\s*করো|বন্ধ\s*করো).{0,20}(?:সাউন্ড|ভলিউম|আওয়াজ|ব্রাইটনেস|ডার্ক\s*মোড|ওয়াইফাই|ব্লুটুথ)/u],

  // ---------- myfiles ----------
  ['myfiles', 'local-files', 5.0, /\b(?:my\s+files|files?\s+on\s+(?:my|the)\s+(?:computer|pc|laptop|phone)|[cde]:\\|[cde]\s+drive|hard\s+disk|usb\s+drive|downloads?\s+folder|documents?\s+folder|pictures?\s+folder|videos?\s+folder|recycle\s+bin|local\s+files?|saved\s+on\s+(?:the|my)\s+(?:computer|pc|laptop)|(?:from|to|into|in|on)\s+(?:the\s+|my\s+)?(?:desktop|downloads|documents|pictures|videos|hard\s+disk)\b)\b/iu],
  ['myfiles', 'where-saved', 4.8, /\bwhere\s+(?:is|are|did\s+i\s+save)\b.*\b(?:computer|pc|laptop|saved|hard\s+disk)\b/iu],
  // A document/file named together with the user's own machine is a local-file task, not a web download.
  ['myfiles', 'my-device-file', 9.6, /\b(?:pdf|files?|photos?|pictures?|documents?|folders?|downloads?|resume|assignment|videos?|songs?|slides?|ppt|notes?|excel\s+sheet|setup\s+files?)\b[\s\S]{0,60}\b(?:on|in|from)\s+(?:my|the)\s+(?:own\s+)?(?:laptop|computer|pc|desktop|mac|macbook|phone|system|hard\s+disk|usb\s+drive)\b|\b(?:my|the)\s+(?:own\s+)?(?:laptop|computer|pc|desktop|mac|macbook|phone|system|hard\s+disk)\b[\s\S]{0,50}\b(?:files?|folders?|pdf|photos?|pictures?|documents?|downloads?|resume|assignment|excel\s+sheet)\b/iu],
  ['myfiles', 'file-action', 4.2, /\b(?:delete|remove|move|copy|shift|transfer|rename|unzip|locate|list|clean\s+up)\b.{0,28}\b(?:folder|files?|photos?|downloads|documents|pictures|recycle\s+bin)\b|\b(?:folder|files?|photos?)\b.{0,20}\b(?:delete|remove|move|copy|rename)\b/iu],
  ['myfiles', 'my-device-hi', 4.2, /\b(?:mere|meri|mera|amar)\s+(?:computer|pc|laptop)\s+(?:me|mein|e|te|par|pe)\b.*\b(?:file|folder|photo|resume|assignment|document|downloads?|kya|ki)\b/iu],
  ['myfiles', 'local-hinglish', 4.6, /\b(?:desktop|downloads?|documents?|pictures?|folder|recycle\s+bin)\b.{0,32}\b(?:file|files|folder|photos?|gulo|wala|me|mein|se|dhundo|dhund|dikhao|delete|hatao|move|kholo|khulo|soriye)\b/iu],
  ['myfiles', 'hi-local', 4.8, /(?:कंप्यूटर|डाउनलोड|डेस्कटॉप|डॉक्यूमेंट्स|फोल्डर|फ़ोल्डर|डी\s*ड्राइव|रीसायकल\s*बिन).*(?:क्या\s+है|क्या\s+क्या\s+है|फाइल|फ़ाइल|फोटो|हटाओ|डिलीट|ढूंढो|दिखाओ|खोजो|बताओ|डालो|मूव|कॉपी|रखो)/u],
  ['myfiles', 'bn-local', 4.8, /(?:ফোল্ডার|ফাইল|ড্রাইভ|ডাউনলোড|ডেস্কটপ|রিসাইকেল\s*বিন).*(?:কী\s*আছে|কি\s*আছে|কোথায়|খুঁজে|মুছে|সরিয়ে|খোলো|দেখাও|বলো|ডিলিট|রাখো|কপি)/u],

  // ---------- account ----------
  ['account', 'account-site', 3.8, /\b(?:gmail|e-?mails?|inbox|unread|whatsapp(?!\s+desktop)|instagram|insta|facebook|linkedin|twitter|telegram(?!\s+desktop)|snapchat|swiggy|zomato|flipkart|amazon|myntra|meesho|blinkit|zepto|irctc|makemytrip|redbus|paytm|phonepe|gpay|google\s*pay|netflix|hotstar|classroom|portal|digilocker|naukri|internshala|bookmyshow|log\s*in|sign\s*in|my\s+account|order\s+(?:status|kahan|track)|notifications?)\b/iu],
  ['account', 'login-context', 10.0, /(?:\b(?:college|university|campus|school|office|institute)\b.{0,28}\b(?:login|log\s*in|sign\s*in|account)\b|\b(?:login|log\s*in|sign\s*in)\s+(?:hai|ache|is\s+there|my)\b|\b(?:mere|mera|amar)\s+(?:college|university|campus)\s+(?:ka|er)\s+(?:login|account)\b)/iu],
  ['account', 'hi-account', 3.8, /(?:लॉगिन|जीमेल|व्हाट्सएप|इंस्टाग्राम|क्लासरूम|इनबॉक्स|अनरिड)/u],
  ['account', 'bn-account', 3.8, /(?:লগইন|জিমেল|ফেসবুক|হোয়াটসঅ্যাপ|ইনস্টাগ্রাম|ক্লাসরুমে|ইনবক্স|আনরিড|অর্ডার\s*কোথায়)/u],

  // ---------- build ----------
  ['build', 'build-request', 5.0, /\b(?:make|build|create|design|develop|generate|program|banao|bana|bana\s+do|banaye|banana|banwana|taiyar\s+karo)\b.{0,32}\b(?:app|application|website|web\s?site|web\s?page|landing\s+page|game|dashboard|tool|calculator|quiz|form|resume|portfolio|chart|graph|diagram|infographic|flowchart|ppt|presentation|slides?|html|snake|todo|to-do|timer|stopwatch|clock|editor|blog|artifact|interface|clone|script|bot|extension|poster|card)\b/iu],
  ['build', 'build-verb', 2.6, /\b(?:create|make|build|design|develop|generate|program|banao|bana|bana\s+do|banaye|banana|बनाओ|बनाइए|बनाएं|बना\s+दो|तैयार\s+करो)\b/iu],
  ['build', 'build-artifact', 3.4, /\b(?:game|dashboard|quiz|calculator|snake|todo\s+list|to-do\s+list|timer|stopwatch|editor|landing\s+page|web\s?app|clone|browser\s+extension)\b/iu],
  ['build', 'build-want', 4.0, /\b(?:app|application|game|dashboard|tool|quiz|snake|calculator)\b.*\b(?:chahiye|chahie|banana|banao|banwana|lagbe)\b/iu],
  ['build', 'bn-build-request', 4.8, /(?:তৈরি\s*করো|বানাও|বানিয়ে\s*দাও|বানিয়ে\s*দিন|ডিজাইন\s*করো).{0,40}(?:অ্যাপ|ওয়েবসাইট|গেম|কুইজ|ড্যাশবোর্ড|টুল|ফর্ম|পোর্টফোলিও|রিজিউমে|স্লাইড|কার্ড|চার্ট|পোস্টার|পেজ|লোগো|ক্যালকুলেটর|টাইমার)|(?:অ্যাপ|ওয়েবসাইট|গেম|কুইজ|ড্যাশবোর্ড|টুল|পোর্টফোলিও|পোস্টার|পেজ|লোগো|কার্ড|চার্ট|ক্যালকুলেটর|টাইমার).{0,30}(?:বানাও|বানিয়ে\s*দাও|তৈরি\s*করো)/u],
  ['build', 'hi-build-request', 4.8, /(?:बनाओ|बनाइए|बनाएं|बना\s*दो|तैयार\s*करो|डिजाइन\s*करो).{0,40}(?:ऐप|वेबसाइट|गेम|क्विज|डैशबोर्ड|टूल|फॉर्म|पोर्टफोलियो|रिज्यूमे|स्लाइड|कार्ड|चार्ट|पोस्टर|पेज|लोगो|कैलकुलेटर|टाइमर)|(?:ऐप|वेबसाइट|गेम|क्विज|डैशबोर्ड|टूल|पोस्टर|पेज|लोगो|कार्ड|चार्ट|कैलकुलेटर|टाइमर|निमंत्रण\s*पत्र).{0,30}(?:बनाओ|बना\s*दो|बनाकर\s*दो|तैयार\s*करो)/u],

  // ---------- talk ----------
  ['talk', 'talk-compose', 2.4, /\b(?:explain|describe|define|summarize|summarise|translate|rewrite|correct|improve|shorten|draft|compose|write)\b/iu],
  ['talk', 'talk-forms', 2.6, /\b(?:poem|kobita|kavita|essay|nibandh|story|kahani|golpo|letter|leave\s+application|application|speech|joke|chutkula|shayari|wish|wishes|quote|quotes|paragraph|caption)\b/iu],
  ['talk', 'talk-explain-hi', 2.4, /\b(?:matlab|samjhao|samjhaao|samjha|batao|bolo|bolna|likho|lekho|likhna|bujhao|bujhaao)\b/iu],
  ['talk', 'talk-question', 1.6, /\b(?:what\s+is|what\s+are|who\s+is|who\s+was|when\s+did|where\s+is|why\s+(?:is|does|do)|how\s+(?:does|do|to|can\s+i))\b/iu],
  // A translation / line-rewrite order outranks weather or "today" words inside the example sentence.
  ['talk', 'translate-request', 6.5, /\b(?:translate|translation|anuvad)\b|अनुवाद|অনুবাদ/iu],
  ['talk', 'talk-rewrite-hi', 5.0, /\b(?:is\s+line\s+ko|is\s+line|isko|ise)\b[\s\S]{0,48}\b(?:likho|likh\s+do|likhna|likh\s+de)\b/iu],
  // Stable general-knowledge questions need an answer from the model, not a live web lookup.
  ['talk', 'talk-stable-knowledge', 7.0, /\b(?:what|who|when|where|why|how)\b[\s\S]{0,70}\b(?:capital\s+of|currency\s+of|president\s+of|prime\s+minister\s+of|population\s+of|area\s+of|tallest|longest|largest|smallest|deepest|highest|fastest|oldest|youngest|inventor\s+of|author\s+of|founder\s+of|meaning\s+of|definition\s+of|difference\s+between|photosynthesis|mitosis|gravity|speed\s+of\s+light|boiling\s+point|melting\s+point|world\s+war|independence\s+day|who\s+wrote|who\s+invented|who\s+discovered|how\s+does\s+[\p{L}\s-]{2,40}\s+work)\b/iu],
  ['talk', 'talk-greeting', 4.4, /^(?:hi+|hello+|hey+|yo|thanks?|thank\s+you|bye+|good\s+(?:morning|afternoon|evening|night)|how\s+are\s+you|what'?s\s+up|whats\s+up|sup)\b[\s!,.?]*$/iu],
  ['talk', 'talk-help', 4.4, /\bhelp\s+me\s+(?:think|decide|choose|plan|brainstorm|understand|figure\s+(?:it|this|that)?\s*out|reason)\b/iu],
  ['talk', 'hi-talk', 2.8, /(?:मतलब|समझाओ|बताओ|बोलो|लिखो|कविता|कहानी|निबंध|पत्र|अनुवाद|सारांश)/u],
  ['talk', 'bn-talk', 2.8, /(?:মতলব|মানে|বোঝাও|বলো|লেখো|গল্প|কবিতা|রচনা|প্রবন্ধ|চিঠি|অনুবাদ|সারাংশ)/u],

  // ---------- calc ----------
  // Arithmetic symbols count only in math shapes (a number with %, or numbers joined by an operator),
  // so slashes in URLs and prepositions like "into French" do not turn a request into a calculation.
  ['calc', 'calc-formula', 4.2, /\d+(?:[.,]\d+)?\s*%|\d+(?:[.,]\d+)?\s*[+*/=×÷]\s*[-+]?\d+|(?:\b(?:calculate|compute|solve|evaluate|percent(?:age)?|pratishat|interest|emi|average|mean|median|sum\s+of|square\s+root|sqrt|factorial|multiply|divide|kitna\s+hoga|din\s+baad|days?\s+(?:between|after|from|until))\b)|(?:प्रतिशत|ब्याज|औसत|वर्गमूल|শতাংশ|সুদ|গড়|বর্গমূল)/iu],
  ['calc', 'calc-date-math', 6.6, /\b(?:din|dinon)\s+(?:baad|pehle|pahle)\b|(?:\d+\s*)?(?:दिन|দিন)\s*(?:बाद|पहले|পরে|আগে)/iu],
  ['calc', 'calc-arith', 3.2, /\b(?:jog|biyog|guna|bhag|gun\s+karo|bhag\s+karo|hisab|hisaab)\b|\b\d+\s*(?:plus|minus|times|into)\s*\d+\b|(?:जोड़|गुणा|भाग)|(?:যোগ|গুণ|ভাগ)/iu],

  // ---------- remind ----------
  ['remind', 'remind-en', 4.2, /\b(?:remind\s+me|reminder|set\s+(?:a\s+)?reminder|create\s+(?:a\s+)?schedule|schedule\s+(?:a|an|my|this)|dont\s+let\s+me\s+forget|don'?t\s+let\s+me\s+forget|i\s+must\s+not\s+forget|wake\s+me\s+up|every\s+(?:day|morning|evening|night|week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|daily|weekly|monthly|each\s+day|tomorrow\s+(?:at|morning|evening)|today\s+(?:at|evening)|tonight\s+at|in\s+\d+\s+(?:minutes?|hours?|days?)|roz|roj|protidin|proti\s+(?:din|sokal|bikel|rat|sombar|mongolbar|budhbar|brihospotibar|shukrobar|shonibar|robibar)|har\s+(?:din|subah|shaam|raat|somvar|ravivar|mangalvar|budhvar|guruvar|shukravar|shanivar|itvar)|kal\s+(?:subah|shaam|raat|morning|evening)|yaad\s+dilao|yaad\s+dilana|yaad\s+dila|mone\s+koriye\s+(?:dio|debe|dao))\b/iu],
  ['remind', 'remind-bn', 4.2, /(?:প্রতি\s+(?:দিন|সকাল|বিকেল|রাত|সপ্তাহ|মাস|রবিবার|সোমবার|মঙ্গলবার|বুধবার|বৃহস্পতিবার|শুক্রবার|শনিবার)|রোজ|প্রতিদিন|মনে\s*করিয়ে\s*দিও|মনে\s*করিয়ে\s*দিবে|মনে\s*করিয়ে\s*দেবে|রিমাইন্ডার|সময়\s*মতো)/u],
  ['remind', 'remind-hi', 4.2, /(?:हर\s+(?:दिन|सुबह|शाम|रात|हफ्ते|महीने|सोमवार|मंगलवार|बुधवार|गुरुवार|शुक्रवार|शनिवार|रविवार)|(?<![\p{L}\p{M}])(?:रोज़|रोज|प्रतिदिन)(?![\p{L}\p{M}])|याद\s*दिलाना|याद\s*दिलाओ|रिमाइंडर)/u],

  // ---------- remember ----------
  ['remember', 'remember-explicit', 4.2, /\b(?:remember\s+(?:that|this|my|me\b)|memorize|memorise|keep\s+(?:this\s+)?in\s+mind|save\s+(?:this|that|my\s+(?:roll|blood|address|shoe|anniversary|birthday))(?:\s+(?:to|in)\s+memory)?|store\s+(?:this|that|my\s+)|note\s+(?:this|that)\s+down|note\s+down|my\s+name\s+is|call\s+me|i\s+prefer|i\s+am\s+allergic|i'?m\s+allergic|my\s+favou?rite|yaad\s+rakho|yaad\s+rakhna|yaad\s+rahe|mujhe\s+yaad|mera\s+naam|meri\s+pasand|mujhe\s+pasand|mone\s+(?:rekho|rakhbe|rakho)|dhyan\s+rakhna)\b/iu],
  ['remember', 'remember-pref', 4.2, /\b(?:from\s+now\s+on|hamesha|always|aage\s+se|ab\s+se|ekhon\s+theke|sob\s*somoy|er\s+por\s+theke)\b.*\b(?:answer|reply|jawab|bolo|bolna|batao|dena|use\s+karo|likho|likhbe|bolbe|uttor|speak|give)\b/iu],
  ['remember', 'remember-polite', 3.6, /\b(?:always\s+(?:answer|reply|speak|write|use|give)|remember\s+that)\b/iu],
  ['remember', 'remember-hi', 4.2, /(?:याद\s*रखो|याद\s*रखना|याद\s*रहे|मत\s*भूलना|अब\s*से|हमेशा).*(?:जवाब|उत्तर|बोलो|लिखो|दो|इस्तेमाल|करो|भेजो)|(?:मेरा\s*नाम|मुझे\s*पसंद|याद\s*रखो\s*कि|याद\s*रखना\s*कि)/u],
  ['remember', 'remember-bn', 4.2, /(?:মনে\s*রাখো|মনে\s*রাখবে|মনে\s*রেখো|মনে\s*রাখবেন|এখন\s*থেকে|সবসময়|সব\s*সময়).*(?:উত্তর|বলো|লেখো|জবাব|দাও|দেবে|দিও|ব্যবহার|পাঠাও)|(?:আমার\s*নাম|আমি\s*পছন্দ\s*করি|মনে\s*(?:রাখবে|রেখো|রাখো)\s*যে)/u],
];

let cachedKinds = KINDS_LIST;
export function _setKinds(kinds) {
  cachedKinds = kinds;
}

function emptyScores() {
  return Object.fromEntries(cachedKinds.map((k) => [k, 0]));
}

/**
 * Pure rule posterior. Returns probability-like scores in KINDS order plus cues matched.
 * When no cue fires, active=false and understand() leaves the neural posterior untouched.
 */
export function rulePosterior(text) {
  const raw = emptyScores();
  raw.other = 0.3;
  const cues = [];
  const clean = String(text || '').normalize('NFC').trim();
  if (!clean) {
    const scores = Object.fromEntries(cachedKinds.map((k) => [k, k === 'other' ? 1 : 0]));
    return { top: 'other', score: 0, margin: 0, scores, raw, cues, active: false };
  }
  // Pure refinement/constraint fragments ("only from 2024 to 2026, with links", "just class 8")
  // are continuations of the previous order, not a new tool intent: let the neural model decide.
  const REFINE_RE =
    /^\s*(?:only\s+(?:from|in|after|before|between|20\d{2}|the\s+years?)|just\s+(?:class|grade|chapter|for|from|in|20\d{2}|\d)|with\s+(?:links?|sources?|citations?|references?|no\s+)|without\s+(?:links?|sources?|blogs?|ads?|paywall)|between\s+20\d{2}|from\s+20\d{2}\s*(?:to|and|-|–)\s*20\d{2}\s*(?:,|$)|(?:it\s+should|i\s+said|i\s+asked|make\s+it|change\s+it|instead|rather)\b)/iu;
  if (clean.length < 140 && REFINE_RE.test(clean)) {
    const scores = Object.fromEntries(cachedKinds.map((k) => [k, 0]));
    return { top: 'other', score: 0, margin: 0, scores, raw, cues: [], active: false };
  }
  const lower = clean.toLowerCase();
  for (const [kind, name, weight, re] of CUES) {
    if (!cachedKinds.includes(kind)) continue;
    if (re.test(clean) || re.test(lower)) {
      raw[kind] += weight;
      cues.push({ kind, name, weight });
    }
  }
  if (!cues.length) {
    const scores = Object.fromEntries(cachedKinds.map((k) => [k, 0]));
    return { top: 'other', score: 0, margin: 0, scores, raw, cues, active: false, strong: false };
  }
  const names = new Set(cues.map((c) => c.name));
  const weatherBlocked =
    names.has('build-request') ||
    names.has('translate-request') ||
    names.has('remind-en') ||
    names.has('remind-hi') ||
    names.has('remind-bn') ||
    names.has('research-paper') ||
    names.has('paper-word') ||
    names.has('research-word') ||
    names.has('publisher') ||
    names.has('hi-paper') ||
    names.has('bn-paper') ||
    names.has('pdf') ||
    names.has('doc-type') ||
    names.has('hi-doc') ||
    names.has('bn-doc');
  if (weatherBlocked && raw.weather > 0) raw.weather *= 0.2;
  const strong =
    names.has('calc-date-math') ||
    names.has('my-device-file') ||
    names.has('talk-stable-knowledge') ||
    names.has('translate-request') ||
    names.has('talk-rewrite-hi') ||
    names.has('file-convert') ||
    names.has('song-id-explicit') ||
    names.has('song-id-hi') ||
    names.has('song-id-bn') ||
    names.has('uninstall-app') ||
    names.has('camera-capture') ||
    names.has('device-volume') ||
    names.has('device-mute') ||
    names.has('device-brightness') ||
    names.has('device-switch') ||
    names.has('device-battery') ||
    names.has('device-media') ||
    names.has('device-lock-settings') ||
    names.has('device-hi') ||
    names.has('device-bn') ||
    ((names.has('weather-explicit') || names.has('weather-hi') || names.has('weather-bn')) && !weatherBlocked) ||
    (names.has('build-request') && names.has('build-verb'));
  const vals = cachedKinds.map((k) => raw[k] || 0);
  let maxRaw = -Infinity;
  for (const v of vals) if (v > maxRaw) maxRaw = v;
  let total = 0;
  const exp = vals.map((v) => {
    const e = Math.exp(v - maxRaw);
    total += e;
    return e;
  });
  const probs = cachedKinds.map((k, i) => [k, exp[i] / total]);
  const ranked = [...probs].sort((a, b) => b[1] - a[1]);
  const scores = Object.fromEntries(probs);
  const top = ranked[0][0];
  const score = ranked[0][1];
  const second = ranked[1]?.[1] ?? 0;
  return { top, score, margin: score - second, scores, raw, cues, active: true, strong };
}

/** Convenience: top rule kind (or 'other') and whether any rule fired. */
export function ruleKind(text) {
  const r = rulePosterior(text);
  return { kind: r.active ? r.top : 'other', score: r.score, margin: r.margin, active: r.active, cues: r.cues };
}
