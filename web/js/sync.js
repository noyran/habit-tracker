// Синхронизация с Supabase. Работает поверх локального хранилища:
// 1) отправляет очередь локальных правок, 2) загружает актуальные данные, 3) слушает Realtime.
// Если Supabase не настроен в config.js — сайт просто работает локально.
import * as S from "./store.js";
import * as D from "./dates.js";

// Точная версия: обновление библиотеки не сломает сайт неожиданно. Обновлять осознанно (и VERSION в sw.js).
const SUPABASE_MODULE = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/+esm";
const HISTORY_DAYS = 400;
const PAGE = 1000;

const cfg = globalThis.HABIT_CONFIG || {};
let sb = null;
let session = null;
let channel = null;
let syncing = false;
let again = false;
let againManual = false;
let timer = null;
// Пользователь и его токен на время одной синхронизации (см. pinned()).
let current = { uid: null, auth: "" };
let status = "local";
let lastError = "";
const listeners = new Set();

export function isConfigured() {
  return Boolean(cfg.supabaseUrl && cfg.supabaseAnonKey);
}

export function getStatus() {
  return {
    status,
    lastError,
    configured: isConfigured(),
    ready: Boolean(sb),
    email: session?.user?.email || "",
    signedIn: Boolean(session),
    lastSync: S.state.meta.lastSync,
    pending: S.pendingCount(),
  };
}

export function onStatus(fn) {
  listeners.add(fn);
  callSafe(fn, getStatus());
  return () => listeners.delete(fn);
}

// Ошибка в одном обработчике интерфейса не должна ломать синхронизацию и остальные обработчики.
function callSafe(fn, arg) {
  try {
    fn(arg);
  } catch (e) {
    console.error(e);
  }
}
function notify() {
  const st = getStatus();
  listeners.forEach((fn) => callSafe(fn, st));
}

function setStatus(s, err = "") {
  status = s;
  lastError = err;
  notify();
}

let initPromise = null;
export function init() {
  if (!isConfigured()) {
    setStatus("local");
    return Promise.resolve();
  }
  if (!initPromise) initPromise = doInit().catch((e) => {
    initPromise = null;
    console.error(e);
    setStatus("offline", "Не удалось загрузить модуль синхронизации. Повторю, когда появится интернет.");
  });
  return initPromise;
}

async function doInit() {
  const { createClient } = await import(SUPABASE_MODULE);
  sb = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: "habit-tracker-auth" },
  });
  sb.auth.onAuthStateChange((_event, s) => {
    session = s;
    // Не вызываем методы Supabase прямо внутри колбэка (рекомендация supabase-js) — откладываем.
    setTimeout(() => {
      if (session) {
        subscribeRealtime();
        syncNow();
      } else {
        unsubscribeRealtime();
        setStatus("signedOut");
      }
    }, 0);
  });
  const { data, error } = await sb.auth.getSession();
  if (error) {
    console.warn("Не удалось прочитать сессию", error);
    setStatus("error", humanError(error));
    return;
  }
  session = data.session;
  if (!session) setStatus("signedOut");
}

// Слушатели среды — подключаются один раз при загрузке модуля.
S.onLocalChange(() => {
  notify();
  schedule(700);
});
addEventListener("online", () => {
  if (!sb) init();
  else syncNow();
});
addEventListener("offline", () => {
  if (sb && session) setStatus("offline");
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") schedule(200);
});

function schedule(ms) {
  clearTimeout(timer);
  timer = setTimeout(syncNow, ms);
}

