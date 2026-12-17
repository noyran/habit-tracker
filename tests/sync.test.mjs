// Тесты синхронизации (web/js/sync.js) с поддельным Supabase в памяти — без сети и без настоящего проекта.
// Запуск вместе с остальными:  node --test "tests/*.test.mjs"
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

if (process.env.TEST_TZ) process.env.TZ = process.env.TEST_TZ;

// supabase-js грузится с CDN — подменяем его поддельным модулем.
const MOCK = new URL("./mock-supabase.mjs", import.meta.url).href;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith("https://cdn.jsdelivr.net/")) return { url: MOCK, shortCircuit: true };
    return next(spec, ctx);
  },
});

// Окружение браузера, нужное sync.js.
const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};
globalThis.HABIT_CONFIG = { supabaseUrl: "https://test.supabase.co", supabaseAnonKey: "sb_publishable_test" };
globalThis.addEventListener = () => {};
globalThis.document = { visibilityState: "visible", addEventListener() {} };
Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true });

const M = await import(MOCK);
const D = await import("../web/js/dates.js");
const S = await import("../web/js/store.js");
const Sync = await import("../web/js/sync.js");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Ждём, пока отработают отложенные синхронизации (после правок sync.js планирует их сам). */
async function idle() {
  await sleep(800);
  while (Sync.getStatus().status === "syncing") await sleep(10);
}
const queueKeys = () => Object.keys(S.state.queue).sort();
const today = D.todayYmd();
const ago = (n) => D.addDays(today, -n);

M.setUser("user-a");
await Sync.init();
await idle();

test("обычная синхронизация: привычка и отметка уходят в облако, очередь пустеет", async () => {
  const h = S.saveHabit({ name: "Отжимания" });
  S.setValue(h.id, today, 1);
  await Sync.syncNow();
  await idle();
  assert.equal(Sync.getStatus().status, "synced");
  assert.deepEqual(queueKeys(), []);
  assert.ok(M.db.habits.some((x) => x.id === h.id && x.user_id === "user-a"));
  assert.ok(M.db.checks.some((x) => x.habit_id === h.id && x.day === today));
});

test("сервер отклонил одну запись из пакета: остальные уходят, отклонённая остаётся в очереди", async () => {
  const h = S.saveHabit({ name: "Чтение" });
  await Sync.syncNow();
  await idle();
  S.setValue(h.id, ago(1), 1);
  S.setValue(h.id, ago(2), 1);
  const bad = `c:${h.id}:${ago(2)}`;
  // Нарушение ограничения базы (код 23514) — только для строки за позавчера.
  M.ctl.fail = (q) =>
    q.op === "upsert" && q.table === "checks" && q.rows.some((r) => r.day === ago(2))
      ? { code: "23514", message: "check constraint" }
      : null;
  await Sync.syncNow();
  assert.deepEqual(queueKeys(), [bad], "в очереди только отклонённая правка");
  assert.equal(Sync.getStatus().status, "error");
  assert.match(Sync.getStatus().lastError, /не принял изменений: 1/);
  assert.ok(M.db.checks.some((x) => x.habit_id === h.id && x.day === ago(1)), "вторая отметка отправлена");
  assert.equal(S.getValue(h.id, ago(2)), 1, "на устройстве правка на месте");

  M.ctl.fail = null; // ошибку исправили
  await Sync.syncNow();
  await idle();
  assert.deepEqual(queueKeys(), []);
  assert.equal(Sync.getStatus().status, "synced");
  assert.ok(M.db.checks.some((x) => x.habit_id === h.id && x.day === ago(2)));
});

test("истёкшая сессия (PGRST301) и сбой сервера: очередь не трогается", async () => {
  const h = S.saveHabit({ name: "Вода" });
  S.setValue(h.id, today, 1);
  const before = queueKeys();
  for (const code of ["PGRST301", "PGRST000", undefined]) {
    M.ctl.fail = (q) => (q.op === "upsert" ? { code, message: code ? "JWT expired" : "Failed to fetch" } : null);
    await Sync.syncNow();
    assert.deepEqual(queueKeys(), before, `ошибка ${code ?? "сети"}: ничего не потеряно`);
    assert.equal(Sync.getStatus().status, "error");
    assert.doesNotMatch(Sync.getStatus().lastError, /не принял/, "это не «плохие данные», а временный сбой — синхронизация прервана целиком");
  }
  M.ctl.fail = null;
  await Sync.syncNow();
  await idle();
  assert.deepEqual(queueKeys(), []);
  assert.ok(M.db.checks.some((x) => x.habit_id === h.id && x.day === today));
});

