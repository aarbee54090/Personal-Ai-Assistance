// Sentence splitting that doesn't break on "U.S.", "Mr.", "Jan." etc. A
// sentence ends at . ! or ? followed by whitespace and a capital letter,
// digit or opening quote -- unless the word before is an abbreviation.

const ABBREVIATION = /(?:\b[A-Z]|\b(?:Mr|Mrs|Ms|Dr|St|Jr|Sr|vs|etc|Inc|Ltd|Co|Corp|No|Gov|Sen|Rep|Gen|Lt|Col|Capt|Prof|Jan|Feb|Mar|Apr|Aug|Sep|Sept|Oct|Nov|Dec))\.$/;
const SENTENCE_END = /[.!?]+["'”’)]?(?=\s+["'“‘(]?[A-Z0-9]|\s*$)/g;

function splitSentences(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  const sentences = [];
  let start = 0;
  let m;
  SENTENCE_END.lastIndex = 0;
  while ((m = SENTENCE_END.exec(t))) {
    const end = m.index + m[0].length;
    if (m[0][0] === '.' && ABBREVIATION.test(t.slice(start, m.index + 1))) continue;
    sentences.push(t.slice(start, end).trim());
    start = end;
  }
  if (start < t.length) sentences.push(t.slice(start).trim());
  return sentences.filter(Boolean);
}

function firstSentences(text, count) {
  return splitSentences(text).slice(0, count).join(' ');
}

module.exports = { splitSentences, firstSentences };
