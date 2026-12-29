// Curated geo-weather place & multilingual alias dataset (Indian metros, West Bengal towns/localities,
// South Asian cities, and major global hubs) + meteorological advisory helpers.
// Used for instant multilingual disambiguation (English, Bengali বাংলা, Hindi हिन्दी, Romanized variants)
// alongside live Open-Meteo Geocoding + OpenStreetMap Nominatim + Open-Meteo / MET Norway / wttr.in weather APIs.

export const PLACE_ALIASES = [
  // ---- West Bengal & Kolkata Metro (all major towns, districts & neighborhoods) ----
  { lat: 22.57265, lon: 88.3639, label: 'Kolkata, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['kolkata', 'calcutta', 'কলকাতা', 'कोलकाता'] },
  { lat: 22.5867, lon: 88.4171, label: 'Salt Lake, Kolkata, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['salt lake', 'saltlake', 'bidhannagar', 'salt lake city', 'salt lake sector v', 'sector v', 'সল্টলেক', 'বিধাননগর'] },
  { lat: 22.5804, lon: 88.4748, label: 'New Town, Kolkata, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['new town', 'newtown', 'rajarhat', 'নিউ টাউন', 'রাজারহাট'] },
  { lat: 22.72154, lon: 88.48198, label: 'Barasat, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['barasat', 'বারাসাত', 'বারাসত', 'बारासात'] },
  { lat: 22.59577, lon: 88.26364, label: 'Howrah, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['howrah', 'haora', 'হাওড়া', 'হাওরা', 'हावड़ा'] },
  { lat: 22.642, lon: 88.4312, label: 'Dum Dum, Kolkata, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['dum dum', 'dumdum', 'দমদম'] },
  { lat: 22.5015, lon: 88.3186, label: 'Behala, Kolkata, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['behala', 'বেহালা'] },
  { lat: 22.4989, lon: 88.3716, label: 'Jadavpur, Kolkata, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['jadavpur', 'যাদবপুর'] },
  { lat: 22.466, lon: 88.3827, label: 'Garia, Kolkata, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['garia', 'গড়িয়া'] },
  { lat: 22.4955, lon: 88.3477, label: 'Tollygunge, Kolkata, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['tollygunge', 'টালিগঞ্জ'] },
  { lat: 22.7674, lon: 88.3883, label: 'Barrackpore, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['barrackpore', 'barrackpur', 'ব্যারাকপুর'] },
  { lat: 22.9751, lon: 88.4345, label: 'Kalyani, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['kalyani', 'কল্যাণী'] },
  { lat: 22.8895, lon: 88.422, label: 'Naihati, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['naihati', 'নৈহাটি'] },
  { lat: 22.71, lon: 88.348, label: 'Serampore, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['serampore', 'srirampur', 'শ্রীরামপুর'] },
  { lat: 22.8671, lon: 88.3674, label: 'Chandannagar, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['chandannagar', 'chandernagore', 'চন্দননগর'] },
  { lat: 22.9089, lon: 88.3967, label: 'Chinsurah, Hooghly, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['chinsurah', 'hooghly', 'hugli', 'হুগলি', 'চুঁচুড়া'] },
  { lat: 22.4491, lon: 88.4318, label: 'Sonarpur, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['sonarpur', 'সোনারপুর'] },
  { lat: 22.3654, lon: 88.4325, label: 'Baruipur, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['baruipur', 'বারুইপুর'] },
  { lat: 22.7254, lon: 88.4581, label: 'Madhyamgram, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['madhyamgram', 'মধ্যমগ্রাম'] },
  { lat: 22.7897, lon: 88.5326, label: 'Habra, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['habra', 'হাবড়া'] },
  { lat: 22.657, lon: 88.8942, label: 'Basirhat, North 24 Parganas, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['basirhat', 'basirhat north 24 parganas', 'বসিরহাট'] },
  { lat: 22.57073, lon: 88.91693, label: 'Hasnabad, North 24 Parganas, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['hasnabad', 'hasnabad north 24 parganas', 'hasnabad north 24 pargana', 'হাসনাবাদ', 'हसनाबाद'] },
  { lat: 22.5912, lon: 88.9265, label: 'Taki, North 24 Parganas, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['taki', 'taki north 24 parganas', 'টাকি'] },
  { lat: 22.4737, lon: 88.9838, label: 'Hingalganj, North 24 Parganas, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['hingalganj', 'hingalganj north 24 parganas', 'হিঙ্গলগঞ্জ'] },
  { lat: 22.3612, lon: 88.8842, label: 'Sandeshkhali, North 24 Parganas, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['sandeshkhali', 'sandeshkhali north 24 parganas', 'সন্দেশখালি'] },
  { lat: 22.7402, lon: 88.7867, label: 'Baduria, North 24 Parganas, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['baduria', 'baduria north 24 parganas', 'বাদুড়িয়া'] },
  { lat: 22.6948, lon: 88.6743, label: 'Deganga, North 24 Parganas, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['deganga', 'deganga north 24 parganas', 'দেগঙ্গা'] },
  { lat: 22.8421, lon: 88.8594, label: 'Swarupnagar, North 24 Parganas, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['swarupnagar', 'swarupnagar north 24 parganas', 'স্বরূপনগর'] },
  { lat: 22.6168, lon: 88.4029, label: 'North 24 Parganas, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['north 24 parganas', 'north 24 pargana', 'উত্তর ২৪ পরগনা', 'উত্তর চব্বিশ পরগনা'] },
  { lat: 23.0434, lon: 88.8318, label: 'Bongaon, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['bongaon', 'bangaon', 'বনগাঁ'] },
  { lat: 23.4013, lon: 88.5021, label: 'Krishnanagar, Nadia, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['krishnanagar', 'krishnagar', 'nadia', 'কৃষ্ণনগর', 'নদিয়া'] },
  { lat: 23.2324, lon: 87.8615, label: 'Bardhaman, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['bardhaman', 'burdwan', 'বর্ধমান'] },
  { lat: 23.5204, lon: 87.3119, label: 'Durgapur, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['durgapur', 'দুর্গাপুর', 'दुर्गापुर'] },
  { lat: 23.6739, lon: 86.9524, label: 'Asansol, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['asansol', 'আসানসোল', 'आसनसोल'] },
  { lat: 22.346, lon: 87.232, label: 'Kharagpur, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['kharagpur', 'খড়্গপুর', 'খড়গপুর'] },
  { lat: 22.4257, lon: 87.3199, label: 'Midnapore, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['midnapore', 'medinipur', 'মেদিনীপুর'] },
  { lat: 22.0667, lon: 88.0698, label: 'Haldia, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['haldia', 'হলদিয়া'] },
  { lat: 21.6266, lon: 87.5074, label: 'Digha, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['digha', 'দিঘা'] },
  { lat: 23.2313, lon: 87.0784, label: 'Bankura, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['bankura', 'বাঁকুড়া'] },
  { lat: 23.3322, lon: 86.3616, label: 'Purulia, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['purulia', 'পুরুলিয়া'] },
  { lat: 23.6687, lon: 87.6828, label: 'Santiniketan, Bolpur, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['santiniketan', 'shantiniketan', 'bolpur', 'শান্তিনিকেতন', 'বোলপুর'] },
  { lat: 24.0983, lon: 88.2684, label: 'Baharampur, Murshidabad, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['baharampur', 'berhampore', 'murshidabad', 'বহরমপুর', 'মুর্শিদাবাদ'] },
  { lat: 25.0108, lon: 88.1411, label: 'Malda, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['malda', 'maldah', 'মালদা', 'মালদহ'] },
  { lat: 26.7271, lon: 88.3953, label: 'Siliguri, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['siliguri', 'শিলিগুড়ি', 'सिलीगुड़ी'] },
  { lat: 27.041, lon: 88.2663, label: 'Darjeeling, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['darjeeling', 'দার্জিলিং', 'दार्जिलिंग'] },
  { lat: 26.5435, lon: 88.7205, label: 'Jalpaiguri, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['jalpaiguri', 'জলপাইগুড়ি'] },
  { lat: 26.3242, lon: 89.451, label: 'Cooch Behar, West Bengal, India', timezone: 'Asia/Kolkata', aliases: ['cooch behar', 'koch bihar', 'কোচবিহার'] },

  // ---- Major Indian Cities ----
  { lat: 28.6139, lon: 77.209, label: 'New Delhi, Delhi, India', timezone: 'Asia/Kolkata', aliases: ['delhi', 'new delhi', 'দিল্লি', 'নয়াদিল্লি', 'दिल्ली', 'नई दिल्ली'] },
  { lat: 19.076, lon: 72.8777, label: 'Mumbai, Maharashtra, India', timezone: 'Asia/Kolkata', aliases: ['mumbai', 'bombay', 'মুম্বাই', 'मुंबई'] },
  { lat: 12.9716, lon: 77.5946, label: 'Bengaluru, Karnataka, India', timezone: 'Asia/Kolkata', aliases: ['bengaluru', 'bangalore', 'বেঙ্গালুরু', 'ব্যাঙ্গালোর', 'बेंगलुरु', 'बंगलौर'] },
  { lat: 13.0827, lon: 80.2707, label: 'Chennai, Tamil Nadu, India', timezone: 'Asia/Kolkata', aliases: ['chennai', 'madras', 'চেন্নাই', 'चेन्नई'] },
  { lat: 17.385, lon: 78.4867, label: 'Hyderabad, Telangana, India', timezone: 'Asia/Kolkata', aliases: ['hyderabad', 'হায়দরাবাদ', 'हैदराबाद'] },
  { lat: 18.5204, lon: 73.8567, label: 'Pune, Maharashtra, India', timezone: 'Asia/Kolkata', aliases: ['pune', 'পুনে', 'पुणे'] },
  { lat: 23.0225, lon: 72.5714, label: 'Ahmedabad, Gujarat, India', timezone: 'Asia/Kolkata', aliases: ['ahmedabad', 'আহমেদাবাদ', 'अहमदाबाद'] },
  { lat: 26.9124, lon: 75.7873, label: 'Jaipur, Rajasthan, India', timezone: 'Asia/Kolkata', aliases: ['jaipur', 'জয়পুর', 'जयपुर'] },
  { lat: 26.8467, lon: 80.9462, label: 'Lucknow, Uttar Pradesh, India', timezone: 'Asia/Kolkata', aliases: ['lucknow', 'লখনউ', 'लखनऊ'] },
  { lat: 25.5941, lon: 85.1376, label: 'Patna, Bihar, India', timezone: 'Asia/Kolkata', aliases: ['patna', 'পাটনা', 'पटना'] },
  { lat: 20.2961, lon: 85.8245, label: 'Bhubaneswar, Odisha, India', timezone: 'Asia/Kolkata', aliases: ['bhubaneswar', 'ভুবনেশ্বর', 'भुवनेश्वर'] },
  { lat: 19.8135, lon: 85.8312, label: 'Puri, Odisha, India', timezone: 'Asia/Kolkata', aliases: ['puri', 'পুরী', 'पुरी'] },
  { lat: 26.1445, lon: 91.7362, label: 'Guwahati, Assam, India', timezone: 'Asia/Kolkata', aliases: ['guwahati', 'গুয়াহাটি', 'गुवाहाटी'] },
  { lat: 23.8315, lon: 91.2868, label: 'Agartala, Tripura, India', timezone: 'Asia/Kolkata', aliases: ['agartala', 'আগরতলা'] },
  { lat: 23.3441, lon: 85.3096, label: 'Ranchi, Jharkhand, India', timezone: 'Asia/Kolkata', aliases: ['ranchi', 'রাঁচি', 'रांची'] },
  { lat: 22.8046, lon: 86.2029, label: 'Jamshedpur, Jharkhand, India', timezone: 'Asia/Kolkata', aliases: ['jamshedpur', 'জামশেদপুর'] },
  { lat: 25.3176, lon: 82.9739, label: 'Varanasi, Uttar Pradesh, India', timezone: 'Asia/Kolkata', aliases: ['varanasi', 'banaras', 'বারাণসী', 'वाराणसी'] },
  { lat: 28.4595, lon: 77.0266, label: 'Gurugram, Haryana, India', timezone: 'Asia/Kolkata', aliases: ['gurugram', 'gurgaon', 'গুরুগ্রাম', 'गुरुग्राम'] },
  { lat: 28.5355, lon: 77.391, label: 'Noida, Uttar Pradesh, India', timezone: 'Asia/Kolkata', aliases: ['noida', 'নয়ডা', 'नोएडा'] },
  { lat: 30.7333, lon: 76.7794, label: 'Chandigarh, India', timezone: 'Asia/Kolkata', aliases: ['chandigarh', 'চণ্ডীগড়', 'चंडीगढ़'] },
  { lat: 22.7196, lon: 75.8577, label: 'Indore, Madhya Pradesh, India', timezone: 'Asia/Kolkata', aliases: ['indore', 'ইন্দোর', 'इंदौर'] },
  { lat: 23.2599, lon: 77.4126, label: 'Bhopal, Madhya Pradesh, India', timezone: 'Asia/Kolkata', aliases: ['bhopal', 'ভোপাল', 'भोपाल'] },
  { lat: 21.1458, lon: 79.0882, label: 'Nagpur, Maharashtra, India', timezone: 'Asia/Kolkata', aliases: ['nagpur', 'নাগপুর', 'नागपुर'] },
  { lat: 21.1702, lon: 72.8311, label: 'Surat, Gujarat, India', timezone: 'Asia/Kolkata', aliases: ['surat', 'সুরাট', 'सूरत'] },
  { lat: 9.9312, lon: 76.2673, label: 'Kochi, Kerala, India', timezone: 'Asia/Kolkata', aliases: ['kochi', 'cochin', 'কোচি', 'कोच्चि'] },
  { lat: 15.2993, lon: 74.124, label: 'Goa, India', timezone: 'Asia/Kolkata', aliases: ['goa', 'panaji', 'গোয়া', 'गोवा'] },
  { lat: 34.0837, lon: 74.7973, label: 'Srinagar, Jammu and Kashmir, India', timezone: 'Asia/Kolkata', aliases: ['srinagar', 'শ্রীনগর', 'श्रीनगर'] },
  { lat: 31.1048, lon: 77.1734, label: 'Shimla, Himachal Pradesh, India', timezone: 'Asia/Kolkata', aliases: ['shimla', 'সিমলা', 'शिमला'] },

  // ---- Bangladesh & Global Major Hubs ----
  { lat: 23.8103, lon: 90.4125, label: 'Dhaka, Bangladesh', timezone: 'Asia/Dhaka', aliases: ['dhaka', 'ঢাকা', 'ढाका'] },
  { lat: 22.3569, lon: 91.7832, label: 'Chattogram, Bangladesh', timezone: 'Asia/Dhaka', aliases: ['chattogram', 'chittagong', 'চট্টগ্রাম'] },
  { lat: 24.8949, lon: 91.8687, label: 'Sylhet, Bangladesh', timezone: 'Asia/Dhaka', aliases: ['sylhet', 'সিলেট'] },
  { lat: 22.8456, lon: 89.5403, label: 'Khulna, Bangladesh', timezone: 'Asia/Dhaka', aliases: ['khulna', 'খুলনা'] },
  { lat: 24.3745, lon: 88.6042, label: 'Rajshahi, Bangladesh', timezone: 'Asia/Dhaka', aliases: ['rajshahi', 'রাজশাহী'] },
  { lat: 51.5074, lon: -0.1278, label: 'London, United Kingdom', timezone: 'Europe/London', aliases: ['london', 'লন্ডন', 'लंदन'] },
  { lat: 40.7128, lon: -74.006, label: 'New York, United States', timezone: 'America/New_York', aliases: ['new york', 'nyc', 'নিউ ইয়র্ক', 'न्यूयॉर्क'] },
  { lat: 37.7749, lon: -122.4194, label: 'San Francisco, California, United States', timezone: 'America/Los_Angeles', aliases: ['san francisco', 'sf'] },
  { lat: 35.6762, lon: 139.6503, label: 'Tokyo, Japan', timezone: 'Asia/Tokyo', aliases: ['tokyo', 'টোকিও', 'टोक्यो'] },
  { lat: 1.3521, lon: 103.8198, label: 'Singapore', timezone: 'Asia/Singapore', aliases: ['singapore', 'সিঙ্গাপুর', 'सिंगापुर'] },
  { lat: 25.2048, lon: 55.2708, label: 'Dubai, United Arab Emirates', timezone: 'Asia/Dubai', aliases: ['dubai', 'দুবাই', 'दुबई'] },
  { lat: 48.8566, lon: 2.3522, label: 'Paris, France', timezone: 'Europe/Paris', aliases: ['paris', 'প্যারিস', 'पेरिस'] },
  { lat: -33.8688, lon: 151.2093, label: 'Sydney, Australia', timezone: 'Australia/Sydney', aliases: ['sydney', 'সিডনি', 'सिडनी'] },
  { lat: 43.6532, lon: -79.3832, label: 'Toronto, Canada', timezone: 'America/Toronto', aliases: ['toronto', 'টরন্টো'] },
];

const ALIAS_INDEX = new Map();
for (const entry of PLACE_ALIASES) {
  for (const a of entry.aliases) ALIAS_INDEX.set(a.toLowerCase(), entry);
}

/** Fast lookup of multilingual city/district/locality aliases (strips trailing Bengali/Hindi locatives like "-এ", "তে"). */
export function lookupLocalPlace(rawQuery) {
  const clean = String(rawQuery || '')
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  if (!clean) return null;
  if (ALIAS_INDEX.has(clean)) {
    const { lat, lon, label, timezone } = ALIAS_INDEX.get(clean);
    return { lat, lon, label, timezone };
  }
  // Handle "Barasat, West Bengal" or "Kolkata, India" when the qualifier matches the entry's label.
  const parts = clean.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2) {
    const primary = ALIAS_INDEX.get(parts[0]);
    if (primary) {
      const qual = parts.slice(1).join(' ');
      if (primary.label.toLowerCase().includes(qual) || qual.split(/\s+/).every((w) => primary.label.toLowerCase().includes(w))) {
        const { lat, lon, label, timezone } = primary;
        return { lat, lon, label, timezone };
      }
    }
  }
  // Strip Bengali/Hindi postpositions if attached ("কলকাতায়" -> "কলকাতা", "বারাসাতে" -> "বারাসাত")
  const stripped = clean.replace(/(?:য়|য়ে|তে|এর|ে)$/u, '');
  if (stripped && stripped !== clean && ALIAS_INDEX.has(stripped)) {
    const { lat, lon, label, timezone } = ALIAS_INDEX.get(stripped);
    return { lat, lon, label, timezone };
  }
  return null;
}

export function aqiCategory(usAqi) {
  const v = Number(usAqi);
  if (!Number.isFinite(v)) return '';
  if (v <= 50) return 'Good';
  if (v <= 100) return 'Moderate';
  if (v <= 150) return 'Unhealthy for sensitive groups';
  if (v <= 200) return 'Unhealthy';
  if (v <= 300) return 'Very unhealthy';
  return 'Hazardous';
}

export function uvCategory(uv) {
  const v = Number(uv);
  if (!Number.isFinite(v)) return '';
  if (v < 3) return 'Low';
  if (v < 6) return 'Moderate';
  if (v < 8) return 'High';
  if (v < 11) return 'Very high';
  return 'Extreme';
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
export function compassDirection(deg) {
  const n = Number(deg);
  if (!Number.isFinite(n)) return '';
  return COMPASS[Math.round((((n % 360) + 360) % 360) / 45) % 8];
}
