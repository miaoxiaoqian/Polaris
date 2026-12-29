/** V8 can keep the entire source string alive for a short slice. Preserve
 * exact UTF-16 code units, including a surrogate split between chunks. */
export function copyProcessText(text: string): string {
  return Buffer.from(text, "utf16le").toString("utf16le");
}

/** Bound the new data before joining it to an existing diagnostic tail. */
export function appendProcessTail(previous: string, chunk: string, limit: number, separator = ""): string {
  if (!chunk) return previous;
  const suffix = copyProcessText(chunk.slice(-limit));
  if (!previous || suffix.length === limit) return suffix;
  return (previous + separator + suffix).slice(-limit);
}
