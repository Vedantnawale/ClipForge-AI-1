/**
 * Devanagari -> Latin romanization in everyday "Hinglish" spelling.
 *
 *   तो अगर तुम को प्रोब्लम लगरी है  ->  To agar tum ko problem lagri hai
 *   मैंने आपको बताया था कि this feature कैसे काम करता है
 *                                   ->  Maine aapko bataya tha ki this feature kaise kaam karta hai
 *
 * Rules (deterministic, no ML):
 *  - consonant + matra mapping with short Hinglish vowels (i, u, e, o, ai, au; "aa" inside a
 *    word, "a" at the end: bataya, tha, kya)
 *  - inherent-vowel (schwa) deletion at word end and in the VC_CV position (aapko, lagti, kamra)
 *  - anusvara -> m before labials, n elsewhere; "nn" from anusvara+न collapses (maine)
 *  - English loanwords written in Devanagari are mapped to their English spelling through a
 *    phonetic-key dictionary (प्रोब्लम -> problem, वीडियो -> video, फीचर -> feature)
 *  - Latin text is passed through untouched, so code-switched sentences keep their English words
 *  - first letter of each segment is capitalised
 *
 * It is a transliteration, not a translation, and it is approximate by nature.
 */

const INDEP_VOWELS = { 'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'i', 'उ': 'u', 'ऊ': 'u', 'ऋ': 'ri', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ऑ': 'o', 'ऍ': 'e', 'ऎ': 'e', 'ऒ': 'o' };
const MATRAS = { 'ा': 'aa', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u', 'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ॅ': 'e', 'ॆ': 'e', 'ॊ': 'o' };
const CONSONANTS = {
  'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'ng',
  'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'n',
  'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n',
  'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
  'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm',
  'य': 'y', 'र': 'r', 'ल': 'l', 'ळ': 'l', 'व': 'v', 'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h',
  'क़': 'q', 'ख़': 'kh', 'ग़': 'g', 'ज़': 'z', 'ड़': 'r', 'ढ़': 'rh', 'फ़': 'f', 'य़': 'y',
};
const NUKTA_FORMS = { 'क': 'q', 'ख': 'kh', 'ग': 'g', 'ज': 'z', 'ड': 'r', 'ढ': 'rh', 'फ': 'f', 'य': 'y' };
const VIRAMA = '्', NUKTA = '़', ANUSVARA = 'ं', CHANDRABINDU = 'ँ', VISARGA = 'ः', AVAGRAHA = 'ऽ';
const DIGITS = { '०': '0', '१': '1', '२': '2', '३': '3', '४': '4', '५': '5', '६': '6', '७': '7', '८': '8', '९': '9' };
const LABIAL = new Set(['p', 'b', 'm', 'ph', 'bh', 'f']);

const DEVANAGARI_RE = /[ऀ-ॿ]/;
export function hasDevanagari(text) { return DEVANAGARI_RE.test(text || ''); }

/* ------------------------------------------------------------------ */
/* Syllable analysis                                                   */
/* ------------------------------------------------------------------ */

/**
 * Converts one Devanagari word into a list of units:
 *   { c: 'k', v: 'a' | 'aa' | ... | null, inherent: true|false, nasal: 'n'|'m'|'' }
 * A unit with c=null is a standalone vowel.
 */
function analyse(word) {
  const chars = [...word];
  const units = [];
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    if (CONSONANTS[ch]) {
      let c = CONSONANTS[ch];
      let j = i + 1;
      if (chars[j] === NUKTA) { c = NUKTA_FORMS[ch] || c; j += 1; }
      const unit = { c, v: null, inherent: false, nasal: '', visarga: false };
      if (chars[j] === VIRAMA) { j += 1; }
      else if (chars[j] && MATRAS[chars[j]]) { unit.v = MATRAS[chars[j]]; j += 1; }
      else { unit.v = 'a'; unit.inherent = true; }
      while (chars[j] === ANUSVARA || chars[j] === CHANDRABINDU || chars[j] === VISARGA) {
        if (chars[j] === VISARGA) unit.visarga = true; else unit.nasal = 'n';
        j += 1;
      }
      units.push(unit);
      i = j;
      continue;
    }
    if (INDEP_VOWELS[ch]) {
      const unit = { c: null, v: INDEP_VOWELS[ch], inherent: false, nasal: '', visarga: false };
      let j = i + 1;
      while (chars[j] === ANUSVARA || chars[j] === CHANDRABINDU || chars[j] === VISARGA) {
        if (chars[j] === VISARGA) unit.visarga = true; else unit.nasal = 'n';
        j += 1;
      }
      units.push(unit);
      i = j;
      continue;
    }
    if (MATRAS[ch]) {
      // A matra with no consonant before it (malformed ASR output): treat as a plain vowel.
      const last = units[units.length - 1];
      if (last && last.raw === undefined && last.v === null) { last.v = MATRAS[ch]; } else { units.push({ c: null, v: MATRAS[ch], inherent: false, nasal: '', visarga: false }); }
      i += 1;
      continue;
    }
    if (DIGITS[ch]) { units.push({ raw: DIGITS[ch] }); i += 1; continue; }
    if (ch === '।' || ch === '॥') { units.push({ raw: '.' }); i += 1; continue; }
    if (ch === VIRAMA || ch === NUKTA || ch === AVAGRAHA || ch === ANUSVARA || ch === CHANDRABINDU || ch === VISARGA) { i += 1; continue; }
    units.push({ raw: ch });
    i += 1;
  }
  return units;
}

