// All-day deadlines are calendar dates. Timed deadlines are instants so a
// paired device in another zone renders its own local time.
const pad = (v: number) => String(v).padStart(2, "0");
export function localDay(date: Date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
export function dayBounds(now = new Date()) {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);
  return { day: localDay(today), start: today.toISOString(), end: tomorrow.toISOString() };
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
  return Number.isFinite(date.getTime()) ? date.toISOString() : "";
}
export function dueAt(value?: string | null) {
  if (!value) return Infinity;
  return Date.parse(value.length === 10 ? value + "T23:59:59.999" : value);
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
  /^\s*(凌晨|早上|上午|下午|晚上|中午)?\s*(?:(\d{1,2}|十一|十二|[一二两三四五六七八九十])(?:[点时](?:(半)|([0-5]?\d)分?)?|[:：]([0-5]\d)))?\s*/u;
const prefix = /(?:截止|最晚|截至|限时|不晚于|deadline|due)(?:日期|时间)?(?:到|在|为|是)?[：:\s]*$/iu;
const suffix = /^(?:之前|以前|前(?!往|台|端|面|天|后|进|的|一|两)|截止|以内)/u;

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

export function messageDeadline(text: string, reference: number) {
  const date = new Date(reference);
  if (!Number.isFinite(date.getTime()) || reference < 1) return "";
  const body = text.slice(0, 4000).normalize("NFKC");
  for (const match of body.matchAll(datePattern)) {
    const day = match[0];
    const before = body.slice(Math.max(0, match.index - 20), match.index);
    if ((day === "后天" && before.endsWith("大")) || (/(周|星期)/u.test(day) && /[上下每隔]$/u.test(before)))
      continue;
    if (/^\d/u.test(day) && /(?:\d|年|每|上个月|下个月)\s*$/u.test(before)) continue;
    const after = body.slice(match.index + day.length, match.index + day.length + 40);
    const [clock, period, hour, half, mins, minutes] = clockPattern.exec(after)!;
    const shortPeriod = day.endsWith("早") ? "早上" : day.endsWith("晚") ? "晚上" : undefined;
    if (shortPeriod && (period || !hour)) continue;
    const meridian = period ?? shortPeriod;
    const rest = after.slice(clock.length);
    if (!suffix.test(rest) && !prefix.test(before)) continue;
    if (/^[\d:：]|^(\d{1,2}|[一二三四五六七八九十])[点时]/u.test(rest)) return "";
    if (!setCalendarDay(date, day)) return "";
    if (!hour) return meridian ? "" : localDay(date);
    let h = /^[0-9]/.test(hour)
      ? Number(hour)
      : ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"].indexOf(
          hour === "两" ? "二" : hour,
        );
    if (h < 0 || h > 23) return "";
    if (shortPeriod === "晚上" && !((h >= 6 && h < 12) || h >= 18)) return "";
    if (shortPeriod === "早上" && (h === 0 || h >= 12)) return "";
    if (period && h > 12) return "";
    if ((meridian === "下午" || meridian === "晚上" || meridian === "中午") && h < 12) h += 12;
    if (["凌晨", "早上", "上午"].includes(meridian ?? "") && h === 12) h = 0;
    const minute = half ? 30 : Number(mins || minutes || 0);
    date.setHours(h, minute, 0, 0);
    if (date.getHours() !== h || date.getMinutes() !== minute) return "";
    return date.toISOString();
  }
  return "";
}
