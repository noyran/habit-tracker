// Поддельный supabase-js для тестов sync.js в Node (подставляется вместо модуля с CDN, см. sync.test.mjs).
// Хранит базу в памяти, имитирует RLS (каждый видит только свои строки), умеет отвечать ошибками
// и, как настоящий PostgreSQL, не гарантирует порядок строк, если сортировка неоднозначна.

export const db = { habits: [], checks: [], log: [] };
export const ctl = {
  user: null, // текущий пользователь (id) или null
  /** (q) => ошибка | null — подменить ответ сервера */
  fail: null,
  /** (q) => void — вызывается до выполнения запроса (например, чтобы сменить аккаунт «посреди» синхронизации) */
  before: null,
  /** (q) => void — вызывается после ответа сервера */
  after: null,
};
const listeners = [];

export function setUser(id) {
  ctl.user = id;
  const s = session();
  for (const cb of listeners) cb(id ? "SIGNED_IN" : "SIGNED_OUT", s);
}
const session = () =>
  ctl.user ? { user: { id: ctl.user, email: ctl.user + "@example.com" }, access_token: "tok:" + ctl.user } : null;
export function reset() {
  db.habits = [];
  db.checks = [];
  db.log = [];
  ctl.fail = null;
  ctl.before = null;
  ctl.after = null;
}

class Query {
  constructor(table) {
    this.table = table;
    this.op = "select";
    this.filters = [];
    this.orders = [];
    this.rng = null;
  }
  select() { return this; }
  order(col) { this.orders.push(col); return this; }
  gte(c, v) { this.filters.push((r) => r[c] >= v); return this; }
  eq(c, v) { this.filters.push((r) => r[c] === v); return this; }
  in(c, vs) { this.filters.push((r) => vs.includes(r[c])); return this; }
  range(a, b) { this.rng = [a, b]; return this; }
  upsert(rows, opts) {
    this.op = "upsert";
    this.rows = Array.isArray(rows) ? rows : [rows];
    this.keys = opts.onConflict.split(",");
    return this;
  }
  delete() { this.op = "delete"; return this; }
  // Как в supabase-js: если Authorization задан явно, запрос идёт с этим токеном, а не с текущей сессией.
  setHeader(name, value) {
    if (name === "Authorization") this.auth = value;
    return this;
  }
  then(res, rej) {
    return Promise.resolve()
      .then(() => ctl.before?.(this))
      .then(() => new Promise((r) => setImmediate(r))) // как будто ждём сеть
      .then(() => this.exec())
      .then((out) => (ctl.after?.(this), out))
      .then(res, rej);
  }
  exec() {
    // Чей токен у запроса: явно заданный или текущей сессии (в момент отправки).
    const uid = this.auth ? this.auth.replace("Bearer tok:", "") : ctl.user;
    const err = ctl.fail?.(this);
    db.log.push({ op: this.op, table: this.table, uid, n: this.rows?.length ?? 0, error: err?.code || null });
    if (err) return { data: null, error: err };
    if (!uid) return { data: null, error: { code: "42501", message: "permission denied" } };
    const own = (r) => r.user_id === uid;
    const all = db[this.table];
    if (this.op === "select") {
      let out = all.filter(own).filter((r) => this.filters.every((f) => f(r)));
      // Равные по ключам сортировки строки — в случайном порядке, как у PostgreSQL без однозначного ORDER BY.
      out = out.map((r) => ({ r, k: Math.random() })).sort((a, b) => {
        for (const c of this.orders) if (a.r[c] !== b.r[c]) return a.r[c] < b.r[c] ? -1 : 1;
        return a.k - b.k;
      }).map((x) => x.r);
      if (this.rng) out = out.slice(this.rng[0], this.rng[1] + 1);
      return { data: out.map(({ user_id, ...r }) => ({ ...r })), error: null };
    }
    if (this.op === "upsert") {
      // Запрос атомарный: сначала проверяем все строки, потом пишем.
      for (const row of this.rows) {
        if (this.table === "checks" && !db.habits.some((h) => h.id === row.habit_id && own(h))) {
          return { data: null, error: { code: "23503", message: "habit does not exist" } };
        }
        const i = all.findIndex((x) => this.keys.every((k) => x[k] === row[k]));
        if (i >= 0 && !own(all[i])) return { data: null, error: { code: "42501", message: "row-level security" } };
      }
      for (const row of this.rows) {
        const i = all.findIndex((x) => this.keys.every((k) => x[k] === row[k]));
        if (i >= 0) all[i] = { ...all[i], ...row };
        else all.push({ ...row, user_id: uid });
      }
      return { data: null, error: null };
    }
    if (this.op === "delete") {
      const gone = all.filter(own).filter((r) => this.filters.every((f) => f(r)));
      db[this.table] = all.filter((r) => !gone.includes(r));
      if (this.table === "habits") db.checks = db.checks.filter((c) => !gone.some((h) => h.id === c.habit_id));
      return { data: null, error: null };
    }
  }
}

export function createClient() {
  return {
    auth: {
      onAuthStateChange(cb) {
        listeners.push(cb);
        setTimeout(() => cb("INITIAL_SESSION", session()), 0);
        return { data: { subscription: { unsubscribe() {} } } };
      },
      async getSession() { return { data: { session: session() }, error: null }; },
      async signOut() { setUser(null); return { error: null }; },
    },
    from: (t) => new Query(t),
    channel() { return { on() { return this; }, subscribe() { return this; } }; },
    removeChannel() {},
  };
}