/** Schwa deletion: word-final, and in VC_CV position (aapko, lagti, kamra, samajh). */
function applySchwaDeletion(units) {
  const n = units.length;
  const isSyl = (u) => u && u.raw === undefined;
  // Word-final inherent vowel after a consonant -> drop (if the word has more than one unit)
  for (let i = n - 1; i >= 0; i -= 1) {
    const u = units[i];
    if (!isSyl(u)) continue;
    if (u.c && u.inherent && n > 1) u.v = null;
    break;
  }
  // Medial: unit i (consonant + inherent a) with a vowel-bearing unit before and a CV unit after
  for (let i = 1; i < n - 1; i += 1) {
    const u = units[i];
    if (!isSyl(u) || !u.c || !u.inherent || u.v !== 'a') continue;
    const prev = units[i - 1], next = units[i + 1];
    if (!isSyl(prev) || !isSyl(next)) continue;
    const prevHasVowel = prev.v !== null;
    const nextIsCV = next.c && next.v !== null;
    const prevDeleted = prev.c && prev.v === null; // avoid deleting two in a row
    if (prevHasVowel && nextIsCV && !prevDeleted) u.v = null;
  }
  return units;
}

function renderUnits(units) {
  let out = '';
  const sylCount = units.filter((u) => u.raw === undefined).length;
  for (let i = 0; i < units.length; i += 1) {
    const u = units[i];
    if (u.raw !== undefined) { out += u.raw; continue; }
    const last = i === units.length - 1;
    let v = u.v || '';
    if (v === 'aa') {
      // kaam, baat, saath, aap, aaj keep "aa"; longer words use the everyday short form: bataya, chahta, jyadatar
      if (last || (u.c && sylCount > 2)) v = 'a';
    }
    let nasal = '';
    if (u.nasal) {
      const nextC = units[i + 1]?.c;
      nasal = nextC && LABIAL.has(nextC) ? 'm' : 'n';
      if (nextC === 'n' && nasal === 'n') nasal = ''; // मैंने -> maine
      if (nextC === 'm' && nasal === 'm') nasal = '';
      if (last && v === 'e') v = 'ei'; // में -> mein, दें -> dein
    }
    out += (u.c || '') + v + nasal + (u.visarga ? 'h' : '');
  }
  return out;
}

