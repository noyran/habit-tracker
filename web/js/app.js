// Интерфейс трекера. Вся логика данных — в store.js, синхронизация — в sync.js.
import * as D from "./dates.js";
import * as S from "./store.js";
import * as Sync from "./sync.js";

const DAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const ui = {
  weekStart: D.mondayOf(D.todayYmd()),
  cat: "Все",
  editingId: null,
  lastLevel: null,
  remindersOn: false,
  pendingEmail: "",
};

// ---------- рендер ----------
function render() {
  const today = D.todayYmd();
  $("todayLabel").textContent = D.formatLong(today);
  renderXP(today);
  renderToday(today);
  renderFilters();
  renderWeek(today);
  renderBars(today);
  renderHabitStats(today);
  renderHeatmap(today);
}

const XP_CIRC = 2 * Math.PI * 32;
function renderXP(today) {
  const t = S.totals(today);
  const level = Math.floor(t.xp / 100) + 1;
  const inLevel = t.xp % 100;
  $("xpLevelNum").textContent = level;
  $("xpTitle").textContent = `${t.xp} XP`;
  $("xpSub").textContent = `До уровня ${level + 1}: ${100 - inLevel} XP`;
  const fill = $("xpRingFill");
  fill.setAttribute("stroke-dasharray", XP_CIRC);
  requestAnimationFrame(() => fill.setAttribute("stroke-dashoffset", XP_CIRC * (1 - inLevel / 100)));
  if (ui.lastLevel !== null && level > ui.lastLevel) {
    restartAnim($("xpRingWrap"), "levelup");
    restartAnim($("xpToast"), "show");
  }
  ui.lastLevel = level;
  $("statStreak").textContent = t.bestCurrent;
  $("statRate").textContent = t.rate30 === null ? "—" : Math.round(t.rate30 * 100) + "%";
  $("statTotal").textContent = t.doneDays;
}

function restartAnim(el, cls) {
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}

const RING = 2 * Math.PI * 15;
function ring(value, target) {
  const pct = Math.min(1, value / target);
  return `<svg viewBox="0 0 36 36" aria-hidden="true"><circle class="track" cx="18" cy="18" r="15"></circle>
    <circle class="fill" cx="18" cy="18" r="15" stroke-dasharray="${RING}" stroke-dashoffset="${RING * (1 - pct)}"></circle></svg>`;
}

function streakBadge(h, today) {
  const cur = S.currentStreak(h, today);
  return cur > 0 ? `<span class="flame" title="Текущая серия: ${cur} дн. Рекорд: ${S.bestStreak(h, today)} дн.">🔥${cur}</span>` : "";
}

function catTag(h) {
  if (!h.category) return "";
  const c = catColor(h.category);
  return `<span class="cat-tag" style="--cat-h:${c}">${esc(h.category)}</span>`;
}

function catColor(cat) {
  let hash = 0;
  for (let i = 0; i < cat.length; i++) hash = (hash * 31 + cat.charCodeAt(i)) >>> 0;
  return hash % 360;
}

