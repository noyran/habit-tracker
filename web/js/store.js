// Локальное хранилище (local-first) + вся логика статусов, серий и статистики.
// Данные всегда сначала пишутся в localStorage, а в облако уходят через очередь (queue).
import * as D from "./dates.js";

const KEY = "habit-tracker-v5";
const LEGACY_KEYS = ["habit-tracker-v4", "habit-tracker-v3", "habit-tracker-v2", "habit-tracker-v1"];
export const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

const renderListeners = new Set();
const localListeners = new Set();
const storageErrorListeners = new Set();
let startCache = new Map();

/** Подписка на любые изменения (для перерисовки). */
export function subscribe(fn) {
  renderListeners.add(fn);
  return () => renderListeners.delete(fn);
}
/** Подписка только на изменения, сделанные пользователем на этом устройстве (для отправки в облако). */
export function onLocalChange(fn) {
  localListeners.add(fn);
  return () => localListeners.delete(fn);
}
/** Подписка на ошибки записи в память браузера (например, переполнение): интерфейс должен предупредить. */
export function onStorageError(fn) {
  storageErrorListeners.add(fn);
  return () => storageErrorListeners.delete(fn);
}
function emit(local) {
  startCache = new Map();
  renderListeners.forEach((fn) => safe(fn));
  if (local) localListeners.forEach((fn) => safe(fn));
}
function safe(fn) {
  try { fn(); } catch (e) { console.error(e); }
}

export function uuid() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function emptyState() {
  return { version: 5, habits: [], checks: {}, queue: {}, meta: { seq: 0, notified: {}, lastSync: null } };
}

export function normalizeHabit(h) {
  const type = h.type === "counter" ? "counter" : "check";
  const rawDays = Array.isArray(h.days) ? h.days.map(Number).filter((n) => n >= 0 && n <= 6) : [];
  const days = rawDays.length ? [...new Set(rawDays)].sort((a, b) => a - b) : [...ALL_DAYS];
  const createdOn = D.isYmd(h.createdOn) ? h.createdOn : D.isYmd(h.created_on) ? h.created_on : D.todayYmd();
  return {
    id: String(h.id),
    name: String(h.name || "").trim().slice(0, 80) || "Без названия",
    note: String(h.note || "").slice(0, 120),
    description: String(h.description ?? h.desc ?? "").slice(0, 2000),
    type,
    target: type === "counter" ? Math.max(1, Math.min(99, parseInt(h.target, 10) || 1)) : 1,
    category: String(h.category || "").trim().slice(0, 40),
    days,
    reminderTime: String(h.reminderTime || h.reminder_time || ""),
    position: Number.isFinite(Number(h.position)) ? Number(h.position) : 0,
    createdOn,
    updatedAt: h.updatedAt || h.updated_at || new Date().toISOString(),
  };
}

/** Миграция из старого формата (артефакт v1–v4): ключи вида "<понедельник>_<id>_<индекс дня>". */
export function fromLegacy(old) {
  const s = emptyState();
  const byOld = {};
  for (const [key, val] of Object.entries(old?.checks || {})) {
    const parts = key.split("_");
    if (parts.length !== 3) continue;
    const [wk, hid, i] = parts;
    const idx = parseInt(i, 10);
    if (!D.isYmd(wk) || !(idx >= 0 && idx < 7)) continue;
    const v = val === true ? 1 : typeof val === "number" ? Math.max(0, Math.floor(val)) : 0;
    if (v > 0) (byOld[hid] ||= {})[D.addDays(wk, idx)] = v;
  }
  const today = D.todayYmd();
  (old?.habits || []).forEach((h, pos) => {
    const id = uuid();
    const days = Object.keys(byOld[h.id] || {}).sort();
    const first = days[0] && days[0] < today ? days[0] : today;
    s.habits.push(normalizeHabit({ ...h, id, days: undefined, position: pos, createdOn: first, description: h.desc || "" }));
    if (byOld[h.id]) s.checks[id] = { ...byOld[h.id] };
  });
  return s;
}

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const s = JSON.parse(raw);
      const base = emptyState();
      return {
        ...base,
        ...s,
        habits: (s.habits || []).map(normalizeHabit),
        checks: s.checks || {},
        queue: s.queue || {},
        meta: { ...base.meta, ...(s.meta || {}) },
      };
    }
  } catch (e) {
    console.error("Не удалось прочитать данные", e);
  }
  // Если на этом же сайте остались данные старой версии — переносим, ничего не удаляя.
  for (const k of LEGACY_KEYS) {
    try {
      const raw = localStorage.getItem(k);
      if (raw) {
        const s = fromLegacy(JSON.parse(raw));
        queueEverything(s);
        return s;
      }
    } catch (e) {}
  }
  return emptyState();
}

