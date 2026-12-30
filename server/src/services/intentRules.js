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
  ['file', 'doc-type', 3.2, /\b(?:pptx?|power\s?point|docx?|word\s+(?:file|template)|excel(?:\s+template)?|xlsx?|spreadsheet|e-?books?|ncert|textbook|syllabus|notes|worksheet|admit\s+card|hall\s+ticket|question\s+papers?|sample\s+papers?|previous\s+year\s+(?:paper|question)|(?<!audio\s)books?(?!\s+(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)\b)|novels?|resume\s+template|biodata\s+format)\b/iu],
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
  ['play', 'bn-play-verb', 2.8, /(?:চালাও|চালান|বাজাও|শোনাও|শুনাও|লাগাও)/u],
  ['play', 'hi-music', 3.4, /(?:गाना|गाने|गीत|संगीत|म्यूजिक|फिल्म|मूवी|वीडियो|ट्रेलर)/u],
  ['play', 'hi-play-verb', 2.8, /(?:चलाओ|चला\s*दो|बजाओ|सुनाओ|लगाओ)/u],

  // ---------- song_id ----------
  ['song_id', 'song-id-explicit', 7.2, /\b(?:which\s+(?:song|track|tune)\s+is\s+(?:this|that)|what\s+(?:song|track|tune)\s+is\s+(?:this|that)|identify\s+(?:this|the)\s+(?:song|track)|find\s+(?:the\s+)?(?:original\s+)?song\s+(?:name|from\s+lyrics)|(?:tell|give)\s+me\s+(?:the\s+)?(?:original\s+)?song\s+name|song\s+name\s+(?:for|of)\b|original\s+song(?:'s)?\s+name|name\s+of\s+(?:the|this)\s+song|song\s+from\s+(?:these\s+)?lyrics|what\s+is\s+(?:the\s+)?(?:original\s+)?song\s+name|guess\s+(?:this|the)\s+song|whose\s+song\s+is\s+this|which\s+(?:song|track|tune)\s+has\s+(?:the\s+)?(?:line|lyrics))\b/iu],
  ['song_id', 'song-id-hi', 7.2, /\b(?:ye\s+kaunsa\s+gaana|kaunsa\s+gaana\s+hai|kis\s+gaane\s+ki\s+line|is\s+gaane\s+ka\s+(?:asli\s+|original\s+)?naam|gaane\s+ka\s+naam\s+batao|ye\s+line\s+kis\s+gaane)\b|(?:कौन\s*सा\s*गाना|गाने\s*का\s*(?:असली\s*)?नाम|किस\s*गाने\s*की\s*लाइन)/iu],
  ['song_id', 'song-id-bn', 7.2, /\b(?:eta\s+kon\s+gaan|kon\s+gaan\s+eta|ei\s+gaan(?:\s*ta|ta|er)?\s+(?:asli\s+|original\s+)?naam|gaan\s*tar\s+naam\s+ki|ei\s+line\s*ta\s+kon\s+gaan|gaan\s+ta\s+chinte|kon\s+gaan\s+er\s+line)\b|(?:কোন\s*গান\s*এটা|এটা\s*কোন\s*গান|গানটার\s*(?:আসল\s*)?নাম\s*কী|এই\s*লাইনটা\s*কোন\s*গানের|গানটা\s*খুঁজে\s*বের\s*করো)/iu],
  ['song_id', 'song-id-lyrics', 4.4, /\b(?:lyrics?\s+(?:goes?|says?|are)|sung\s+line|random\s+line\s+of\s+a\s+song|hummed\s+song)\b/iu],

  // ---------- weather ----------
  ['weather', 'weather-explicit', 6.8, /(?<!\b(?:make|build|create|design|develop|code|translate|write)\s+(?:me\s+)?(?:a\s+|an\s+)?)\b(?:weather(?:\s+(?:data|report|forecast|update|today|now|tomorrow|in|of|at|for))?|weather\s+forecast|temperature|taapmaan|mausam|abohawa|aqi|air\s+quality|humidity|uv\s+index|rain\s+forecast|will\s+it\s+rain|is\s+it\s+raining|barish\s+hogi|baarish\s+hogi|brishti\s+hobe)\b(?!\s+(?:app|website|dashboard|widget|page|game|tool|api|code|script|papers?|research|studies|articles?|report|ppt|pdf|slides?))/iu],
  ['weather', 'weather-hi', 6.8, /(?:आज\s*का\s*मौसम|मौसम\s*(?:कैसा|क्या|बताओ|रिपोर्ट)|बारिश\s*होगी|तापमान\s*कितना|हवा\s*की\s*गुणवत्ता)/u],
  ['weather', 'weather-bn', 6.8, /(?:আবহাওয়া|আজকের\s*আবহাওয়া|বৃষ্টি\s*হবে\s*কি|তাপমাত্রা\s*কত|এখন\s*গরম\s*কত|ওয়েদার\s*(?:কেমন|বলো|ডেটা|কী))/u],

  // ---------- web ----------
  // "google" is a search verb only when it is not a wake-word ("ok/hi/hey google")
  // or a Google product brand ("google sheet to excel", "google pay", "google classroom").
  ['web', 'web-entity', 3.0, /(?<!\b(?:ok|okay|hi|hey)\s+)\b(?:google(?!\s+(?:sheet|sheets|doc|docs|document|documents|drive|classroom|forms?|slides?|maps|translate|meet|gmail|calendar|photos|keep|chrome|apps?\s+script|pay|play|workspace|home|assistant|one|fi|voice|lens|store|ads?)\b)|search|look\s+up|browse|internet|wikipedia|news|headlines?|sensex|nifty|bitcoin|crypto|stock\s+market|share\s+market|exchange\s+rate|gold\s+rate|silver\s+rate|price|prices|vilai|rate|dam|score|scores|match\s+result|election|results?|links?|websites?|official\s+site|site)\b/iu],
  // "search google scholar and youtube for physics videos" is a web search, even when the query
  // mentions videos; a play command or local-folder target in the same sentence does not belong to web.
  ['web', 'web-search-verb', 3.0, /(?<!\b(?:ok|okay|hi|hey)\s+)\b(?:search|google(?!\s+(?:sheet|sheets|doc|docs|document|documents|drive|classroom|forms?|slides?|maps|translate|meet|gmail|calendar|photos|keep|chrome|apps?\s+script|pay|play|workspace|home|assistant|one|fi|voice|lens|store|ads?)\b)|browse|look\s+up)\b(?![\s\S]*\b(?:play|chalao|bajao|sunao|shonao|gaana|song|my\s+(?:pc|laptop|computer|hard\s+disk|files?|setup\s+files?|desktop|downloads|documents|pictures|videos)|on\s+(?:pictures|desktop|downloads|documents|videos))\b)/iu],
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
  ['screen', 'taskbar-cue', 6.8, /\b(?:taskbar|task\s*bar|pinned\s+(?:apps?|icons?)|desktop\s+icons?|system\s+tray|start\s+menu\s+apps?)\b|(?:টাস্কবার|টাস্কবারে|टास्कबार)/iu],
  ['screen', 'open-named-app', 5.2, /\b(?:open|launch|start|switch\s+to|focus|bring\s+up|kholo|khol|chalu\s+karo|khulo)\s+(?:the\s+|my\s+)?(?:youtube|whatsapp|spotify|discord|telegram|zoom|slack|teams|brave|edge|chrome|firefox|vlc|notepad|calculator|paint|settings|microsoft\s+store|obs|steam|epic\s+games|xbox|vscode|vs\s*code|visual\s+studio|cursor|antigravity|bolbhai|stitch|riot|word|excel|powerpoint|outlook|notion|figma|blender|photoshop|file\s+explorer|explorer|terminal|cmd|powershell)\s+(?:windows\s+|desktop\s+|native\s+)?(?:app|application|icon|window)\b/iu],
  ['screen', 'open-app-rev', 5.2, /\b(?:youtube|whatsapp|spotify|discord|telegram|zoom|slack|teams|brave|edge|chrome|firefox|vlc|notepad|calculator|paint|vscode|vs\s*code|bolbhai|stitch)\s+(?:windows\s+|desktop\s+)?(?:app|application|icon)\b.{0,24}\b(?:open|launch|start|kholo|khol|khule|khulo|chalu)\b|\b(?:youtube|whatsapp|spotify|discord|telegram|zoom|chrome|edge|vlc|notepad|bolbhai|stitch)\b.{0,20}(?:অ্যাপ|আইকন|ऐप|आइकन).{0,20}(?:খোলো|খুলে\s*দাও|চালু\s*করো|खोलो|चालू\s*करो)/iu],
  ['screen', 'identify-icon', 6.0, /\b(?:what|which|tell\s+me|name|identify|list|show)\b.{0,30}\b(?:app|apps|icon|icons|window|windows)\b.{0,28}\b(?:on\s+(?:my|the)\s+(?:taskbar|screen|desktop)|next\s+to|pinned|is\s+(?:that|this)\s+(?:icon|app)|are\s+(?:on|pinned))\b/iu],
  ['screen', 'uninstall-app', 6.4, /\b(?:uninstall|remove\s+(?:the\s+)?(?:app|program|software)|delete\s+(?:the\s+)?(?:app|program|software))\b|(?:আনইনস্টল|অ্যাপ(?:টা)?\s*সরাও|অ্যাপ(?:টা)?\s*মুছে\s*দাও|अनइंस्टॉल|ऐप\s*हटाओ)/iu],
  ['screen', 'open-app', 3.4, /\b(?:open|launch|start|kholo|khol|chalu)\s+(?:the\s+)?(?:notepad|chrome|browser|spotify|youtube|vlc|excel|word|powerpoint|paint|calculator|control\s+panel|task\s+manager|terminal|cmd|explorer|vs\s*code|file\s+explorer|edge|whatsapp|telegram)\b|\b(?:notepad|chrome|browser|spotify|youtube|vlc|excel|word|powerpoint|paint|calculator|control\s+panel|task\s+manager|terminal|cmd|vs\s*code|file\s+explorer|edge|whatsapp|telegram)\b.{0,20}\b(?:kholo|khol|khule|khol\s+ke|chalu|open\s+karo|band\s+karo|band\s+kar)\b/iu],
  ['screen', 'shutdown', 3.2, /\b(?:shut\s*down|restart|sleep|log\s*off)\b.{0,18}\b(?:pc|laptop|computer|system)\b|\b(?:pc|laptop|computer|system)\b.{0,18}\b(?:band\s+kar|restart|shutdown|bondho)\b/iu],
  ['screen', 'hi-screen', 3.6, /(?:स्क्रीनशॉट|नोटपैड|क्लिक\s*करो|टाइप\s*करो|कीबोर्ड|माउस)|(?:कंप्यूटर|लैपटॉप|पीसी).{0,24}(?:खोलो|बंद\s+करो|चालू\s+करो|रीस्टार्ट)/u],
  ['screen', 'bn-screen', 3.6, /(?:স্ক্রিনশট|নোটপ্যাড|ক্লিক\s*করো|টাইপ\s*করো|কীবোর্ড|মাউস)|(?:কম্পিউটার|ল্যাপটপ|পিসি).{0,24}(?:খোলো|বন্ধ\s+করো|চালু\s+করো|রিস্টার্ট)/u],
  ['screen', 'camera-capture', 4.6, /\b(?:webcam|web\s?cam|take\s+a\s+(?:photo|picture|selfie)(?:\s+(?:with|from|on|using))?\s+(?:my\s+|the\s+)?(?:webcam|camera)|open\s+(?:the\s+)?camera(?:\s+app)?)\b/iu],

  // ---------- device ----------
  // Explicit native device-control orders (volume, mute, brightness, wifi, bluetooth, dark mode),
  // even when phrased as "open settings and turn off wifi". Guarded against info/paper/web-app queries.
  ['device', 'device-toggle', 7.4, /(?<!\b(?:make|build|create|design|develop|code|write|papers?|research|studies)\s+(?:a\s+|an\s+|me\s+|on\s+|about\s+)?)\b(?:(?:turn|switch|toggle|put|set)\s+(?:on|off)?\s*(?:the\s+|my\s+)?(?:wi-?fi|bluetooth|dark\s*mode|light\s*mode|mute|unmute|brightness|volume|sound)|(?:wi-?fi|bluetooth|dark\s*mode|light\s*mode|brightness|volume|sound)\s+(?:(?:on|off)(?!\s+(?:\d|the\b|my\b|this\b|monday|tuesday|wednesday|thursday|friday|saturday|sunday|jan\w*|feb\w*|mar\w*|apr\w*|may\b|jun\w*|jul\w*|aug\w*|sep\w*|oct\w*|nov\w*|dec\w*))|up|down|to\s+\d|at\s+\d|full|max|min|toggle|band\s+kar|chalu\s+kar|bondho\s+kor|chalu\s+kor)|(?:mute|unmute)\s+(?:the\s+|my\s+)?(?:laptop|pc|computer|desktop|speakers?|audio|sound|volume|music|song|media))\b(?!.*\b(?:whatsapp|group|papers?|security|page|website|app|how\s+does|what\s+is|why\s+does)\b)/iu],
  ['device', 'device-toggle', 7.4, /(?:ওয়াইফাই|ব্লুটুথ|ডার্ক\s*মোড|ব্রাইটনেস|ভলিউম|সাউন্ড|আওয়াজ|মিউট|আনমিউট|সঙ্গীত|সঙ্গীতটা|গানটা).{0,36}(?:বন্ধ\s*কর|চালু\s*কর|অফ\s*কর|অন\s*কর|বাড়া|কমা|ফুল|মিউট|আনমিউট|কম\s*কর|বদলা)|(?:वाईफाई|वाई-फाई|ब्लूटूथ|डार्क\s*मोड|ब्राइटनेस|वॉल्यूम|आवाज़|आवाज|साउंड|मात्रा|म्यूट|अनम्यूट).{0,36}(?:बंद\s*कर|चालू\s*कर|ऑफ़\s*कर|ऑन\s*कर|बढ़ा|कम\s*कर|घटा|फुल|म्यूट|अनम्यूट|बदल)/u],
  // Only when the sentence is nothing but the order ("ideas for my next video" is none), and more than the two cues for play together ("agla gaana lagao").
  ['device', 'device-media', 10, /^\W*(?:(?:please|pls|hey|ok(?:ay)?|now|just|abhi|zara|ekhon|karjak|bolbhai|(?:can|could)\s+you)\W+)*(?:(?:play\s*\/?\s*pause|pause|resume|stop|(?:(?:play|skip\s+to|go\s+to)\s+)?(?:the\s+)?(?:next|previous|prev)|skip)\s+(?:(?:the|this|my)\s+)?(?:music|songs?|video|track|playback|media|audio)|(?:music|song|video|gaana|gana|gaan)(?:\s*ta)?\s+(?:ko\s+)?(?:roko|rok\s+do|(?:band|pause|stop)\s+(?:karo|kar\s+do)|bondho\s+(?:koro|kore\s+dao)|thamao|thamiye\s+dao)|(?:agla|agle|pichla|pichle|porer|ager)\s+(?:gaana|gana|gaan|song|video)(?:\s*ta)?(?:\s+(?:chalao|chala\s+do|lagao|laga\s+do|bajao|chaliye\s+dao|dao|do))?)(?:\W+(?:please|pls|now|abhi|ekhon|bhai|(?:on|in)\s+(?:my|the)\s+\w+))*\W*$/iu],
  ['device', 'device-media', 10, /^(?:(?:अगला|पिछला)\s+(?:गाना|वीडियो)(?:\s+(?:चला|लगा|बजा)\S*(?:\s+(?:दो|दीजिए))?)?|(?:गाना|गाने|म्यूजिक|वीडियो)\s+(?:को\s+)?(?:रोको|रोक\s+(?:दो|दीजिए)|बंद\s+(?:करो|कर\s+(?:दो|दीजिए)))|(?:পরের|আগের)\s+(?:গান|ভিডিও)(?:টা)?(?:\s+(?:চাল|লাগ|বাজ|দাও)\S*(?:\s+দাও)?)?|(?:গান|মিউজিক|ভিডিও)(?:টা)?\s+(?:থাম\S*(?:\s+দাও)?|বন্ধ\s*কর\S*(?:\s+দাও)?))[\s.!।]*$/u],
  // Native read-only device diagnostics: network connectivity/type/details, system/hardware specs, running apps/RAM.
  ['device', 'device-diag', 8.2, /(?<!\b(?:make|build|create|design|develop|code|write|explain|define|papers?|research|studies)\s+(?:a\s+|an\s+|me\s+|on\s+|about\s+)?)\b(?:(?:which|what)\s+(?:network|internet|wi-?fi|ethernet|connection|connectivity(?:\s+type)?)\b.{0,40}\b(?:connected|set|using|active|details?|status|type|running|pc|laptop|computer|device)|network\s+(?:connectivity|connection|adapter|adapters|interface|interfaces|details?|status|info|information|specs?|configuration|config|diagnostics?)|connectivity\s+(?:type|details?|status|info)|(?:ethernet|wi-?fi|lan|internet)\s+(?:adapter|link\s+speed|details?|status|diagnostics?|connectivity|or\s+(?:wi-?fi|ethernet))|(?:my|this|the)\s+(?:laptop'?s?|pc'?s?|computer'?s?|device'?s?|local|current|active)?\s*(?:ip\s+address|ipv4|ipv6|mac\s+address|dns(?:\s+server)?|default\s+gateway|gateway|network\s+(?:type|details?|status|info|adapter|speed|connectivity)|wi-?fi\s+(?:details?|ssid|signal|band|speed|channel|info)|ethernet\s+(?:details?|speed|status|info)|network\s+latency)|(?:check|show|tell\s+me|get|inspect|read)\s+(?:my\s+|the\s+|this\s+)?(?:network|wi-?fi|ethernet|internet\s+connection|connectivity|ip\s+address|dns|gateway|mac\s+address|network\s+latency|link\s+speed)\b(?!\s+(?:settings|page|password|security|papers?|tutorial|course|article|guide)))\b(?!.*\b(?:what\s+is\s+(?:an?\s+)?(?:ip\s+address|ipv4|ipv6|dns|mac\s+address|ethernet|wi-?fi|latency|gateway)|how\s+does|difference\s+between|explain|papers?|research|security|tutorial|password)\b)/iu],
  ['device', 'device-diag', 8.2, /(?<!\b(?:make|build|create|design|develop|code|write|explain|define|papers?|research|studies|best|buy|recommend|compare)\s+(?:a\s+|an\s+|me\s+|on\s+|about\s+)?)\b(?:(?:my|this)\s+(?:laptop'?s?|pc'?s?|computer'?s?|device'?s?|machine'?s?|system'?s?)\s+(?:specs?|specifications?|hardware|system\s+info(?:rmation)?|cpu|processor|ram|memory|gpu|graphics(?:\s+card)?|disk\s+space|storage(?:\s+space)?|free\s+space|drives?|uptime|os|windows\s+version|audio\s+devices?|speaker|microphone|mic)|(?:check|show|tell\s+me|get|inspect|read)\s+(?:my\s+|the\s+|this\s+)?(?:system\s+(?:info|information|specs?|specifications?|details?|status|hardware)|pc\s+specs?|laptop\s+specs?|computer\s+specs?|hardware\s+(?:specs?|info|details?)|(?:free\s+)?(?:disk|drive|storage)\s+space|ram\s+usage|memory\s+usage|running\s+(?:apps?|programs?|processes?)|open\s+windows|top\s+(?:ram|memory)\s+(?:apps?|processes?))|(?:what|which)\s+(?:apps?|programs?|processes?|windows?)\s+(?:are\s+)?(?:currently\s+)?(?:running|open|using\s+(?:the\s+)?(?:most\s+)?(?:ram|memory))|(?:how\s+much)\s+(?:ram|memory|free\s+(?:disk|drive|storage)?\s*space|disk\s+space|storage)\b.{0,36}\b(?:my|this|left|free|used|have|pc|laptop|computer|drive|c\s+drive))\b(?!.*\b(?:best|under\s+\d|buy|price|vs\b|versus|compare|explain|what\s+is\s+(?:ram|cpu|gpu|an?\s+os)|how\s+does|papers?|research|upgrade\s+guide|settings)\b)/iu],
  ['device', 'device-diag', 8.2, /(?:নেটওয়ার্ক|ইন্টারনেট|ওয়াইফাই|ইথারনেট|আইপি\s*অ্যাড্রেস|ডিএনএস|ল্যাটেন্সি|র‍্যাম|র্যাম|সিপিইউ|জিপিইউ|প্রসেসর|স্টোরেজ|ডিস্ক\s*স্পেস|সিস্টেম\s*(?:ইনফো|স্পেকস|ডিটেইলস)|কোন\s*(?:কোন\s*)?(?:অ্যাপ|প্রোগ্রাম)\s*চলছে).{0,44}(?:কোনটা|কোন|কানেক্ট|ডিটেইলস|স্পিড|কত|আছে|কী|কি|বলো|দেখাও|চেক|চলছে|ব্যবহার)|(?:नेटवर्क|इंटरनेट|वाईफाई|वाई-फाई|ईथरनेट|आईपी\s*एड्रेस|डीएनएस|लैटेंसी|रैम|सीपीयू|जीपीयू|प्रोसेसर|स्टोरेज|डिस्क\s*स्पेस|सिस्टम\s*(?:इन्फो|स्पेक्स|डिटेल्स)|कौन\s*(?:कौन\s*)?(?:से\s*)?(?:ऐप|प्रोग्राम)\s*चल\s*रहे).{0,44}(?:कौन\s*सा|कनेक्ट|डिटेल्स|स्पीड|कितना|कितनी|क्या|है|बताओ|दिखाओ|चेक|चल\s*रहे|इस्तेमाल)/u],
  ['device', 'device-diag', 8.2, /\b(?:amar|my|mere|meri|mera)\s+(?:pc|laptop|computer|device|system)\s*(?:e|te|er|me|mein|ka|ki|ke)?\s+.{0,36}\b(?:network|ethernet|wi-?fi|ip\s+address|dns|latency|speed|ram|cpu|gpu|processor|storage|disk\s+space|system\s+info|specs?|kon\s+(?:kon\s+)?app\s+cholche|konsa\s+app\s+chal\s+raha)\b.{0,36}\b(?:connected|connect|ache|hai|koto|kitna|kitni|ki|kya|bolo|batao|dekhao|check|details?|cholche|chal\s+raha)\b/iu],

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

  // "Open File Explorer and remove all temp files" names an app, but it is about the files.
  ['myfiles', 'temp-files', 12, /\b(?:delete|remove|clear|clean|empty|erase|wipe|hata\w*|saaf|saf|mucho|muche|muchhe|poriskar|soriye)\b[\s\S]{0,40}\b(?:temp(?:orary)?|tmp|junk)\b%?\s*(?:files?|folders?)\b|\b(?:temp(?:orary)?|tmp|junk)\b%?\s*(?:files?|folders?)\b[\s\S]{0,40}\b(?:delete|remove|clear|clean|empty|erase|wipe|hata\w*|saaf|saf|mucho|muche|muchhe|poriskar|soriye)\b/iu],
  ['myfiles', 'temp-files', 12, /(?:টেম্প|টেম্পোরারি)\S*\s*(?:ফাইল|ফোল্ডার)\S*.{0,30}(?:মুছ|মোছ|ডিলিট|সরা|সরি|পরিষ্কার|ক্লিয়ার|ক্লিয়ার)|(?:टेम्प|टेंप|टेम्परेरी|टेंपरेरी)\S*\s*(?:फ़ाइल|फाइल|फ़ाइल|फोल्डर|फ़ोल्डर)\S*.{0,30}(?:हटा|डिलीट|मिटा|साफ|साफ़|क्लियर)/u],

  // ---------- account ----------
  ['account', 'account-site', 3.8, /\b(?:gmail|e-?mails?|inbox|unread|whatsapp(?!\s+(?:desktop|app|application|icon))|instagram|insta|facebook|linkedin|twitter|telegram(?!\s+(?:desktop|app|application|icon))|snapchat|swiggy|zomato|flipkart|amazon|myntra|meesho|blinkit|zepto|irctc|makemytrip|redbus|paytm|phonepe|gpay|google\s*pay|netflix|hotstar|classroom|portal|digilocker|naukri|internshala|bookmyshow|log\s*in|sign\s*in|my\s+account|order\s+(?:status|kahan|track)|notifications?)\b/iu],
  ['account', 'login-context', 10.0, /(?:\b(?:college|university|campus|school|office|institute)\b.{0,28}\b(?:login|log\s*in|sign\s*in|account)\b|\b(?:login|log\s*in|sign\s*in)\s+(?:hai|ache|is\s+there|my)\b|\b(?:mere|mera|amar)\s+(?:college|university|campus)\s+(?:ka|er)\s+(?:login|account)\b)/iu],
  ['account', 'hi-account', 3.8, /(?:लॉगिन|जीमेल|व्हाट्सएप|इंस्टाग्राम|क्लासरूम|इनबॉक्स|अनरिड)/u],
  ['account', 'bn-account', 3.8, /(?:লগইন|জিমেল|ফেসবুক|হোয়াটসঅ্যাপ|ইনস্টাগ্রাম|ক্লাসরুমে|ইনবক্স|আনরিড|অর্ডার\s*কোথায়)/u],

  // ---------- build ----------
  ['build', 'build-request', 5.0, /\b(?:make|build|create|design|develop|generate|program|banao|bana|bana\s+do|banaye|banana|banwana|taiyar\s+karo)\b.{0,32}\b(?:app|application|website|web\s?site|web\s?page|landing\s+page|game|dashboard|tool|calculator|quiz|form|resume|portfolio|chart|graph|diagram|infographic|flowchart|ppt|presentation|slides?|html|snake|todo|to-do|timer|stopwatch|clock|editor|blog|artifact|interface|clone|script|bot|extension|poster|card|timetable|study\s+plan)\b/iu],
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
  ['talk', 'hi-talk', 2.8, /(?:मतलब|समझाओ|बताओ|लिखो|कविता|कहानी|निबंध|पत्र|अनुवाद|सारांश)/u],
  ['talk', 'bn-talk', 2.8, /(?:মতলব|মানে|বোঝাও|লেখো|গল্প|কবিতা|রচনা|প্রবন্ধ|চিঠি|অনুবাদ|সারাংশ)/u],

  // ---------- calc ----------
  // Arithmetic symbols count only in math shapes (a number with %, or numbers joined by an operator),
  // so slashes in URLs and prepositions like "into French" do not turn a request into a calculation.
  ['calc', 'calc-formula', 4.2, /\d+(?:[.,]\d+)?\s*%|\d+(?:[.,]\d+)?\s*[+*/=×÷]\s*[-+]?\d+|(?:\b(?:calculate|compute|solve|evaluate|percent(?:age)?|pratishat|interest|emi|average|mean\s+of|arithmetic\s+mean|median|sum\s+of|square\s+root|sqrt|factorial|multiply|divide|kitna\s+hoga|days?\s+(?:between|after|from|until))\b)|(?<![\p{L}\p{M}])(?:प्रतिशत|ब्याज|औसत|वर्गमूल|শতাংশ|সুদ|গড়|বর্গমূল)(?![\p{L}\p{M}])/iu],
  ['calc', 'calc-date-math', 6.6, /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|forty|fifty|sixty|ninety|ek|do|teen|char|paanch|das|bees|tees|ek\s+saptah)\s+(?:din|dinon|days?)\s+(?:baad|pehle|pahle|after|before|from)\b|(?:(?:\d+|[०-९]+|[০-৯]+)\s*)(?:दिन|দিন)\s*(?:बाद|पहले|পরে|আগে)/iu],
  ['calc', 'calc-arith', 3.2, /\b(?:jog|biyog|guna|bhag|gun\s+karo|bhag\s+karo|hisab|hisaab)\b|\b\d+\s*(?:plus|minus|times|into)\s*\d+\b/iu],
  ['calc', 'calc-arith-indic', 3.2, /(?<![\p{L}\p{M}])(?:जोड़|गुणा|भाग|যোগ|গুণ|ভাগ)(?![\p{L}\p{M}])/u],

  // ---------- remind ----------
  ['remind', 'remind-en', 4.2, /\b(?:remind\s+me|reminder|set\s+(?:a\s+)?reminder|create\s+(?:a\s+)?schedule|schedule\s+(?:a|an|my|this)|dont\s+let\s+me\s+forget|don'?t\s+let\s+me\s+forget|i\s+must\s+not\s+forget|wake\s+me\s+up|every\s+(?:day|morning|evening|night|week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|daily|weekly|monthly|each\s+day|tomorrow\s+(?:at|morning|evening)|today\s+(?:at|evening)|tonight\s+at|in\s+\d+\s+(?:minutes?|hours?|days?)|roz|roj|protidin|proti\s+(?:din|sokal|bikel|rat|sombar|mongolbar|budhbar|brihospotibar|shukrobar|shonibar|robibar)|har\s+(?:din|subah|shaam|raat|somvar|ravivar|mangalvar|budhvar|guruvar|shukravar|shanivar|itvar)|kal\s+(?:subah|shaam|raat|morning|evening)|yaad\s+dilao|yaad\s+dilana|yaad\s+dila|mone\s+koriye\s+(?:dio|debe|dao))\b/iu],
  ['remind', 'remind-bn', 4.2, /(?:প্রতি\s+(?:দিন|সকাল|বিকেল|রাত|সপ্তাহ|মাস|রবিবার|সোমবার|মঙ্গলবার|বুধবার|বৃহস্পতিবার|শুক্রবার|শনিবার)|রোজ|প্রতিদিন|মনে\s*করিয়ে\s*দিও|মনে\s*করিয়ে\s*দিবে|মনে\s*করিয়ে\s*দেবে|রিমাইন্ডার|সময়\s*মতো)/u],
  ['remind', 'remind-hi', 4.2, /(?:हर\s+(?:दिन|सुबह|शाम|रात|हफ्ते|महीने|सोमवार|मंगलवार|बुधवार|गुरुवार|शुक्रवार|शनिवार|रविवार)|(?<![\p{L}\p{M}])(?:रोज़|रोज|प्रतिदिन)(?![\p{L}\p{M}])|याद\s*दिला(?:एं|ए|ना|ओ|दें|दो|दे|दीजिए)?|रिमाइंडर)/u],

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
  const hasIndicDigits = /[\d০-৯०-९]/u.test(clean);
  for (const [kind, name, weight, re] of CUES) {
    if (!cachedKinds.includes(kind)) continue;
    if (name === 'calc-arith-indic' && !hasIndicDigits) continue;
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
  const hasRemind = names.has('remind-en') || names.has('remind-hi') || names.has('remind-bn');
  const hasAccountMsg = /\b(?:post\s+(?:a\s+)?(?:new\s+)?status|(?:post|share|upload|publish)\b.{0,32}\b(?:on|to)\s+(?:my\s+)?(?:twitter|facebook|instagram|linkedin|whatsapp|telegram)\b|tweet|email\s+\w+|send\s+(?:an?\s+)?email|whatsapp\s+\w+|dm\s+\w+)\b/iu.test(clean);
  const weatherBlocked =
    hasAccountMsg ||
    names.has('build-request') ||
    names.has('translate-request') ||
    hasRemind ||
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
  // Reminder/weather phrases like "1 day before my anniversary" or "weather in two days from now" are not date math.
  if ((hasRemind || ((names.has('weather-explicit') || names.has('weather-hi') || names.has('weather-bn')) && !weatherBlocked)) && raw.calc > 0) raw.calc *= 0.15;
  // Relative percent changes to volume/sound/brightness are device controls, not arithmetic.
  const hasDeviceWord = /\b(?:volume|sound|audio|speaker|mute|unmute|brightness|backlight|wi-?fi|bluetooth|dark\s*mode|light\s*mode)\b|(?:वॉल्यूम|आवाज़|आवाज|साउंड|मात्रा|ब्राइटनेस|म्यूट|वाईफाई|ওয়াইফাই|ব্লুটুথ|ভলিউম|সাউন্ড|ব্রাইটনেস|মিউট)/iu.test(clean);
  const hasMathOp = /\b(?:gst|emi|interest|tax|discount|profit|loss|average|mean\s+of|arithmetic\s+mean|median|sum\s+of|ratio|square\s+root|sqrt|solve|calculate|compute)\b|(?<![\p{L}\p{M}])(?:ब्याज|औसत|वर्गमूल|সুদ|গড়|বর্গমূল)(?![\p{L}\p{M}])|[+*/=×÷]/iu.test(clean);
  if (hasDeviceWord && !hasMathOp && raw.calc > 0) raw.calc *= 0.15;
  // Explicit finance/arithmetic phrases ("प्रतिशत ब्याज", "শতাংশ জিএসটি") beat generic "कितना"/"কত" web cues.
  if (hasMathOp && !hasDeviceWord && !hasRemind && names.has('calc-formula') && raw.web > 0) raw.web *= 0.2;
  const deviceBlocked =
    hasRemind ||
    names.has('build-request') ||
    (names.has('build-verb') && /\b(?:page|site|website|app|ui|button|switch|component|feature|html|css|react|script|code|extension|widget)\b/iu.test(clean)) ||
    names.has('research-paper') ||
    names.has('paper-word') ||
    names.has('research-word') ||
    names.has('hi-paper') ||
    names.has('bn-paper');
  const deviceDiagBlocked =
    deviceBlocked ||
    names.has('talk-stable-knowledge') ||
    names.has('translate-request') ||
    names.has('pdf') ||
    names.has('doc-type') ||
    names.has('hi-doc') ||
    names.has('bn-doc') ||
    /\b(?:best|under\s+\d|price|buy|recommend|tutorial|course|password)\b/iu.test(clean);
  if (deviceBlocked && names.has('device-toggle') && raw.device > 0) raw.device *= 0.12;
  if (deviceDiagBlocked && names.has('device-diag') && !names.has('device-toggle') && raw.device > 0) raw.device *= 0.12;
  if (names.has('device-toggle') && !deviceBlocked && raw.device > 0) {
    // Device-setting toggle overrides incidental "open settings" (screen) or "music/audio" (play) nouns.
    if (raw.screen > 0) raw.screen *= 0.2;
    if (raw.play > 0 && !names.has('play-en')) raw.play *= 0.25;
  }
  if (names.has('device-diag') && !deviceDiagBlocked && raw.device > 0) {
    // Device diagnostics override incidental screen/web/myfiles/talk keywords so BolBhai uses device_control directly.
    if (raw.screen > 0) raw.screen *= 0.2;
    if (raw.web > 0) raw.web *= 0.2;
    if (raw.myfiles > 0) raw.myfiles *= 0.2;
    if (raw.talk > 0) raw.talk *= 0.35;
  }
  const hasWeather = (names.has('weather-explicit') || names.has('weather-hi') || names.has('weather-bn')) && !weatherBlocked;
  const hasDateMath = names.has('calc-date-math') && !hasRemind && !hasDeviceWord && !hasWeather;
  const strong =
    hasDateMath ||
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
    (names.has('device-toggle') && !deviceBlocked) ||
    (names.has('device-diag') && !deviceDiagBlocked) ||
    (names.has('calc-formula') && hasMathOp && !hasDeviceWord && !hasRemind) ||
    names.has('device-media') ||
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
  const topCueCount = cues.filter((c) => c.kind === top).length;
  return { top, score, margin: score - second, topCueCount, scores, raw, cues, active: true, strong };
}

/** Convenience: top rule kind (or 'other') and whether any rule fired. */
export function ruleKind(text) {
  const r = rulePosterior(text);
  return { kind: r.active ? r.top : 'other', score: r.score, margin: r.margin, active: r.active, cues: r.cues };
}
