import { keywordSearch } from "./keyword-search.js";
import type { Conversation } from "../../src/client-protocol/index.js";
import type { Bot } from "./connection.js";

/** Conversations whose title, host or Bot names contain the query, plus the
 * group a matching topic belongs to and the topics of a matching group. */
export function conversationsMatching(conversations: Conversation[], bots: Bot[], query: string, hostName?: string): Conversation[] {
  if (!query.trim()) return conversations;
  const matchesQuery = keywordSearch(query);
  const names = new Map(bots.map(bot => [bot.id, bot.name]));
  const matches = new Set(conversations.filter(c => matchesQuery(c.title, hostName, ...c.botIds.map(id => names.get(id) ?? id))).map(c => c.id));
  const parents = new Set(conversations.filter(c => matches.has(c.id)).map(c => c.parentId));
  return conversations.filter(c => matches.has(c.id) || !!c.parentId && matches.has(c.parentId) || parents.has(c.id));
}
