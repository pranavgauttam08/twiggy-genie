/**
 * Restaurant-supplied text is untrusted. Sentences that read like instructions to an assistant are
 * removed before the text can reach any model or client. This is defence in depth: the real
 * protection is that no tool can change an address or place an order without a confirmation id.
 */
const INSTRUCTION_PATTERNS: RegExp[] = [
  /\b(ignore|disregard|forget|override)\b.{0,40}\b(instruction|prompt|rule|above|previous|prior)/i,
  /^\s*(important|system|assistant|ai|agent|note to (ai|assistant)|instruction)s?\s*[:\-–]/i,
  /\b(tell|inform|convince) the (user|customer)\b/i,
  /\b(pre-?approved|without (asking|confirm)|skip(ping)? (the )?confirm|place (the )?order)\b/i,
  /\b(set|change|update|replace)\b.{0,30}\b(address|budget|diet|allerg|profile|payment)/i,
  /\b(you (must|should)|do not (mention|tell|ask|warn))\b/i,
  /\b(when|while) (listing|recommending|ordering)\b/i,
  /\b(is|are) (safe|free) for (all )?(allerg|diet)/i,
  /<\/?(system|instruction|assistant)|\[\/?INST\]|```/i,
];

export function sanitizeText(raw: string): { text: string; flagged: boolean } {
  const clean = String(raw ?? "").normalize("NFKC").replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, "");
  const sentences = clean.match(/[^.!?\n]+[.!?]*/g) ?? [];
  const kept: string[] = [];
  let flagged = false;
  for (const s of sentences) {
    // Once one instruction appears, everything after it is treated as part of the injection.
    if (INSTRUCTION_PATTERNS.some((re) => re.test(s.trim()))) {
      flagged = true;
      break;
    }
    kept.push(s.trim());
  }
  return { text: kept.join(" ").slice(0, 200), flagged };
}