export const state = load();

/** Сохраняет состояние в память браузера. Возвращает false, если запись не удалась (и сообщает подписчикам). */
export function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    return true;
  } catch (e) {
    console.error("Не удалось сохранить", e);
    storageErrorListeners.forEach((fn) => safe(() => fn(e)));
    return false;
  }
}

// ---------- очередь синхронизации ----------
function nextSeq(s = state) {
  s.meta.seq = (s.meta.seq || 0) + 1;
  return s.meta.seq;
}
function enqueue(key, op, s = state) {
  s.queue[key] = `${op}:${nextSeq(s)}`;
}
function queueEverything(s) {
  for (const h of s.habits) enqueue("h:" + h.id, "upsert", s);
  for (const [hid, days] of Object.entries(s.checks)) for (const day of Object.keys(days)) enqueue(`c:${hid}:${day}`, "set", s);
}
/** Удаляет из очереди ключи, если они не менялись с момента снимка (иначе правка, сделанная во время отправки, не потеряется). */
export function clearQueue(keys, snapshot) {
  let changed = false;
  for (const k of keys) {
    if (state.queue[k] === snapshot[k]) {
      delete state.queue[k];
      changed = true;
    }
  }
  if (changed) persist();
}
export function pendingCount() {
  return Object.keys(state.queue).length;
}

// ---------- чтение ----------
export function habits() {
  return [...state.habits].sort((a, b) => a.position - b.position || a.createdOn.localeCompare(b.createdOn));
}
export function getHabit(id) {
  return state.habits.find((h) => h.id === id) || null;
}
export function targetOf(h) {
  return h.type === "counter" ? h.target : 1;
}
export function getValue(hid, day) {
  return state.checks[hid]?.[day] || 0;
}
export function isDone(h, day) {
  return getValue(h.id, day) >= targetOf(h);
}
export function isScheduled(h, day) {
  return h.days.includes(D.weekday(day));
}
/** Первый день, с которого привычка учитывается: дата создания или самая ранняя отметка. */
export function startDay(h) {
  if (startCache.has(h.id)) return startCache.get(h.id);
  let s = h.createdOn;
  for (const k of Object.keys(state.checks[h.id] || {})) if (k < s) s = k;
  startCache.set(h.id, s);
  return s;
}

/**
 * Статус дня для привычки:
 *  done    — выполнено
 *  pending — сегодня, ещё не выполнено (НЕ считается провалом до конца местного дня)
 *  missed  — день прошёл, а привычка не выполнена
 *  off     — день не по графику
 *  before  — до начала отслеживания
 *  future  — будущий день
 */
export function status(h, day, today = D.todayYmd()) {
  if (day > today) return "future";
  if (isDone(h, day)) return "done";
  if (day < startDay(h)) return "before";
  if (!isScheduled(h, day)) return "off";
  if (day === today) return "pending";
  return "missed";
}

export function currentStreak(h, today = D.todayYmd()) {
  let n = 0;
  let day = today;
  const start = startDay(h);
  for (let i = 0; i < 4000 && day >= start; i++) {
    const st = status(h, day, today);
    if (st === "done") n++;
    else if (st === "missed") break;
    day = D.addDays(day, -1);
  }
  return n;
}

export function bestStreak(h, today = D.todayYmd()) {
  let best = 0;
  let run = 0;
  let day = startDay(h);
  for (let i = 0; i < 4000 && day <= today; i++) {
    const st = status(h, day, today);
    if (st === "done") best = Math.max(best, ++run);
    else if (st === "missed") run = 0;
    day = D.addDays(day, 1);
  }
  return best;
}