/** High-frequency words with a conventional Hinglish spelling that the rules would not produce. */
const COMMON_WORDS = {
  'यह': 'yeh', 'ये': 'ye', 'वह': 'woh', 'वो': 'wo', 'नहीं': 'nahi', 'नही': 'nahi', 'हूँ': 'hoon', 'हूं': 'hoon', 'हो': 'ho',
  'कुछ': 'kuch', 'बहुत': 'bahut', 'अच्छा': 'accha', 'अच्छी': 'acchi', 'अच्छे': 'acche', 'थोड़ा': 'thoda', 'थोड़ी': 'thodi',
  'ज़्यादा': 'zyada', 'ज्यादा': 'zyada', 'ज्यादातर': 'zyadatar', 'ज़्यादातर': 'zyadatar', 'लोग': 'log', 'लोगों': 'logon',
  'कैसे': 'kaise', 'क्यों': 'kyun', 'क्योंकि': 'kyunki', 'चाहिए': 'chahiye', 'चाहिये': 'chahiye', 'मुझे': 'mujhe',
  'तुम्हें': 'tumhe', 'तुम्हे': 'tumhe', 'उन्हें': 'unhe', 'इन्हें': 'inhe', 'इसलिए': 'isliye', 'लिए': 'liye', 'लिये': 'liye',
  'वाला': 'wala', 'वाले': 'wale', 'वाली': 'wali', 'अभी': 'abhi', 'यहाँ': 'yahan', 'यहां': 'yahan', 'वहाँ': 'wahan', 'वहां': 'wahan',
  'कहाँ': 'kahan', 'कहां': 'kahan', 'सिर्फ़': 'sirf', 'सिर्फ': 'sirf', 'फिर': 'phir', 'शुरू': 'shuru', 'शुरुआत': 'shuruaat',
  'ख़त्म': 'khatam', 'खत्म': 'khatam', 'मतलब': 'matlab', 'दोस्तों': 'doston', 'दोस्त': 'dost', 'सब': 'sab', 'सबसे': 'sabse',
  'आप': 'aap', 'हम': 'hum', 'हमें': 'humein', 'तुम': 'tum', 'मैं': 'main', 'मैंने': 'maine', 'आपको': 'aapko', 'क्या': 'kya',
  'था': 'tha', 'थी': 'thi', 'थे': 'the', 'हुआ': 'hua', 'हुई': 'hui', 'हुए': 'hue', 'है': 'hai', 'हैं': 'hain', 'और': 'aur',
  'कर': 'kar', 'करो': 'karo', 'करना': 'karna', 'करते': 'karte', 'करता': 'karta', 'करती': 'karti', 'कोई': 'koi', 'एक': 'ek',
  'दो': 'do', 'पहले': 'pehle', 'बाद': 'baad', 'साथ': 'saath', 'बिना': 'bina', 'अगर': 'agar', 'लेकिन': 'lekin', 'पर': 'par',
  'भी': 'bhi', 'ही': 'hi', 'तो': 'to', 'ना': 'na', 'न': 'na', 'व': 'va', 'आज': 'aaj', 'कल': 'kal', 'अब': 'ab', 'जब': 'jab',
  'तब': 'tab', 'कभी': 'kabhi', 'हमेशा': 'hamesha', 'ठीक': 'theek', 'सही': 'sahi', 'गलत': 'galat', 'पैसा': 'paisa', 'पैसे': 'paise',
  'दिन': 'din', 'रात': 'raat', 'समय': 'samay', 'बार': 'baar', 'चीज़': 'cheez', 'चीज': 'cheez', 'चीज़ें': 'cheezein', 'बात': 'baat',
  'बातें': 'baatein', 'वीडियो': 'video', 'चैनल': 'channel', 'प्रोब्लम': 'problem', 'प्रॉब्लम': 'problem', 'टाइम': 'time',
};

/* ------------------------------------------------------------------ */
/* English loanwords written in Devanagari                             */
/* ------------------------------------------------------------------ */