function renderToday(today) {
  const list = S.habits();
  const box = $("todayList");
  if (!list.length) {
    box.innerHTML = `<div class="empty">
      <p>Пока нет привычек.</p>
      <div class="btn-row center">
        <button type="button" class="primary-btn" data-action="new-habit">Добавить первую</button>
        <button type="button" class="ghost-btn" data-action="open-account">Перенести из старого трекера</button>
      </div></div>`;
    $("todayProgress").textContent = "";
    return;
  }
  let planned = 0;
  let done = 0;
  box.innerHTML = list
    .map((h) => {
      const st = S.status(h, today, today);
      const v = S.getValue(h.id, today);
      const t = S.targetOf(h);
      if (st === "done" || st === "pending") planned++;
      if (st === "done") done++;
      const meta = [h.note && esc(h.note), st === "off" ? "сегодня по графику отдых" : "", h.reminderTime ? `⏰ ${esc(h.reminderTime)}` : ""]
        .filter(Boolean)
        .join(" · ");
      const control =
        h.type === "counter"
          ? `<div class="t-counter">
              <button type="button" class="round-btn" data-action="dec" data-id="${h.id}" aria-label="Минус один" ${v ? "" : "disabled"}>−</button>
              <div class="cring ${v >= t ? "full" : ""}">${ring(v, t)}<span>${v}/${t}</span></div>
              <button type="button" class="round-btn" data-action="inc" data-id="${h.id}" aria-label="Плюс один">+</button>
            </div>`
          : `<button type="button" class="t-check st-${st}" data-action="today-toggle" data-id="${h.id}"
               aria-pressed="${st === "done"}" aria-label="${st === "done" ? "Снять отметку" : "Отметить выполненной"}: ${esc(h.name)}"></button>`;
      return `<div class="t-row st-${st}">
        <div class="t-main">
          <button type="button" class="hname" data-action="edit" data-id="${h.id}">${catTag(h)}${esc(h.name)}</button>${streakBadge(h, today)}
          ${meta ? `<small>${meta}</small>` : ""}
        </div>
        ${control}
      </div>`;
    })
    .join("");
  $("todayProgress").textContent = planned ? `${done} из ${planned}` : "";
}

