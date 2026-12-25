// All-day deadlines are calendar dates. Timed deadlines are instants so a
// paired device in another zone renders its own local time.
const pad = (v: number) => String(v).padStart(2, "0");
export function localDay(date: Date) {
  return `${String(date.getFullYear()).padStart(4, "0")}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
export function dayBounds(now = new Date()) {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today);
  // Midnight can be skipped. Do not carry a 01:00 start into the next day.
  tomorrow.setHours(24, 0, 0, 0);
  return {
    day: localDay(today),
    start: today.toISOString(),
    end: tomorrow.toISOString(),
    asOf: now.toISOString(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}
export function validDeadline(value: string) {
  if (!value) return true;
  if (!/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d\.\d{3}Z)?$/.test(value)) return false;
  const when = Date.parse(value);
  return Number.isFinite(when) && new Date(when).toISOString().slice(0, value.length) === value;
}
export function deadlineParts(value: string) {
  if (value.length <= 10) return { day: value, time: "" };
  const date = new Date(value);
  return { day: localDay(date), time: pad(date.getHours()) + ":" + pad(date.getMinutes()) };
}
export function toDeadline(day: string, time = "") {
  if (!day || !time) return day;
  const date = new Date(day + "T" + time);
  if (!Number.isFinite(date.getTime())) return "";
  // Date silently advances a clock time skipped by a spring-forward transition.
  const value = date.toISOString();
  const local = deadlineParts(value);
  return local.day === day && local.time === time.slice(0, 5) && validDeadline(value) ? value : "";
}
export function dueAt(value?: string | null) {
  if (!value) return Infinity;
  // Some zones repeat or skip the last hour. Use the start of the next day.
  return value.length === 10 ? Date.parse(value + "T24:00:00") - 1 : Date.parse(value);
}
export function displayDeadline(value: string, now: number) {
  const { day, time } = deadlineParts(value);
  const today = new Date(now);
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const label =
    day === localDay(today)
      ? "今天"
      : day === localDay(tomorrow)
        ? "明天"
        : day.slice(0, 4) === String(today.getFullYear())
          ? Number(day.slice(5, 7)) + " 月 " + Number(day.slice(8, 10)) + " 日"
          : day;
  return label + (time ? " " + time : "");
}

// A day reference needs a deadline cue. A mention like "准备明天的会议"
// describes the subject of the work and should not become a deadline.
const datePattern =
  /[今明][天日早晚]|后天|(?:本|这|下)?(?:周|星期)[一二三四五六日天]|20\d{2}\s*[-年/]\s*\d{1,2}\s*[-月/]\s*\d{1,2}(?:\s*[日号])?|\d{1,2}\s*月\s*\d{1,2}(?:\s*[日号])?/gu;
const clockPattern =
  /^\s*(凌晨|早上|上午|下午|晚上|中午)?\s*(?:(\d{1,2}|[零一二两三四五六七八九十]{1,3})\s*(?:[点时]\s*(?:(半|一刻|三刻)|(\d{1,2})\s*分?|([零一二两三四五六七八九十]{1,3})\s*分)?|:\s*(\d{2})))?\s*/u;
const twelveHour = /^\s*(\d{1,2})(?::(\d{2}))?\s*([ap]m)\b\s*/iu;
const timeRangeOrZone =
  /^(?:(?:到|至|to\b|[-~–—])\s*(?:\d|[零一二两三四五六七八九十]|凌晨|早上|上午|下午|中午|晚上|明天|后天)|[+]\d|(?:Z|UTC|GMT|[ECMP][DS]T)\b)/iu;
const prefix =
  /(?:截止|最晚|截至|限时|不晚于|\b(?:deadline|due|by)\b)(?:日期|时间)?(?:到|在|为|是)?[:\s]*$/iu;
const suffix = /^(?:之前|以前|前(?!往|台|端|面|天|后|进|一|两)|截止|以内)/u;
const historical = /^(?:之?前|以前|截止)?\s*(?:的|已|收到的|收集的|提交的|发布的)/u;

function clockNumber(value: string) {
  if (/^\d+$/.test(value)) return Number(value);
  const digit = (c: string) => "零一二三四五六七八九".indexOf(c === "两" ? "二" : c);
  if (value.length === 1 && value !== "十") return digit(value);
  if (/^零[一二三四五六七八九]$/u.test(value)) return digit(value[1]!);
  const tens = /^([一二三四五]?)十([一二三四五六七八九]?)$/u.exec(value);
  return tens ? 10 * (tens[1] ? digit(tens[1]) : 1) + (tens[2] ? digit(tens[2]) : 0) : NaN;
}

// Only accept 24-hour times that agree with the period. In particular,
// 中午十一点 is 11:00, and 晚上两点 is too ambiguous to infer.
function clockHour(value: string, period?: string) {
  const hour = clockNumber(value);
  switch (period) {
    case "am":
    case "pm":
      return hour >= 1 && hour <= 12 ? (hour % 12) + (period === "pm" ? 12 : 0) : NaN;
    case "凌晨":
      return hour === 12 ? 0 : hour <= 6 ? hour : NaN;
    case "早上":
    case "上午":
      return hour > 0 && hour < 12 ? hour : NaN;
    case "中午":
      return hour === 1 ? 13 : hour >= 11 && hour <= 13 ? hour : NaN;
    case "下午":
      return hour >= 1 && hour <= 7 ? hour + 12 : hour >= 12 && hour <= 19 ? hour : NaN;
    case "晚上":
      return hour >= 6 && hour < 12 ? hour + 12 : hour >= 18 && hour < 24 ? hour : NaN;
    default:
      return hour < 24 ? hour : NaN;
  }
}

function setCalendarDay(date: Date, day: string): boolean {
  if (day.includes("周") || day.includes("星期")) {
    // Monday starts the week. An unqualified weekday means the next one,
    // including today. 本周 and 下周 explicitly select a calendar week.
    const target = "一二三四五六日".indexOf(day.slice(-1).replace("天", "日"));
    const difference = target - ((date.getDay() + 6) % 7);
    const offset = day.startsWith("下")
      ? difference + 7
      : /^[本这]/u.test(day)
        ? difference
        : (difference + 7) % 7;
    date.setDate(date.getDate() + offset);
  } else if (/^\d/u.test(day)) {
    const parts = day.match(/\d+/g)!.map(Number);
    const month = parts.at(-2)! - 1;
    const dayOfMonth = parts.at(-1)!;
    const passed = month < date.getMonth() || (month === date.getMonth() && dayOfMonth < date.getDate());
    // Without a year, use this year's occurrence or next year's after it passes.
    const year = parts.length === 3 ? parts[0]! : date.getFullYear() + Number(passed);
    date.setFullYear(year, month, dayOfMonth);
    if (date.getMonth() !== month || date.getDate() !== dayOfMonth) return false;
  } else {
    date.setDate(date.getDate() + (day.startsWith("今") ? 0 : day.startsWith("明") ? 1 : 2));
  }
  return true;
}

export function messageDeadline(
  text: string,
  reference: number,
  source: "message" | "draft" | "reschedule" = "message",
) {
  if (!Number.isFinite(new Date(reference).getTime()) || reference < 1) return "";
  const body = text.slice(0, 4000).normalize("NFKC").trimStart();
  let found = "";
  for (const match of body.matchAll(datePattern)) {
    const day = match[0];
    const before = body.slice(Math.max(0, match.index - 20), match.index);
    if ((day === "后天" && before.endsWith("大")) || (/(周|星期)/u.test(day) && /[上下每隔]$/u.test(before)))
      continue;
    if (/^\d/u.test(day) && /(?:\d|年|每|上个月|下个月)\s*$/u.test(before)) continue;
    if (/(?:不是|不必|不用|不需要|无需|取消|不要)(?:在|到)?\s*$/u.test(before)) continue;
    const after = body.slice(match.index + day.length, match.index + day.length + 40);
    const [localClock, period, localHour, fraction, numeric, chinese, minutes] = clockPattern.exec(after)!;
    const twelve = twelveHour.exec(after);
    const hour = twelve?.[1] ?? localHour;
    const clock = twelve?.[0] ?? localClock;
    const shortPeriod = day.endsWith("早") ? "早上" : day.endsWith("晚") ? "晚上" : undefined;
    if (shortPeriod && (period || twelve || !hour)) continue;
    const rest = after.slice(clock.length);
    // A manually typed schedule can start with "明天 15:00 提交周报".
    // Require a precise clock, a separator and a title. Imported messages
    // still need an explicit due cue, even when the sender mentions a time.
    const scheduled =
      source === "draft" &&
      match.index === 0 &&
      hour &&
      (minutes || twelve || period || shortPeriod) &&
      /\s$/u.test(clock) &&
      /^\p{L}/u.test(rest) &&
      !/^(?:后|开始|结束|左右)/u.test(rest);
    if (source === "reschedule") {
      // A write must consume the whole argument. Extracting one date from
      // “明天还是后天” or a spoken correction could silently replace a deadline.
      if (match.index !== 0 || !/^(?:之前|以前|前|截止)?$/u.test(body.slice(day.length + clock.length)))
        return "";
    } else if ((!scheduled && !suffix.test(rest) && !prefix.test(before)) || historical.test(rest)) continue;
    if (hour && timeRangeOrZone.test(rest)) return "";
    if (/^[\d:]|^T\d|^[零一二两三四五六七八九十]{1,3}\s*[点时分]/u.test(rest)) return "";
    const date = new Date(reference);
    if (!setCalendarDay(date, day)) return "";
    if (!hour && period) return "";
    if (hour) {
      const h = clockHour(hour, twelve?.[3]?.toLowerCase() ?? period ?? shortPeriod);
      const minute =
        fraction === "半"
          ? 30
          : fraction === "一刻"
            ? 15
            : fraction === "三刻"
              ? 45
              : clockNumber(twelve?.[2] ?? numeric ?? chinese ?? minutes ?? "0");
      if (!Number.isFinite(h) || !Number.isFinite(minute) || minute > 59) return "";
      date.setHours(h, minute, 0, 0);
      if (date.getHours() !== h || date.getMinutes() !== minute) return "";
    }
    const candidate = hour ? date.toISOString() : localDay(date);
    // Keep the original text but leave the field empty for competing deadlines.
    if (found && candidate !== found) return "";
    found = candidate;
  }
  return found;
}