const LOANWORDS = [
  'problem', 'feature', 'video', 'audio', 'phone', 'mobile', 'computer', 'laptop', 'system', 'software', 'hardware', 'internet',
  'online', 'offline', 'website', 'app', 'application', 'update', 'download', 'upload', 'file', 'folder', 'screen', 'camera',
  'photo', 'picture', 'image', 'message', 'email', 'password', 'account', 'login', 'logout', 'setting', 'settings', 'option',
  'options', 'button', 'click', 'link', 'share', 'subscribe', 'channel', 'comment', 'comments', 'like', 'follow', 'followers',
  'content', 'creator', 'editor', 'edit', 'editing', 'record', 'recording', 'clip', 'clips', 'reel', 'reels', 'short', 'shorts',
  'story', 'stories', 'post', 'viral', 'trend', 'trending', 'algorithm', 'business', 'company', 'office', 'manager', 'team',
  'project', 'product', 'service', 'customer', 'client', 'market', 'marketing', 'sales', 'price', 'profit', 'loss', 'money',
  'budget', 'plan', 'planning', 'goal', 'target', 'result', 'results', 'report', 'data', 'number', 'numbers', 'percent',
  'example', 'simple', 'important', 'interesting', 'serious', 'actually', 'basically', 'obviously', 'definitely', 'exactly',
  'normal', 'natural', 'special', 'different', 'difference', 'same', 'perfect', 'best', 'better', 'good', 'bad', 'nice',
  'strong', 'weak', 'fast', 'slow', 'easy', 'hard', 'difficult', 'free', 'premium', 'quality', 'quantity', 'level', 'focus',
  'motivation', 'confidence', 'energy', 'power', 'control', 'balance', 'health', 'fitness', 'exercise', 'diet', 'doctor',
  'medicine', 'hospital', 'school', 'college', 'university', 'student', 'teacher', 'class', 'course', 'lesson', 'exam', 'study',
  'book', 'notes', 'paper', 'pen', 'table', 'chair', 'room', 'house', 'home', 'family', 'friend', 'friends', 'party', 'wedding',
  'birthday', 'holiday', 'trip', 'travel', 'hotel', 'ticket', 'train', 'bus', 'car', 'bike', 'road', 'traffic', 'city',
  'village', 'country', 'world', 'government', 'police', 'law', 'rule', 'rules', 'time', 'minute', 'minutes', 'hour', 'hours',
  'day', 'week', 'month', 'year', 'morning', 'evening', 'night', 'today', 'tomorrow', 'start', 'stop', 'finish', 'complete',
  'continue', 'change', 'try', 'use', 'help', 'support', 'question', 'answer', 'idea', 'ideas', 'tip', 'tips', 'trick', 'tricks',
  'secret', 'story', 'topic', 'point', 'points', 'step', 'steps', 'process', 'method', 'technique', 'strategy', 'mistake',
  'mistakes', 'success', 'failure', 'experience', 'opportunity', 'chance', 'future', 'career', 'job', 'interview', 'salary',
  'income', 'investment', 'invest', 'stock', 'bank', 'loan', 'credit', 'card', 'payment', 'cash', 'shopping', 'offer',
  'discount', 'brand', 'design', 'style', 'fashion', 'music', 'song', 'movie', 'film', 'actor', 'cricket', 'match', 'game',
  'games', 'player', 'score', 'win', 'lose', 'ready', 'sorry', 'thanks', 'thank', 'please', 'welcome', 'hello', 'bye', 'okay',
  'fine', 'cool', 'super', 'great', 'amazing', 'awesome', 'funny', 'crazy', 'boring', 'tension', 'relax', 'enjoy', 'fun',
  'love', 'life', 'lifestyle', 'personal', 'professional', 'public', 'private', 'social', 'media', 'news', 'viewer', 'viewers',
  'audience', 'live', 'stream', 'microphone', 'mic', 'speaker', 'light', 'lighting', 'frame', 'shot', 'scene', 'script',
  'caption', 'captions', 'subtitle', 'subtitles', 'language', 'english', 'hindi', 'google', 'youtube', 'instagram', 'facebook',
  'whatsapp', 'twitter', 'linkedin', 'chatgpt', 'ai', 'robot', 'machine', 'technology', 'tech', 'science', 'engineer',
  'engineering', 'developer', 'development', 'code', 'coding', 'programming', 'website', 'server', 'database', 'cloud', 'network',
  'connection', 'signal', 'battery', 'charge', 'charger', 'speed', 'performance', 'memory', 'storage', 'version', 'model',
];