function renderFilters() {
  const cats = [...new Set(S.state.habits.map((h) => h.category).filter(Boolean))];
  if (!cats.includes(ui.cat)) ui.cat = "Все";
  const box = $("filters");
  if (!cats.length) {
    box.innerHTML = "";
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.innerHTML = ["Все", ...cats]
    .map((c) => {
      const style = c === "Все" ? "" : `style="--cat-h:${catColor(c)}"`;
      return `<button type="button" class="pill ${c === ui.cat ? "active" : ""} ${c === "Все" ? "all" : ""}" ${style}
        data-action="filter" data-cat="${esc(c)}" aria-pressed="${c === ui.cat}">${esc(c)}</button>`;
    })
    .join("");
}

const STATUS_LABEL = {
  done: "выполнено",
  missed: "не выполнено",
  pending: "сегодня, ещё не отмечено",
  off: "не по графику",
  before: "до начала отслеживания",
  future: "будущий день",
};

function renderWeek(today) {
  const ws = ui.weekStart;
  const we = D.addDays(ws, 6);
  const isCurrent = ws === D.mondayOf(today);
  $("weekLabel").textContent = isCurrent ? "Эта неделя" : `${D.formatShort(ws)} – ${D.formatShort(we)}`;
  const dates = DAYS.map((_, i) => D.addDays(ws, i));
  const list = S.habits().filter((h) => ui.cat === "Все" || h.category === ui.cat);
  const head = `<div class="wg-row wg-head"><div class="wg-name"></div><div class="wg-cells">${dates
    .map((d, i) => `<div class="wg-day ${d === today ? "is-today" : ""}"><b>${DAYS[i]}</b><span>${D.parseYmd(d).getDate()}</span></div>`)
    .join("")}</div></div>`;
  if (!list.length) {
    $("weekGrid").innerHTML = head + `<div class="empty small">${S.state.habits.length ? "Нет привычек в этой категории" : "Добавь привычку, и здесь появится неделя"}</div>`;
    return;
  }
  const rows = list
    .map((h) => {
      const t = S.targetOf(h);
      const cells = dates
        .map((d) => {
          const st = S.status(h, d, today);
          const v = S.getValue(h.id, d);
          let inner = "";
          if (h.type === "counter" && v > 0 && st !== "done") inner = `<span class="cnt">${v}/${t}</span>`;
          else if (st === "done") inner = h.type === "counter" ? `<span class="cnt">${v}</span>` : "";
          const label = `${esc(h.name)}, ${D.formatShort(d)}: ${STATUS_LABEL[st]}${h.type === "counter" ? ` (${v}/${t})` : ""}`;
          return `<button type="button" class="cell st-${st} ${d === today ? "is-today" : ""}" data-action="cell" data-id="${h.id}" data-day="${d}"
            aria-label="${label}" title="${label}" ${st === "future" ? "disabled" : ""}>${inner}</button>`;
        })
        .join("");
      return `<div class="wg-row">
        <div class="wg-name"><button type="button" class="hname" data-action="edit" data-id="${h.id}">${esc(h.name)}</button>${streakBadge(h, today)}</div>
        <div class="wg-cells">${cells}</div>
      </div>`;
    })
    .join("");
  $("weekGrid").innerHTML = head + rows;
}

function renderBars(today) {
  const ws = ui.weekStart;
  $("barsLabel").textContent = ws === D.mondayOf(today) ? "эта неделя" : `${D.formatShort(ws)} – ${D.formatShort(D.addDays(ws, 6))}`;
  $("weekBars").innerHTML = DAYS.map((name, i) => {
    const d = D.addDays(ws, i);
    const f = d > today ? null : S.dayFraction(d, today);
    const pct = f === null ? 0 : Math.round(f * 100);
    return `<div class="bar-col" title="${D.formatShort(d)}: ${f === null ? "нет данных" : pct + "%"}">
      <span class="bar-v">${f === null ? "" : pct + "%"}</span>
      <div class="b ${!pct ? "empty" : ""}" style="height:${Math.max(4, pct * 0.7)}px"></div>
      <span class="l ${d === today ? "is-today" : ""}">${name}</span>
    </div>`;
  }).join("");
}

function renderHabitStats(today) {
  const list = S.habits();
  if (!list.length) {
    $("habitStats").innerHTML = "";
    return;
  }
  $("habitStats").innerHTML =
    `<div class="hs-row hs-head"><span class="hs-name">Привычка</span><span>Серия</span><span>Рекорд</span><span>30 дней</span></div>` +
    list
      .map((h) => {
        const r = S.completionRate(h, 30, today);
        const pct = r === null ? null : Math.round(r * 100);
        return `<div class="hs-row">
          <span class="hs-name">${esc(h.name)}</span>
          <span>${S.currentStreak(h, today)}</span>
          <span>${S.bestStreak(h, today)}</span>
          <span class="hs-rate">${pct === null ? "—" : `<i style="--p:${pct}%"></i>${pct}%`}</span>
        </div>`;
      })
      .join("");
}

function renderHeatmap(today) {
  const weeks = 16;
  const start = D.addDays(D.mondayOf(today), -(weeks - 1) * 7);
  let html = "";
  for (let w = 0; w < weeks; w++) {
    for (let d = 0; d < 7; d++) {
      const ds = D.addDays(start, w * 7 + d);
      if (ds > today) {
        html += `<i class="heat-cell future"></i>`;
        continue;
      }
      const f = S.dayFraction(ds, today);
      const lvl = f === null || f <= 0 ? 0 : f < 0.34 ? 1 : f < 0.75 ? 2 : 3;
      html += `<i class="heat-cell l${lvl} ${ds === today ? "is-today" : ""}" title="${D.formatShort(ds)}: ${f === null ? "нет привычек" : Math.round(f * 100) + "%"}"></i>`;
    }
  }
  $("heatmap").innerHTML = html;
}

// ---------- эффекты ----------
// «+N XP» над нажатой кнопкой. rect берём ДО действия: после перерисовки кнопка уже другая.
function floatGain(rect, amount) {
  if (!rect || !(amount > 0) || !rect.width) return;
  document.querySelectorAll(".xp-gain").forEach((n) => n.remove()); // не копим пузырьки друг на друге
  const g = document.createElement("div");
  g.className = "xp-gain";
  g.textContent = `+${amount} XP`;
  const x = Math.min(Math.max(rect.left + rect.width / 2, 36), innerWidth - 36);
  g.style.left = x + "px";
  g.style.top = rect.top - 6 + "px";
  document.body.appendChild(g);
  setTimeout(() => g.remove(), 900);
}

let toastTimer;
function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
}

