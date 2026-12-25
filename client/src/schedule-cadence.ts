import type { ScheduleSettings } from "../../src/client-protocol/schedules.js";
import { getLocale, localeIntlTag, t } from "./i18n.js";

export const weekOrder = [1, 2, 3, 4, 5, 6, 0];

/** Only expressions the preset editor can reproduce losslessly belong here. */
export function schedulePreset(expression: string) {
  const clock = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-6](?:,[0-6]){0,6})$/.exec(expression.trim().replace(/\s+/g, " "));
  if (!clock || Number(clock[1]) > 59 || Number(clock[2]) > 23) return;
  const time = `${clock[2]!.padStart(2, "0")}:${clock[1]!.padStart(2, "0")}`;
  const spec = clock[3]!;
  if (spec === "*") return { frequency: "daily", time } as const;
  if (spec === "1-5") return { frequency: "weekdays", time } as const;
  const days = spec.split(",").map(Number);
  if (new Set(days).size !== days.length) return;
  return { frequency: "weekly", time, days } as const;
}

export function weekdayLabels() {
  const short = new Intl.DateTimeFormat(localeIntlTag(getLocale()), { weekday: "short", timeZone: "UTC" });
  // 1 January 2023 was Sunday, day 0 in the five-field schedule.
  return [t("周日"), t("周一"), t("周二"), t("周三"), t("周四"), t("周五"), t("周六")].map((name, index) =>
    ({ name, short: short.format(Date.UTC(2023, 0, 1 + index)) }));
}

/** Describe only schedules whose cadence is exact; other cron syntax stays custom. */
export function scheduleCadence(timing: ScheduleSettings["timing"]): string {
  if (timing.kind === "once") return t("只执行一次");
  const expression = timing.expression.trim().replace(/\s+/g, " ");
  if (expression === "* * * * *") return t("每分钟");
  if (expression === "0 * * * *") return t("每小时");
  const interval = /^\*\/(\d+) \* \* \* \*$/.exec(expression);
  const minutes = Number(interval?.[1]);
  // */45 restarts at each hour: it is not a uniform 45-minute interval.
  if (minutes > 0 && minutes < 60 && 60 % minutes === 0) return minutes === 1 ? t("每分钟") : t("每 {0} 分钟", minutes);
  const clock = schedulePreset(expression);
  if (!clock) return t("自定义 Cron");
  if (clock.frequency === "daily" || clock.days?.length === 7) return t("每天 {0}", clock.time);
  if (clock.frequency === "weekdays") return t("工作日 {0}", clock.time);
  const labels = weekdayLabels();
  const days = weekOrder.filter(day => clock.days.includes(day));
  const names = days.map(day => days.length === 1 ? labels[day]!.name : labels[day]!.short);
  return t("每{0} {1}", names.join(t("、")), clock.time);
}