const LOANWORD_ALIASES = {
  // romanized-Devanagari spelling -> English
  problam: 'problem', prablam: 'problem', problem: 'problem', fichar: 'feature', phichar: 'feature', vidiyo: 'video', vidio: 'video',
  odiyo: 'audio', phon: 'phone', fon: 'phone', mobail: 'mobile', kampyutar: 'computer', kampyootar: 'computer', laptop: 'laptop',
  sistam: 'system', saftveyar: 'software', intarnet: 'internet', onlain: 'online', oflain: 'offline', vebsait: 'website',
  aipp: 'app', apdet: 'update', daunlod: 'download', aplod: 'upload', fail: 'file', skrin: 'screen', kaimra: 'camera', kemra: 'camera',
  foto: 'photo', mesej: 'message', imel: 'email', pasvard: 'password', akaunt: 'account', login: 'login', seting: 'setting',
  opshan: 'option', batan: 'button', klik: 'click', link: 'link', sheyar: 'share', sabskraib: 'subscribe', sabsakraib: 'subscribe', chainal: 'channel',
  kament: 'comment', laik: 'like', folo: 'follow', kantent: 'content', krietar: 'creator', edit: 'edit', rikord: 'record',
  klip: 'clip', ril: 'reel', shart: 'short', stori: 'story', post: 'post', vairal: 'viral', trend: 'trend', biznes: 'business',
  kampani: 'company', ofis: 'office', mainejar: 'manager', tim: 'team', projekt: 'project', prodakt: 'product', sarvis: 'service',
  kastamar: 'customer', klaint: 'client', market: 'market', marketing: 'marketing', prais: 'price', profit: 'profit', mani: 'money',
  bajat: 'budget', plan: 'plan', gol: 'goal', target: 'target', rijalt: 'result', riport: 'report', deta: 'data', nambar: 'number',
  parsent: 'percent', egjampal: 'example', simpal: 'simple', important: 'important', intresting: 'interesting', siriyas: 'serious',
  akchuali: 'actually', besikali: 'basically', normal: 'normal', speshal: 'special', difrent: 'different', sem: 'same',
  parphekt: 'perfect', best: 'best', betar: 'better', gud: 'good', baid: 'bad', nais: 'nice', strong: 'strong', fast: 'fast',
  slo: 'slow', iji: 'easy', hard: 'hard', fri: 'free', kvaliti: 'quality', leval: 'level', fokas: 'focus', motiveshan: 'motivation',
  kanfidens: 'confidence', enarji: 'energy', pavar: 'power', kantrol: 'control', helth: 'health', fitnes: 'fitness', daiet: 'diet',
  doktar: 'doctor', skool: 'school', skul: 'school', kolej: 'college', stoodent: 'student', tichar: 'teacher', klaas: 'class',
  kors: 'course', egjaam: 'exam', stadi: 'study', buk: 'book', nots: 'notes', pepar: 'paper', tebal: 'table', rum: 'room',
  haus: 'house', hom: 'home', faimili: 'family', frend: 'friend', parti: 'party', trip: 'trip', hotal: 'hotel', tikat: 'ticket',
  tren: 'train', bas: 'bus', kaar: 'car', baik: 'bike', rod: 'road', traifik: 'traffic', siti: 'city', taim: 'time', minat: 'minute',
  avar: 'hour', de: 'day', vik: 'week', manth: 'month', iyar: 'year', morning: 'morning', ivning: 'evening', nait: 'night',
  start: 'start', stop: 'stop', finish: 'finish', kamplit: 'complete', kantinyu: 'continue', chenj: 'change', trai: 'try',
  yuz: 'use', help: 'help', saport: 'support', kveshchan: 'question', aansar: 'answer', aidiya: 'idea', tip: 'tip', trik: 'trick',
  sikret: 'secret', topik: 'topic', point: 'point', step: 'step', proses: 'process', methad: 'method', strateji: 'strategy',
  mistek: 'mistake', sakses: 'success', eksperiens: 'experience', chans: 'chance', fyuchar: 'future', kariyar: 'career', job: 'job',
  intarvyu: 'interview', sailri: 'salary', inkam: 'income', investment: 'investment', bank: 'bank', lon: 'loan', kard: 'card',
  pement: 'payment', kaish: 'cash', shoping: 'shopping', ofar: 'offer', diskaunt: 'discount', brand: 'brand', dizain: 'design',
  stail: 'style', myujik: 'music', song: 'song', muvi: 'movie', film: 'film', kriket: 'cricket', maich: 'match', gem: 'game',
  pleyar: 'player', skor: 'score', redi: 'ready', sori: 'sorry', thainks: 'thanks', pliz: 'please', velkam: 'welcome', helo: 'hello',
  bai: 'bye', oke: 'okay', ok: 'ok', fain: 'fine', kul: 'cool', supar: 'super', gret: 'great', amejing: 'amazing', osam: 'awesome',
  fani: 'funny', krezi: 'crazy', boring: 'boring', tenshan: 'tension', rilaiks: 'relax', enjoy: 'enjoy', fan: 'fun', lav: 'love',
  laif: 'life', parsanal: 'personal', profeshanal: 'professional', soshal: 'social', midiya: 'media', nyuz: 'news', vyuar: 'viewer',
  odiens: 'audience', laiv: 'live', maik: 'mic', spikar: 'speaker', lait: 'light', frem: 'frame', shot: 'shot', sin: 'scene',
  skript: 'script', kaipshan: 'caption', sabtaital: 'subtitle', laingvej: 'language', inglish: 'english', hindi: 'hindi',
  gugal: 'google', yutyub: 'youtube', instagram: 'instagram', fesbuk: 'facebook', vhatsaip: 'whatsapp', tvitar: 'twitter',
  teknoloji: 'technology', tek: 'tech', sains: 'science', injiniyar: 'engineer', develapar: 'developer', kod: 'code', koding: 'coding',
  sarvar: 'server', detabes: 'database', klaud: 'cloud', netvark: 'network', kanekshan: 'connection', signal: 'signal',
  baitri: 'battery', charj: 'charge', chaarjar: 'charger', spid: 'speed', parformens: 'performance', memori: 'memory', storej: 'storage',
  varjan: 'version', modal: 'model', aktar: 'actor', govarnment: 'government', polis: 'police', rul: 'rule', ansar: 'answer',
  // English words as Devanagari-speaking models usually spell them (competition, important, discuss ...)
  bild: 'build', skroling: 'scrolling', skrol: 'scroll', bikaming: 'becoming', rilais: 'realise', rilaij: 'realise', rilaiseshan: 'realisation',
  mediya: 'media', daulod: 'download', avernes: 'awareness', avearnes: 'awareness', distraktars: 'distractors', distraktaraj: 'distractors', distraktar: 'distractor', distrakt: 'distract', distraktad: 'distracted', distraiktad: 'distracted', adiktat: 'addicted', aadiktat: 'addicted', figraat: 'figure out',
  akauntebiliti: 'accountability', aporchyuniti: 'opportunity', atenshan: 'attention', bailens: 'balance', besikli: 'basically', biliyan: 'billion', 
  bodi: 'body', bos: 'boss', bren: 'brain', buks: 'books', byutiphul: 'beautiful', chailenj: 'challenge', chailenjes: 'challenges', chek: 'check', 
  dait: 'diet', dedlain: 'deadline', dephinetli: 'definitely', devlapment: 'development', digri: 'degree', diphikalt: 'difficult', diphrens: 
  'difference', dipreshan: 'depression', disijan: 'decision', disiplin: 'discipline', diskas: 'discuss', distraikshan: 'distraction', dolar: 'dollar', 
  drim: 'dream', edvais: 'advice', egjaiktali: 'exactly', egjams: 'exams', ejukeshan: 'education', ekchuali: 'actually', eksapiriyans: 'experience', 
  eksarsaij: 'exercise', ekshan: 'action', emploi: 'employee', engjayti: 'anxiety', entraprenyor: 'entrepreneur', envayranment: 'environment', episod: 
  'episode', eplikeshan: 'application', espeshli: 'especially', gaid: 'guide', gavarnament: 'government', gest: 'guest', groth: 'growth', haibit: 
  'habit', haibits: 'habits', hardavark: 'hardwork', hart: 'heart', hasal: 'hustle', hyuman: 'human', ikonomi: 'economy', imoshan: 'emotion', imoshnal: 
  'emotional', importent: 'important', impruvment: 'improvement', indastri: 'industry', indiya: 'india', inphormeshan: 'information', intranet: 
  'internet', intravyu: 'interview', investament: 'investment', investar: 'investor', ishyu: 'issue', janrali: 'generally', jarni: 'journey', kalchar: 
  'culture', kampatishan: 'competition', kamphartebal: 'comfortable', kampni: 'company', kamptishan: 'competition', kamyunikeshan: 'communication', 
  kamyuniti: 'community', kansantreshan: 'concentration', kansistensi: 'consistency', kantri: 'country', kastamars: 'customers', koch: 'coach', 
  kompatishan: 'competition', kompitishan: 'competition', kompleks: 'complex', kompliketed: 'complicated', konphidens: 'confidence', krietiv: 
  'creative', krietiviti: 'creativity', laiphastail: 'lifestyle', larning: 'learning', larn: 'learn', litrali: 'literally', maind: 'mind', maindset: 
  'mindset', mebi: 'maybe', mediteshan: 'meditation', mentar: 'mentor', miliyan: 'million', mishan: 'mission', miting: 'meeting', negetiv: 'negative', 
  nevar: 'never', nolej: 'knowledge', obviysali: 'obviously', odiyans: 'audience', olredi: 'already', olvej: 'always', onestali: 'honestly', 
  oparchyuniti: 'opportunity', paishan: 'passion', paisiv: 'passive', parpas: 'purpose', parsanailiti: 'personality', parsan: 'person', partanar: 
  'partner', perents: 'parents', phaikt: 'fact', phainli: 'finally', phaintastik: 'fantastic', phaundar: 'founder', pheliyar: 'failure', phidbaik: 
  'feedback', phijikal: 'physical', philing: 'feeling', pholoars: 'followers', phrends: 'friends', pipal: 'people', podkast: 'podcast', pojitiv: 
  'positive', politiks: 'politics', praiktis: 'practice', prayoriti: 'priority', prejenteshan: 'presentation', preshar: 'pressure', probebli: 
  'probably', problams: 'problems', prodaktiviti: 'productivity', raiting: 'writing', riding: 'reading', rijan: 'reason', rijyume: 'resume', rileshan: 
  'relation', rileshnaship: 'relationship', ripit: 'repeat', risarch: 'research', risponsibiliti: 'responsibility', riyli: 'really', rutin: 'routine', 
  sajeshan: 'suggestion', sekand: 'second', selph: 'self', selri: 'salary', sels: 'sales', seving: 'saving', sevings: 'savings', shedyul: 'schedule', 
  sho: 'show', sichueshan: 'situation', siriysali: 'seriously', skil: 'skill', skils: 'skills', slip: 'sleep', solyushan: 'solution', sophtaveyar: 
  'software', sosaiti: 'society', speshli: 'specially', staindard: 'standard', startaap: 'startup', stragal: 'struggle', straiteji: 'strategy', stres: 
  'stress', tailent: 'talent', teknik: 'technique', thainkyu: 'thankyou', thots: 'thoughts', thot: 'thought', trening: 'training', vandraphul: 
  'wonderful', varking: 'working', vark: 'work', varld: 'world', vet: 'wait', vidiyoj: 'videos', vijan: 'vision', vyuars: 'viewers', vyuj: 'views', 
  yunivarsiti: 'university',
};