test("отклонённое удаление привычки остаётся в очереди", async () => {
  const h = S.saveHabit({ name: "Удалю" });
  await Sync.syncNow();
  await idle();
  S.deleteHabit(h.id);
  M.ctl.fail = (q) => (q.op === "delete" && q.table === "habits" ? { code: "42501", message: "permission denied" } : null);
  await Sync.syncNow();
  assert.match(S.state.queue["h:" + h.id], /^delete/);
  M.ctl.fail = null;
  await Sync.syncNow();
  await idle();
  assert.equal(S.state.queue["h:" + h.id], undefined);
  assert.ok(!M.db.habits.some((x) => x.id === h.id), "удалена в облаке");
});

test("загрузка больше 1000 отметок по страницам ничего не теряет и не задваивает", async () => {
  // В облаке 3 привычки × 400 дней = 1200 отметок (как будто их сделали на другом устройстве).
  // 3 отметки в день → граница страницы (1000) попадает внутрь дня, где порядок без второго ключа случаен.
  for (let i = 0; i < 3; i++) {
    const id = `00000000-0000-4000-8000-00000000000${i}`;
    M.db.habits.push({ id, user_id: "user-a", name: `Облачная ${i}`, type: "check", target: 1, days: S.ALL_DAYS, position: 10 + i, created_on: ago(450) });
    for (let d = 0; d < 400; d++) M.db.checks.push({ habit_id: id, day: ago(d), value: 1, user_id: "user-a" });
  }
  for (let run = 0; run < 3; run++) {
    await Sync.syncNow();
    let n = 0;
    for (let i = 0; i < 3; i++) n += Object.keys(S.state.checks[`00000000-0000-4000-8000-00000000000${i}`] || {}).length;
    assert.equal(n, 1200, `прогон ${run + 1}: все отметки на месте`);
  }
  await idle();
});

test("аккаунт сменился, пока запрос в пути: запрос всё равно уходит от имени A", async () => {
  const h = S.saveHabit({ name: "В пути" });
  S.setValue(h.id, today, 1);
  M.db.log = [];
  // Смена происходит после проверки и до того, как сервер обработал запрос.
  M.ctl.before = (q) => {
    if (q.op === "upsert" && q.table === "habits" && M.ctl.user === "user-a") M.setUser("user-b");
  };
  await Sync.syncNow();
  M.ctl.before = null;
  assert.deepEqual(M.db.log.filter((x) => x.uid === "user-b" && x.op !== "select"), [], "от имени B ничего не записано");
  assert.ok(M.db.habits.some((x) => x.id === h.id && x.user_id === "user-a"), "привычка ушла в аккаунт A");
  assert.ok(S.state.queue[`c:${h.id}:${today}`], "отметка не отправлена и осталась в очереди");
  M.setUser("user-a");
  await idle();
  assert.deepEqual(queueKeys(), [], "после возврата в A всё отправлено");
});

test("аккаунт сменился между отказом пакета и повтором по одной: повтор не выполняется", async () => {
  const h = S.saveHabit({ name: "Пакет" });
  await Sync.syncNow();
  await idle();
  S.setValue(h.id, ago(5), 1);
  S.setValue(h.id, ago(6), 1);
  M.db.log = [];
  M.ctl.fail = (q) => (q.op === "upsert" && q.table === "checks" && q.rows.length > 1 ? { code: "23514", message: "batch" } : null);
  M.ctl.after = (q) => {
    if (q.op === "upsert" && q.table === "checks" && q.rows.length > 1 && M.ctl.user === "user-a") M.setUser("user-b");
  };
  await Sync.syncNow();
  M.ctl.fail = null;
  M.ctl.after = null;
  assert.deepEqual(M.db.log.filter((x) => x.uid === "user-b" && x.op !== "select"), []);
  assert.ok(S.state.queue[`c:${h.id}:${ago(5)}`] && S.state.queue[`c:${h.id}:${ago(6)}`], "обе правки в очереди");
  M.setUser("user-a");
  await idle();
  assert.deepEqual(queueKeys(), []);
});

