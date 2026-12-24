import { parseStoredDeliveryTurnOutcome } from "../../client-protocol/bot-messages.js";
import { blocksText, type Block } from "../../client-protocol/index.js";
import { anyRun, isRunActive, RUN_DELIVERY_ANSWER_ELEMENT, RUN_FINAL_ANSWER_ELEMENT } from "../../client-protocol/run.js";

export type DeliveryEvidenceInput = {
  deliveryStatus: string | null;
  outcomeJson: string | null;
  dispatched: number;
  replies: Array<{ status: string; blocks_json: string }>;
};

export type ExecutionEvidence = {
  phase: "queued_for_bot" | "running" | "waiting_input" | "finished_ok" | "failed_clean" | "uncertain" | "cancelled";
  text: string;
  detail: string;
  sideEffectUncertain: boolean;
};

/** Mirrors src/hub/task-panel/board.ts settlement rules so SuperAgent never claims completion from send alone. */
export function classifyDeliveryEvidence(input: DeliveryEvidenceInput): ExecutionEvidence {
  const outcome = parseStoredDeliveryTurnOutcome(input.outcomeJson)?.outcome;
  let failed = input.deliveryStatus === "failed" || input.deliveryStatus === "cancelled" || (!!outcome && outcome !== "completed");
  let incomplete = false;
  let hasToolActivity = false;
  let interactiveCard = false;
  const parts: string[] = [];
  for (const m of input.replies) {
    failed ||= m.status === "error";
    incomplete ||= m.status === "streaming" || m.status === "pending";
    try {
      for (const b of JSON.parse(m.blocks_json) as Block[]) {
        if (b.type === "text") parts.push(b.text);
        if (b.type === "card" && b.extra?.scopedRun !== undefined) continue;
        const run = b.type === "run" ? b : b.type === "card" ? anyRun(b) : undefined;
        if (run) {
          hasToolActivity = true;
          incomplete ||= b.type === "card"
            ? isRunActive(run.phase as Parameters<typeof isRunActive>[0])
            : !["done", "error", "interrupted", "completed", "stopped"].includes(run.phase);
          failed ||= ["error", "interrupted", "stopped", "partial"].includes(run.phase);
        }
        if (b.type === "card") {
          if (b.elements.some(el => el.type === "button" || el.type === "buttonGroup" || el.type === "select" || el.type === "input")) interactiveCard = true;
          if (!run) parts.push(blocksText([b]));
          else {
            for (const e of b.elements) {
              if (e.type === "markdown" && e.text && (e.name === RUN_FINAL_ANSWER_ELEMENT || e.name === RUN_DELIVERY_ANSWER_ELEMENT || /^md_\d+$/.test(e.id ?? ""))) parts.push(e.text);
            }
          }
        }
      }
    } catch { incomplete = true; }
  }
  const result = parts.join("\n\n").trim();
  if (/^【[^】\n]+】\s*未完成|暂不可达或未授权，未向它发任务/.test(result)) failed = true;
  const deliveryFinished = input.deliveryStatus === "accepted";
  const sideEffectRisk = input.dispatched === 1 || hasToolActivity || input.replies.length > 0;

  if (input.deliveryStatus === "cancelled") {
    return { phase: "cancelled", text: result, detail: "投递已取消", sideEffectUncertain: false };
  }
  if (deliveryFinished && !failed) {
    const unsure = !result || incomplete || /已提交，尚未拿到最终答复|投递未确认|回执未取回|没有完整的执行结果|无文本答复，请检查目标会话|答复有截断|上次任务尚未确认/.test(result);
    if (!unsure) return { phase: "finished_ok", text: result, detail: "已收到主机投递完成回执与最终答复", sideEffectUncertain: false };
  }
  if (failed) {
    if (deliveryFinished || !sideEffectRisk) {
      return { phase: "failed_clean", text: result || `执行失败：${outcome ?? input.deliveryStatus}`, detail: "执行回执确认失败", sideEffectUncertain: false };
    }
    return { phase: "uncertain", text: result, detail: "投递已开始后状态变为失败或连接中断，外部副作用不确定，禁止盲目重放", sideEffectUncertain: true };
  }
  if (!deliveryFinished) {
    if (interactiveCard) return { phase: "waiting_input", text: result, detail: "执行中出现待交互卡片，等待用户输入", sideEffectUncertain: false };
    if (input.deliveryStatus === "steering" || input.dispatched === 1 || input.replies.length > 0) {
      return { phase: "running", text: result, detail: "主机已投递至执行智能体，正在执行", sideEffectUncertain: false };
    }
    return { phase: "queued_for_bot", text: result, detail: "消息已写入主机队列，等待执行智能体接收", sideEffectUncertain: false };
  }
  // Delivery status accepted but outcome incomplete / empty / unknown.
  return {
    phase: sideEffectRisk ? "uncertain" : "failed_clean",
    text: result,
    detail: "回执显示投递结束但结果不完整或缺乏明确最终答复，需人工核实",
    sideEffectUncertain: sideEffectRisk,
  };
}
