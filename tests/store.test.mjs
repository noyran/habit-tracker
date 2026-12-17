// Тесты логики данных (статусы, серии, миграция, слияние с сервером).
// Запуск:  node --test "tests/*.test.mjs"
// В другом часовом поясе:  TEST_TZ=Europe/Moscow node --test "tests/*.test.mjs"
// (на Windows Node не читает TZ из окружения, поэтому задаём его изнутри процесса)
import { test } from "node:test";
import assert from "node:assert/strict";

if (process.env.TEST_TZ) process.env.TZ = process.env.TEST_TZ;

// Минимальная подмена localStorage для Node.
const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};

// Старые данные артефакта: проверяем, что они подхватываются без удаления.
const LEGACY = {
  habits: [
    { id: "pushups", name: "Отжимания", note: "20 раз", desc: "утром", type: "check", category: "Спорт" },
    { id: "cream", name: "Крем", type: "counter", target: 3, category: "Здоровье" },
  ],
  checks: {
    "2026-12-07_pushups_0": true, // пн 7 декабря
    "2026-12-07_pushups_1": true, // вт 8
    "2026-12-07_cream_2": 3,      // ср 9 — выполнено
    "2026-12-07_cream_3": 1,      // чт 10 — частично
    "bad-key": true,
  },
};
localStorage.setItem("habit-tracker-v4", JSON.stringify(LEGACY));

const D = await import("../web/js/dates.js");
const S = await import("../web/js/store.js");

test("даты считаются по местному календарю", () => {
  const now = new Date();
  const expected = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  assert.equal(D.todayYmd(), expected);
  assert.equal(D.weekday("2026-12-14"), 0); // понедельник
  assert.equal(D.weekday("2026-12-20"), 6); // воскресенье
  assert.equal(D.mondayOf("2026-12-20"), "2026-12-14");
  assert.equal(D.addDays("2026-03-28", 2), "2026-03-30"); // через переход на летнее время
  assert.equal(D.addDays("2026-10-24", 2), "2026-10-26");
  assert.equal(D.diffDays("2026-03-28", "2026-03-30"), 2);
  assert.equal(D.addDays("2024-02-28", 1), "2024-02-29");
  assert.equal(D.formatShort("2026-11-30"), "30 ноя");
  assert.equal(D.formatShort("2026-09-01"), "1 сен");
  assert.equal(D.formatShort("2026-05-09"), "9 мая");
});