// ---------- действия ----------
/** Выполняет изменение и показывает, сколько XP оно принесло (если принесло). */
function withXp(rect, change) {
  const before = S.totals().xp;
  change();
  floatGain(rect, S.totals().xp - before);
}

document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-action]");
  if (!el) return;
  const a = el.dataset.action;
  const h = el.dataset.id ? S.getHabit(el.dataset.id) : null;
  const today = D.todayYmd();
  const rect = el.getBoundingClientRect();
  switch (a) {
    case "today-toggle":
      if (h) withXp(rect, () => S.tap(h, today));
      break;
    case "inc":
      if (h && S.getValue(h.id, today) < 99) withXp(rect, () => S.setValue(h.id, today, S.getValue(h.id, today) + 1));
      break;
    case "dec":
      if (h) S.setValue(h.id, today, S.getValue(h.id, today) - 1);
      break;
    case "cell":
      if (h && el.dataset.day <= today) withXp(rect, () => S.tap(h, el.dataset.day));
      break;
    case "edit":
      if (h) openHabit(h.id);
      break;
    case "new-habit":
      openHabit(null);
      break;
    case "filter":
      ui.cat = el.dataset.cat;
      render();
      break;
    case "week-prev":
      ui.weekStart = D.addDays(ui.weekStart, -7);
      render();
      break;
    case "week-next":
      if (ui.weekStart < D.mondayOf(today)) {
        ui.weekStart = D.addDays(ui.weekStart, 7);
        render();
      }
      break;
    case "week-today":
      ui.weekStart = D.mondayOf(today);
      render();
      break;
    case "open-account":
      openAccount();
      break;
    case "close-dialog":
      el.closest("dialog")?.close();
      break;
    case "sync-now":
      Sync.syncNow(true);
      break;
    case "send-code":
      sendCode();
      break;
    case "verify-code":
      verifyCode();
      break;
    case "change-email":
      ui.pendingEmail = "";
      renderAccountSync();
      break;
    case "sign-out":
      if (confirm("Выйти из аккаунта? Данные останутся на этом устройстве.")) Sync.signOut();
      break;
  }
});

// ---------- форма привычки ----------
const form = $("habitForm");
const dlgHabit = $("habitDialog");
$("daysPick").innerHTML = DAYS.map(
  (d, i) => `<label><input type="checkbox" name="days" value="${i}" checked><span>${d}</span></label>`
).join("");

function syncTypeField() {
  $("targetField").hidden = form.elements.type.value !== "counter";
}
form.addEventListener("change", (e) => {
  if (e.target.name === "type") syncTypeField();
});

function openHabit(id) {
  const h = id ? S.getHabit(id) : null;
  ui.editingId = h ? h.id : null;
  form.reset();
  $("habitError").textContent = "";
  $("habitDialogTitle").textContent = h ? "Привычка" : "Новая привычка";
  $("deleteHabitBtn").hidden = !h;
  const f = form.elements;
  f.name.value = h?.name || "";
  f.note.value = h?.note || "";
  f.type.value = h?.type || "check";
  f.target.value = h?.type === "counter" ? h.target : 3;
  f.category.value = h?.category || "";
  f.reminderTime.value = h?.reminderTime || "";
  f.description.value = h?.description || "";
  const days = h?.days || S.ALL_DAYS;
  form.querySelectorAll('input[name="days"]').forEach((cb) => (cb.checked = days.includes(Number(cb.value))));
  syncTypeField();
  dlgHabit.showModal();
  if (!h) setTimeout(() => f.name.focus(), 50);
}