/** Доля выполнения за день по всем привычкам, которые в этот день учитываются (0..1) или null. */
export function dayFraction(day, today = D.todayYmd(), list = state.habits) {
  let sum = 0;
  let count = 0;
  for (const h of list) {
    const st = status(h, day, today);
    if (st === "before" || st === "future" || st === "off") continue;
    count++;
    sum += Math.min(1, getValue(h.id, day) / targetOf(h));
  }
  return count ? sum / count : null;
}

/** Процент выполнения за последние N дней (сегодняшний невыполненный день не считается провалом). */
export function completionRate(h, days = 30, today = D.todayYmd()) {
  let planned = 0;
  let done = 0;
  for (let i = 0; i < days; i++) {
    const day = D.addDays(today, -i);
    const st = status(h, day, today);
    if (st === "done") { planned++; done++; }
    else if (st === "missed") planned++;
  }
  return planned ? done / planned : null;
}

export function totals(today = D.todayYmd()) {
  let xp = 0;
  let doneDays = 0;
  let bestCurrent = 0;
  let planned = 0;
  let done30 = 0;
  for (const h of state.habits) {
    const t = targetOf(h);
    for (const v of Object.values(state.checks[h.id] || {})) {
      if (h.type === "counter") xp += Math.min(v, t) * 5;
      else if (v >= 1) xp += 10;
      if (v >= t) doneDays++;
    }
    bestCurrent = Math.max(bestCurrent, currentStreak(h, today));
    for (let i = 0; i < 30; i++) {
      const st = status(h, D.addDays(today, -i), today);
      if (st === "done") { planned++; done30++; }
      else if (st === "missed") planned++;
    }
  }
  return { xp, doneDays, bestCurrent, rate30: planned ? done30 / planned : null };
}

// ---------- изменения (с этого устройства) ----------
export function setValue(hid, day, value) {
  const v = Math.max(0, Math.floor(value));
  const map = (state.checks[hid] ||= {});
  if (v > 0) map[day] = v;
  else delete map[day];
  if (!Object.keys(map).length) delete state.checks[hid];
  enqueue(`c:${hid}:${day}`, "set");
  persist();
  emit(true);
}

/** Отметить/снять (для счётчика: +1, а на полном — сброс). Возвращает true, если день стал выполненным. */
export function tap(h, day) {
  const v = getValue(h.id, day);
  const t = targetOf(h);
  const next = h.type === "counter" ? (v >= t ? 0 : v + 1) : v >= 1 ? 0 : 1;
  setValue(h.id, day, next);
  return next >= t && v < t;
}

export function saveHabit(data) {
  const existing = data.id ? getHabit(data.id) : null;
  if (existing) {
    Object.assign(existing, normalizeHabit({ ...existing, ...data, updatedAt: new Date().toISOString() }));
    // Счётчик с новой целью: значения выше цели не трогаем, просто считаем выполненными.
    enqueue("h:" + existing.id, "upsert");
    persist();
    emit(true);
    return existing;
  }
  const maxPos = state.habits.reduce((m, h) => Math.max(m, h.position), -1);
  const h = normalizeHabit({ ...data, id: uuid(), position: maxPos + 1, createdOn: D.todayYmd() });
  state.habits.push(h);
  enqueue("h:" + h.id, "upsert");
  persist();
  emit(true);
  return h;
}

export function deleteHabit(id) {
  state.habits = state.habits.filter((h) => h.id !== id);
  delete state.checks[id];
  for (const k of Object.keys(state.queue)) if (k.startsWith(`c:${id}:`)) delete state.queue[k];
  enqueue("h:" + id, "delete");
  delete state.meta.notified[id];
  persist();
  emit(true);
}

export function markNotified(id, day) {
  state.meta.notified[id] = day;
  persist();
}

// ---------- данные из облака ----------
/**
 * Заменяет локальные данные данными сервера, сохраняя ещё не отправленные локальные правки.
 * @param serverHabits строки таблицы habits
 * @param serverChecks строки таблицы checks (habit_id, day, value) начиная с дня since
 */