/** manual = true — пользователь сам нажал «Синхронизировать сейчас». */
export async function syncNow(manual = false) {
  if (!sb || !session) return;
  if (manual) linkPostponed = false;
  if (!navigator.onLine) {
    setStatus("offline");
    return;
  }
  if (syncing) {
    // Синхронизация уже идёт — повторим сразу после неё (и не потеряем ручной запрос).
    again = true;
    if (manual) againManual = true;
    return;
  }
  syncing = true;
  // Вся синхронизация идёт от имени одного пользователя: если он сменится посреди неё — прерываемся.
  const uid = session.user.id;
  current = { uid, auth: `Bearer ${session.access_token}` };
  try {
    setStatus("syncing");
    // Первая синхронизация устройства с этим аккаунтом — загружаем всю историю, дальше только последние дни.
    let fullHistory = !S.state.meta.lastSync || S.syncUser() !== uid;
    if (S.syncUser() !== uid) {
      const linked = await linkDevice(uid);
      if (!linked) {
        setStatus("error", "Выбери, как объединить данные: кнопка статуса вверху");
        return;
      }
    }
    let rejected = [];
    do {
      again = false;
      againManual = false;
      ensureUser(uid);
      rejected = await flush(uid);
      await pull(uid, fullHistory);
      fullHistory = false;
    } while (again);
    S.state.meta.lastSync = new Date().toISOString();
    S.persist();
    if (rejected.length) {
      setStatus(
        "error",
        `Сервер не принял изменений: ${rejected.length} (${rejected[0].message}). Они сохранены на устройстве и будут отправлены снова.`
      );
    } else setStatus("synced");
  } catch (e) {
    if (e?.userChanged) {
      // Вышли или вошли другим аккаунтом — новая синхронизация запустится сама (см. onAuthStateChange).
      console.warn(e.message);
      return;
    }
    // Пропала сеть посреди синхронизации — обычная ситуация: изменения остаются в очереди.
    if (navigator.onLine) console.error(e);
    else console.warn("Синхронизация прервана: нет сети. Изменения отправятся позже.");
    setStatus(navigator.onLine ? "error" : "offline", humanError(e));
  } finally {
    syncing = false;
    if (again) {
      const m = againManual;
      again = false;
      againManual = false;
      setTimeout(() => syncNow(m), 0);
    }
  }
}

// ---------- первая привязка устройства к аккаунту ----------
// Интерфейс задаёт, как спросить пользователя: fn(plan) → Promise<"merge" | "server" | "later">.
// Пока интерфейс не задал обработчик — ничего не решаем за пользователя.
let askLink = async () => "later";
export function setLinkHandler(fn) {
  askLink = fn;
}
let linkPromptOpen = false;
let linkPostponed = false; // «Решить позже»: не спрашиваем снова до ручной синхронизации

/** Возвращает true, если можно продолжать обычную синхронизацию. */
async function linkDevice(uid) {
  // syncNow вызывает linkDevice, только когда устройство не связано с этим аккаунтом.
  // Если оно было связано с ДРУГИМ аккаунтом — его данные и неотправленные правки без спроса сюда не отправляем.
  const switching = Boolean(S.syncUser());
  if (!S.state.habits.length && (!switching || !S.pendingCount())) {
    S.setSyncUser(uid); // на устройстве пусто — просто загрузим облако
    return true;
  }
  if (linkPromptOpen || linkPostponed) return false; // уже спрашиваем или отложено до ручной синхронизации
  const { data: serverHabits, error } = await pinned(sb.from("habits").select("*"));
  if (error) throw error;
  // Устройство уже было связано с ДРУГИМ аккаунтом: его данные без спроса в этот аккаунт не отправляем.
  const plan = { ...S.planLink(serverHabits), switching };
  if (!plan.needsChoice && !plan.switching) {
    S.setSyncUser(uid); // дублей быть не может: либо облако пустое, либо всё совпадает по id
    return true;
  }
  if (linkPromptOpen || linkPostponed) return false; // могло измениться, пока ждали ответ сервера
  linkPromptOpen = true;
  let choice;
  try {
    choice = await askLink(plan);
  } finally {
    linkPromptOpen = false;
  }
  if (choice === "merge") {
    const ids = serverHabits.map((h) => h.id);
    const checks = [];
    for (let from = 0; ids.length; from += PAGE) {
      const { data, error: e } = await pinned(
        sb
          .from("checks")
          .select("habit_id,day,value")
          .in("habit_id", ids)
          .order("habit_id")
          .order("day") // постраничная загрузка надёжна только при однозначном порядке
          .range(from, from + PAGE - 1)
      );
      if (e) throw e;
      checks.push(...data);
      if (data.length < PAGE) break;
    }
    ensureUser(uid);
    S.mergeByName(serverHabits, checks); // бросит ошибку и ничего не изменит, если не удалось сохранить резервную копию
  } else if (choice === "server") {
    ensureUser(uid);
    S.dropLocalForServer();
  } else {
    linkPostponed = true;
    return false;
  }
  S.setSyncUser(uid);
  return true;
}