form.addEventListener("submit", (e) => {
  e.preventDefault();
  const f = form.elements;
  const name = f.name.value.trim();
  const days = [...form.querySelectorAll('input[name="days"]:checked')].map((cb) => Number(cb.value));
  if (!name) {
    $("habitError").textContent = "Введи название";
    f.name.focus();
    return;
  }
  if (!days.length) {
    $("habitError").textContent = "Выбери хотя бы один день";
    return;
  }
  const isNew = !ui.editingId;
  S.saveHabit({
    id: ui.editingId || undefined,
    name,
    note: f.note.value.trim(),
    type: f.type.value,
    target: parseInt(f.target.value, 10) || 1,
    category: f.category.value.trim(),
    reminderTime: f.reminderTime.value,
    description: f.description.value,
    days,
  });
  dlgHabit.close();
  toast(isNew ? "Привычка добавлена" : "Сохранено");
});

$("deleteHabitBtn").addEventListener("click", () => {
  const h = S.getHabit(ui.editingId);
  if (!h) return;
  if (!confirm(`Удалить «${h.name}» вместе со всей историей отметок? Это нельзя отменить.`)) return;
  S.deleteHabit(h.id);
  dlgHabit.close();
  toast("Привычка удалена");
});

// Закрытие диалогов по клику на фон
for (const dlg of document.querySelectorAll("dialog")) {
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg) dlg.close();
  });
}

// ---------- аккаунт и синхронизация ----------
const SYNC_TEXT = {
  local: "Локально",
  signedOut: "Войти",
  syncing: "Синхронизация…",
  synced: "Синхронизировано",
  offline: "Офлайн",
  error: "Ошибка синхр.",
};

function renderSyncBadge(st) {
  const btn = $("syncBtn");
  btn.dataset.state = st.status;
  let text = SYNC_TEXT[st.status] || st.status;
  if ((st.status === "offline" || st.status === "error") && st.pending) text += ` · ${st.pending}`;
  $("syncText").textContent = text;
  btn.title = st.lastError || (st.lastSync ? `Последняя синхронизация: ${new Date(st.lastSync).toLocaleString("ru-RU")}` : "");
}

function openAccount() {
  renderAccountSync();
  updateRemindUI();
  $("backupBtn").hidden = !S.getBackup();
  $("accountDialog").showModal();
}

function renderAccountSync() {
  const st = Sync.getStatus();
  const box = $("accountSync");
  if (!st.configured) {
    box.innerHTML = `<h4>Синхронизация</h4>
      <p class="muted small">Синхронизация не настроена: данные хранятся только в этом браузере.
      Чтобы данные были на всех устройствах и в iOS-приложении, подключи бесплатный Supabase (README, раздел 4).</p>`;
    return;
  }
  if (!st.signedIn) {
    box.innerHTML = ui.pendingEmail
      ? `<h4>Вход</h4>
        <p class="muted small">Мы отправили код на <b>${esc(ui.pendingEmail)}</b>. Введи его здесь или открой ссылку из письма.</p>
        <div class="btn-row"><input id="codeInput" inputmode="numeric" autocomplete="one-time-code" maxlength="10" placeholder="Код из письма">
        <button type="button" class="primary-btn" data-action="verify-code">Войти</button></div>
        <button type="button" class="link-btn" data-action="change-email">Другая почта</button>`
      : `<h4>Вход</h4>
        <p class="muted small">Войди по почте, чтобы синхронизировать привычки между сайтом и iPhone. Пароль не нужен: придёт код.</p>
        <div class="btn-row"><input id="emailInput" type="email" autocomplete="email" placeholder="you@example.com">
        <button type="button" class="primary-btn" data-action="send-code">Получить код</button></div>
        ${st.lastError ? `<p class="form-error">${esc(st.lastError)}</p>` : ""}`;
    return;
  }
  box.innerHTML = `<h4>Синхронизация</h4>
    <p class="small">Аккаунт: <b>${esc(st.email)}</b><br>
    Статус: ${esc(SYNC_TEXT[st.status] || st.status)}${st.pending ? ` · не отправлено: ${st.pending}` : ""}<br>
    ${st.lastSync ? `Последняя: ${new Date(st.lastSync).toLocaleString("ru-RU")}` : ""}</p>
    ${st.lastError ? `<p class="form-error">${esc(st.lastError)}</p>` : ""}
    <div class="btn-row">
      <button type="button" class="ghost-btn" data-action="sync-now">Синхронизировать сейчас</button>
      <button type="button" class="ghost-btn" data-action="sign-out">Выйти</button>
    </div>`;
}

