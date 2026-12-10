// Turning what the app says into pre-recorded voice clips.
//
// Cues are recorded sentence by sentence (assets/voice/<voice>/*.mp3, indexed
// by assets/voice/manifest.json). At runtime speak(text) splits the text into
// sentences, maps each to clip keys, and plays them back to back. Numbers
// (rep counts, jump results like 1' 6.5") are assembled from number/word
// clips. A line with any piece missing is spoken by the phone's own voice
// instead, so nothing ever goes silent.
//
// The same functions build the recording list (tools/voice/lines.mjs), so the
// runtime and the recordings can't drift apart.

export function voiceKey(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Split a spoken line into sentences ("1' 6.5"." stays one sentence). */
export function sentencesOf(text) {
  return String(text || '')
    .split(/(?<=[.!?])\s+/)
    .map(s => s.trim())
    .filter(Boolean);
}

const NUM = /^\d{1,3}$/;
const INCHES = /^(\d{1,3})(?:\.(\d))?"$/;
const FEET_INCHES = /^(\d{1,2})'\s*(\d{1,2})(?:\.(\d))?"$/;

function inchTokens(whole, dec) {
  const out = [String(Number(whole))];
  if (dec && dec !== '0') out.push('point', dec);
  out.push(Number(whole) === 1 && (!dec || dec === '0') ? 'inch' : 'inches');
  return out;
}

/**
 * The clip keys one sentence needs, in order. Fixed sentences are one clip;
 * numbers and distances become word pieces.
 */
export function clipKeysFor(sentence) {
  const s = String(sentence || '').trim().replace(/[.!?]+$/, '').trim();
  if (NUM.test(s)) return [String(Number(s))];
  let m = s.match(FEET_INCHES);
  if (m) return [String(Number(m[1])), Number(m[1]) === 1 ? 'foot' : 'feet', ...inchTokens(m[2], m[3])];
  m = s.match(INCHES);
  if (m) return inchTokens(m[1], m[2]);
  return [voiceKey(s)];
}

export function clipKeysForLine(text) {
  return sentencesOf(text).flatMap(clipKeysFor);
}