/** Hindi words whose phonetic key collides with an English word; never map these. */
const NEVER_MAP = new Set(['kar', 'karo', 'kare', 'karna', 'karte', 'karta', 'karti', 'kal', 'bas', 'baat', 'ban', 'bin', 'din', 'dil', 'dost', 'pas', 'paas', 'sab', 'sach', 'mat', 'man', 'maan', 'tab', 'tak', 'to', 'tum', 'yeh', 'woh', 'vo', 'hai', 'hain', 'ho', 'hum', 'ham', 'fir', 'phir', 'par', 'per', 'se', 'ke', 'ki', 'ka', 'ko', 'me', 'mein', 'na', 'nahi', 'kya', 'kyun', 'kab', 'koi', 'kuch', 'bahut', 'bohot', 'thik', 'theek', 'log', 'lag', 'lagta', 'lagti', 'raha', 'rahi', 'rahe', 'gaya', 'gayi', 'gaye', 'aaya', 'aayi', 'aaye', 'bata', 'bano', 'bana', 'chal', 'chalo', 'pata', 'mera', 'meri', 'tera', 'teri', 'apna', 'apni', 'uska', 'uski', 'saath', 'sath', 'sabse', 'sare', 'sara', 'bhai', 'bhi', 'abhi', 'kahi', 'kahin', 'yahan', 'wahan', 'vahan', 'jab', 'tab', 'agar', 'magar', 'lekin', 'aur', 'ya', 'ek', 'do', 'tin', 'teen', 'char', 'paanch', 'panch', 'das', 'sau', 'der', 'dar', 'ghar', 'kaam', 'kam', 'naam', 'nam', 'dekh', 'dekho', 'suno', 'bol', 'bolo', 'mil', 'milo', 'le', 'lo', 'de', 'do', 'ja', 'jao', 'aa', 'aao', 'ho', 'hua', 'hui', 'hue', 'tha', 'thi', 'the', 'rahega', 'rahegi', 'hoga', 'hogi', 'honge', 'kare', 'karenge', 'karega', 'karegi', 'liye', 'wale', 'vale', 'wala', 'vala', 'wali', 'vali', 'matlab', 'samajh', 'samjho', 'pura', 'poora', 'khatam', 'shuru', 'tarah', 'tarike', 'tarika', 'baar', 'bar', 'jyada', 'zyada', 'thoda', 'thodi', 'kitna', 'kitni', 'kaise', 'kaisa', 'kaisi', 'aise', 'aisa', 'aisi', 'waise', 'vaise', 'jaise', 'jaisa']);

