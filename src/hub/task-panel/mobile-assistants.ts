type Assistant = { id: string; name: string };

// Only compare the current channel's allowed candidates. Omit full IDs from
// replies, including short legacy IDs that happen to fit in six characters.
export function assistantLabel(bot: Assistant, allowed: readonly Assistant[]) {
  const name = bot.name.replace(/\s+/gu, " ").trim();
  const suffix = bot.id.slice(-6);
  if (bot.id.length > 6 && /^[a-zA-Z0-9_-]{6}$/u.test(suffix) &&
      allowed.some(other => other.id !== bot.id && other.name === bot.name))
    return name + " · " + suffix;
  return name;
}

const digits = "零一二三四五六七八九";
function position(raw: string) {
  const value = raw.normalize("NFKC");
  if (/^\d+$/u.test(value)) return Number(value);
  if (value === "二十") return 20;
  if (value === "十") return 10;
  if (value.length === 2 && value[0] === "十" && digits.indexOf(value[1]!) > 0)
    return 10 + digits.indexOf(value[1]!);
  return value.length === 1 ? digits.indexOf(value) : 0;
}

const courteous = /^(?:(?:请(?:你|问)?|麻烦你?)[，,\s]*)?(?:帮我\s*)?/u;

export function asksForAssistants(text: string) {
  const request = text.replace(courteous, "");
  return /^(?:\/?agents|(?:查(?:看|一下)?|看一下|看看|列出)?(?:我?有哪些(?:可用的?)?助手|助手列表|可用助手)(?:呢|吗)?)$/iu.test(request);
}

// Only an explicit assistant address can select by number. Do not normalize
// the user's actual question, which may contain code, symbols or dates.
export function numberedAssistant(text: string) {
  const request = text.replace(courteous, "");
  if (!request.startsWith("找")) return;
  const address = request.slice(1).trimStart();
  const next = /^(?:[、，,；;/／+＋&＆]\s*)?(?:(?:和|跟|与|及|还有|以及|然后|再)\s*)?(?:找\s*)?第?\s*[0-9０-９零一二两三四五六七八九十]+\s*[号个位]\s*助手/u;
  const match = /^(第\s*)?([0-9０-９零一二两三四五六七八九十]+)\s*([号个位])?\s*(.*)$/su.exec(address);
  if (!match) return;
  const tail = match[4]!;
  if (next.test(tail)) return { number: 0, body: "", multiple: true };
  if (!match[3] || !tail.startsWith("助手")) return;
  const body = tail.slice(2).replace(/^[\s，,：:。！？!?]+/u, "");
  // “找一个助手” asks for any assistant. Only “找一号助手” or “找第一个助手”
  // explicitly names a recipient from the current list.
  const number = match[1] || match[3] === "号" ? position(match[2]!) : 0;
  return { number, body, multiple: next.test(body) };
}

const quoteEnd = new Map([["「", "」"], ["『", "』"], ["“", "”"], ['"', '"']]);

// A shorter matching name must not silently intercept a longer one, e.g.
// “找 项目 助手 讨论” with both “项目” and “项目 助手” in the directory.
export function namedAssistant(text: string, allowed: readonly Assistant[]) {
  const address = /^(?:@|找\s*|\/agent\s+)(.+)$/su.exec(text)?.[1];
  if (!address || allowed.some(bot => bot.id === address || bot.name === address)) return null;
  const closing = quoteEnd.get(address[0]!);
  if (closing) {
    const end = address.indexOf(closing, 1);
    if (end <= 1) return null;
    const name = address.slice(1, end);
    const hits = allowed.filter(bot => bot.name === name || bot.id === name);
    const body = address.slice(end + 1).replace(/^[\s，,：:]+/u, "");
    return hits.length === 1 && body ? { target: hits[0]!.id, body } : null;
  }
  if (text.startsWith("找") && !/[\s，,：:]/u.test(address)) return;
  const matches: { target: string; body: string }[] = [];
  for (const bot of allowed) {
    for (const name of new Set([bot.name, bot.id])) {
      if (name && address.startsWith(name)) {
        const body = /^[\s，,：:]+(.+)$/su.exec(address.slice(name.length))?.[1];
        if (body?.trim()) matches.push({ target: bot.id, body });
      }
    }
  }
  return matches.length === 1 ? matches[0]! : null;
}