function humanError(e) {
  const msg = e?.message || String(e);
  if (/fetch|network|Failed to/i.test(msg)) return "Нет связи с сервером";
  if (/JWT|token|401/i.test(msg)) return "Сессия истекла — войди заново";
  return msg;
}

function toRow(h) {
  return {
    id: h.id,
    name: h.name,
    note: h.note,
    description: h.description,
    type: h.type,
    target: h.target,
    category: h.category,
    days: h.days,
    reminder_time: h.reminderTime,
    position: h.position,
    created_on: h.createdOn,
    updated_at: new Date().toISOString(),
  };
}

/** Бросает ошибку, если пользователь вышел или вошёл другим аккаунтом во время синхронизации. */
function ensureUser(uid) {
  if (session?.user?.id !== uid) {
    throw Object.assign(new Error("Аккаунт сменился — синхронизация прервана"), { userChanged: true });
  }
}

/**
 * Каждый запрос синхронизации идёт с токеном того пользователя, от имени которого она началась.
 * Даже если аккаунт сменится, пока запрос в пути, он не попадёт в чужой аккаунт: supabase-js
 * подставляет токен текущей сессии, только если заголовок Authorization не задан.
 */
function pinned(query) {
  ensureUser(current.uid);
  return query.setHeader("Authorization", current.auth);
}

// Ошибка в самих данных — код PostgreSQL класса 22 (неверное значение), 23 (нарушено ограничение)
// или 42501 (запрещено правилами доступа). Сразу повторять бессмысленно, но и выбрасывать правку нельзя:
// она остаётся в очереди, а пользователь видит ошибку.
// Всё остальное — нет сети, истёкшая сессия (PGRST301/303), сбой сервера — прерывает синхронизацию целиком,
// очередь не трогаем, повторим позже.
const isDataError = (err) => /^(22|23)[0-9A-Z]{3}$|^42501$/.test(err?.code || "");

/** Отправляет строки; возвращает те, что сервер отклонил из-за данных: [{ row, message }]. */
async function upsertRows(table, rows, onConflict) {
  if (!rows.length) return [];
  const { error } = await pinned(sb.from(table).upsert(rows, { onConflict }));
  if (!error) return [];
  if (!isDataError(error)) throw error;
  // Пакет отклонён (например, привычку удалили на другом устройстве) — шлём по одной, чтобы прошли остальные.
  const failed = [];
  for (const row of rows) {
    const { error: e } = await pinned(sb.from(table).upsert(row, { onConflict }));
    if (e && !isDataError(e)) throw e;
    if (e) {
      console.warn("Сервер не принял запись", table, row, e.message);
      failed.push({ row, message: e.message });
    }
  }
  return failed;
}

/**
 * Отправляет очередь. Из очереди убирается только то, что сервер подтвердил.
 * Возвращает отклонённые сервером операции: [{ key, message }] — они остаются в очереди.
 */