/**
 * Vowel-preserving phonetic key: only spelling variants of the *same* sounds collide
 * (problam/problem, vidiyo/video), never different words (kamre/camera, batana/button).
 */
function phoneticKey(word) {
  let s = word.toLowerCase();
  s = s.replace(/ph/g, 'f').replace(/w/g, 'v').replace(/q/g, 'k').replace(/x/g, 'ks').replace(/ck/g, 'k').replace(/z/g, 'j');
  s = s.replace(/ch/g, 'C').replace(/sh/g, 'S').replace(/c/g, 'k').replace(/C/g, 'ch').replace(/S/g, 'sh');
  s = s.replace(/aa/g, 'a').replace(/ee/g, 'i').replace(/oo/g, 'u').replace(/y([^aeiou]|$)/g, 'i$1');
  s = s.replace(/(.)\1+/g, '$1');
  return s;
}

/** Romanized Hindi words the transliteration knows well (used by the spelling check to leave them alone). */
export const HINGLISH_WORDS = new Set([...Object.values(COMMON_WORDS), ...NEVER_MAP]);

const KEY_INDEX = new Map();
for (const w of LOANWORDS) { const k = phoneticKey(w); if (!KEY_INDEX.has(k)) KEY_INDEX.set(k, w); }
for (const [alias, w] of Object.entries(LOANWORD_ALIASES)) { KEY_INDEX.set(phoneticKey(alias), w); }

