/**
 * Picks the words worth emphasising in a caption line, without any model:
 * function words are skipped (English and the common romanized Hindi ones),
 * longer words, numbers, shouted words and the word that ends a sentence score
 * higher. Deterministic, so the preview and the export always agree.
 */
const STOP = new Set(`a an the and or but so if then than that this these those is are was were be been being am do does did done have has had having
i you he she it we they me my your his her its our their them us him who whom whose what which when where why how
to of in on at by for with from up down out off over under into onto about as not no yes can could will would shall should may might must
just very really also too only even still again there here now ever never always some any all each every both few more most much many such own same
im ive id dont doesnt didnt cant wont isnt arent wasnt youre theyre thats its lets gonna wanna gotta like yeah okay ok oh um uh
hai hain tha thi the ho hota hoti hote hua hui hue kar karo karna karte karta karti kiya kiye ki ka ke ko se me mein par pe aur ya lekin toh to bhi hi na nahi nahin
mai main mera meri mere tum tumhara aap aapka aapko aapke hum humara yeh ye woh wo vo is us in un kya kyu kyun kaise kab kahan jo jab tab ab phir fir bas
ek do koi kuch sab bahut ho gaya gayi gaye raha rahi rahe wala wali wale liye saath tak agar matlab ne hoga hogi honge`.split(/\s+/));

const bare = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');

/** A score for one word; 0 means "never emphasise". */
export function keywordScore(text, { last = false } = {}) {
  const raw = String(text || '');
  const w = bare(raw);
  if (!w || STOP.has(w)) return 0;
  const letters = [...w].length;
  if (letters < 3 && !/\d/.test(w)) return 0;
  let score = Math.min(letters, 10) / 10; // longer words carry more meaning
  if (/\d/.test(w)) score += 0.6;
  if (/[!?]/.test(raw)) score += 0.35;
  if (letters > 2 && raw === raw.toUpperCase() && raw !== raw.toLowerCase()) score += 0.4; // SHOUTED
  if (last) score += 0.15;
  return score;
}

/**
 * Index of the word to emphasise in `words` ([{text}]), or -1 when none
 * stands out. `min` is the lowest score that counts.
 */
export function pickKeyword(words, { min = 0.45 } = {}) {
  let best = -1, top = min;
  (words || []).forEach((w, i) => {
    const s = keywordScore(w.text, { last: i === words.length - 1 });
    if (s > top) { top = s; best = i; }
  });
  return best;
}
