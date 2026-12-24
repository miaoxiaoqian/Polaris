const normalize = (value: string) => value.normalize("NFKC").toLowerCase();

/** Local filtering only. Never rewrite a query sent to message history. */
export function keywordSearch(query: string) {
  const terms = [...new Set(normalize(query).split(/\s+/).filter(Boolean))];
  return (...fields: (string | undefined)[]) => {
    if (!terms.length) return true;
    const content = normalize(fields.join(" "));
    return terms.every(term => content.includes(term));
  };
}
