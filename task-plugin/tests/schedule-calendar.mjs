// Opt-in calendar sweep. No active timers, Bot connections or host directory.
import assert from "node:assert/strict";
import { previewScheduleTime } from "../../src/runtime/cron-timing.js";
import { createCronSnapshotter } from "../../src/runtime/cron-snapshot.js";
import { fresh, settings } from "../../client/src/schedule-draft.js";

const zones = [
  "Asia/Shanghai", "Asia/Kathmandu", "Asia/Tokyo", "Australia/Lord_Howe", "Australia/Adelaide",
  "America/New_York", "America/Los_Angeles", "America/Santiago", "America/St_Johns",
  "Europe/London", "Europe/Berlin", "UTC", "Pacific/Auckland", "Pacific/Chatham",
  "Pacific/Kiritimati", "Pacific/Honolulu", "Africa/Casablanca",
];
const calendar = Array.from({ length: 373 }, (_, i) => new Date(Date.UTC(2028, 0, i + 1)));
const date = day => day.toISOString().slice(0, 10);
let total = 0;
for (const timezone of zones) {
  const local = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone, dateStyle: "short", timeStyle: "medium" });
  const draft = { ...fresh(), time: "07:30", frequency: "weekly", timezone };
  // Verify each reference instant against the local calendar. The next
  // matching day is calculated by walking dates, independent of cron syntax.
  const mornings = calendar.map(day => {
    const timing = { kind: "once", at: date(day) + "T07:30" };
    const next = new Date(previewScheduleTime({ timing, timezone }, new Date("2027-01-01")).at);
    assert.equal(local.format(next), date(day) + " 07:30:00", timezone);
    return next;
  });
  for (let mask = 1; mask <= 127; mask++) {
    const days = [1, 2, 3, 4, 5, 6, 0].filter(day => mask & (1 << day));
    const plan = settings({ ...draft, days });
    const job = { enabled: true, runOnce: false, timezone, cronExpr: plan.timing.expression };
    for (let day = 0; day < 366; day++) {
      let next = day + 1;
      while (!days.includes(calendar[next].getUTCDay())) next++;
      const expected = mornings[next].toISOString();
      const label = `${timezone} ${date(calendar[day])} ${job.cronExpr}`;
      assert.equal(previewScheduleTime(plan, mornings[day]).at, expected, label);
      assert.equal(createCronSnapshotter(mornings[day])(job).nextRunAt, expected, label);
      total++;
    }
  }
  console.log(timezone, total);
}
assert.equal(total, zones.length * 127 * 366);
console.log("Verified weekly calendar cases:", total);
