import { useEffect, useEffectEvent, useRef } from "react";
import type { ScheduledTask } from "../../src/client-protocol/schedules.js";

// A recurring schedule advances its next date before the Bot finishes.
// Recheck only around a firing, stopping as soon as the revision changes.
const delays = [1500, 10_000, 30_000];
type Check = { revision: string; target: number; next: number; attempts: number };

export function useScheduleRefresh(jobs: ScheduledTask[], active: boolean, refresh: () => void, pendingBrief?: string) {
  const checks = useRef(new Map<string, Check>());
  const read = useEffectEvent(() => { if (active) refresh(); });
  useEffect(() => {
    if (!jobs.length) checks.current.clear();
    if (!jobs.length || !active) return;
    const pending = new Map<string, Check>();
    // A Feishu handshake or send receipt can land after the timer result.
    // Share the list read and finite retry budget, with no background loop.
    if (pendingBrief) {
      const previous = checks.current.get("brief");
      pending.set("brief", previous?.revision === pendingBrief ? previous
        : { revision: pendingBrief, target: 0, next: Date.now() + delays[0]!, attempts: 0 });
    }
    for (const job of jobs) {
      const started = job.recentRuns?.[0]?.outcome === "started";
      const target = started ? 0 : job.enabled && job.nextRunAt ? Date.parse(job.nextRunAt) : NaN;
      if (!Number.isFinite(target)) continue;
      const prior = checks.current.get(job.id);
      const check = prior && prior.revision === job.updatedAt && (prior.attempts < delays.length || prior.target === target)
        ? prior : { revision: job.updatedAt, target, next: (target || Date.now()) + delays[0]!, attempts: 0 };
      pending.set(job.id, check);
    }
    checks.current = pending;
    if (!pending.size) return;

    let timer: ReturnType<typeof setTimeout>;
    const wake = () => {
      clearTimeout(timer);
      if (document.hidden) return;
      const now = Date.now();
      let earliest = Infinity, due = false;
      for (const check of pending.values()) {
        if (check.next <= now) {
          due = true;
          check.next = now + (delays[++check.attempts] ?? Infinity);
        }
        earliest = Math.min(earliest, check.next);
      }
      // A fast failed read can leave jobs and active unchanged. Arm the next
      // check here so recovery never depends on a loading state render.
      if (Number.isFinite(earliest)) timer = setTimeout(wake, Math.min(earliest - now, 2_147_483_647));
      // One list read covers every job due at this instant.
      if (due) read();
    };
    wake();
    document.addEventListener("visibilitychange", wake);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", wake); };
  }, [jobs, active, pendingBrief]);
}