async function flush(uid) {
  const snap = { ...S.state.queue };
  const keys = Object.keys(snap);
  if (!keys.length) return [];
  const rejected = [];
  const sent = (list) => list.filter((k) => !rejected.some((r) => r.key === k));

  const habitUpserts = keys.filter((k) => k.startsWith("h:") && snap[k].startsWith("upsert"));
  const habitDeletes = keys.filter((k) => k.startsWith("h:") && snap[k].startsWith("delete"));
  const checkKeys = keys.filter((k) => k.startsWith("c:"));

  const hRows = habitUpserts.map((k) => S.getHabit(k.slice(2))).filter(Boolean).map(toRow);
  for (const f of await upsertRows("habits", hRows, "id")) rejected.push({ key: "h:" + f.row.id, message: f.message });
  S.clearQueue(sent(habitUpserts), snap);
  ensureUser(uid);

  const sets = [];
  const dels = new Map();
  for (const k of checkKeys) {
    const [, hid, day] = k.split(":");
    if (!S.getHabit(hid)) continue; // привычки на устройстве уже нет — отправлять нечего, ключ уберётся
    const v = S.getValue(hid, day);
    if (v > 0) sets.push({ habit_id: hid, day, value: v });
    else (dels.get(hid) || dels.set(hid, []).get(hid)).push(day);
  }
  for (const f of await upsertRows("checks", sets, "habit_id,day")) {
    rejected.push({ key: `c:${f.row.habit_id}:${f.row.day}`, message: f.message });
  }
  for (const [hid, days] of dels) {
    const { error } = await pinned(sb.from("checks").delete().eq("habit_id", hid).in("day", days));
    if (error && !isDataError(error)) throw error;
    if (error) for (const day of days) rejected.push({ key: `c:${hid}:${day}`, message: error.message });
  }
  S.clearQueue(sent(checkKeys), snap);

  if (habitDeletes.length) {
    const ids = habitDeletes.map((k) => k.slice(2));
    const { error } = await pinned(sb.from("habits").delete().in("id", ids));
    if (error && !isDataError(error)) throw error;
    if (error) for (const k of habitDeletes) rejected.push({ key: k, message: error.message });
    S.clearQueue(sent(habitDeletes), snap);
  }
  return rejected;
}

async function pull(uid, fullHistory = false) {
  const since = fullHistory ? "0001-01-01" : D.addDays(D.todayYmd(), -HISTORY_DAYS);
  const { data: habits, error } = await pinned(sb.from("habits").select("*").order("position"));
  if (error) throw error;
  const checks = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error: e } = await pinned(
      sb
        .from("checks")
        .select("habit_id,day,value")
        .gte("day", since)
        .order("day")
        .order("habit_id") // в одном дне много отметок: без второго ключа страницы могут терять строки
        .range(from, from + PAGE - 1)
    );
    if (e) throw e;
    checks.push(...data);
    if (data.length < PAGE) break;
  }
  ensureUser(uid);
  S.replaceFromServer(habits, checks, since);
}

function subscribeRealtime() {
  if (channel || !sb) return;
  channel = sb
    .channel("habit-tracker-sync")
    .on("postgres_changes", { event: "*", schema: "public", table: "habits" }, () => schedule(500))
    .on("postgres_changes", { event: "*", schema: "public", table: "checks" }, () => schedule(500))
    .subscribe();
}

function unsubscribeRealtime() {
  if (channel && sb) sb.removeChannel(channel);
  channel = null;
}

// ---------- вход по коду из письма ----------
export async function sendCode(email) {
  await init();
  if (!sb) throw new Error("Синхронизация недоступна");
  const { error } = await sb.auth.signInWithOtp({
    email,
    // Адрес страницы без ?параметров и #якоря — именно он должен быть в Redirect URLs в Supabase.
    options: { shouldCreateUser: true, emailRedirectTo: location.origin + location.pathname },
  });
  if (error) throw error;
}

export async function verifyCode(email, token) {
  const { error } = await sb.auth.verifyOtp({ email, token, type: "email" });
  if (error) throw error;
}

export async function signOut() {
  if (sb) await sb.auth.signOut();
}