export function replaceFromServer(serverHabits, serverChecks, since) {
  const q = state.queue;
  const local = new Map(state.habits.map((h) => [h.id, h]));
  const next = [];
  const seen = new Set();
  for (const row of serverHabits) {
    const op = q["h:" + row.id];
    seen.add(row.id);
    if (op?.startsWith("delete")) continue;
    if (op?.startsWith("upsert") && local.has(row.id)) next.push(local.get(row.id));
    else next.push(normalizeHabit(row));
  }
  for (const h of state.habits) {
    if (!seen.has(h.id) && q["h:" + h.id]?.startsWith("upsert")) next.push(h);
  }
  const alive = new Set(next.map((h) => h.id));
  const checks = {};
  // Отметки старше окна загрузки оставляем локальными.
  for (const [hid, days] of Object.entries(state.checks)) {
    if (!alive.has(hid)) continue;
    for (const [day, v] of Object.entries(days)) if (day < since) (checks[hid] ||= {})[day] = v;
  }
  for (const r of serverChecks) {
    if (!alive.has(r.habit_id) || !(r.value > 0)) continue;
    (checks[r.habit_id] ||= {})[r.day] = r.value;
  }
  // Неотправленные локальные отметки важнее серверных.
  for (const k of Object.keys(q)) {
    if (!k.startsWith("c:")) continue;
    const [, hid, day] = k.split(":");
    if (!alive.has(hid)) continue;
    const v = state.checks[hid]?.[day] || 0;
    if (v > 0) (checks[hid] ||= {})[day] = v;
    else if (checks[hid]) delete checks[hid][day];
  }
  state.habits = next;
  state.checks = checks;
  persist();
  emit(false);
}

// ---------- первый вход в аккаунт на этом устройстве ----------
// Проблема: одни и те же привычки, перенесённые на два устройства, получают разные id.
// Без защиты после входа на обоих каждая привычка окажется в облаке дважды.
const BACKUP_KEY = "habit-tracker-backup-before-link";

const habitKey = (h) => `${h.type}|${String(h.name).trim().toLowerCase().replace(/\s+/g, " ")}`;

/** С каким аккаунтом это устройство уже синхронизировано (id пользователя Supabase). */
export function syncUser() {
  return state.meta.syncUser || null;
}
export function setSyncUser(uid) {
  state.meta.syncUser = uid;
  persist();
}

/**
 * Что будет при привязке устройства к аккаунту, где уже есть привычки.
 * needsChoice — есть и «только локальные», и «только облачные» привычки (риск дублей).
 */
export function planLink(serverHabits) {
  const serverIds = new Set(serverHabits.map((h) => h.id));
  const localIds = new Set(state.habits.map((h) => h.id));
  const localOnly = state.habits.filter((h) => !serverIds.has(h.id));
  const serverOnly = serverHabits.map(normalizeHabit).filter((h) => !localIds.has(h.id));
  const serverKeys = new Set(serverOnly.map(habitKey));
  return {
    needsChoice: localOnly.length > 0 && serverOnly.length > 0,
    localOnly: localOnly.length,
    serverOnly: serverOnly.length,
    matches: localOnly.filter((h) => serverKeys.has(habitKey(h))).length,
  };
}

/**
 * «Объединить»: локальная привычка с тем же названием и типом, что у облачной, склеивается с ней
 * (отметки — по максимуму из двух), остальные локальные привычки добавляются в облако как новые.
 */
