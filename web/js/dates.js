// Работа с датами в ЛОКАЛЬНОМ часовом поясе пользователя.
// Все ключи дней — строки "YYYY-MM-DD" по местному календарю (никакого toISOString,
// который сдвигает дату в UTC и ломал старую версию для часовых поясов восточнее UTC).

export const pad = (n) => String(n).padStart(2, "0");

export function ymd(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function parseYmd(s) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function isYmd(s) {
  return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
}

export function todayYmd() {
  return ymd(new Date());
}

export function addDays(s, n) {
  const d = parseYmd(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
}

// Понедельник = 0 … воскресенье = 6
export function weekday(s) {
  return (parseYmd(s).getDay() + 6) % 7;
}

export function mondayOf(s) {
  return addDays(s, -weekday(s));
}

// Разница в днях (b - a). Math.round гасит сдвиг на час при переходе на летнее время.
export function diffDays(a, b) {
  return Math.round((parseYmd(b) - parseYmd(a)) / 86400000);
}

export function msUntilNextDay() {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return next - now;
}

const fmtLong = new Intl.DateTimeFormat("ru-RU", { weekday: "long", day: "numeric", month: "long" });
// Свои сокращения: Intl даёт «нояб.», «сент.», а привычнее три буквы.
const MONTHS_SHORT = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];

export function formatLong(s) {
  const t = fmtLong.format(parseYmd(s));
  return t.charAt(0).toUpperCase() + t.slice(1);
}
/** «16 дек» */
export function formatShort(s) {
  const d = parseYmd(s);
  return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}`;
}
