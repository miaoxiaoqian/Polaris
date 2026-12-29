import { z } from "zod";
import { conversationSchema, idSchema } from "../client-protocol/index.js";
import { contextUsageSchema, type ContextUsage } from "../client-protocol/context-usage.js";
import { buildCoreConversationKey, stableCoreNumericId } from "../core/message-normalizer.js";
import type { CoreBridgeLike } from "../core/types.js";
import type { GatewayTransport } from "./transport.js";
import { gatewaySessionBindingAllowsSteering } from "./session-binding.js";

const params = z.object({ conversationId: idSchema }).strict();

/** The engine's own context accounting for one conversation, as a passive reading: it never creates or
 * resumes a session, never starts an engine process and never asks the model anything. */
export function gatewayContextUsage(bridge: CoreBridgeLike, transport: Pick<GatewayTransport, "requestLive">, stateDir: string) {
  return async (raw: unknown, signal?: AbortSignal): Promise<ContextUsage> => {
    const { conversationId } = params.parse(raw);
    if (!bridge.getContextUsage) return { supported: false };
    // This check belongs only to the socket that asked for the sample. Never replay it.
    const readScope = async () => {
      if (signal?.aborted) return;
      try {
        const chat = conversationSchema.parse(await transport.requestLive("conversation", { conversationId }, signal));
        if (chat.id !== conversationId || !await gatewaySessionBindingAllowsSteering(stateDir, chat, signal)) return;
        if (!signal?.aborted) return { session: chat.sessionId, binding: chat.bindingId, workspace: chat.workspacePath };
      } catch { return; }
    };
    const before = await readScope();
    if (!before) return { supported: true };
    const conversationKey = buildCoreConversationKey(conversationId);
    let usage: Awaited<ReturnType<NonNullable<CoreBridgeLike["getContextUsage"]>>>;
    try {
      usage = await bridge.getContextUsage({ chatId: stableCoreNumericId(conversationKey), conversationKey, passive: true });
    } catch {
      // This runtime has no source, or its engine could not answer: either way there is no reading.
      return { supported: false };
    }
    const count = (value: number | undefined) => value !== undefined && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
    const used = count(usage?.projectedTokens ?? usage?.pressureTokens), window = count(usage?.contextWindow), compact = count(usage?.autoCompactTokens);
    // The binding may have moved to another session while the engine was answering.
    if (used === undefined || !window) return { supported: true };
    const after = await readScope();
    if (!after || before.session !== after.session || before.binding !== after.binding || before.workspace !== after.workspace) {
      return { supported: true };
    }
    return contextUsageSchema.parse({ supported: true, usedTokens: used, windowTokens: window, ...(compact && compact < window ? { autoCompactTokens: compact } : {}) });
  };
}
