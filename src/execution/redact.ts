const MASK = '[REDACTED]';

/** Defense in depth, not a detector for arbitrary encodings or child-generated secrets.
 * Callers must provide runtime secrets not present in the allowlisted environment.
 */
export function redact(text: string, secrets: string[]): string {
  const spans: { start: number; end: number }[] = [];
  const variants = new Set<string>();
  for (const secret of secrets) {
    if (!secret) continue;
    variants.add(secret);
    variants.add(encodeURIComponent(secret));
    variants.add(JSON.stringify(secret).slice(1, -1));
  }
  // Every matcher reads the original text: masking one secret must not destroy
  // another match's credential introducer, marker, or overlapping literal.
  for (const value of variants) {
    let start = text.indexOf(value);
    while (start !== -1) {
      spans.push({ start, end: start + value.length });
      start = text.indexOf(value, start + 1); // Include self-overlapping occurrences.
    }
  }
  const patterns = [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
    // Withhold whole URLs, including username, password, database name and query parameters.
    /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi,
    /(\bBearer\s+)[^\s"',;]+/gi,
    /(["']?(?:password|passwd|pwd|secret|(?:access[_-]?|refresh[_-]?|api[_-]?)?token|api[_-]?key|client[_-]?secret|database[_-]?url)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;&]+)/gi,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      // Bearer/assignment introducers are safe unless a known span covers them.
      spans.push({ start: match.index + (match[1]?.length ?? 0), end: match.index + match[0].length });
    }
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: typeof spans = [];
  for (const span of spans) {
    const previous = merged[merged.length - 1];
    if (previous && span.start <= previous.end) previous.end = Math.max(previous.end, span.end);
    else merged.push({ ...span });
  }
  const parts: string[] = [];
  let cursor = 0;
  for (const span of merged) {
    parts.push(text.slice(cursor, span.start), MASK);
    cursor = span.end;
  }
  parts.push(text.slice(cursor));
  return parts.join('');
}