test("на устройстве нет привычек, но есть неотправленные удаления аккаунта A: B не получает их без спроса", async () => {
  await Sync.syncNow();
  await idle();
  const ids = S.habits().map((h) => h.id);
  assert.ok(ids.length > 0);
  M.db.log = [];
  for (const id of ids) S.deleteHabit(id);
  M.setUser("user-b"); // сразу, до отправки удалений
  await idle();
  assert.deepEqual(M.db.log.filter((x) => x.uid === "user-b" && x.op !== "select"), [], "от имени B ничего не отправлено");
  assert.equal(S.syncUser(), "user-a", "устройство не привязано к B без решения пользователя");
  assert.match(Sync.getStatus().lastError, /Выбери, как объединить/);
  M.setUser("user-a"); // вернулись в A — удаления уходят туда, куда должны
  await idle();
  assert.deepEqual(queueKeys(), []);
  assert.ok(!M.db.habits.some((x) => ids.includes(x.id)), "привычки удалены в аккаунте A");
});

test("на пустом устройстве без неотправленных правок вход другим аккаунтом не требует выбора", async () => {
  assert.equal(S.habits().length, 0);
  // У C в облаке есть очень старая отметка (больше 400 дней назад) — новое устройство должно получить её тоже.
  const oldId = "00000000-0000-4000-8000-0000000000c1";
  M.db.habits.push({ id: oldId, user_id: "user-c", name: "Давняя", type: "check", target: 1, days: S.ALL_DAYS, position: 0, created_on: ago(900) });
  M.db.checks.push({ habit_id: oldId, day: ago(800), value: 1, user_id: "user-c" });
  M.setUser("user-c");
  await idle();
  assert.equal(S.syncUser(), "user-c");
  assert.equal(S.getValue(oldId, ago(800)), 1, "при первой синхронизации загружается вся история");
  // Дальше загружаются только последние 400 дней, но старые отметки на устройстве остаются.
  await Sync.syncNow();
  assert.equal(S.getValue(oldId, ago(800)), 1, "старая отметка не пропала при обычной синхронизации");
  assert.equal(Sync.getStatus().status, "synced");
  // Возврат в A: на устройстве данные C → нужен выбор. Пользователь выбирает «взять из облака».
  Sync.setLinkHandler(async (plan) => {
    assert.equal(plan.switching, true);
    return "server";
  });
  M.setUser("user-a");
  await idle();
  await Sync.syncNow(true); // раньше выбрали «решить позже» — вопрос снова задаётся по кнопке «Синхронизировать сейчас»
  await idle();
  Sync.setLinkHandler(async () => "later");
  assert.equal(S.syncUser(), "user-a");
  assert.equal(S.getHabit(oldId), null, "данные C не остались на устройстве и не ушли в A");
  assert.ok(!M.db.habits.some((x) => x.user_id === "user-a" && x.id === oldId));
  assert.ok(S.getBackup().habits.some((h) => h.id === oldId), "копия данных C сохранена");
});

test("смена аккаунта посреди синхронизации: данные не уходят новому пользователю", async () => {
  const h = S.saveHabit({ name: "Личное A" });
  S.setValue(h.id, today, 1);
  M.db.log = [];
  // Сразу после отправки привычек пользователь «вышел и вошёл» другим аккаунтом.
  M.ctl.after = (q) => {
    if (q.op === "upsert" && q.table === "habits" && M.ctl.user === "user-a") M.setUser("user-b");
  };
  await Sync.syncNow();
  await idle();
  M.ctl.after = null;
  const writesByB = M.db.log.filter((x) => x.uid === "user-b" && x.op !== "select");
  assert.deepEqual(writesByB, [], "от имени B ничего не записано");
  assert.ok(!M.db.habits.some((x) => x.user_id === "user-b"), "у B в облаке пусто");
  assert.ok(!M.db.checks.some((x) => x.user_id === "user-b"));
  // Устройство было связано с A → для B нужен явный выбор; без обработчика интерфейса — «решить позже».
  assert.equal(S.syncUser(), "user-a");
  assert.equal(Sync.getStatus().status, "error");
  assert.match(Sync.getStatus().lastError, /Выбери, как объединить/);
  assert.ok(S.state.queue[`c:${h.id}:${today}`], "правка для A осталась в очереди");
});
