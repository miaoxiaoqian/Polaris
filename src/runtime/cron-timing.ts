import { Cron } from "croner";
import { z } from "zod";
import type { ScheduleSettings } from "../client-protocol/schedules.js";
import { normalizeCronTimezone } from "../state/cron-timezone.js";

// Used by both the App preview and the host. No file access or active timers.
/**
 * Validates a cron expression by attempting to construct a paused Cron instance.
 * Returns the next-fire date if valid, or null if invalid.
 */
export function validateCronExpression(expr: string, timezone?: string, reference?: Date): Date | null {
  if (expr.trim().split(/\s+/).length !== 5) {
    return null;
  }
  try {
    const probe = new Cron(expr, { paused: true, timezone });
    const next = probe.nextRun(reference);
    probe.stop();
    return next;
  } catch {
    return null;
  }
}

const explicitInstant = z.string().datetime({ offset: true });

/** Side-effect free preview for schedule editors, independent of the device timezone. */
export function previewScheduleTime({ timing, timezone }: Pick<ScheduleSettings, "timing" | "timezone">, now = new Date()) {
  const zone = normalizeCronTimezone(timezone);
  if (!zone) return { error: "timezone" } as const;
  if (timing.kind === "cron") {
    const next = validateCronExpression(timing.expression, zone, now);
    return next ? { at: next.toISOString() } : { error: "expression" } as const;
  }
  const local = OFFSETLESS_AT_PATTERN.exec(timing.at);
  const next = local ? wallClockInTimezoneToInstant(local, zone)
    : explicitInstant.safeParse(timing.at).success ? new Date(timing.at) : null;
  if (!next || !Number.isFinite(next.getTime())) return { error: "date" } as const;
  return next > now ? { at: next.toISOString() } : { error: "past" } as const;
}

// Wall-clock ISO date-time WITHOUT an explicit offset/Z (optionally date-only).
// `new Date()` would interpret these in the HOST process timezone, so reminders
// fire hours off when the host TZ differs from the operator's cron timezone;
// these are resolved in the job/instance timezone instead.
// Month/day/hour/minute/second accept 1-2 digits so non-zero-padded inputs like
// "2026-6-13 9:00" are still resolved in the cron timezone rather than silently
// falling through to host-TZ `new Date()` parsing. Out-of-range components are
// rejected by the round-trip validation in wallClockInTimezoneToInstant.
export const OFFSETLESS_AT_PATTERN =
  /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{1,2})(?::(\d{1,2})(?:\.(\d{1,3}))?)?)?$/;

function timezoneOffsetMs(date: Date, timezone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const pick = (type: string): number => Number(parts.find((part) => part.type === type)?.value ?? "0");
  const zonedAsUtcMs = Date.UTC(pick("year"), pick("month") - 1, pick("day"), pick("hour"), pick("minute"), pick("second"));
  return zonedAsUtcMs - Math.floor(date.getTime() / 1000) * 1000;
}

/** Resolves an offset-less wall-clock time to the instant it names in `timezone`.
 * Returns null for impossible component values (e.g. month 13). */
export function wallClockInTimezoneToInstant(match: RegExpExecArray, timezone: string): Date | null {
  const [, year, month, day, hour, minute, second, fraction] = match;
  const components = {
    year: Number(year),
    month: Number(month),
    day: Number(day),
    hour: Number(hour ?? "0"),
    minute: Number(minute ?? "0"),
    second: Number(second ?? "0"),
    millisecond: Number((fraction ?? "").padEnd(3, "0") || "0"),
  };
  const wallClockAsUtcMs = Date.UTC(
    components.year,
    components.month - 1,
    components.day,
    components.hour,
    components.minute,
    components.second,
    components.millisecond,
  );
  const probe = new Date(wallClockAsUtcMs);
  if (
    probe.getUTCFullYear() !== components.year ||
    probe.getUTCMonth() !== components.month - 1 ||
    probe.getUTCDate() !== components.day ||
    probe.getUTCHours() !== components.hour ||
    probe.getUTCMinutes() !== components.minute ||
    probe.getUTCSeconds() !== components.second
  ) {
    return null;
  }
  // Two passes converge across DST transitions: the first guess uses the zone
  // offset at the UTC-interpreted wall clock, the second corrects it.
  let instantMs = wallClockAsUtcMs;
  for (let pass = 0; pass < 2; pass++) {
    instantMs = wallClockAsUtcMs - timezoneOffsetMs(new Date(instantMs), timezone);
  }
  // If the clock jumped over this local time, neither offset can
  // represent it. Never silently schedule the hour before or after.
  const instant = new Date(instantMs);
  return instantMs + timezoneOffsetMs(instant, timezone) === wallClockAsUtcMs ? instant : null;
}