/** Maps a romanized token to an English spelling when it is clearly a loanword (exact key match only). */
export function loanword(token) {
  const t = token.toLowerCase();
  if (t.length < 3 || NEVER_MAP.has(t)) return null;
  if (LOANWORD_ALIASES[t]) return LOANWORD_ALIASES[t];
  const key = phoneticKey(t);
  if (key.length < 3) return null;
  return KEY_INDEX.get(key) || null;
}

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

export function romanizeWord(word) {
  if (!hasDevanagari(word)) return word;
  const common = COMMON_WORDS[word];
  if (common) return common;
  const units = applySchwaDeletion(analyse(word));
  const latin = renderUnits(units);
  const m = /^([a-z]+)(.*)$/i.exec(latin);
  if (m) {
    const mapped = loanword(m[1]);
    if (mapped) return mapped + m[2];
  }
  return latin;
}

function capitalizeSentences(text) {
  return text.replace(/(^|[.!?।]\s+)([a-z])/g, (_, p, c) => p + c.toUpperCase());
}

/** Romanize only Devanagari runs; everything else (Latin words, punctuation) is untouched. */
export function romanizeDevanagari(text, { capitalize = true } = {}) {
  if (!text || !hasDevanagari(text)) return text || '';
  let out = text.replace(/[ऀ-ॿ]+/g, (run) => romanizeWord(run));
  out = out.replace(/\s+/g, ' ').trim();
  return capitalize ? capitalizeSentences(out) : out;
}

export function romanizeSegments(segments) {
  return (segments || []).map((s) => romanizeCaption(s));
}

/** Romanizes a caption/segment including its word timings (word texts are mapped one by one). */
export function romanizeCaption(seg) {
  if (!seg) return seg;
  const out = { ...seg, text: romanizeDevanagari(seg.text) };
  if (Array.isArray(seg.words) && seg.words.length) {
    out.words = seg.words.map((w) => ({ ...w, text: romanizeDevanagari(w.text, { capitalize: false }) }));
    const first = out.words[0];
    if (first?.text) out.words[0] = { ...first, text: first.text.charAt(0).toUpperCase() + first.text.slice(1) };
  }
  return out;
}