export function mergeByName(serverHabits, serverChecks) {
  // У склеенной привычки остаются облачные заметка, описание, график и напоминание —
  // поэтому сначала сохраняем копию данных устройства (как и при «взять из облака»). Без копии — не объединяем.
  if (!backupLocal()) throw new Error("Не удалось сохранить резервную копию — объединение отменено, данные устройства не изменены");
  const serverIds = new Set(serverHabits.map((h) => h.id));
  const serverVal = new Map(serverChecks.map((r) => [`${r.habit_id}|${r.day}`, r.value]));
  const free = new Map();
  for (const s of serverHabits.map(normalizeHabit)) {
    const k = habitKey(s);
    if (!state.habits.some((h) => h.id === s.id) && !free.has(k)) free.set(k, s);
  }
  let merged = 0;
  for (const h of [...state.habits]) {
    if (serverIds.has(h.id)) continue;
    const s = free.get(habitKey(h));
    if (!s) continue;
    free.delete(habitKey(h));
    // Облачная привычка нужна на устройстве сразу: иначе отправка её отметок будет пропущена
    // (отправка идёт до загрузки) и они потеряются.
    if (!state.habits.some((x) => x.id === s.id)) state.habits.push({ ...s, position: h.position });
    for (const [day, v] of Object.entries(state.checks[h.id] || {})) {
      const sv = serverVal.get(`${s.id}|${day}`) || 0;
      (state.checks[s.id] ||= {})[day] = Math.max(v, sv);
      if (v > sv) enqueue(`c:${s.id}:${day}`, "set");
    }
    delete state.checks[h.id];
    state.habits = state.habits.filter((x) => x.id !== h.id);
    for (const k of Object.keys(state.queue)) if (k === "h:" + h.id || k.startsWith(`c:${h.id}:`)) delete state.queue[k];
    merged++;
  }
  const saved = persist();
  emit(false);
  // Не сохранилось — не сообщаем об успехе: устройство не будет связано с аккаунтом, копия прежних данных есть.
  if (!saved) throw new Error("Не удалось сохранить объединённые данные на устройстве — синхронизация остановлена, копия прежних данных сохранена");
  return merged;
}

/** «Взять из облака»: данные устройства сохраняются в резервную копию и заменяются облачными при загрузке. */
export function dropLocalForServer() {
  if (!backupLocal()) throw new Error("Не удалось сохранить резервную копию — данные устройства не заменены");
  state.habits = [];
  state.checks = {};
  state.queue = {};
  const saved = persist();
  emit(false);
  if (!saved) throw new Error("Не удалось сохранить изменения на устройстве — синхронизация остановлена, копия прежних данных сохранена");
}

/** Сохраняет копию данных устройства перед объединением с облаком. Возвращает false, если не удалось. */
export function backupLocal() {
  try {
    localStorage.setItem(BACKUP_KEY, JSON.stringify({ ...exportData(), reason: "before-account-link" }));
    return true;
  } catch (e) {
    console.error("Не удалось сохранить резервную копию", e);
    storageErrorListeners.forEach((fn) => safe(() => fn(e)));
    return false;
  }
}
export function getBackup() {
  try {
    return JSON.parse(localStorage.getItem(BACKUP_KEY) || "null");
  } catch (e) {
    return null;
  }
}

// ---------- экспорт / импорт ----------
export function exportData() {
  return {
    format: "habit-tracker",
    version: 5,
    exportedAt: new Date().toISOString(),
    habits: state.habits,
    checks: state.checks,
  };
}

/** Импорт: новый формат (по id, без дублей) или старый формат артефакта (добавляет привычки). */
export function importData(obj) {
  if (!obj || typeof obj !== "object") throw new Error("Это не похоже на файл трекера");
  const isNew = obj.format === "habit-tracker" || (obj.habits || []).some((h) => "createdOn" in h);
  const incoming = isNew
    ? { habits: (obj.habits || []).map(normalizeHabit), checks: obj.checks || {} }
    : fromLegacy(obj);
  if (!incoming.habits.length) throw new Error("В файле нет привычек");
  let pos = state.habits.reduce((m, h) => Math.max(m, h.position), -1);
  for (const h of incoming.habits) {
    const ex = getHabit(h.id);
    if (ex) Object.assign(ex, h);
    else state.habits.push({ ...h, position: ++pos });
    enqueue("h:" + h.id, "upsert");
    for (const [day, v] of Object.entries(incoming.checks[h.id] || {})) {
      if (!D.isYmd(day) || !(v > 0)) continue;
      const cur = state.checks[h.id]?.[day] || 0;
      if (v > cur) {
        (state.checks[h.id] ||= {})[day] = Math.floor(v);
        enqueue(`c:${h.id}:${day}`, "set");
      }
    }
  }
  persist();
  emit(true);
  return incoming.habits.length;
}