test("старые данные артефакта мигрируют, ничего не теряя", () => {
  const hs = S.habits();
  assert.equal(hs.length, 2);
  const push = hs.find((h) => h.name === "Отжимания");
  const cream = hs.find((h) => h.name === "Крем");
  assert.match(push.id, /^[0-9a-f-]{36}$/);
  assert.equal(push.description, "утром");
  assert.equal(push.createdOn, "2026-12-07");
  assert.deepEqual(push.days, [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(S.getValue(push.id, "2026-12-07"), 1);
  assert.equal(S.getValue(push.id, "2026-12-08"), 1);
  assert.equal(S.getValue(cream.id, "2026-12-09"), 3);
  assert.equal(S.getValue(cream.id, "2026-12-10"), 1);
  assert.equal(cream.target, 3);
  // Всё попало в очередь на отправку в облако.
  assert.ok(S.state.queue["h:" + push.id]);
  assert.ok(S.state.queue[`c:${push.id}:2026-12-07`]);
  // Старый ключ не удалён.
  assert.ok(localStorage.getItem("habit-tracker-v4"));
});

test("статусы дня: выполнено / не выполнено / сегодня / не по графику / будущее", () => {
  const today = "2026-12-16"; // среда
  const h = S.normalizeHabit({ id: "t1", name: "Тест", createdOn: "2026-12-10", days: [0, 1, 2, 3, 4] });
  S.state.habits.push(h);
  S.setValue("t1", "2026-12-14", 1);
  assert.equal(S.status(h, "2026-12-09", today), "before");
  assert.equal(S.status(h, "2026-12-11", today), "missed"); // пт без отметки
  assert.equal(S.status(h, "2026-12-12", today), "off");    // сб не по графику
  assert.equal(S.status(h, "2026-12-14", today), "done");
  assert.equal(S.status(h, "2026-12-16", today), "pending"); // сегодня НЕ считается проваленным
  assert.equal(S.status(h, "2026-12-17", today), "future");
});

test("серии: сегодняшний день не обрывает серию, выходные по графику пропускаются", () => {
  const today = "2026-12-16";
  const h = S.normalizeHabit({ id: "t2", name: "Будни", createdOn: "2026-12-01", days: [0, 1, 2, 3, 4] });
  S.state.habits.push(h);
  for (const d of ["2026-12-10", "2026-12-11", "2026-12-14", "2026-12-15"]) S.setValue("t2", d, 1);
  assert.equal(S.currentStreak(h, today), 4); // чт, пт, (сб/вс пропуск), пн, вт; ср ещё сегодня
  S.setValue("t2", today, 1);
  assert.equal(S.currentStreak(h, today), 5);
  assert.equal(S.bestStreak(h, today), 5);
  assert.equal(S.currentStreak(h, "2026-12-18"), 0); // чт 17 пропущен
});

test("счётчик: нажатие добавляет до цели, на полном — сброс", () => {
  const h = S.normalizeHabit({ id: "t3", name: "Вода", type: "counter", target: 2, createdOn: "2026-12-16" });
  S.state.habits.push(h);
  assert.equal(S.tap(h, "2026-12-16"), false);
  assert.equal(S.getValue("t3", "2026-12-16"), 1);
  assert.equal(S.tap(h, "2026-12-16"), true);
  assert.equal(S.isDone(h, "2026-12-16"), true);
  S.tap(h, "2026-12-16");
  assert.equal(S.getValue("t3", "2026-12-16"), 0);
});

test("очередь: правка во время отправки не теряется", () => {
  S.setValue("t3", "2026-12-15", 1);
  const snap = { ...S.state.queue };
  S.setValue("t3", "2026-12-15", 2); // правка «во время» отправки
  S.clearQueue(["c:t3:2026-12-15"], snap);
  assert.ok(S.state.queue["c:t3:2026-12-15"], "ключ должен остаться в очереди");
  const snap2 = { ...S.state.queue };
  S.clearQueue(["c:t3:2026-12-15"], snap2);
  assert.equal(S.state.queue["c:t3:2026-12-15"], undefined);
});

test("очередь: A → B → A во время отправки (ABA) не теряет правку", () => {
  S.setValue("t3", "2026-12-14", 1); // A
  const snap = { ...S.state.queue }; // отправка началась со значением A
  S.setValue("t3", "2026-12-14", 0); // B
  S.setValue("t3", "2026-12-14", 1); // снова A — значение то же, но правка новая
  assert.notEqual(S.state.queue["c:t3:2026-12-14"], snap["c:t3:2026-12-14"], "у новой правки другой номер");
  S.clearQueue(["c:t3:2026-12-14"], snap); // первая отправка завершилась
  assert.ok(S.state.queue["c:t3:2026-12-14"], "ключ остаётся: отправится ещё раз");
  // Удаление во время отправки обновления тоже не теряется.
  const { id } = S.saveHabit({ name: "Удалю во время отправки" });
  assert.ok(S.state.queue["h:" + id].startsWith("upsert"));
  const snap2 = { ...S.state.queue };
  S.deleteHabit(id);
  assert.equal(S.getHabit(id), null);
  S.clearQueue(["h:" + id], snap2);
  assert.match(S.state.queue["h:" + id], /^delete/, "удаление осталось в очереди");
});

test("слияние с сервером: серверные данные + неотправленные локальные правки", () => {
  // Сбрасываем очередь, как после успешной отправки.
  for (const k of Object.keys(S.state.queue)) delete S.state.queue[k];
  const local = S.saveHabit({ name: "Локальная, ещё не отправлена" });
  S.setValue("t1", "2026-12-15", 1); // неотправленная отметка
  const serverHabits = [
    { id: "t1", name: "Тест (переименован на телефоне)", type: "check", target: 1, days: [0, 1, 2, 3, 4], created_on: "2026-12-10", position: 0 },
    { id: "srv", name: "С телефона", type: "check", target: 1, days: [0, 1, 2, 3, 4, 5, 6], created_on: "2026-12-16", position: 5 },
  ];
  const serverChecks = [
    { habit_id: "t1", day: "2026-12-14", value: 1 },
    { habit_id: "srv", day: "2026-12-16", value: 1 },
  ];
  S.replaceFromServer(serverHabits, serverChecks, "2025-11-01");
  const names = S.habits().map((h) => h.name);
  assert.ok(names.includes("Тест (переименован на телефоне)"));
  assert.ok(names.includes("С телефона"));
  assert.ok(names.includes(local.name), "неотправленная привычка сохраняется");
  assert.ok(!names.includes("Будни"), "привычки, удалённые на другом устройстве, исчезают");
  assert.equal(S.getValue("t1", "2026-12-15"), 1, "неотправленная отметка сохраняется");
  assert.equal(S.getValue("srv", "2026-12-16"), 1);
});

test("импорт: новый формат не создаёт дублей, старый — добавляет", () => {
  const before = S.habits().length;
  const exported = JSON.parse(JSON.stringify(S.exportData()));
  S.importData(exported);
  assert.equal(S.habits().length, before);
  S.importData(LEGACY);
  assert.equal(S.habits().length, before + 2);
  assert.throws(() => S.importData({ foo: 1 }));
});

test("первый вход: старые данные, импортированные на двух устройствах, не задваиваются", () => {
  // Устройство B: те же привычки, что «в облаке» (импорт на устройстве A), но с другими id.
  for (const k of Object.keys(S.state.queue)) delete S.state.queue[k];
  S.state.habits = [];
  S.state.checks = {};
  S.importData(LEGACY); // локальные: Отжимания (12-07, 12-08), Крем-счётчик (12-09: 3, 12-10: 1)
  const serverHabits = [
    { id: "srv-push", name: "  отжимания ", type: "check", target: 1, days: [0, 1, 2, 3, 4, 5, 6], created_on: "2026-12-07", position: 0 },
    { id: "srv-cream", name: "Крем", type: "counter", target: 3, days: [0, 1, 2, 3, 4, 5, 6], created_on: "2026-12-07", position: 1 },
    { id: "srv-only", name: "Чтение", type: "check", target: 1, days: [0, 1, 2, 3, 4, 5, 6], created_on: "2026-12-01", position: 2 },
  ];
  const serverChecks = [
    { habit_id: "srv-push", day: "2026-12-07", value: 1 },
    { habit_id: "srv-cream", day: "2026-12-10", value: 3 }, // в облаке больше, чем локально (1)
  ];
  const plan = S.planLink(serverHabits);
  assert.deepEqual(plan, { needsChoice: true, localOnly: 2, serverOnly: 3, matches: 2 });

  localStorage.removeItem("habit-tracker-backup-before-link");
  assert.equal(S.mergeByName(serverHabits, serverChecks), 2);
  // У склеенной привычки остались облачные поля; локальные заметка и описание — в резервной копии.
  assert.equal(S.getHabit("srv-push").note, "");
  const backup = S.getBackup();
  assert.ok(backup, "перед объединением создана резервная копия");
  const pushBackup = backup.habits.find((h) => h.name === "Отжимания");
  assert.equal(pushBackup.note, "20 раз");
  assert.equal(pushBackup.description, "утром");
  assert.equal(backup.habits.length, 2, "в копии все привычки устройства");
  assert.deepEqual(S.habits().map((h) => h.id).sort(), ["srv-cream", "srv-push"],
    "локальные копии заменены облачными сразу (иначе отправка пропустит их отметки)");
  // Отправка (flush) берёт только отметки привычек, которые есть на устройстве — проверяем, что они есть.
  for (const k of Object.keys(S.state.queue)) assert.ok(S.getHabit(k.split(":")[1]), `привычка для ${k} есть на устройстве`);
  // Отправятся только отметки, которых в облаке нет или там меньше.
  const queued = Object.keys(S.state.queue).sort();
  assert.deepEqual(queued, ["c:srv-cream:2026-12-09", "c:srv-push:2026-12-08"]);
  assert.equal(S.getValue("srv-cream", "2026-12-10"), 3, "берётся максимум");

  // После загрузки из облака: 3 привычки, без дублей, отметки объединены.
  S.replaceFromServer(serverHabits, serverChecks, "2025-11-01");
  assert.equal(S.habits().length, 3);
  assert.equal(S.getValue("srv-push", "2026-12-08"), 1);
  assert.equal(S.getValue("srv-cream", "2026-12-09"), 3);
});

test("первый вход: без риска дублей выбор не нужен", () => {
  const same = S.habits().map((h) => ({ ...h, created_on: h.createdOn }));
  assert.equal(S.planLink(same).needsChoice, false, "всё совпадает по id");
  assert.equal(S.planLink([]).needsChoice, false, "облако пустое");
});

test("«взять из облака»: локальные данные уходят в резервную копию", () => {
  S.saveHabit({ name: "Только на этом устройстве" });
  S.dropLocalForServer();
  assert.equal(S.habits().length, 0);
  assert.equal(Object.keys(S.state.queue).length, 0, "локальные изменения не отправятся");
  const backup = S.getBackup();
  assert.ok(backup.habits.some((h) => h.name === "Только на этом устройстве"));
  S.setSyncUser("user-1");
  assert.equal(S.syncUser(), "user-1");
});

test("память браузера не принимает запись: пользователь предупреждён, без копии ничего не заменяется", () => {
  const errors = [];
  const off = S.onStorageError((e) => errors.push(e));
  const realSet = localStorage.setItem;
  localStorage.setItem = () => {
    throw new Error("QuotaExceededError");
  };
  try {
    assert.equal(S.persist(), false);
    assert.equal(errors.length, 1, "интерфейс узнал об ошибке");
    const before = JSON.stringify({ habits: S.state.habits, checks: S.state.checks, queue: S.state.queue });
    const server = [{ id: "srv-x", name: S.habits()[0]?.name || "x", type: "check", target: 1, days: [0, 1, 2, 3, 4, 5, 6], created_on: "2026-12-01", position: 0 }];
    assert.throws(() => S.mergeByName(server, []), /резервную копию/);
    assert.throws(() => S.dropLocalForServer(), /резервную копию/);
    assert.equal(JSON.stringify({ habits: S.state.habits, checks: S.state.checks, queue: S.state.queue }), before, "данные устройства не изменились");
  } finally {
    localStorage.setItem = realSet;
    off();
  }
  assert.equal(S.persist(), true);
});

test("копия сохранилась, а результат объединения — нет: об успехе не сообщается", () => {
  const realSet = localStorage.setItem;
  localStorage.setItem = (k, v) => {
    if (k === "habit-tracker-v5") throw new Error("QuotaExceededError");
    return realSet(k, v);
  };
  const local = S.saveHabit({ name: "Перед объединением" });
  try {
    const server = [{ id: "srv-y", name: "Перед объединением", type: "check", target: 1, days: [0, 1, 2, 3, 4, 5, 6], created_on: "2026-12-01", position: 0 }];
    assert.throws(() => S.mergeByName(server, []), /Не удалось сохранить объединённые данные/);
    assert.ok(S.getBackup().habits.some((h) => h.id === local.id), "копия прежних данных есть");
    assert.throws(() => S.dropLocalForServer(), /Не удалось сохранить изменения/);
  } finally {
    localStorage.setItem = realSet;
  }
});

test("удаление привычки чистит отметки и ставит удаление в очередь", () => {
  S.deleteHabit("srv");
  assert.equal(S.getHabit("srv"), null);
  assert.equal(S.state.checks.srv, undefined);
  assert.match(S.state.queue["h:srv"], /^delete/);
});