async function sendCode() {
  const email = $("emailInput")?.value.trim();
  if (!email || !/^\S+@\S+\.\S+$/.test(email)) return toast("Введи корректную почту");
  try {
    await Sync.sendCode(email);
    ui.pendingEmail = email;
    renderAccountSync();
    setTimeout(() => $("codeInput")?.focus(), 50);
  } catch (e) {
    toast(e.message || "Не удалось отправить код");
  }
}

async function verifyCode() {
  const code = $("codeInput")?.value.trim();
  if (!code) return toast("Введи код из письма");
  try {
    await Sync.verifyCode(ui.pendingEmail, code);
    ui.pendingEmail = "";
    toast("Вход выполнен, синхронизирую…");
  } catch (e) {
    toast(e.message || "Код не подошёл");
  }
}

Sync.onStatus((st) => {
  renderSyncBadge(st);
  if ($("accountDialog").open) renderAccountSync();
});

// ---------- первый вход: объединить или взять из облака ----------
const linkDlg = $("linkDialog");
Sync.setLinkHandler(
  (plan) =>
    new Promise((resolve) => {
      $("linkText").textContent = plan.switching
        ? "Это устройство раньше синхронизировалось с другим аккаунтом. Если это не твои данные — выбери «Взять только из облака»: " +
          "данные устройства не попадут в этот аккаунт, а их копия сохранится."
        : `На этом устройстве привычек: ${plan.localOnly}, в облаке других привычек: ${plan.serverOnly}. ` +
          (plan.matches ? `Совпадают по названию: ${plan.matches}.` : "Совпадений по названию нет.");
      // Ответ передаём сразу по нажатию кнопки. Событие «close» — только запасной путь (Esc, клик по фону):
      // браузер шлёт его асинхронно и при быстром закрытии может не прислать, а синхронизация ждёт ответа.
      let settled = false;
      const finish = (choice) => {
        if (settled) return;
        settled = true;
        linkDlg.removeEventListener("click", onClick);
        linkDlg.removeEventListener("close", onClose);
        if (linkDlg.open) linkDlg.close();
        if (choice === "merge") toast("Объединяю данные…");
        if (choice === "server") toast("Загружаю данные из облака. Копия прежних данных сохранена");
        resolve(choice);
      };
      const onClick = (e) => {
        const b = e.target.closest("[data-link]");
        if (b) finish(b.dataset.link);
      };
      const onClose = () => finish("later");
      linkDlg.addEventListener("click", onClick);
      linkDlg.addEventListener("close", onClose);
      if ($("accountDialog").open) $("accountDialog").close();
      linkDlg.showModal();
    })
);

// ---------- экспорт / импорт ----------
function downloadJson(data, name) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
$("exportBtn").addEventListener("click", () => downloadJson(S.exportData(), `habit-tracker-${D.todayYmd()}.json`));
$("backupBtn").addEventListener("click", () => {
  const b = S.getBackup();
  if (b) downloadJson(b, `habit-tracker-before-login-${(b.exportedAt || D.todayYmd()).slice(0, 10)}.json`);
});

function doImport(text) {
  try {
    const n = S.importData(JSON.parse(text));
    toast(`Импортировано привычек: ${n}`);
    $("accountDialog").close();
  } catch (e) {
    toast(e instanceof SyntaxError ? "Это не JSON" : e.message);
  }
}
$("importFile").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (file) doImport(await file.text());
  e.target.value = "";
});
$("importTextBtn").addEventListener("click", () => doImport($("importText").value));

