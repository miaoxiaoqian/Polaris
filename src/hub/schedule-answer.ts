import { nativeRun, runFinalAnswer } from "../client-protocol/run.js";
import { scheduleAnswerSchema, type ScheduledTask, type ScheduleTodo } from "../client-protocol/schedules.js";
import type { TaskBoard } from "./task-panel/board.js";
import { redactSecrets } from "../runtime/secret-redaction.js";
import { HubError, type HubStore } from "./store.js";

export async function privateScheduleChatInTransaction(
  store: HubStore, owner: string, botId: string, job: ScheduledTask,
) {
  const chat = await store.conversationInTransaction(job.conversationId);
  if (chat.ownerId !== owner || chat.type !== "direct" || chat.archived || chat.hidden || chat.parentId || chat.ticket ||
    chat.botIds.length !== 1 || chat.botIds[0] !== botId) throw new HubError("schedule_result_unavailable", 404);
  await store.requireMember(owner, chat.id);
  const other = await store.db.get("SELECT 1 FROM conversation_members WHERE conversation_id=? AND member_type='user' AND member_id<>? LIMIT 1", [chat.id, owner]);
  if (other) throw new HubError("schedule_result_unavailable", 404);
  return chat;
}

/** Read one final answer, never the latest message in the room. The caller
 * holds the Hub queue and has verified the requesting owner's session. */
async function resolveAnswer(
  store: HubStore, owner: string, botId: string, job: ScheduledTask, messageId?: string,
) {
  const run = messageId === undefined ? job.recentRuns?.[0]
    : job.recentRuns?.find(item => item.resultMessageId === messageId);
  const unavailable = () => new HubError("schedule_result_unavailable", 404);
  if (job.deliveryMode !== "agent" || run?.outcome !== "completed" || !run.resultMessageId) throw unavailable();
  const chat = await privateScheduleChatInTransaction(store, owner, botId, job);
  const message = await store.messageForUserInTransaction(owner, run.resultMessageId);
  if (message.conversationId !== chat.id || message.authorType !== "bot" || message.authorId !== botId ||
    message.status !== "complete" || message.forwardedFrom || message.botSource || message.blocks.length !== 1 ||
    message.createdAt < Date.parse(run.ranAt)) throw unavailable();
  const card = message.blocks[0]!;
  if (card.type !== "card" || card.extra?.scopedRun !== undefined || nativeRun(card)?.phase !== "done") throw unavailable();
  const answer = runFinalAnswer(card);
  if (!answer || answer.length > 32768) throw unavailable();
  return { version: message.version, answer: scheduleAnswerSchema.parse({
    jobId: job.id, conversationId: chat.id, messageId: message.id, ranAt: run.ranAt, text: redactSecrets(answer),
  }) };
}

export async function scheduleAnswerInTransaction(
  store: HubStore, owner: string, botId: string, job: ScheduledTask, messageId?: string, board?: TaskBoard,
) {
  const { answer, version } = await resolveAnswer(store, owner, botId, job, messageId);
  if (!board || answer.text.length > 4000) return answer;
  const linked = await board.scheduleTodoInTransaction(owner, answer.conversationId, answer.messageId);
  return { ...answer, todo: { version, ...linked } };
}

/** A deliberate copy into personal notes. A lost receipt must never rewrite
 * personal changes or bring a dismissed task back into the list. */
export async function saveScheduleTodoInTransaction(
  store: HubStore, owner: string, botId: string, job: ScheduledTask, input: ScheduleTodo, board: TaskBoard,
) {
  const { answer, version } = await resolveAnswer(store, owner, botId, job, input.messageId);
  if (answer.text.length > 4000 || input.version !== version)
    throw new HubError("schedule_conflict", 409);
  const task = await board.scheduleTodoInTransaction(owner, answer.conversationId, answer.messageId, {
    title: input.title, notes: answer.text,
  });
  if (!task || task.removed || task.created === undefined) throw new HubError("schedule_conflict", 409);
  return { jobId: job.id, messageId: answer.messageId, taskId: task.taskId, created: task.created };
}
