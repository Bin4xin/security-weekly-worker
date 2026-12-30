export const SUMMARY_LIMITS = {
  source: 500,
  markdown: 200,
  pdfLines: 4,
} as const;

const ELLIPSIS = "……";

/** Truncate at a sentence or word boundary, preserving whole Unicode characters. */
export function truncateSummary(input: string, maxChars: number): string {
  const text = input.trim();
  const chars = Array.from(text);
  const limit = Math.max(0, Math.floor(maxChars));
  if (chars.length <= limit) return text;
  if (limit <= ELLIPSIS.length) return ELLIPSIS.slice(0, limit);

  const contentLimit = limit - ELLIPSIS.length;
  const prefix = chars.slice(0, contentLimit);
  let sentenceEnd = -1;

  for (let i = 0; i < prefix.length; i++) {
    const char = prefix[i]!;
    if (/[。！？]/.test(char)) {
      sentenceEnd = i;
    } else if (/[.!?]/.test(char) && (i + 1 === chars.length || /\s/.test(chars[i + 1]!))) {
      sentenceEnd = i;
    }
  }
  if (sentenceEnd >= 0) return prefix.slice(0, sentenceEnd + 1).join("").trimEnd();

  let wordEnd = -1;
  for (let i = prefix.length - 1; i >= 0; i--) {
    if (/\s/.test(prefix[i]!)) {
      wordEnd = i;
      break;
    }
  }
  if (wordEnd >= 0) {
    return `${prefix.slice(0, wordEnd).join("").trimEnd()}${ELLIPSIS}`;
  }

  let safeEnd = prefix.length;
  while (
    safeEnd > 0 &&
    /[\p{L}\p{N}_]/u.test(prefix[safeEnd - 1]!) &&
    safeEnd < chars.length &&
    /[\p{L}\p{N}_]/u.test(chars[safeEnd]!)
  ) {
    safeEnd--;
  }
  return `${prefix.slice(0, safeEnd).join("").trimEnd()}${ELLIPSIS}`;
}