// ---------- напоминания (только пока вкладка открыта) ----------
function updateRemindUI() {
  const b = $("remindBtn");
  const supported = "Notification" in window;
  ui.remindersOn = supported && Notification.permission === "granted" && localStorage.getItem("ht-reminders") === "1";
  b.disabled = !supported;
  b.textContent = !supported ? "Уведомления не поддерживаются" : ui.remindersOn ? "Выключить напоминания" : "Включить напоминания";
}
$("remindBtn").addEventListener("click", async () => {
  if (ui.remindersOn) {
    localStorage.setItem("ht-reminders", "0");
  } else {
    const p = await Notification.requestPermission();
    if (p !== "granted") toast("Разрешение на уведомления не получено");
    else localStorage.setItem("ht-reminders", "1");
  }
  updateRemindUI();
});
function checkReminders() {
  if (!("Notification" in window) || Notification.permission !== "granted" || localStorage.getItem("ht-reminders") !== "1") return;
  const now = new Date();
  const hhmm = `${D.pad(now.getHours())}:${D.pad(now.getMinutes())}`;
  const today = D.todayYmd();
  for (const h of S.state.habits) {
    if (!h.reminderTime || h.reminderTime > hhmm || S.state.meta.notified[h.id] === today) continue;
    if (S.status(h, today, today) !== "pending") continue;
    // Не напоминаем о том, что давно прошло (например, открыли сайт вечером).
    const [hh, mm] = h.reminderTime.split(":").map(Number);
    if (now.getHours() * 60 + now.getMinutes() - (hh * 60 + mm) > 30) continue;
    try {
      new Notification(`Напоминание: ${h.name}`, { body: h.note || "Пора выполнить привычку", icon: "icons/icon-192.png" });
    } catch (e) {}
    S.markNotified(h.id, today);
  }
}
setInterval(checkReminders, 20000);

// ---------- смена дня ----------
// В полночь по местному времени вчерашние неотмеченные дни становятся «не выполнено».
let currentDay = D.todayYmd();
function checkDayChange() {
  const t = D.todayYmd();
  if (t !== currentDay) {
    if (ui.weekStart === D.mondayOf(currentDay)) ui.weekStart = D.mondayOf(t);
    currentDay = t;
    render();
  }
}
function scheduleMidnight() {
  setTimeout(() => {
    checkDayChange();
    scheduleMidnight();
  }, D.msUntilNextDay() + 1000);
}
scheduleMidnight();
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") checkDayChange();
});
setInterval(checkDayChange, 60000);

// ---------- запуск ----------
S.subscribe(render);
// Память браузера не приняла запись (переполнена или запрещена): изменения пропадут после перезагрузки.
S.onStorageError(() => toast("Не удалось сохранить на этом устройстве. Скачай резервную копию в «Аккаунт и данные»."));
render();
Sync.init();

// ---------- офлайн-режим и обновления ----------
if ("serviceWorker" in navigator && location.protocol !== "file:") {
  const hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker
    .register("sw.js")
    .then((reg) => {
      // Приложение с экрана «Домой» на iPhone не перезагружается при открытии —
      // поэтому проверяем обновление каждый раз, когда сайт снова становится видимым.
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") reg.update().catch(() => {});
      });
    })
    .catch((e) => console.warn("Service worker не зарегистрирован", e));

  // Новая версия скачалась и включилась → перезагружаем страницу, чтобы все файлы были из одной версии.
  // (При самом первом посещении не перезагружаем; если открыт диалог — ждём, пока его закроют.)
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController) return;
    if (!document.querySelector("dialog[open]")) return location.reload();
    toast("Доступна новая версия: обновится, когда закроешь окно");
    // Проверяем раз в полсекунды (на событие «close» полагаться нельзя — оно может не прийти).
    const wait = setInterval(() => {
      if (!document.querySelector("dialog[open]")) {
        clearInterval(wait);
        location.reload();
      }
    }, 500);
  });
}
