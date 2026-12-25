import { ASSET_VERSION } from "./site-version.js";
var PAYMENTS = ["cash", "card", "qr"];
var CATEGORIES = ["chargers", "cables", "cases", "screen", "audio", "accessories"];
var ROLES = ["owner", "seller", "admin", "waiter", "cashier", "cook"];
var REASONS = ["Брак", "Не подошёл", "Передумал", "Другое"];
var PERIODS = ["today", "week", "month", "all"];
var STORE_SUMMARY_PERIODS = ["today", "week", "month"];
var OPENING_SUPPLIER = "Начальный остаток";
var MAX_STORES = 20;
var TOKEN_TTL_DAYS = 30;
var MAX_PIN_ATTEMPTS = 5;
var PIN_LOCK_SECONDS = 900;
var OFFLINE_MAX_AGE_DAYS = 30;
var FC = { HISTORY_DAYS: 28, HORIZON_DAYS: 14, MIN_TREND_DAYS: 14, TREND_CAP: 0.5, THRESHOLDS: [3, 7, 14], DEAD_DAYS: [30, 60, 90], DEFAULT_THRESHOLD: 7, DEFAULT_DEAD_DAYS: 30 };
var pad2 = (n) => String(n).padStart(2, "0");
function fmtDb(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}
var nowMs = () => Date.now();
var nowDb = () => fmtDb(nowMs());
function parseDb(str) {
  return Date.parse(String(str).replace(" ", "T") + "Z");
}
var dtfCache = /* @__PURE__ */ new Map();
function dtf(tz) {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    dtfCache.set(tz, f);
  }
  return f;
}
function partsInTz(tz, ms) {
  const p = {};
  for (const x of dtf(tz).formatToParts(new Date(ms))) p[x.type] = x.value;
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second };
}
function offsetMs(tz, ms) {
  const p = partsInTz(tz, ms);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1e3) * 1e3;
}
function wallToUtcMs(tz, y, mo, d, h = 0, mi = 0, s = 0) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  const off = offsetMs(tz, guess);
  let utc = guess - off;
  const off2 = offsetMs(tz, utc);
  if (off2 !== off) utc = guess - off2;
  return utc;
}
function localDate(tz, ms) {
  const p = partsInTz(tz, ms);
  return { y: p.y, mo: p.mo, d: p.d };
}
function datePlusDays(date, n) {
  const t = new Date(Date.UTC(date.y, date.mo - 1, date.d + n));
  return { y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate() };
}
function daysDiff(a, b) {
  return Math.round((Date.UTC(b.y, b.mo - 1, b.d) - Date.UTC(a.y, a.mo - 1, a.d)) / 864e5);
}
var dateStr = (date) => `${date.y}-${pad2(date.mo)}-${pad2(date.d)}`;
var dayStartDb = (tz, date) => fmtDb(wallToUtcMs(tz, date.y, date.mo, date.d));
var todayLocal = (tz) => localDate(tz, nowMs());
function clockIso(tz, dbStr) {
  if (dbStr === null || dbStr === void 0) return null;
  const ms = parseDb(dbStr);
  const p = partsInTz(tz, ms);
  const off = offsetMs(tz, ms);
  const sign = off < 0 ? "-" : "+";
  const a = Math.abs(off);
  return `${p.y}-${pad2(p.mo)}-${pad2(p.d)}T${pad2(p.h)}:${pad2(p.mi)}:${pad2(p.s)}${sign}${pad2(Math.floor(a / 36e5))}:${pad2(Math.floor(a % 36e5 / 6e4))}`;
}
var clockDay = (tz, dbStr) => dateStr(localDate(tz, parseDb(dbStr)));
function isoUtc(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}T${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}+00:00`;
}
function randomToken(len = 48) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  while (out.length < len) {
    const bytes = crypto.getRandomValues(new Uint8Array(len * 2));
    // 248 = 4 × 62: байты 248…255 отбрасываются, чтобы символы были равновероятны
    for (const b of bytes) if (b < 248 && out.length < len) out += alphabet[b % 62];
  }
  return out;
}
/** UUID, однозначно выведенный из строки: чек заказа получает uuid по uuid заказа — повторная оплата не создаст второй чек. */
async function derivedUuid(text) {
  const h = await sha256Hex(text);
  const variant = (8 + parseInt(h[16], 16) % 4).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
var b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
var unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function pbkdf2(pin, salt, iterations) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  return crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
}
async function hashPin(pin) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iterations = 1e5;
  const hash = await pbkdf2(String(pin), salt, iterations);
  return `pbkdf2$${iterations}$${b64(salt)}$${b64(hash)}`;
}
async function verifyPin(pin, stored) {
  try {
    const [kind, iter, saltB64, hashB64] = String(stored).split("$");
    if (kind !== "pbkdf2") return false;
    const expected = unb64(hashB64);
    const actual = new Uint8Array(await pbkdf2(String(pin), unb64(saltB64), Number(iter)));
    if (actual.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i];
    return diff === 0;
  } catch {
    return false;
  }
}
function hashEquals(a, b) {
  const x = new TextEncoder().encode(String(a));
  const y = new TextEncoder().encode(String(b));
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}
function eanCheckDigit(first12) {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 ? 3 : 1);
  return (10 - sum % 10) % 10;
}
var eanIsValid = (code) => typeof code === "string" && /^\d{13}$/.test(code) && eanCheckDigit(code) === Number(code[12]);
function eanNormalize(code) {
  const c = String(code ?? "").replace(/\s+/g, "");
  return /^\d{12}$/.test(c) ? "0" + c : c;
}
function eanInternal() {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1e9;
  const first12 = "200" + String(n).padStart(9, "0");
  return first12 + eanCheckDigit(first12);
}
var PIN_COMMON = ["1212", "1122", "2580", "0852", "6969", "1004", "2000", "1010", "2001", "1313", "7777777", "121212", "112233", "123123", "654321", "696969"];
function pinIsWeak(pin) {
  if (PIN_COMMON.includes(pin) || new Set(pin.split("")).size === 1) return true;
  let up = true, down = true;
  for (let i = 1; i < pin.length; i++) {
    const d = Number(pin[i]) - Number(pin[i - 1]);
    up = up && d === 1;
    down = down && d === -1;
  }
  return up || down;
}
function pinProblem(pin) {
  if (!/^\d{4,6}$/.test(String(pin))) return "PIN — от 4 до 6 цифр";
  if (pinIsWeak(String(pin))) return "PIN слишком простой: не используйте одинаковые цифры, цифры подряд (1234, 4321) и частые комбинации";
  return null;
}
/** Ошибки проверки данных (422). message — как у Laravel: первая ошибка и «(and N more errors)». */
var ValidationError = class extends Error {
  constructor(errors) {
    const all = Object.values(errors).flat();
    const more = all.length - 1;
    super(all.length ? all[0] + (more > 0 ? ` (and ${more} more ${more === 1 ? "error" : "errors"})` : "") : "Ошибка в данных");
    this.errors = errors;
  }
  /** Первое сообщение без «(and N more errors)». */
  get first() {
    return Object.values(this.errors).flat()[0] ?? this.message;
  }
};
var HttpError = class extends Error {
  constructor(status, message, extra = null) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
};
var fail = (field, message) => {
  throw new ValidationError({ [field]: [message] });
};
var VAL_MESSAGES = {
  required: "Заполните поле «:attribute»",
  integer: "Поле «:attribute» должно быть целым числом",
  numeric: "Поле «:attribute» должно быть числом",
  string: "Поле «:attribute» должно быть текстом",
  array: "Поле «:attribute» должно быть списком",
  boolean: "Поле «:attribute» должно быть да или нет",
  in: "Недопустимое значение поля «:attribute»",
  exists: "Не найдено: «:attribute»",
  uuid: "Неверный идентификатор операции",
  date: "Поле «:attribute» должно быть датой",
  digits_between: "PIN — от :min до :max цифр",
  // правил ниже нет в русских сообщениях кассы — Laravel отвечает стандартными (locale en)
  date_format: "The :attribute field must match the format :format.",
  regex: "The :attribute field format is invalid.",
  url: "The :attribute field must be a valid URL."
};
var VAL_MINMAX = {
  min: { numeric: "«:attribute» не может быть меньше :min", string: "«:attribute»: минимум :min символов", array: "Добавьте хотя бы одну позицию" },
  max: { numeric: "«:attribute» не может быть больше :max", string: "«:attribute»: не длиннее :max символов", array: "Слишком много позиций: максимум :max" }
};
var VAL_ATTRS = {
  items: "товары",
  "items.*.product_id": "товар",
  "items.*.sale_item_id": "позиция чека",
  "items.*.qty": "количество",
  "items.*.cost": "закупочная цена",
  counts: "пересчёт",
  "counts.*.product_id": "товар",
  "counts.*.actual": "факт",
  payment: "способ оплаты",
  received: "получено",
  customer: "покупатель",
  name: "название",
  category: "категория",
  barcode: "штрих-код",
  buy_price: "закупочная цена",
  sell_price: "розничная цена",
  min_stock: "минимальный остаток",
  stock: "начальный остаток",
  supplier: "поставщик",
  sale_id: "чек",
  reason: "причина",
  role: "роль",
  phone: "телефон",
  pin: "PIN",
  address: "адрес",
  employee_id: "сотрудник",
  store_name: "название магазина",
  owner_name: "имя владельца",
  period: "период",
  type: "тип операции",
  sales: "чеки",
  client_uuid: "идентификатор чека",
  store_id: "магазин",
  sold_at: "время продажи",
  client_total: "сумма на устройстве",
  "items.*.name": "название товара",
  "items.*.price": "цена",
  threshold: "порог",
  dead_days: "срок без продаж"
};
// названия полей ресторана (RestaurantController::RESTAURANT_ATTRIBUTES); с полями кассы не пересекаются
Object.assign(VAL_ATTRS, {
  app: "приложение",
  table_id: "столик",
  "items.*.dish_id": "блюдо",
  "items.*.comment": "комментарий к блюду",
  comment: "комментарий",
  guests: "гостей",
  item_ids: "позиции",
  print: "печать",
  status: "статус",
  description: "состав",
  price: "цена",
  active: "в меню",
  stop: "стоп-лист",
  sort: "порядок",
  seats: "мест",
  from: "начало периода",
  to: "конец периода",
  cook_minutes: "норматив приготовления",
  receipt_header: "шапка чека",
  receipt_footer: "подвал чека",
  printer_mode: "способ печати",
  printer_host: "IP-адрес принтера",
  printer_port: "порт принтера",
  printer_codepage: "кодовая страница",
  printer_width: "ширина ленты",
  url: "адрес онлайн-сервера",
  token: "sync-токен",
  category_id: "категория",
  filter: "фильтр",
  ticket_id: "отправка на кухню",
  terminal_enabled: "терминал",
  terminal_host: "адрес терминала",
  terminal_port: "порт терминала",
  terminal_test: "тестовый режим",
  result: "исход"
});
function attrName(field) {
  if (VAL_ATTRS[field]) return VAL_ATTRS[field];
  const generic = field.replace(/\.\d+\./g, ".*.");
  return VAL_ATTRS[generic] || field;
}
var phpRound = (x) => Math.sign(x) * Math.round(Math.abs(x));
var isIntLike = (v) => typeof v === "number" && Number.isInteger(v) || typeof v === "string" && /^-?\d+$/.test(v.trim());
var isNumLike = (v) => typeof v === "number" && Number.isFinite(v) || typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v));
var UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
function validate(data, rules) {
  const errors = {};
  const out = {};
  const add = (field, msg2) => {
    (errors[field] ??= []).push(msg2);
  };
  const msg = (tmpl, field, extra = {}) => tmpl.replace(":attribute", attrName(field)).replace(":min", extra.min ?? "").replace(":max", extra.max ?? "").replace(":format", extra.format ?? "");
  const applyRules = (field, value, ruleList, present) => {
    let v = value;
    const has = (r) => ruleList.some((x) => typeof x === "string" && (x === r || x.startsWith(r + ":")));
    const missing = !present || v === void 0 || v === null || v === "";
    // как validateRequired: пустой массив — тоже «не заполнено»; необязательное пустое поле не проверяется
    if ((missing || Array.isArray(v) && !v.length) && has("required")) {
      add(field, msg(VAL_MESSAGES.required, field));
      return void 0;
    }
    if (missing) return void 0;
    for (const rule of ruleList) {
      if (typeof rule === "function") {
        // правило-объект (как App\Rules\KassaPin): строка — сообщение об ошибке
        const problem = rule(v);
        if (problem) {
          add(field, problem);
          return void 0;
        }
        continue;
      }
      const ci = rule.indexOf(":");
      const name = ci < 0 ? rule : rule.slice(0, ci);
      const arg = ci < 0 ? "" : rule.slice(ci + 1);
      if (name === "required" || name === "nullable") continue;
      if (name === "integer") {
        if (!isIntLike(v)) {
          add(field, msg(VAL_MESSAGES.integer, field));
          return void 0;
        }
        v = Number(v);
      } else if (name === "numeric") {
        if (!isNumLike(v)) {
          add(field, msg(VAL_MESSAGES.numeric, field));
          return void 0;
        }
        v = Number(v);
      } else if (name === "string") {
        if (typeof v !== "string") {
          add(field, msg(VAL_MESSAGES.string, field));
          return void 0;
        }
      } else if (name === "array") {
        if (!Array.isArray(v)) {
          add(field, msg(VAL_MESSAGES.array, field));
          return void 0;
        }
      } else if (name === "boolean") {
        // как в Laravel: true, false, 1, 0, "1", "0"
        if (![true, false, 0, 1, "0", "1"].includes(v)) {
          add(field, msg(VAL_MESSAGES.boolean, field));
          return void 0;
        }
        v = v === true || v === 1 || v === "1";
      } else if (name === "date_format") {
        // только Y-m-d: дата должна существовать (2026-02-30 — ошибка, как DateTime::createFromFormat в Laravel)
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v));
        const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
        if (!m || d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) {
          add(field, msg(VAL_MESSAGES.date_format, field, { format: arg }));
          return void 0;
        }
      } else if (name === "regex") {
        const rm = /^\/(.*)\/([a-z]*)$/s.exec(arg);
        if (typeof v !== "string" && typeof v !== "number" || !rm || !new RegExp(rm[1], rm[2].replace(/[^gimsuy]/g, "")).test(String(v))) {
          add(field, msg(VAL_MESSAGES.regex, field));
          return void 0;
        }
      } else if (name === "url") {
        let ok = typeof v === "string" && /^[a-z][a-z0-9+.-]*:\/\/[^\s]+$/i.test(v);
        if (ok) {
          try {
            new URL(v);
          } catch {
            ok = false;
          }
        }
        if (!ok) {
          add(field, msg(VAL_MESSAGES.url, field));
          return void 0;
        }
      } else if (name === "in") {
        const list = arg.split(",");
        const ok = list.some((x) => String(v) === x || isIntLike(v) && Number(v) === Number(x));
        if (!ok) {
          add(field, msg(VAL_MESSAGES.in, field));
          return void 0;
        }
      } else if (name === "min" || name === "max") {
        const n = Number(arg);
        const kind = Array.isArray(v) ? "array" : typeof v === "string" && !has("integer") && !has("numeric") ? "string" : "numeric";
        const measured = kind === "numeric" ? Number(v) : v.length;
        if (name === "min" && measured < n) {
          add(field, msg(VAL_MINMAX.min[kind], field, { min: arg }));
          return void 0;
        }
        if (name === "max" && measured > n) {
          add(field, msg(VAL_MINMAX.max[kind], field, { max: arg }));
          return void 0;
        }
      } else if (name === "uuid") {
        if (!UUID_RE.test(String(v))) {
          add(field, msg(VAL_MESSAGES.uuid, field));
          return void 0;
        }
      } else if (name === "date") {
        if (Number.isNaN(Date.parse(String(v)))) {
          add(field, msg(VAL_MESSAGES.date, field));
          return void 0;
        }
      } else if (name === "digits_between") {
        const [a, b] = arg.split(",");
        if (!new RegExp(`^\\d{${a},${b}}$`).test(String(v))) {
          add(field, msg(VAL_MESSAGES.digits_between, field, { min: a, max: b }));
          return void 0;
        }
      }
    }
    return v;
  };
  const getPath = (obj, path) => path.split(".").reduce((o, k) => o == null ? void 0 : o[k], obj);
  const setPath = (obj, path, value) => {
    const keys = path.split(".");
    let o = obj;
    for (let i = 0; i < keys.length - 1; i++) o = o[keys[i]] ??= Number.isInteger(Number(keys[i + 1])) && keys[i + 1] !== "" ? [] : {};
    if (value !== void 0) o[keys[keys.length - 1]] = value;
  };
  // как ValidationRuleParser: правила с «*» разворачиваются по элементам и проверяются после остальных полей
  const ordered = Object.entries(rules).sort(([a], [b]) => Number(a.includes("*")) - Number(b.includes("*")));
  for (const [field, ruleStr] of ordered) {
    const ruleList = Array.isArray(ruleStr) ? ruleStr : ruleStr.split("|");
    if (field.endsWith(".*") && !field.slice(0, -2).includes(".*")) {
      const head = field.slice(0, -2);
      const arr = getPath(data, head);
      if (!Array.isArray(arr)) continue;
      arr.forEach((item, i) => {
        const v = applyRules(`${head}.${i}`, item, ruleList, true);
        if (v !== void 0) setPath(out, `${head}.${i}`, v);
      });
    } else if (field.includes(".*.")) {
      const [head, tail] = field.split(".*.");
      const arr = getPath(data, head);
      if (!Array.isArray(arr)) continue;
      arr.forEach((item, i) => {
        const obj = item !== null && typeof item === "object";
        const v = applyRules(`${head}.${i}.${tail}`, obj ? item[tail] : void 0, ruleList, obj && tail in item);
        if (v !== void 0) setPath(out, `${head}.${i}.${tail}`, v);
      });
    } else {
      const present = data != null && field in data;
      const v = applyRules(field, present ? data[field] : void 0, ruleList, present);
      if (v !== void 0) setPath(out, field, v);
      else if (present && data[field] === null && ruleList.includes("nullable")) setPath(out, field, null);
    }
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return out;
}
var Db = class {
  constructor(d1) {
    this.d1 = d1;
  }
  stmt(sql, binds = []) {
    return this.d1.prepare(sql).bind(...binds);
  }
  async all(sql, ...binds) {
    const r = await this.stmt(sql, binds).all();
    return r.results || [];
  }
  async first(sql, ...binds) {
    const row = await this.stmt(sql, binds).first();
    return row ?? null;
  }
  async run(sql, ...binds) {
    const r = await this.stmt(sql, binds).run();
    return { changes: r.meta?.changes ?? 0, lastRowId: r.meta?.last_row_id ?? null };
  }
  /** Группа записей одним пакетом (D1 batch выполняется атомарно). */
  async batchWrite(list) {
    if (!list.length) return;
    await this.d1.batch(list.map(([sql, binds]) => this.stmt(sql, binds || [])));
  }
  /** То же, но с результатами каждого запроса ({ results, meta: { changes, … } }). */
  async batch(list) {
    if (!list.length) return [];
    return this.d1.batch(list.map(([sql, binds]) => this.stmt(sql, binds || [])));
  }
};
/** Ошибка ограничения SQLite (UNIQUE / NOT NULL): пакет D1 откатился целиком. */
var isConstraintError = (e) => /constraint failed/i.test(String(e && e.message || e));
var P = {
  store: (s) => s ? { id: s.id, name: s.name, address: s.address ?? null, is_demo: !!s.is_demo } : null,
  employee: (e) => e ? { id: e.id, name: e.name, role: e.role, phone: e.phone ?? null, active: !!e.active } : null,
  who: (e) => e ? { id: e.id, name: e.name } : null,
  product: (p) => ({
    id: p.id,
    name: p.name,
    category: p.category,
    barcode: p.barcode,
    buy_price: Number(p.buy_price),
    sell_price: Number(p.sell_price),
    stock: Number(p.stock),
    min_stock: Number(p.min_stock),
    is_low: Number(p.stock) <= Number(p.min_stock),
    margin_pct: Number(p.buy_price) > 0 ? phpRound((Number(p.sell_price) - Number(p.buy_price)) / Number(p.buy_price) * 100) : null
  }),
  products: (list) => list.map((p) => P.product(p))
};
/** Часовой пояс ресторана: границы дня в отчётах и время ночной синхронизации. */
var timezoneOf = (env) => env.KASSA_TIMEZONE || "Asia/Tashkent";
function deployModeOf(env) {
  return env && env.DEPLOY_MODE === "online" ? "online" : "local";
}
/** Демо-воркер (restaurant-demo): своя база с демо-данными, простые PIN, подсказка на экране входа. */
var isDemoEnv = (env) => !!env && (env.DEMO === "1" || env.DEMO === "true");
var DEMO_HINT = "Демо: администратор — PIN 1111, официант — 2222, повар — 3333, кассир — 4444";
function deployModeName(mode) {
  return mode === "online" ? "Онлайн-сервер" : "Локальный сервер ресторана";
}
var Ctx = class {
  constructor(env, db) {
    this.env = env;
    this.db = db;
    this.tz = timezoneOf(env);
    this.store = null;
    this.employee = null;
    this.token = null;
    this.base = "";
    this._empCache = /* @__PURE__ */ new Map();
  }
  get storeId() {
    return this.store.id;
  }
  /** Сотрудник по id без скоупа магазина (презентеры, журнал, отчёты). */
  async empRow(id) {
    if (id === null || id === void 0) return null;
    if (!this._empCache.has(id)) {
      this._empCache.set(id, await this.db.first("SELECT * FROM kassa_employees WHERE id = ?", id));
    }
    return this._empCache.get(id);
  }
  async empWho(id) {
    const e = await this.empRow(id);
    return e ? { id: e.id, name: e.name } : null;
  }
  /** Имена сотрудников, видимых в текущем магазине (как Employee::pluck со скоупом). */
  async empNames() {
    const rows = await this.db.all(
      "SELECT id, name FROM kassa_employees WHERE store_id = ? OR store_id IS NULL",
      this.storeId
    );
    return new Map(rows.map((r) => [r.id, r.name]));
  }
};
async function storeById(db, id) {
  return id ? db.first("SELECT * FROM kassa_stores WHERE id = ?", Number(id)) : null;
}
async function firstStoreOrCreate(db) {
  let s = await db.first("SELECT * FROM kassa_stores ORDER BY id LIMIT 1");
  if (!s) {
    const t = nowDb();
    const r = await db.run("INSERT INTO kassa_stores (name, created_at, updated_at) VALUES (?, ?, ?)", "Мой магазин", t, t);
    s = await db.first("SELECT * FROM kassa_stores WHERE id = ?", r.lastRowId);
  }
  return s;
}
async function storeFor(db, id) {
  const found = isIntLike(id) ? await storeById(db, id) : null;
  return found || firstStoreOrCreate(db);
}
async function takeNumber(db, storeId, kind) {
  const col = { sale: "next_sale_no", return: "next_return_no", income: "next_income_no", audit: "next_audit_no", order: "next_order_no" }[kind];
  const rows = await db.all(`UPDATE kassa_stores SET ${col} = ${col} + 1, updated_at = ? WHERE id = ? RETURNING ${col} AS v`, nowDb(), storeId);
  return rows[0].v - 1;
}
var productInStore = (ctx, id) => ctx.db.first("SELECT * FROM kassa_products WHERE id = ? AND store_id = ?", id, ctx.storeId);
var productsInStore = (ctx) => ctx.db.all("SELECT * FROM kassa_products WHERE store_id = ? ORDER BY name", ctx.storeId);
var saleIsOffline = (s) => s.synced_at !== null && s.synced_at !== void 0;
async function saleAgg(db, saleIds) {
  const out = /* @__PURE__ */ new Map();
  if (!saleIds.length) return out;
  const ph = saleIds.map(() => "?").join(",");
  const items = await db.all(
    `SELECT sale_id, COALESCE(SUM( qty ),0) AS units, COALESCE(SUM( shortage ),0) AS shortage FROM kassa_sale_items WHERE sale_id IN (${ph}) GROUP BY sale_id`,
    ...saleIds
  );
  for (const r of items) out.set(r.sale_id, { units: Number(r.units), shortage: Number(r.shortage) });
  const refs = await db.all(
    `SELECT sale_id, COUNT(*) AS c FROM kassa_returns WHERE sale_id IN (${ph}) GROUP BY sale_id`,
    ...saleIds
  );
  for (const r of refs) {
    const e = out.get(r.sale_id) || { units: 0, shortage: 0 };
    e.refunds = Number(r.c);
    out.set(r.sale_id, e);
  }
  return out;
}
async function saleSummary(ctx, s, agg) {
  const a = agg || (await saleAgg(ctx.db, [s.id])).get(s.id) || { units: 0, shortage: 0, refunds: 0 };
  const offline = saleIsOffline(s);
  return {
    id: s.id,
    number: s.number,
    created_at: clockIso(ctx.tz, s.created_at),
    day: clockDay(ctx.tz, s.created_at),
    employee: await ctx.empWho(s.employee_id),
    customer: s.customer ?? null,
    payment: s.payment,
    total: Number(s.total),
    units: a.units ?? 0,
    has_refund: (a.refunds ?? 0) > 0,
    offline,
    conflict: offline ? (a.shortage ?? 0) > 0 || s.client_total !== null && s.client_total !== void 0 && Number(s.client_total) !== Number(s.total) : false
  };
}
async function saleFull(ctx, s) {
  const base = await saleSummary(ctx, s);
  const items = await ctx.db.all("SELECT * FROM kassa_sale_items WHERE sale_id = ? ORDER BY id", s.id);
  const itemIds = items.map((i) => i.id);
  const returned = /* @__PURE__ */ new Map();
  if (itemIds.length) {
    const ph = itemIds.map(() => "?").join(",");
    const rows = await ctx.db.all(
      `SELECT sale_item_id, COALESCE(SUM(qty),0) AS q FROM kassa_return_items WHERE sale_item_id IN (${ph}) GROUP BY sale_item_id`,
      ...itemIds
    );
    for (const r of rows) returned.set(r.sale_item_id, Number(r.q));
  }
  const refunds = await ctx.db.all("SELECT * FROM kassa_returns WHERE sale_id = ? ORDER BY id", s.id);
  return {
    ...base,
    received: s.received === null || s.received === void 0 ? null : Number(s.received),
    change: Number(s.change_amount),
    synced_at: clockIso(ctx.tz, s.synced_at),
    client_total: s.client_total === null || s.client_total === void 0 ? null : Number(s.client_total),
    items: items.map((i) => {
      const ret = returned.get(i.id) || 0;
      return {
        id: i.id,
        product_id: i.product_id,
        name: i.name,
        qty: Number(i.qty),
        price: Number(i.price),
        sum: Number(i.qty) * Number(i.price),
        returned: ret,
        returnable: Number(i.qty) - ret,
        shortage: Number(i.shortage)
      };
    }),
    refunds: refunds.map((r) => ({ id: r.id, number: r.number, created_at: clockIso(ctx.tz, r.created_at), total: Number(r.total) }))
  };
}
async function refundPresent(ctx, r, withItems = true) {
  const sale = await ctx.db.first("SELECT id, number FROM kassa_sales WHERE id = ?", r.sale_id);
  const data = {
    id: r.id,
    number: r.number,
    created_at: clockIso(ctx.tz, r.created_at),
    day: clockDay(ctx.tz, r.created_at),
    sale_id: r.sale_id,
    sale_number: sale ? sale.number : null,
    employee: await ctx.empWho(r.employee_id),
    payment: r.payment,
    reason: r.reason,
    total: Number(r.total)
  };
  if (withItems) {
    const items = await ctx.db.all("SELECT * FROM kassa_return_items WHERE return_id = ? ORDER BY id", r.id);
    data.items = items.map((i) => ({ product_id: i.product_id, name: i.name, qty: Number(i.qty), price: Number(i.price), sum: Number(i.qty) * Number(i.price) }));
  }
  return data;
}
async function incomePresent(ctx, d, withItems = true) {
  const items = await ctx.db.all("SELECT * FROM kassa_income_items WHERE income_id = ? ORDER BY id", d.id);
  const data = {
    id: d.id,
    number: d.number,
    created_at: clockIso(ctx.tz, d.created_at),
    day: clockDay(ctx.tz, d.created_at),
    employee: await ctx.empWho(d.employee_id),
    supplier: d.supplier ?? null,
    total: Number(d.total),
    units: items.reduce((s, i) => s + Number(i.qty), 0)
  };
  if (withItems) {
    data.items = items.map((i) => ({ product_id: i.product_id, name: i.name, qty: Number(i.qty), cost: Number(i.cost), sum: Number(i.qty) * Number(i.cost) }));
  }
  return data;
}
async function auditPresent(ctx, a, withItems = true) {
  const items = await ctx.db.all("SELECT * FROM kassa_audit_items WHERE audit_id = ? ORDER BY id", a.id);
  let shortQty = 0, surplusQty = 0, shortSum = 0, surplusSum = 0, matched = 0;
  for (const i of items) {
    const d = Number(i.actual) - Number(i.expected);
    if (d < 0) {
      shortQty -= d;
      shortSum -= d * Number(i.cost);
    } else if (d > 0) {
      surplusQty += d;
      surplusSum += d * Number(i.cost);
    } else matched++;
  }
  const data = {
    id: a.id,
    number: a.number,
    created_at: clockIso(ctx.tz, a.created_at),
    day: clockDay(ctx.tz, a.created_at),
    employee: await ctx.empWho(a.employee_id),
    checked: items.length,
    matched,
    shortage_qty: shortQty,
    shortage_sum: shortSum,
    surplus_qty: surplusQty,
    surplus_sum: surplusSum
  };
  if (withItems) {
    data.items = items.map((i) => ({ product_id: i.product_id, name: i.name, expected: Number(i.expected), actual: Number(i.actual), diff: Number(i.actual) - Number(i.expected) }));
  }
  return data;
}
function sumBy(lines, key, field) {
  const out = /* @__PURE__ */ new Map();
  for (const l of lines) {
    const id = Number(l[key]);
    out.set(id, (out.get(id) || 0) + Number(l[field]));
  }
  return out;
}
var isUniqueViolation = (e) => /UNIQUE constraint failed/i.test(String(e && e.message));
async function svcSell(ctx, by, lines, payment, customer, received, clientUuid = null) {
  if (clientUuid) {
    const existing = await ctx.db.first("SELECT * FROM kassa_sales WHERE client_uuid = ? AND store_id = ?", clientUuid, ctx.storeId);
    if (existing) return { sale: existing, products: [], replay: true };
  }
  const wanted = sumBy(lines, "product_id", "qty");
  const ids = [...wanted.keys()];
  const ph = ids.map(() => "?").join(",");
  const rows = await ctx.db.all(`SELECT * FROM kassa_products WHERE store_id = ? AND id IN (${ph})`, ctx.storeId, ...ids);
  const products = new Map(rows.map((p) => [p.id, p]));
  let total = 0, cost = 0;
  for (const [id, qty] of wanted) {
    const p = products.get(id);
    if (!p) fail("items", "Товар удалён из каталога — уберите его из чека");
    if (qty > Number(p.stock)) fail("items", `Недостаточно «${p.name}»: на складе ${p.stock} шт`);
    total += qty * Number(p.sell_price);
    cost += qty * Number(p.buy_price);
  }
  let change = 0;
  if (payment === "cash") {
    received = received || total;
    if (received < total) fail("received", "Получено меньше суммы чека");
    change = received - total;
  } else {
    received = null;
  }
  const t = nowDb();
  try {
    const number = await takeNumber(ctx.db, ctx.storeId, "sale");
    const ins = await ctx.db.run(
      `INSERT INTO kassa_sales (number, employee_id, customer, payment, total, cost_total, received, change_amount, client_uuid, uuid, store_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      number,
      by.id,
      customer !== null && String(customer).trim() !== "" ? String(customer).trim() : null,
      payment,
      total,
      cost,
      received,
      change,
      clientUuid,
      crypto.randomUUID(),
      ctx.storeId,
      t,
      t
    );
    const saleId = ins.lastRowId;
    const writes = [];
    for (const [id, qty] of wanted) {
      const p = products.get(id);
      writes.push([
        "INSERT INTO kassa_sale_items (sale_id, product_id, name, qty, price, cost, shortage, uuid, store_id) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)",
        [saleId, p.id, p.name, qty, Number(p.sell_price), Number(p.buy_price), crypto.randomUUID(), ctx.storeId]
      ]);
      writes.push(["UPDATE kassa_products SET stock = stock - ?, updated_at = ? WHERE id = ?", [qty, t, p.id]]);
    }
    await ctx.db.batchWrite(writes);
    const sale = await ctx.db.first("SELECT * FROM kassa_sales WHERE id = ?", saleId);
    const changed = await ctx.db.all(`SELECT * FROM kassa_products WHERE id IN (${ph})`, ...ids);
    return { sale, products: changed, replay: false };
  } catch (e) {
    if (clientUuid && isUniqueViolation(e)) {
      const existing = await ctx.db.first("SELECT * FROM kassa_sales WHERE client_uuid = ?", clientUuid);
      if (existing) return { sale: existing, products: [], replay: true };
    }
    throw e;
  }
}
function offlineTime(value) {
  const now = nowMs();
  let t = value ? Date.parse(String(value)) : NaN;
  if (Number.isNaN(t) || t > now || t < now - OFFLINE_MAX_AGE_DAYS * 864e5) t = now;
  return fmtDb(t);
}
async function svcSyncOffline(ctx, by, data) {
  const uuid = data.client_uuid;
  const existing = await ctx.db.first("SELECT * FROM kassa_sales WHERE client_uuid = ?", uuid);
  if (existing) return { sale: existing, products: [], replay: true };
  const lines = /* @__PURE__ */ new Map();
  for (const l of data.items) {
    const id = Number(l.product_id);
    const e = lines.get(id) || { qty: 0, name: String(l.name ?? "").trim(), price: Number(l.price ?? 0) };
    e.qty += Number(l.qty);
    lines.set(id, e);
  }
  const soldAt = offlineTime(data.sold_at ?? null);
  const ids = [...lines.keys()];
  const ph = ids.map(() => "?").join(",");
  const rows = ids.length ? await ctx.db.all(`SELECT * FROM kassa_products WHERE store_id = ? AND id IN (${ph})`, ctx.storeId, ...ids) : [];
  const products = new Map(rows.map((p) => [p.id, p]));
  const itemRows = [];
  let total = 0, cost = 0;
  for (const [id, l] of lines) {
    const p = products.get(id);
    const row = p ? { product_id: p.id, name: p.name, price: Number(p.sell_price), cost: Number(p.buy_price), shortage: Math.max(0, l.qty - Number(p.stock)) } : { product_id: null, name: (l.name !== "" ? l.name : "Удалённый товар").slice(0, 80), price: l.price, cost: 0, shortage: l.qty };
    itemRows.push({ ...row, qty: l.qty });
    total += l.qty * row.price;
    cost += l.qty * row.cost;
  }
  let received = null, change = 0;
  if (data.payment === "cash") {
    received = Number(data.received ?? 0) || total;
    change = Math.max(0, received - total);
  }
  const t = nowDb();
  try {
    const number = await takeNumber(ctx.db, ctx.storeId, "sale");
    const ins = await ctx.db.run(
      `INSERT INTO kassa_sales (number, employee_id, customer, payment, total, cost_total, received, change_amount, client_uuid, client_total, synced_at, uuid, store_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      number,
      by.id,
      data.customer != null && String(data.customer).trim() !== "" ? String(data.customer).trim() : null,
      data.payment,
      total,
      cost,
      received,
      change,
      uuid,
      data.client_total != null ? Number(data.client_total) : null,
      t,
      crypto.randomUUID(),
      ctx.storeId,
      soldAt,
      t
    );
    const saleId = ins.lastRowId;
    const writes = [];
    for (const row of itemRows) {
      writes.push([
        "INSERT INTO kassa_sale_items (sale_id, product_id, name, qty, price, cost, shortage, uuid, store_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [saleId, row.product_id, row.name, row.qty, row.price, row.cost, row.shortage, crypto.randomUUID(), ctx.storeId]
      ]);
      if (row.product_id) {
        writes.push(["UPDATE kassa_products SET stock = stock - ?, updated_at = ? WHERE id = ?", [row.qty - row.shortage, t, row.product_id]]);
      }
    }
    await ctx.db.batchWrite(writes);
    const sale = await ctx.db.first("SELECT * FROM kassa_sales WHERE id = ?", saleId);
    const changed = ids.length ? await ctx.db.all(`SELECT * FROM kassa_products WHERE id IN (${ph})`, ...ids) : [];
    return { sale, products: changed, replay: false };
  } catch (e) {
    if (isUniqueViolation(e)) {
      const ex = await ctx.db.first("SELECT * FROM kassa_sales WHERE client_uuid = ?", uuid);
      if (ex) return { sale: ex, products: [], replay: true };
    }
    throw e;
  }
}
async function svcRefund(ctx, by, sale, lines, reason) {
  const wanted = sumBy(lines, "sale_item_id", "qty");
  const ids = [...wanted.keys()];
  const ph = ids.map(() => "?").join(",");
  const itemRows = await ctx.db.all(`SELECT * FROM kassa_sale_items WHERE sale_id = ? AND id IN (${ph})`, sale.id, ...ids);
  const items = new Map(itemRows.map((i) => [i.id, i]));
  const returnedRows = await ctx.db.all(
    `SELECT sale_item_id, COALESCE(SUM(qty),0) AS q FROM kassa_return_items WHERE sale_item_id IN (${ph}) GROUP BY sale_item_id`,
    ...ids
  );
  const returned = new Map(returnedRows.map((r) => [r.sale_item_id, Number(r.q)]));
  let total = 0, cost = 0;
  for (const [itemId, qty] of wanted) {
    const item = items.get(itemId);
    if (!item) fail("items", "Этого товара нет в чеке №" + sale.number);
    const left = Number(item.qty) - (returned.get(itemId) || 0);
    if (qty > left) fail("items", `Нельзя вернуть больше, чем куплено: «${item.name}», доступно ${left} шт`);
    total += qty * Number(item.price);
    cost += qty * Number(item.cost);
  }
  const t = nowDb();
  const number = await takeNumber(ctx.db, ctx.storeId, "return");
  const ins = await ctx.db.run(
    `INSERT INTO kassa_returns (number, sale_id, employee_id, payment, reason, total, cost_total, uuid, store_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    number,
    sale.id,
    by.id,
    sale.payment,
    reason,
    total,
    cost,
    crypto.randomUUID(),
    ctx.storeId,
    t,
    t
  );
  const refundId = ins.lastRowId;
  const writes = [];
  const productIds = /* @__PURE__ */ new Set();
  for (const [itemId, qty] of wanted) {
    const item = items.get(itemId);
    writes.push([
      "INSERT INTO kassa_return_items (return_id, sale_item_id, product_id, name, qty, price, cost, store_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [refundId, item.id, item.product_id, item.name, qty, Number(item.price), Number(item.cost), ctx.storeId]
    ]);
    if (item.product_id) {
      productIds.add(item.product_id);
      writes.push(["UPDATE kassa_products SET stock = stock + ?, updated_at = ? WHERE id = ?", [qty, t, item.product_id]]);
    }
  }
  await ctx.db.batchWrite(writes);
  const refund = await ctx.db.first("SELECT * FROM kassa_returns WHERE id = ?", refundId);
  const changed = productIds.size ? await ctx.db.all(`SELECT * FROM kassa_products WHERE id IN (${[...productIds].map(() => "?").join(",")})`, ...productIds) : [];
  return { refund, products: changed };
}
async function svcReceive(ctx, by, supplier, lines) {
  const qty = sumBy(lines, "product_id", "qty");
  const cost = /* @__PURE__ */ new Map();
  for (const l of lines) cost.set(Number(l.product_id), Number(l.cost));
  const ids = [...qty.keys()];
  const ph = ids.map(() => "?").join(",");
  const rows = await ctx.db.all(`SELECT * FROM kassa_products WHERE store_id = ? AND id IN (${ph})`, ctx.storeId, ...ids);
  const products = new Map(rows.map((p) => [p.id, p]));
  for (const id of ids) {
    if (!products.get(id)) fail("items", "Товар удалён из каталога — уберите его из прихода");
  }
  let total = 0;
  for (const [id, q] of qty) total += q * cost.get(id);
  const t = nowDb();
  const number = await takeNumber(ctx.db, ctx.storeId, "income");
  const ins = await ctx.db.run(
    "INSERT INTO kassa_incomes (number, employee_id, supplier, total, uuid, store_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    number,
    by.id,
    supplier !== null && String(supplier).trim() !== "" ? String(supplier).trim() : null,
    total,
    crypto.randomUUID(),
    ctx.storeId,
    t,
    t
  );
  const incomeId = ins.lastRowId;
  const writes = [];
  for (const [id, q] of qty) {
    const p = products.get(id);
    writes.push([
      "INSERT INTO kassa_income_items (income_id, product_id, name, qty, cost, store_id) VALUES (?, ?, ?, ?, ?, ?)",
      [incomeId, id, p.name, q, cost.get(id), ctx.storeId]
    ]);
    if (cost.get(id) > 0) {
      writes.push(["UPDATE kassa_products SET stock = stock + ?, buy_price = ?, updated_at = ? WHERE id = ?", [q, cost.get(id), t, id]]);
    } else {
      writes.push(["UPDATE kassa_products SET stock = stock + ?, updated_at = ? WHERE id = ?", [q, t, id]]);
    }
  }
  await ctx.db.batchWrite(writes);
  const income = await ctx.db.first("SELECT * FROM kassa_incomes WHERE id = ?", incomeId);
  const changed = await ctx.db.all(`SELECT * FROM kassa_products WHERE id IN (${ph})`, ...ids);
  return { income, products: changed };
}
async function svcAudit(ctx, by, counts) {
  const actual = /* @__PURE__ */ new Map();
  for (const c of counts) actual.set(Number(c.product_id), Number(c.actual));
  const ids = [...actual.keys()];
  const ph = ids.map(() => "?").join(",");
  const rows = await ctx.db.all(`SELECT * FROM kassa_products WHERE store_id = ? AND id IN (${ph})`, ctx.storeId, ...ids);
  const products = new Map(rows.map((p) => [p.id, p]));
  const t = nowDb();
  const number = await takeNumber(ctx.db, ctx.storeId, "audit");
  const ins = await ctx.db.run(
    "INSERT INTO kassa_audits (number, employee_id, store_id, uuid, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    number,
    by.id,
    ctx.storeId,
    crypto.randomUUID(),
    t,
    t
  );
  const auditId = ins.lastRowId;
  const writes = [];
  for (const [id, count] of actual) {
    const p = products.get(id);
    if (!p) continue;
    writes.push([
      "INSERT INTO kassa_audit_items (audit_id, product_id, name, expected, actual, cost, store_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [auditId, p.id, p.name, Number(p.stock), count, Number(p.buy_price), ctx.storeId]
    ]);
    writes.push(["UPDATE kassa_products SET stock = ?, updated_at = ? WHERE id = ?", [count, t, id]]);
  }
  await ctx.db.batchWrite(writes);
  const audit = await ctx.db.first("SELECT * FROM kassa_audits WHERE id = ?", auditId);
  const changed = await ctx.db.all(`SELECT * FROM kassa_products WHERE id IN (${ph})`, ...ids);
  return { audit, products: changed };
}
async function svcCreateProduct(ctx, by, data, openingStock) {
  const t = nowDb();
  const ins = await ctx.db.run(
    `INSERT INTO kassa_products (name, category, barcode, buy_price, sell_price, stock, min_stock, store_id, uuid, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
    data.name,
    data.category,
    data.barcode,
    data.buy_price,
    data.sell_price,
    data.min_stock,
    ctx.storeId,
    crypto.randomUUID(),
    t,
    t
  );
  let product = await ctx.db.first("SELECT * FROM kassa_products WHERE id = ?", ins.lastRowId);
  if (openingStock > 0) {
    await svcReceive(ctx, by, OPENING_SUPPLIER, [{ product_id: product.id, qty: openingStock, cost: Number(product.buy_price) }]);
    product = await ctx.db.first("SELECT * FROM kassa_products WHERE id = ?", product.id);
  }
  return product;
}
async function svcNewBarcode(ctx) {
  let code;
  do {
    code = eanInternal();
  } while (await ctx.db.first("SELECT id FROM kassa_products WHERE store_id = ? AND barcode = ?", ctx.storeId, code));
  return code;
}
function periodStart(ctx, period) {
  const today = todayLocal(ctx.tz);
  if (period === "today") return today;
  if (period === "week") return datePlusDays(today, -6);
  if (period === "month") return datePlusDays(today, -29);
  return null;
}
async function periodStartAsync(ctx, period) {
  const fixed = periodStart(ctx, period);
  if (fixed) return fixed;
  const row = await ctx.db.first(
    `SELECT MIN(m) AS m FROM (
       SELECT MIN(created_at) AS m FROM kassa_sales WHERE store_id = ?
       UNION ALL SELECT MIN(created_at) AS m FROM kassa_returns WHERE store_id = ?
     )`,
    ctx.storeId,
    ctx.storeId
  );
  return row && row.m ? localDate(ctx.tz, parseDb(row.m)) : todayLocal(ctx.tz);
}
async function repSummary(ctx, fromDb) {
  const s = await ctx.db.first(
    "SELECT COUNT(*) AS c, COALESCE(SUM(total),0) AS t, COALESCE(SUM(cost_total),0) AS k FROM kassa_sales WHERE store_id = ? AND created_at >= ?",
    ctx.storeId,
    fromDb
  );
  const r = await ctx.db.first(
    "SELECT COUNT(*) AS c, COALESCE(SUM(total),0) AS t, COALESCE(SUM(cost_total),0) AS k FROM kassa_returns WHERE store_id = ? AND created_at >= ?",
    ctx.storeId,
    fromDb
  );
  const sold = await ctx.db.first(
    `SELECT COALESCE(SUM(si.qty),0) AS q FROM kassa_sale_items si JOIN kassa_sales s ON s.id = si.sale_id
     WHERE s.store_id = ? AND s.created_at >= ?`,
    ctx.storeId,
    fromDb
  );
  const ret = await ctx.db.first(
    `SELECT COALESCE(SUM(ri.qty),0) AS q FROM kassa_return_items ri JOIN kassa_returns r ON r.id = ri.return_id
     WHERE r.store_id = ? AND r.created_at >= ?`,
    ctx.storeId,
    fromDb
  );
  const gross = Number(s.t), refundSum = Number(r.t), checks = Number(s.c);
  const revenue = gross - refundSum;
  const profit = revenue - (Number(s.k) - Number(r.k));
  return {
    revenue,
    gross,
    refunds: refundSum,
    refunds_count: Number(r.c),
    checks,
    units: Number(sold.q) - Number(ret.q),
    avg: checks ? phpRound(gross / checks) : 0,
    profit,
    margin_pct: revenue > 0 ? phpRound(profit / revenue * 100) : null
  };
}
async function repByPayment(ctx, fromDb, revenue) {
  const sales = await ctx.db.all(
    "SELECT payment, COALESCE(SUM(total),0) AS s FROM kassa_sales WHERE store_id = ? AND created_at >= ? GROUP BY payment",
    ctx.storeId,
    fromDb
  );
  const refunds = await ctx.db.all(
    "SELECT payment, COALESCE(SUM(total),0) AS s FROM kassa_returns WHERE store_id = ? AND created_at >= ? GROUP BY payment",
    ctx.storeId,
    fromDb
  );
  const sm = new Map(sales.map((r) => [r.payment, Number(r.s)]));
  const rm = new Map(refunds.map((r) => [r.payment, Number(r.s)]));
  return PAYMENTS.map((p) => {
    const value = (sm.get(p) || 0) - (rm.get(p) || 0);
    return { payment: p, value, share_pct: revenue > 0 ? phpRound(value / revenue * 100) : 0 };
  });
}
async function repBySeller(ctx, fromDb) {
  const rows = /* @__PURE__ */ new Map();
  const sales = await ctx.db.all(
    "SELECT employee_id, COUNT(*) AS c, COALESCE(SUM(total),0) AS s FROM kassa_sales WHERE store_id = ? AND created_at >= ? GROUP BY employee_id",
    ctx.storeId,
    fromDb
  );
  for (const r of sales) rows.set(r.employee_id ?? 0, { checks: Number(r.c), sum: Number(r.s) });
  const refunds = await ctx.db.all(
    `SELECT s.employee_id AS employee_id, COALESCE(SUM(r.total),0) AS s FROM kassa_returns r
     JOIN kassa_sales s ON s.id = r.sale_id WHERE r.store_id = ? AND r.created_at >= ? GROUP BY s.employee_id`,
    ctx.storeId,
    fromDb
  );
  for (const r of refunds) {
    const e = rows.get(r.employee_id ?? 0) || { checks: 0, sum: 0 };
    e.sum -= Number(r.s);
    rows.set(r.employee_id ?? 0, e);
  }
  return rows;
}
async function repTopProducts(ctx, fromDb, limit = 10) {
  const rows = /* @__PURE__ */ new Map();
  const add = (r, sign) => {
    const key = `${r.product_id ?? "x"}|${r.name}`;
    const e = rows.get(key) || { product_id: r.product_id != null ? Number(r.product_id) : null, name: r.name, qty: 0, value: 0 };
    e.qty += sign * Number(r.q);
    e.value += sign * Number(r.s);
    rows.set(key, e);
  };
  const sales = await ctx.db.all(
    `SELECT si.product_id AS product_id, si.name AS name, SUM(si.qty) AS q, SUM(si.qty * si.price) AS s
     FROM kassa_sale_items si JOIN kassa_sales s ON s.id = si.sale_id
     WHERE s.store_id = ? AND s.created_at >= ? GROUP BY si.product_id, si.name`,
    ctx.storeId,
    fromDb
  );
  sales.forEach((r) => add(r, 1));
  const refunds = await ctx.db.all(
    `SELECT ri.product_id AS product_id, ri.name AS name, SUM(ri.qty) AS q, SUM(ri.qty * ri.price) AS s
     FROM kassa_return_items ri JOIN kassa_returns r ON r.id = ri.return_id
     WHERE r.store_id = ? AND r.created_at >= ? GROUP BY ri.product_id, ri.name`,
    ctx.storeId,
    fromDb
  );
  refunds.forEach((r) => add(r, -1));
  return [...rows.values()].filter((r) => r.qty > 0).sort((a, b) => b.value - a.value).slice(0, limit);
}
async function repSeries(ctx, period, fromDate, fromDb) {
  const tz = ctx.tz;
  const today = todayLocal(tz);
  const unit = period === "today" ? "hour" : daysDiff(fromDate, today) < 62 ? "day" : "month";
  const sums = /* @__PURE__ */ new Map();
  const addRows = (rows, sign) => {
    for (const r of rows) {
      const ms = parseDb(r.created_at);
      const p = partsInTz(tz, ms);
      const key = unit === "hour" ? pad2(p.h) : unit === "day" ? dateStr(localDate(tz, ms)) : `${p.y}-${pad2(p.mo)}`;
      sums.set(key, (sums.get(key) || 0) + sign * Number(r.total));
    }
  };
  addRows(await ctx.db.all("SELECT created_at, total FROM kassa_sales WHERE store_id = ? AND created_at >= ?", ctx.storeId, fromDb), 1);
  addRows(await ctx.db.all("SELECT created_at, total FROM kassa_returns WHERE store_id = ? AND created_at >= ?", ctx.storeId, fromDb), -1);
  const points = [];
  if (unit === "hour") {
    const hours = [...sums.keys()].map(Number);
    const a = Math.min(9, ...hours.length ? hours : [9]);
    const b = Math.max(20, partsInTz(tz, nowMs()).h, ...hours.length ? hours : [20]);
    for (let h = a; h <= b; h++) {
      const ms = wallToUtcMs(tz, fromDate.y, fromDate.mo, fromDate.d, h, 0, 0);
      points.push({ key: clockIso(tz, fmtDb(ms)), value: sums.get(pad2(h)) || 0 });
    }
  } else if (unit === "day") {
    for (let d = fromDate; daysDiff(d, today) >= 0; d = datePlusDays(d, 1)) {
      points.push({ key: dateStr(d), value: sums.get(dateStr(d)) || 0 });
    }
  } else {
    let m = { y: fromDate.y, mo: fromDate.mo };
    while (m.y < today.y || m.y === today.y && m.mo <= today.mo) {
      const key = `${m.y}-${pad2(m.mo)}`;
      points.push({ key, value: sums.get(key) || 0 });
      m = m.mo === 12 ? { y: m.y + 1, mo: 1 } : { y: m.y, mo: m.mo + 1 };
    }
  }
  return { unit, points };
}
async function repLowStock(ctx) {
  const rows = await ctx.db.all(
    "SELECT * FROM kassa_products WHERE store_id = ? AND stock <= min_stock ORDER BY stock, name",
    ctx.storeId
  );
  return P.products(rows);
}
async function repWarehouse(ctx) {
  const r = await ctx.db.first(
    `SELECT COUNT(*) AS n, COALESCE(SUM(stock),0) AS units, COALESCE(SUM(stock * buy_price),0) AS cost, COALESCE(SUM(stock * sell_price),0) AS retail
     FROM kassa_products WHERE store_id = ?`,
    ctx.storeId
  );
  return {
    positions: Number(r.n),
    units: Number(r.units),
    cost: Number(r.cost),
    retail: Number(r.retail),
    markup: Number(r.retail) - Number(r.cost)
  };
}
async function repReport(ctx, period) {
  const fromDate = await periodStartAsync(ctx, period);
  const fromDb = dayStartDb(ctx.tz, fromDate);
  const summary = await repSummary(ctx, fromDb);
  const names = await ctx.empNames();
  const bySeller = await repBySeller(ctx, fromDb);
  return {
    period,
    from: dateStr(fromDate),
    to: dateStr(todayLocal(ctx.tz)),
    summary,
    series: await repSeries(ctx, period, fromDate, fromDb),
    by_payment: await repByPayment(ctx, fromDb, summary.revenue),
    by_seller: [...bySeller.entries()].map(([id, r]) => ({ employee_id: id || null, name: names.get(id) ?? "Сотрудник удалён", checks: r.checks, value: r.sum })).sort((a, b) => b.value - a.value),
    top: await repTopProducts(ctx, fromDb),
    low_stock: await repLowStock(ctx),
    warehouse: await repWarehouse(ctx)
  };
}
async function repRecentSales(ctx, limit, employeeId = null) {
  const rows = employeeId ? await ctx.db.all("SELECT * FROM kassa_sales WHERE store_id = ? AND employee_id = ? ORDER BY created_at DESC, id DESC LIMIT ?", ctx.storeId, employeeId, limit) : await ctx.db.all("SELECT * FROM kassa_sales WHERE store_id = ? ORDER BY created_at DESC, id DESC LIMIT ?", ctx.storeId, limit);
  const agg = await saleAgg(ctx.db, rows.map((s) => s.id));
  const out = [];
  for (const s of rows) out.push(await saleSummary(ctx, s, agg.get(s.id)));
  return out;
}
async function repDashboard(ctx) {
  return {
    today: await repSummary(ctx, dayStartDb(ctx.tz, todayLocal(ctx.tz))),
    low_stock: await repLowStock(ctx),
    recent_sales: await repRecentSales(ctx, 8)
  };
}
async function repPopular(ctx, limit = 12) {
  const fromDb = dayStartDb(ctx.tz, datePlusDays(todayLocal(ctx.tz), -29));
  const rows = await ctx.db.all(
    `SELECT si.product_id AS pid FROM kassa_sale_items si
     JOIN kassa_sales s ON s.id = si.sale_id
     JOIN kassa_products p ON p.id = si.product_id
     WHERE s.store_id = ? AND s.created_at >= ? AND p.stock > 0
     GROUP BY si.product_id ORDER BY SUM(si.qty) DESC LIMIT ?`,
    ctx.storeId,
    fromDb,
    limit
  );
  const ids = rows.map((r) => Number(r.pid));
  if (ids.length < limit) {
    const ph = ids.length ? `AND id NOT IN (${ids.map(() => "?").join(",")})` : "";
    const rest = await ctx.db.all(
      `SELECT id FROM kassa_products WHERE store_id = ? AND stock > 0 ${ph} ORDER BY name LIMIT ?`,
      ctx.storeId,
      ...ids,
      limit - ids.length
    );
    ids.push(...rest.map((r) => r.id));
  }
  return ids;
}
async function repProductDetail(ctx, p) {
  const fromDb = dayStartDb(ctx.tz, datePlusDays(todayLocal(ctx.tz), -29));
  const sold = await ctx.db.first(
    `SELECT COALESCE(SUM(si.qty),0) AS q, COALESCE(SUM(si.qty * si.price),0) AS s FROM kassa_sale_items si
     JOIN kassa_sales s ON s.id = si.sale_id WHERE si.product_id = ? AND s.store_id = ? AND s.created_at >= ?`,
    p.id,
    ctx.storeId,
    fromDb
  );
  return {
    product: P.product(p),
    sold_30d: { qty: Number(sold.q), sum: Number(sold.s) },
    moves: await repProductMoves(ctx, p.id, 8)
  };
}
async function repProductMoves(ctx, productId, limit) {
  const names = await ctx.empNames();
  const moves = [];
  const jobs = [
    ["sale", `SELECT d.id AS id, d.number AS number, d.created_at AS created_at, d.employee_id AS employee_id, -i.qty AS qty FROM kassa_sale_items i JOIN kassa_sales d ON d.id = i.sale_id WHERE i.product_id = ? AND d.store_id = ? ORDER BY d.created_at DESC LIMIT ?`],
    ["ret", `SELECT d.id AS id, d.number AS number, d.created_at AS created_at, d.employee_id AS employee_id, i.qty AS qty FROM kassa_return_items i JOIN kassa_returns d ON d.id = i.return_id WHERE i.product_id = ? AND d.store_id = ? ORDER BY d.created_at DESC LIMIT ?`],
    ["inc", `SELECT d.id AS id, d.number AS number, d.created_at AS created_at, d.employee_id AS employee_id, i.qty AS qty FROM kassa_income_items i JOIN kassa_incomes d ON d.id = i.income_id WHERE i.product_id = ? AND d.store_id = ? ORDER BY d.created_at DESC LIMIT ?`],
    ["aud", `SELECT d.id AS id, d.number AS number, d.created_at AS created_at, d.employee_id AS employee_id, (i.actual - i.expected) AS qty FROM kassa_audit_items i JOIN kassa_audits d ON d.id = i.audit_id WHERE i.product_id = ? AND d.store_id = ? AND i.actual != i.expected ORDER BY d.created_at DESC LIMIT ?`]
  ];
  for (const [type, sql] of jobs) {
    const rows = await ctx.db.all(sql, productId, ctx.storeId, limit);
    for (const r of rows) {
      moves.push({
        type,
        id: Number(r.id),
        number: Number(r.number),
        qty: Number(r.qty),
        employee: r.employee_id ? names.get(r.employee_id) ?? null : null,
        created_at: clockIso(ctx.tz, r.created_at),
        ts: parseDb(r.created_at)
      });
    }
  }
  return moves.sort((a, b) => b.ts - a.ts).slice(0, limit).map(({ ts, ...m }) => m);
}
async function repEmployees(ctx) {
  const todayDb = dayStartDb(ctx.tz, todayLocal(ctx.tz));
  const monthDb = dayStartDb(ctx.tz, datePlusDays(todayLocal(ctx.tz), -29));
  const today = await repBySeller(ctx, todayDb);
  const month = await repBySeller(ctx, monthDb);
  const zero = { checks: 0, sum: 0 };
  const rows = await ctx.db.all(
    `SELECT * FROM kassa_employees WHERE store_id = ? OR store_id IS NULL
     ORDER BY active DESC, CASE WHEN role = 'owner' THEN 0 ELSE 1 END, name`,
    ctx.storeId
  );
  return rows.map((e) => ({ ...P.employee(e), today: today.get(e.id) ?? { ...zero }, month: month.get(e.id) ?? { ...zero } }));
}
async function repEmployeeDetail(ctx, e) {
  const zero = { checks: 0, sum: 0 };
  const t = todayLocal(ctx.tz);
  const today = await repBySeller(ctx, dayStartDb(ctx.tz, t));
  const week = await repBySeller(ctx, dayStartDb(ctx.tz, datePlusDays(t, -6)));
  const month = await repBySeller(ctx, dayStartDb(ctx.tz, datePlusDays(t, -29)));
  return {
    employee: P.employee(e),
    stats: { today: today.get(e.id) ?? { ...zero }, week: week.get(e.id) ?? { ...zero }, month: month.get(e.id) ?? { ...zero } },
    recent_sales: await repRecentSales(ctx, 10, e.id)
  };
}
async function repJournal(ctx, type, qRaw, offset, limit) {
  const q = qRaw.trim().replace(/^№+/, "").trim();
  const like = `%${q}%`;
  const isDigits = /^\d+$/.test(q);
  const empExists = (alias) => `EXISTS (SELECT 1 FROM kassa_employees e WHERE e.id = ${alias}.employee_id AND e.name LIKE ?)`;
  const itemExists = (itemTable, fk, alias) => `EXISTS (SELECT 1 FROM ${itemTable} i WHERE i.${fk} = ${alias}.id AND i.name LIKE ?)`;
  const builders = {
    sale: () => {
      if (q === "") return { sql: "SELECT * FROM kassa_sales WHERE store_id = ?", binds: [ctx.storeId] };
      const parts = ["customer LIKE ?"], binds = [like];
      if (isDigits) {
        parts.unshift("number = ?");
        binds.unshift(Number(q));
      }
      parts.push(empExists("kassa_sales"), itemExists("kassa_sale_items", "sale_id", "kassa_sales"));
      binds.push(like, like);
      return { sql: `SELECT * FROM kassa_sales WHERE store_id = ? AND (${parts.join(" OR ")})`, binds: [ctx.storeId, ...binds] };
    },
    ret: () => {
      if (q === "") return { sql: "SELECT * FROM kassa_returns WHERE store_id = ?", binds: [ctx.storeId] };
      const parts = ["reason LIKE ?"], binds = [like];
      if (isDigits) {
        parts.unshift("number = ?");
        binds.unshift(Number(q));
        parts.push("EXISTS (SELECT 1 FROM kassa_sales s WHERE s.id = kassa_returns.sale_id AND s.number = ?)");
        binds.push(Number(q));
      }
      parts.push(empExists("kassa_returns"), itemExists("kassa_return_items", "return_id", "kassa_returns"));
      binds.push(like, like);
      return { sql: `SELECT * FROM kassa_returns WHERE store_id = ? AND (${parts.join(" OR ")})`, binds: [ctx.storeId, ...binds] };
    },
    inc: () => {
      if (q === "") return { sql: "SELECT * FROM kassa_incomes WHERE store_id = ?", binds: [ctx.storeId] };
      const parts = ["supplier LIKE ?"], binds = [like];
      if (isDigits) {
        parts.unshift("number = ?");
        binds.unshift(Number(q));
      }
      parts.push(empExists("kassa_incomes"), itemExists("kassa_income_items", "income_id", "kassa_incomes"));
      binds.push(like, like);
      return { sql: `SELECT * FROM kassa_incomes WHERE store_id = ? AND (${parts.join(" OR ")})`, binds: [ctx.storeId, ...binds] };
    },
    aud: () => {
      if (q === "") return { sql: "SELECT * FROM kassa_audits WHERE store_id = ?", binds: [ctx.storeId] };
      const parts = [], binds = [];
      if (isDigits) {
        parts.push("number = ?");
        binds.push(Number(q));
      }
      parts.push(empExists("kassa_audits"), itemExists("kassa_audit_items", "audit_id", "kassa_audits"));
      binds.push(like, like);
      return { sql: `SELECT * FROM kassa_audits WHERE store_id = ? AND (${parts.join(" OR ")})`, binds: [ctx.storeId, ...binds] };
    }
  };
  const counts = {};
  for (const k of Object.keys(builders)) {
    const b = builders[k]();
    const row = await ctx.db.first(`SELECT COUNT(*) AS c FROM (${b.sql})`, ...b.binds);
    counts[k] = Number(row.c);
  }
  counts.all = counts.sale + counts.ret + counts.inc + counts.aud;
  const selected = type === "all" ? Object.keys(builders) : [type];
  const entries = [];
  for (const k of selected) {
    const b = builders[k]();
    const docs = await ctx.db.all(`${b.sql} ORDER BY created_at DESC, id DESC LIMIT ?`, ...b.binds, offset + limit);
    for (const d of docs) entries.push(await journalEntry(ctx, k, d));
  }
  entries.sort((a, b) => b.ts - a.ts || b.id - a.id);
  const page = entries.slice(offset, offset + limit);
  const days = {};
  for (const day of [...new Set(page.map((e) => e.day))]) {
    const [y, mo, dd] = day.split("-").map(Number);
    const startDb = dayStartDb(ctx.tz, { y, mo, d: dd });
    const endDb = dayStartDb(ctx.tz, datePlusDays({ y, mo, d: dd }, 1));
    const s = await ctx.db.first("SELECT COALESCE(SUM(total),0) AS t FROM kassa_sales WHERE store_id = ? AND created_at >= ? AND created_at < ?", ctx.storeId, startDb, endDb);
    const r = await ctx.db.first("SELECT COALESCE(SUM(total),0) AS t FROM kassa_returns WHERE store_id = ? AND created_at >= ? AND created_at < ?", ctx.storeId, startDb, endDb);
    days[day] = { net: Number(s.t) - Number(r.t) };
  }
  return {
    entries: page.map(({ ts, ...e }) => e),
    counts,
    total: type === "all" ? counts.all : counts[type],
    days
  };
}
async function journalEntry(ctx, type, d) {
  const base = {
    type,
    id: d.id,
    number: d.number,
    created_at: clockIso(ctx.tz, d.created_at),
    day: clockDay(ctx.tz, d.created_at),
    ts: parseDb(d.created_at),
    employee: (await ctx.empRow(d.employee_id))?.name ?? null
  };
  if (type === "sale") {
    const agg = (await saleAgg(ctx.db, [d.id])).get(d.id) || { shortage: 0 };
    const offline = saleIsOffline(d);
    return {
      ...base,
      payment: d.payment,
      customer: d.customer ?? null,
      total: Number(d.total),
      offline,
      conflict: offline ? (agg.shortage ?? 0) > 0 || d.client_total != null && Number(d.client_total) !== Number(d.total) : false
    };
  }
  if (type === "ret") {
    const sale = await ctx.db.first("SELECT number FROM kassa_sales WHERE id = ?", d.sale_id);
    return { ...base, sale_number: sale ? sale.number : null, reason: d.reason, total: Number(d.total) };
  }
  if (type === "inc") {
    const u = await ctx.db.first("SELECT COALESCE(SUM(qty),0) AS q FROM kassa_income_items WHERE income_id = ?", d.id);
    return { ...base, supplier: d.supplier ?? null, total: Number(d.total), units: Number(u.q) };
  }
  const a = await auditPresent(ctx, d, false);
  return { ...base, checked: a.checked, shortage_qty: a.shortage_qty, surplus_qty: a.surplus_qty };
}
var round2 = (x) => phpRound(x * 100) / 100;
function fcFromSeries(daily, horizon = FC.HORIZON_DAYS) {
  const n = daily.length;
  if (n === 0) return { days: 0, avg_7: 0, avg: 0, slope: 0, trend_pct: null, rate: 0 };
  const mean = daily.reduce((s, x) => s + x, 0) / n;
  const week = daily.slice(-7);
  const avg7 = week.reduce((s, x) => s + x, 0) / week.length;
  let slope = 0;
  if (n >= FC.MIN_TREND_DAYS) {
    const tMean = (n - 1) / 2;
    let num = 0, den = 0;
    daily.forEach((y, t) => {
      num += (t - tMean) * (y - mean);
      den += (t - tMean) ** 2;
    });
    slope = num / den;
  }
  const cap = FC.TREND_CAP * mean;
  const shift = Math.max(-cap, Math.min(cap, slope * (n + horizon) / 2));
  return {
    days: n,
    avg_7: avg7,
    avg: mean,
    slope,
    trend_pct: n >= FC.MIN_TREND_DAYS && mean > 0 ? phpRound(slope * 7 / mean * 100) : null,
    rate: Math.max(0, mean + shift)
  };
}
async function fcBuckets(ctx, productId = null) {
  const today = todayLocal(ctx.tz);
  const from = datePlusDays(today, -FC.HISTORY_DAYS);
  const rows = await ctx.db.all(
    `SELECT si.product_id AS pid, s.created_at AS at, si.qty AS qty FROM kassa_sale_items si
     JOIN kassa_sales s ON s.id = si.sale_id
     WHERE s.store_id = ? AND s.created_at >= ? AND s.created_at < ? AND si.product_id IS NOT NULL
     ${productId ? "AND si.product_id = ?" : ""}`,
    ...productId ? [ctx.storeId, dayStartDb(ctx.tz, from), dayStartDb(ctx.tz, today), productId] : [ctx.storeId, dayStartDb(ctx.tz, from), dayStartDb(ctx.tz, today)]
  );
  const out = /* @__PURE__ */ new Map();
  for (const r of rows) {
    const day = daysDiff(from, localDate(ctx.tz, parseDb(r.at)));
    if (day < 0 || day >= FC.HISTORY_DAYS) continue;
    if (!out.has(r.pid)) out.set(r.pid, new Array(FC.HISTORY_DAYS).fill(0));
    out.get(r.pid)[day] += Number(r.qty);
  }
  return out;
}
function fcSeriesFor(ctx, p, bucket) {
  const from = datePlusDays(todayLocal(ctx.tz), -FC.HISTORY_DAYS);
  const start = Math.max(0, daysDiff(from, localDate(ctx.tz, parseDb(p.created_at))));
  return (bucket || new Array(FC.HISTORY_DAYS).fill(0)).slice(start);
}
function fcForecast(ctx, p, series) {
  const f = fcFromSeries(series);
  const rate = f.rate;
  const daysLeft = rate > 0 ? Math.floor(Number(p.stock) / rate) : null;
  const need = rate > 0 ? rate * FC.HORIZON_DAYS + Number(p.min_stock) - Number(p.stock) : 0;
  const order = need > 0 ? Math.ceil(need - 1e-9) : 0;
  return {
    product_id: p.id,
    name: p.name,
    category: p.category,
    stock: Number(p.stock),
    min_stock: Number(p.min_stock),
    buy_price: Number(p.buy_price),
    history_days: f.days,
    avg_7: round2(f.avg_7),
    avg_28: round2(f.avg),
    trend_pct: f.trend_pct,
    per_day: round2(rate),
    forecast_qty: phpRound(rate * FC.HORIZON_DAYS),
    horizon_days: FC.HORIZON_DAYS,
    days_left: daysLeft,
    runs_out_on: daysLeft !== null ? dateStr(datePlusDays(todayLocal(ctx.tz), daysLeft)) : null,
    order_qty: order,
    order_sum: order * Number(p.buy_price)
  };
}
async function fcProduct(ctx, p) {
  const buckets = await fcBuckets(ctx, p.id);
  return fcForecast(ctx, p, fcSeriesFor(ctx, p, buckets.get(p.id)));
}
async function fcReport(ctx, threshold = FC.DEFAULT_THRESHOLD, deadDays = FC.DEFAULT_DEAD_DAYS) {
  const today = todayLocal(ctx.tz);
  const buckets = await fcBuckets(ctx);
  const lastRows = await ctx.db.all(
    `SELECT si.product_id AS pid, MAX(s.created_at) AS last_at FROM kassa_sale_items si
     JOIN kassa_sales s ON s.id = si.sale_id WHERE s.store_id = ? AND si.product_id IS NOT NULL GROUP BY si.product_id`,
    ctx.storeId
  );
  const lastSales = new Map(lastRows.map((r) => [r.pid, r.last_at]));
  const products = await productsInStore(ctx);
  const running = [], dead = [];
  for (const p of products) {
    const f = fcForecast(ctx, p, fcSeriesFor(ctx, p, buckets.get(p.id)));
    if (f.days_left !== null && f.days_left < threshold) running.push(f);
    if (Number(p.stock) > 0) {
      const last = lastSales.get(p.id);
      const idle = daysDiff(last ? localDate(ctx.tz, parseDb(last)) : localDate(ctx.tz, parseDb(p.created_at)), today);
      if (idle >= deadDays) {
        dead.push({
          product_id: p.id,
          name: p.name,
          category: p.category,
          stock: Number(p.stock),
          buy_price: Number(p.buy_price),
          last_sale_at: last ? clockIso(ctx.tz, last) : null,
          idle_days: idle,
          frozen: Number(p.stock) * Number(p.buy_price)
        });
      }
    }
  }
  running.sort((a, b) => a.days_left - b.days_left || b.per_day - a.per_day);
  dead.sort((a, b) => b.frozen - a.frozen || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return {
    threshold,
    dead_days: deadDays,
    history_days: FC.HISTORY_DAYS,
    horizon_days: FC.HORIZON_DAYS,
    date: dateStr(today),
    running_out: running,
    dead,
    totals: {
      running_out: running.length,
      order_units: running.reduce((s, r) => s + r.order_qty, 0),
      order_sum: running.reduce((s, r) => s + r.order_sum, 0),
      dead: dead.length,
      dead_units: dead.reduce((s, r) => s + r.stock, 0),
      dead_frozen: dead.reduce((s, r) => s + r.frozen, 0)
    }
  };
}
async function fcOverview(ctx, threshold = FC.DEFAULT_THRESHOLD, deadDays = FC.DEFAULT_DEAD_DAYS) {
  const r = await fcReport(ctx, threshold, deadDays);
  return {
    threshold,
    dead_days: deadDays,
    running_out_count: r.totals.running_out,
    running_out: r.running_out.slice(0, 3).map((f) => ({
      product_id: f.product_id,
      name: f.name,
      stock: f.stock,
      per_day: f.per_day,
      days_left: f.days_left,
      order_qty: f.order_qty
    })),
    order_sum: r.totals.order_sum,
    dead_count: r.totals.dead,
    dead_frozen: r.totals.dead_frozen
  };
}
var json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { "Content-Type": "application/json" }
});
/**
 * Как глобальные middleware Laravel TrimStrings и ConvertEmptyStringsToNull: у строк запроса убираются пробелы
 * по краям (кроме паролей), пустая строка становится null.
 */
var TRIM_EXCEPT = /* @__PURE__ */ new Set(["current_password", "password", "password_confirmation"]);
function inputClean(v, path = "") {
  if (typeof v === "string") {
    const t = TRIM_EXCEPT.has(path) ? v : v.replace(/^[\s\uFEFF\u200B]+|[\s\uFEFF\u200B]+$/gu, "");
    return t === "" ? null : t;
  }
  const at = (k) => path === "" ? String(k) : `${path}.${k}`;
  if (Array.isArray(v)) return v.map((x, i) => inputClean(x, at(i)));
  if (v !== null && typeof v === "object") {
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = inputClean(x, at(k));
    return out;
  }
  return v;
}
/** Параметры адресной строки запроса — с той же очисткой, что и тело. */
var queryOf = (url) => inputClean(Object.fromEntries(url.searchParams));
async function readBody(req) {
  try {
    const t = await req.text();
    const v = t ? JSON.parse(t) : {};
    return v !== null && typeof v === "object" && !Array.isArray(v) ? inputClean(v) : {};
  } catch {
    return {};
  }
}
var notFound = (message = "Не найдено") => new HttpError(404, message);
/** Код мастера первого запуска — секрет воркера. INSTALL_SECRET — прежнее имя того же секрета, у ранних установок. */
function setupState(env) {
  const code = String(env.KASSA_SETUP_CODE || env.INSTALL_SECRET || "");
  return { code, required: true, ready: code !== "" };
}
var SETUP_CODE_HINT = "Он задан в секрете KASSA_SETUP_CODE этого воркера в Cloudflare. Нужен один раз.";
var SETUP_CLOSED_HINT = "задайте этому воркеру секрет KASSA_SETUP_CODE — в панели Cloudflare или командой wrangler secret put";
async function issueSession(ctx, employee, store, status = 200) {
  const plain = randomToken(48);
  const t = nowDb();
  await ctx.db.run(
    "INSERT INTO kassa_tokens (employee_id, store_id, token_hash, last_used_at, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    employee.id,
    store.id,
    await sha256Hex(plain),
    t,
    fmtDb(nowMs() + TOKEN_TTL_DAYS * 864e5),
    t,
    t
  );
  return json({ token: plain, employee: P.employee(employee), store: P.store(store) }, status);
}
async function authenticate(ctx, req) {
  const auth = req.headers.get("Authorization") || "";
  const plain = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  if (!plain) throw new HttpError(401, "Войдите в кассу заново");
  const token = await ctx.db.first("SELECT * FROM kassa_tokens WHERE token_hash = ? AND expires_at > ?", await sha256Hex(plain), nowDb());
  const employee = token ? await ctx.db.first("SELECT * FROM kassa_employees WHERE id = ?", token.employee_id) : null;
  if (!employee || !employee.active) throw new HttpError(401, "Войдите в кассу заново");
  let store = null;
  const storeId = employee.role === "owner" ? token.store_id : employee.store_id;
  if (storeId) store = await storeById(ctx.db, storeId);
  if (!store && employee.role === "owner") store = await ctx.db.first("SELECT * FROM kassa_stores ORDER BY id LIMIT 1");
  if (!store) throw new HttpError(401, "Магазин не найден — войдите в кассу заново");
  const sets = [], binds = [];
  if (token.store_id !== store.id) {
    sets.push("store_id = ?");
    binds.push(store.id);
  }
  if (!token.last_used_at || parseDb(token.last_used_at) < nowMs() - 6e4) {
    sets.push("last_used_at = ?", "expires_at = ?");
    binds.push(nowDb(), fmtDb(nowMs() + TOKEN_TTL_DAYS * 864e5));
  }
  if (sets.length) {
    sets.push("updated_at = ?");
    binds.push(nowDb(), token.id);
    await ctx.db.run(`UPDATE kassa_tokens SET ${sets.join(", ")} WHERE id = ?`, ...binds);
  }
  ctx.store = store;
  ctx.employee = employee;
  ctx.token = token;
}
function requireOwner(ctx) {
  if (ctx.employee.role !== "owner") throw new HttpError(403, "Это доступно только владельцу магазина");
}
async function hOptions(ctx, url) {
  const store = await storeFor(ctx.db, url.searchParams.get("store_id"));
  const anyEmployee = await ctx.db.first("SELECT id FROM kassa_employees LIMIT 1");
  const employees = await ctx.db.all(
    `SELECT id, name, role FROM kassa_employees WHERE active = 1 AND (store_id = ? OR store_id IS NULL)
     AND role IN ('owner', 'admin', 'seller')
     ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END, name`,
    store.id
  );
  const stores = await ctx.db.all("SELECT id, name FROM kassa_stores ORDER BY id");
  const st = setupState(ctx.env);
  return json({
    store: P.store(store),
    stores: stores.map((s) => ({ id: s.id, name: s.name })),
    needs_setup: !anyEmployee,
    employees: employees.map((e) => ({ id: e.id, name: e.name, role: e.role })),
    demo_hint: null,
    demo_available: false,
    setup_code_required: st.required,
    setup_ready: st.ready,
    setup_code_hint: SETUP_CODE_HINT,
    setup_closed_hint: SETUP_CLOSED_HINT
  });
}
async function hSetup(ctx, body) {
  if (await ctx.db.first("SELECT id FROM kassa_employees LIMIT 1")) {
    throw new HttpError(409, "Касса уже настроена — войдите по PIN");
  }
  const st = setupState(ctx.env);
  if (!st.ready) throw new HttpError(403, `Мастер установки закрыт: ${SETUP_CLOSED_HINT}`);
  if (st.required && !hashEquals(body.setup_code ?? "", st.code)) {
    fail("setup_code", "Неверный код установки — он задан в секрете KASSA_SETUP_CODE этого воркера");
  }
  if (body.demo === true) throw new HttpError(404, "Демо-данные на этом сервере отключены");
  const data = validate(body, {
    store_name: "required|string|max:60",
    owner_name: "required|string|max:60",
    pin: "required"
  });
  const pinErr = pinProblem(data.pin);
  if (pinErr) fail("pin", pinErr);
  const store = await firstStoreOrCreate(ctx.db);
  const t = nowDb();
  const ownerUuid = crypto.randomUUID();
  const pinHash = await hashPin(data.pin);
  // одним пакетом и только пока сотрудников нет: два одновременных мастера не создадут двух владельцев
  const res = await ctx.db.batch([
    [
      "UPDATE kassa_stores SET name = ?, updated_at = ? WHERE id = ? AND NOT EXISTS (SELECT 1 FROM kassa_employees)",
      [String(data.store_name).trim(), t, store.id]
    ],
    [
      `INSERT INTO kassa_employees (name, role, phone, pin, active, store_id, uuid, created_at, updated_at)
       SELECT ?, 'owner', NULL, ?, 1, NULL, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM kassa_employees)`,
      [String(data.owner_name).trim(), pinHash, ownerUuid, t, t]
    ]
  ]);
  if (!(res[1].meta && res[1].meta.changes)) throw new HttpError(409, "Касса уже настроена — войдите по PIN");
  store.name = String(data.store_name).trim();
  const owner = await ctx.db.first("SELECT * FROM kassa_employees WHERE uuid = ?", ownerUuid);
  return issueSession(ctx, owner, store, 201);
}
async function hLogin(ctx, body) {
  const data = validate(body, {
    employee_id: "required|integer",
    pin: "required|digits_between:4,6",
    store_id: "nullable|integer"
  });
  const db = ctx.db;
  const now = nowMs();
  const att = await db.first("SELECT * FROM kassa_login_attempts WHERE employee_id = ?", data.employee_id);
  if (att && att.locked_until && parseDb(att.locked_until) > now) {
    const secs = Math.ceil((parseDb(att.locked_until) - now) / 1e3);
    throw new HttpError(429, `Слишком много попыток. Попробуйте через ${secs} сек.`);
  }
  const employee = await db.first("SELECT * FROM kassa_employees WHERE id = ? AND active = 1", data.employee_id);
  if (!employee || !await verifyPin(data.pin, employee.pin)) {
    let attempts = 1, windowStart = now;
    if (att && now - parseDb(att.window_start) < PIN_LOCK_SECONDS * 1e3) {
      attempts = Number(att.attempts) + 1;
      windowStart = parseDb(att.window_start);
    }
    const lockedUntil = attempts >= MAX_PIN_ATTEMPTS ? fmtDb(windowStart + PIN_LOCK_SECONDS * 1e3) : null;
    await db.run(
      `INSERT INTO kassa_login_attempts (employee_id, attempts, window_start, locked_until) VALUES (?, ?, ?, ?)
       ON CONFLICT(employee_id) DO UPDATE SET attempts = excluded.attempts, window_start = excluded.window_start, locked_until = excluded.locked_until`,
      data.employee_id,
      attempts,
      fmtDb(windowStart),
      lockedUntil
    );
    fail("pin", "Неверный PIN");
  }
  await db.run("DELETE FROM kassa_login_attempts WHERE employee_id = ?", data.employee_id);
  if (!APP_ACCESS.kassa.includes(employee.role)) {
    const app = HOME_APP[employee.role];
    fail("employee_id", `Ваш интерфейс — ${APP_NAMES[app]}: ${appUrl(app, ctx.base)}`);
  }
  const store = employee.role === "owner" ? await storeFor(db, data.store_id ?? null) : await storeById(db, employee.store_id);
  if (!store) fail("employee_id", "Магазин сотрудника не найден — обратитесь к владельцу");
  return issueSession(ctx, employee, store);
}
async function hBootstrap(ctx) {
  const me = ctx.employee;
  const stores = me.role === "owner" ? (await ctx.db.all("SELECT * FROM kassa_stores ORDER BY id")).map((s) => P.store(s)) : [P.store(ctx.store)];
  const employees = await ctx.db.all(
    "SELECT * FROM kassa_employees WHERE store_id = ? OR store_id IS NULL ORDER BY name",
    ctx.storeId
  );
  const suppliers = await ctx.db.all(
    `SELECT DISTINCT supplier FROM kassa_incomes WHERE store_id = ? AND supplier IS NOT NULL AND supplier != ? ORDER BY supplier`,
    ctx.storeId,
    OPENING_SUPPLIER
  );
  return json({
    employee: P.employee(me),
    store: P.store(ctx.store),
    stores,
    employees: employees.map((e) => P.employee(e)),
    products: P.products(await productsInStore(ctx)),
    popular: await repPopular(ctx),
    features: { demo: false },
    suppliers: suppliers.map((r) => r.supplier)
  });
}
var clampLimit = (v, def) => Math.min(50, Math.max(1, Number.parseInt(v ?? "", 10) || def));
async function hSalesIndex(ctx, url) {
  const limit = clampLimit(url.searchParams.get("limit"), 12);
  const number = url.searchParams.get("number");
  const rows = number !== null && number !== "" ? await ctx.db.all("SELECT * FROM kassa_sales WHERE store_id = ? AND number = ? ORDER BY created_at DESC, id DESC LIMIT ?", ctx.storeId, Number(number), limit) : await ctx.db.all("SELECT * FROM kassa_sales WHERE store_id = ? ORDER BY created_at DESC, id DESC LIMIT ?", ctx.storeId, limit);
  const agg = await saleAgg(ctx.db, rows.map((s) => s.id));
  const out = [];
  for (const s of rows) out.push(await saleSummary(ctx, s, agg.get(s.id)));
  return json({ sales: out });
}
async function hSaleStore(ctx, body) {
  const data = validate(body, {
    items: "required|array|min:1|max:100",
    "items.*.product_id": "required|integer",
    "items.*.qty": "required|integer|min:1|max:10000",
    payment: "required|in:cash,card,qr",
    received: "nullable|integer|min:0|max:100000000000",
    customer: "nullable|string|max:60",
    client_uuid: "nullable|uuid"
  });
  const { sale, products, replay } = await svcSell(
    ctx,
    ctx.employee,
    data.items,
    data.payment,
    data.customer ?? null,
    data.received != null ? Number(data.received) : null,
    data.client_uuid ?? null
  );
  const fresh = await ctx.db.first("SELECT * FROM kassa_sales WHERE id = ?", sale.id);
  return json({ sale: await saleFull(ctx, fresh), products: P.products(products), replay }, replay ? 200 : 201);
}
var SYNC_SALE_RULES = {
  client_uuid: "required|uuid",
  store_id: "required|integer",
  sold_at: "nullable|date",
  payment: "required|in:cash,card,qr",
  customer: "nullable|string|max:60",
  received: "nullable|integer|min:0|max:100000000000",
  client_total: "nullable|integer|min:0|max:100000000000",
  items: "required|array|min:1|max:100",
  "items.*.product_id": "required|integer",
  "items.*.qty": "required|integer|min:1|max:10000",
  "items.*.name": "nullable|string|max:80",
  "items.*.price": "nullable|integer|min:0|max:100000000000"
};
async function hSalesSync(ctx, body) {
  const data = validate(body, { sales: "required|array|min:1|max:50" });
  const me = ctx.employee;
  const current = ctx.store;
  const results = [];
  const changed = /* @__PURE__ */ new Map();
  for (const raw of data.sales) {
    const uuid = raw && typeof raw === "object" && typeof raw.client_uuid === "string" ? raw.client_uuid : null;
    let saleData;
    try {
      saleData = validate(raw && typeof raw === "object" ? raw : {}, SYNC_SALE_RULES);
    } catch (e) {
      if (e instanceof ValidationError) {
        results.push({ client_uuid: uuid, status: "rejected", message: Object.values(e.errors)[0][0] });
        continue;
      }
      throw e;
    }
    const store = await storeById(ctx.db, saleData.store_id);
    if (!store || !(me.role === "owner" || me.store_id === store.id)) {
      results.push({ client_uuid: uuid, status: "rejected", message: "Чек пробит в магазине, где этот сотрудник не работает" });
      continue;
    }
    ctx.store = store;
    try {
      const { sale, products, replay } = await svcSyncOffline(ctx, me, saleData);
      if (store.id === current.id) for (const p of products) changed.set(p.id, p);
      const fresh = await ctx.db.first("SELECT * FROM kassa_sales WHERE id = ?", sale.id);
      const agg = (await saleAgg(ctx.db, [fresh.id])).get(fresh.id) || { shortage: 0 };
      const summary = await saleSummary(ctx, fresh, agg);
      results.push({
        client_uuid: saleData.client_uuid,
        status: replay ? "replay" : "created",
        store_id: store.id,
        sale: { ...summary, shortage_units: agg.shortage ?? 0, client_total: fresh.client_total != null ? Number(fresh.client_total) : null }
      });
    } finally {
      ctx.store = current;
    }
  }
  return json({ results, products: P.products([...changed.values()]) });
}
async function productValidated(ctx, body, existing) {
  const data = validate(body, {
    name: "required|string|max:80",
    category: "required|in:" + CATEGORIES.join(","),
    barcode: "nullable|string|max:20",
    buy_price: "required|integer|min:0|max:100000000000",
    sell_price: "required|integer|min:1|max:100000000000",
    min_stock: "required|integer|min:0|max:1000000",
    stock: "nullable|integer|min:0|max:1000000"
  });
  data.name = String(data.name).trim();
  data.barcode = eanNormalize(data.barcode ?? "") || await svcNewBarcode(ctx);
  if (!eanIsValid(data.barcode)) fail("barcode", "Штрих-код должен быть EAN-13: 13 цифр с верной контрольной цифрой");
  const taken = existing ? await ctx.db.first("SELECT * FROM kassa_products WHERE store_id = ? AND barcode = ? AND id != ?", ctx.storeId, data.barcode, existing.id) : await ctx.db.first("SELECT * FROM kassa_products WHERE store_id = ? AND barcode = ?", ctx.storeId, data.barcode);
  if (taken) fail("barcode", `Штрих-код уже занят товаром «${taken.name}»`);
  return data;
}
async function employeeClean(data) {
  const out = { name: String(data.name).trim(), role: data.role };
  const phone = String(data.phone ?? "").trim();
  out.phone = phone === "" || phone === "+998" ? null : phone;
  if (data.pin) {
    const err = pinProblem(data.pin);
    if (err) fail("pin", err);
    out.pin = await hashPin(data.pin);
  }
  return out;
}
var EMPLOYEE_RULES = (pinRequired) => ({
  name: "required|string|max:60",
  role: "required|in:" + ROLES.join(","),
  phone: "nullable|string|max:20",
  pin: pinRequired ? "required" : "nullable"
});
async function visibleEmployee(ctx, id) {
  return ctx.db.first("SELECT * FROM kassa_employees WHERE id = ? AND (store_id = ? OR store_id IS NULL)", id, ctx.storeId);
}
async function isLastOwner(ctx, employee) {
  const other = await ctx.db.first(
    "SELECT id FROM kassa_employees WHERE role = 'owner' AND active = 1 AND id != ?",
    employee.id
  );
  return !other;
}
async function hStoresIndex(ctx, url) {
  const data = validate(queryOf(url), { period: "nullable|in:" + STORE_SUMMARY_PERIODS.join(",") });
  const period = data.period ?? "today";
  const fromDate = periodStart(ctx, period);
  const fromDb = dayStartDb(ctx.tz, fromDate);
  const current = ctx.store;
  const currentId = current.id;
  const storeRows = await ctx.db.all("SELECT * FROM kassa_stores ORDER BY id");
  const rows = [];
  for (const store of storeRows) {
    ctx.store = store;
    const f = await fcOverview(ctx);
    rows.push({
      ...P.store(store),
      current: store.id === currentId,
      summary: await repSummary(ctx, fromDb),
      warehouse: await repWarehouse(ctx),
      low_stock: (await repLowStock(ctx)).length,
      running_out: f.running_out_count,
      dead_frozen: f.dead_frozen
    });
  }
  ctx.store = current;
  const sum = (group, key) => rows.reduce((s, r) => s + r[group][key], 0);
  const revenue = sum("summary", "revenue");
  const profit = sum("summary", "profit");
  const checks = sum("summary", "checks");
  return json({
    period,
    from: dateStr(fromDate),
    to: dateStr(todayLocal(ctx.tz)),
    stores: rows,
    total: {
      stores: rows.length,
      revenue,
      gross: sum("summary", "gross"),
      refunds: sum("summary", "refunds"),
      checks,
      units: sum("summary", "units"),
      avg: checks ? phpRound(sum("summary", "gross") / checks) : 0,
      profit,
      margin_pct: revenue > 0 ? phpRound(profit / revenue * 100) : null,
      warehouse_cost: sum("warehouse", "cost"),
      warehouse_units: sum("warehouse", "units"),
      low_stock: rows.reduce((s, r) => s + r.low_stock, 0),
      running_out: rows.reduce((s, r) => s + r.running_out, 0),
      dead_frozen: rows.reduce((s, r) => s + r.dead_frozen, 0)
    }
  });
}
async function handleApi(ctx, req, url, sub) {
  const seg = sub.split("/").filter(Boolean);
  const m = req.method;
  const body = m === "POST" || m === "PUT" ? await readBody(req) : {};
  const db = ctx.db;
  if (seg.length === 1 && seg[0] === "options" && m === "GET") return hOptions(ctx, url);
  if (seg.length === 1 && seg[0] === "setup" && m === "POST") return hSetup(ctx, body);
  if (seg.length === 1 && seg[0] === "login" && m === "POST") return hLogin(ctx, body);
  await authenticate(ctx, req);
  const me = ctx.employee;
  requireAppRole(ctx, "kassa");
  if (seg[0] === "logout" && m === "POST") {
    await db.run("DELETE FROM kassa_tokens WHERE id = ?", ctx.token.id);
    return json({ ok: true });
  }
  if (seg[0] === "ping" && m === "GET") return json({ ok: true, store_id: ctx.store.id, time: isoUtc(nowMs()) });
  if (seg[0] === "bootstrap" && m === "GET") return hBootstrap(ctx);
  if (seg[0] === "dashboard" && m === "GET") {
    return json({ ...await repDashboard(ctx), forecast: await fcOverview(ctx) });
  }
  if (seg[0] === "reports" && m === "GET") {
    const data = validate(queryOf(url), { period: "required|in:" + PERIODS.join(",") });
    return json(await repReport(ctx, data.period));
  }
  if (seg[0] === "journal" && m === "GET") {
    const data = validate(queryOf(url), {
      type: "nullable|in:all,sale,ret,inc,aud",
      q: "nullable|string|max:60",
      offset: "nullable|integer|min:0",
      limit: "nullable|integer|min:1|max:200"
    });
    return json(await repJournal(ctx, data.type ?? "all", String(data.q ?? ""), data.offset ?? 0, data.limit ?? 80));
  }
  if (seg[0] === "forecasts" && m === "GET") {
    const data = validate(queryOf(url), {
      threshold: "nullable|integer|in:" + FC.THRESHOLDS.join(","),
      dead_days: "nullable|integer|in:" + FC.DEAD_DAYS.join(",")
    });
    return json(await fcReport(ctx, data.threshold ?? FC.DEFAULT_THRESHOLD, data.dead_days ?? FC.DEFAULT_DEAD_DAYS));
  }
  if (seg[0] === "products") {
    if (seg.length === 1 && m === "GET") {
      return json({ products: P.products(await productsInStore(ctx)), popular: await repPopular(ctx) });
    }
    if (seg.length === 2 && seg[1] === "barcode" && m === "GET") return json({ barcode: await svcNewBarcode(ctx) });
    if (seg.length === 1 && m === "POST") {
      const data = await productValidated(ctx, body, null);
      const opening = data.stock ?? 0;
      const product = await svcCreateProduct(ctx, me, data, opening);
      return json({ product: P.product(product) }, 201);
    }
    if (seg.length === 2 && /^\d+$/.test(seg[1])) {
      const product = await productInStore(ctx, Number(seg[1]));
      if (!product) throw notFound("Товар не найден");
      if (m === "GET") {
        return json({ ...await repProductDetail(ctx, product), forecast: await fcProduct(ctx, product) });
      }
      if (m === "PUT") {
        const data = await productValidated(ctx, body, product);
        const t = nowDb();
        await db.run(
          "UPDATE kassa_products SET name = ?, category = ?, barcode = ?, buy_price = ?, sell_price = ?, min_stock = ?, updated_at = ? WHERE id = ?",
          data.name,
          data.category,
          data.barcode,
          data.buy_price,
          data.sell_price,
          data.min_stock,
          t,
          product.id
        );
        const fresh = await productInStore(ctx, product.id);
        return json({ product: P.product(fresh) });
      }
      if (m === "DELETE") {
        requireOwner(ctx);
        await db.batchWrite([
          ["UPDATE kassa_sale_items SET product_id = NULL WHERE product_id = ?", [product.id]],
          ["UPDATE kassa_return_items SET product_id = NULL WHERE product_id = ?", [product.id]],
          ["UPDATE kassa_income_items SET product_id = NULL WHERE product_id = ?", [product.id]],
          ["UPDATE kassa_audit_items SET product_id = NULL WHERE product_id = ?", [product.id]],
          ["DELETE FROM kassa_products WHERE id = ?", [product.id]]
        ]);
        return json({ ok: true, id: product.id });
      }
    }
  }
  if (seg[0] === "sales") {
    if (seg.length === 1 && m === "GET") return hSalesIndex(ctx, url);
    if (seg.length === 1 && m === "POST") return hSaleStore(ctx, body);
    if (seg.length === 2 && seg[1] === "sync" && m === "POST") return hSalesSync(ctx, body);
    if (seg.length === 2 && /^\d+$/.test(seg[1]) && m === "GET") {
      const sale = await db.first("SELECT * FROM kassa_sales WHERE id = ? AND store_id = ?", Number(seg[1]), ctx.storeId);
      if (!sale) throw notFound("Чек не найден");
      return json({ sale: await saleFull(ctx, sale) });
    }
  }
  if (seg[0] === "returns") {
    if (seg.length === 1 && m === "GET") {
      const limit = clampLimit(url.searchParams.get("limit"), 8);
      const rows = await db.all("SELECT * FROM kassa_returns WHERE store_id = ? ORDER BY created_at DESC, id DESC LIMIT ?", ctx.storeId, limit);
      const out = [];
      for (const r of rows) out.push(await refundPresent(ctx, r, false));
      return json({ returns: out });
    }
    if (seg.length === 1 && m === "POST") {
      const data = validate(body, {
        sale_id: "required|integer",
        items: "required|array|min:1|max:100",
        "items.*.sale_item_id": "required|integer",
        "items.*.qty": "required|integer|min:1|max:10000",
        reason: "required|in:" + REASONS.join(",")
      });
      const sale = await db.first("SELECT * FROM kassa_sales WHERE id = ? AND store_id = ?", data.sale_id, ctx.storeId);
      if (!sale) fail("sale_id", "Не найдено: «чек»");
      const { refund, products } = await svcRefund(ctx, me, sale, data.items, data.reason);
      return json({ return: await refundPresent(ctx, refund, true), products: P.products(products) }, 201);
    }
    if (seg.length === 2 && /^\d+$/.test(seg[1]) && m === "GET") {
      const r = await db.first("SELECT * FROM kassa_returns WHERE id = ? AND store_id = ?", Number(seg[1]), ctx.storeId);
      if (!r) throw notFound("Возврат не найден");
      return json({ return: await refundPresent(ctx, r, true) });
    }
  }
  if (seg[0] === "incomes") {
    if (seg.length === 1 && m === "GET") {
      const limit = clampLimit(url.searchParams.get("limit"), 10);
      const rows = await db.all("SELECT * FROM kassa_incomes WHERE store_id = ? ORDER BY created_at DESC, id DESC LIMIT ?", ctx.storeId, limit);
      const out = [];
      for (const d of rows) out.push(await incomePresent(ctx, d, false));
      return json({ incomes: out });
    }
    if (seg.length === 1 && m === "POST") {
      const data = validate(body, {
        supplier: "nullable|string|max:60",
        items: "required|array|min:1|max:200",
        "items.*.product_id": "required|integer",
        "items.*.qty": "required|integer|min:1|max:1000000",
        "items.*.cost": "required|integer|min:0|max:100000000000"
      });
      const { income, products } = await svcReceive(ctx, me, data.supplier ?? null, data.items);
      return json({ income: await incomePresent(ctx, income, true), products: P.products(products) }, 201);
    }
    if (seg.length === 2 && /^\d+$/.test(seg[1]) && m === "GET") {
      const d = await db.first("SELECT * FROM kassa_incomes WHERE id = ? AND store_id = ?", Number(seg[1]), ctx.storeId);
      if (!d) throw notFound("Приход не найден");
      return json({ income: await incomePresent(ctx, d, true) });
    }
  }
  if (seg[0] === "audits") {
    if (seg.length === 1 && m === "GET") {
      const limit = clampLimit(url.searchParams.get("limit"), 6);
      const rows = await db.all("SELECT * FROM kassa_audits WHERE store_id = ? ORDER BY created_at DESC, id DESC LIMIT ?", ctx.storeId, limit);
      const out = [];
      for (const a of rows) out.push(await auditPresent(ctx, a, false));
      return json({ audits: out });
    }
    if (seg.length === 1 && m === "POST") {
      const data = validate(body, {
        counts: "required|array|min:1|max:5000",
        "counts.*.product_id": "required|integer",
        "counts.*.actual": "required|integer|min:0|max:1000000"
      });
      const { audit, products } = await svcAudit(ctx, me, data.counts);
      return json({ audit: await auditPresent(ctx, audit, true), products: P.products(products) }, 201);
    }
    if (seg.length === 2 && /^\d+$/.test(seg[1]) && m === "GET") {
      const a = await db.first("SELECT * FROM kassa_audits WHERE id = ? AND store_id = ?", Number(seg[1]), ctx.storeId);
      if (!a) throw notFound("Инвентаризация не найдена");
      return json({ audit: await auditPresent(ctx, a, true) });
    }
  }
  if (seg[0] === "employees") {
    if (seg.length === 1 && m === "GET") return json({ employees: await repEmployees(ctx) });
    if (seg.length === 1 && m === "POST") {
      requireOwner(ctx);
      const data = await employeeClean(validate(body, EMPLOYEE_RULES(true)));
      const t = nowDb();
      const ins = await db.run(
        "INSERT INTO kassa_employees (name, role, phone, pin, active, store_id, uuid, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)",
        data.name,
        data.role,
        data.phone,
        data.pin,
        data.role === "owner" ? null : ctx.storeId,
        crypto.randomUUID(),
        t,
        t
      );
      const e = await db.first("SELECT * FROM kassa_employees WHERE id = ?", ins.lastRowId);
      return json({ employee: P.employee(e) }, 201);
    }
    if (seg.length >= 2 && /^\d+$/.test(seg[1])) {
      const employee = await visibleEmployee(ctx, Number(seg[1]));
      if (!employee) throw notFound("Сотрудник не найден");
      if (seg.length === 2 && m === "GET") return json(await repEmployeeDetail(ctx, employee));
      if (seg.length === 2 && m === "PUT") {
        requireOwner(ctx);
        const data = await employeeClean(validate(body, EMPLOYEE_RULES(false)));
        if (employee.role === "owner" && data.role !== "owner" && await isLastOwner(ctx, employee)) {
          fail("role", "В магазине должен остаться хотя бы один владелец");
        }
        const storeId = data.role === "owner" ? null : employee.store_id ?? ctx.storeId;
        const t = nowDb();
        if (data.pin) {
          await db.run(
            "UPDATE kassa_employees SET name = ?, role = ?, phone = ?, pin = ?, store_id = ?, updated_at = ? WHERE id = ?",
            data.name,
            data.role,
            data.phone,
            data.pin,
            storeId,
            t,
            employee.id
          );
        } else {
          await db.run(
            "UPDATE kassa_employees SET name = ?, role = ?, phone = ?, store_id = ?, updated_at = ? WHERE id = ?",
            data.name,
            data.role,
            data.phone,
            storeId,
            t,
            employee.id
          );
        }
        const fresh = await db.first("SELECT * FROM kassa_employees WHERE id = ?", employee.id);
        return json({ employee: P.employee(fresh) });
      }
      if (seg.length === 3 && seg[2] === "toggle" && m === "POST") {
        requireOwner(ctx);
        if (employee.active && employee.role === "owner" && await isLastOwner(ctx, employee)) {
          fail("employee_id", "Нельзя отключить единственного владельца");
        }
        if (employee.id === me.id) fail("employee_id", "Нельзя отключить самого себя");
        const active = employee.active ? 0 : 1;
        await db.run("UPDATE kassa_employees SET active = ?, updated_at = ? WHERE id = ?", active, nowDb(), employee.id);
        if (!active) await db.run("DELETE FROM kassa_tokens WHERE employee_id = ?", employee.id);
        const fresh = await db.first("SELECT * FROM kassa_employees WHERE id = ?", employee.id);
        return json({ employee: P.employee(fresh) });
      }
    }
  }
  if (seg[0] === "store" && seg.length === 1 && m === "PUT") {
    requireOwner(ctx);
    const data = validate(body, { name: "required|string|max:60", address: "nullable|string|max:120" });
    const address = String(data.address ?? "").trim();
    await db.run(
      "UPDATE kassa_stores SET name = ?, address = ?, updated_at = ? WHERE id = ?",
      String(data.name).trim(),
      address === "" ? null : address,
      nowDb(),
      ctx.storeId
    );
    const fresh = await storeById(db, ctx.storeId);
    return json({ store: P.store(fresh) });
  }
  if (seg[0] === "stores") {
    requireOwner(ctx);
    if (seg.length === 1 && m === "GET") return hStoresIndex(ctx, url);
    if (seg.length === 1 && m === "POST") {
      const data = validate(body, { name: "required|string|max:60", address: "nullable|string|max:120" });
      const count = await db.first("SELECT COUNT(*) AS c FROM kassa_stores");
      if (Number(count.c) >= MAX_STORES) fail("name", `Можно создать не больше ${MAX_STORES} магазинов`);
      const name = String(data.name).trim();
      const names = await db.all("SELECT name FROM kassa_stores");
      if (names.some((r) => r.name.toLowerCase() === name.toLowerCase())) fail("name", `Магазин «${name}» уже есть`);
      const address = String(data.address ?? "").trim();
      const t = nowDb();
      const ins = await db.run(
        "INSERT INTO kassa_stores (name, address, created_at, updated_at) VALUES (?, ?, ?, ?)",
        name,
        address === "" ? null : address,
        t,
        t
      );
      const store = await storeById(db, ins.lastRowId);
      return json({ store: P.store(store) }, 201);
    }
    if (seg.length === 3 && seg[2] === "switch" && m === "POST" && /^\d+$/.test(seg[1])) {
      const store = await storeById(db, Number(seg[1]));
      if (!store) throw notFound("Магазин не найден");
      await db.run("UPDATE kassa_tokens SET store_id = ?, updated_at = ? WHERE id = ?", store.id, nowDb(), ctx.token.id);
      ctx.store = store;
      return json({ store: P.store(store) });
    }
  }
  if (seg[0] === "data" && seg.length === 2 && m === "POST") {
    requireOwner(ctx);
    if (seg[1] === "demo") throw new HttpError(404, "Демо-данные на этом сервере отключены");
    if (seg[1] === "wipe") throw new HttpError(404, "Очистка данных на этом сервере отключена");
  }
  throw notFound("Маршрут не найден");
}
var APP_ACCESS = {
  admin: ["owner", "admin"],
  waiter: ["owner", "admin", "waiter"],
  cashier: ["owner", "admin", "cashier"],
  kitchen: ["owner", "admin", "cook"],
  kassa: ["owner", "admin", "seller"]
};
var RESTAURANT_APPS = ["admin", "waiter", "cashier", "kitchen"];
var APP_NAMES = {
  admin: "админка ресторана",
  waiter: "приложение официанта",
  cashier: "приложение кассира",
  kitchen: "экран кухни",
  kassa: "касса и склад"
};
/** Приложение роли. Продавцу здесь работать не в чем: «Касса и склад» — отдельный воркер со своей базой. */
var HOME_APP = { owner: "admin", admin: "admin", waiter: "waiter", cashier: "cashier", cook: "kitchen" };
var ROLE_NAMES = { owner: "Владелец", admin: "Администратор", waiter: "Официант", cashier: "Кассир", cook: "Повар", seller: "Продавец" };
var STAFF_ROLES = ["admin", "waiter", "cashier", "cook"];
var SYNC_STAFF_ROLES = ["admin", "waiter", "cashier", "cook", "seller"];
var ORDER_OPEN = ["new", "cooking", "ready", "served"];
var ITEM_ON_BOARD = ["new", "cooking", "ready"];
var ORDER_STATUS_NAMES = { new: "Новый", cooking: "Готовится", ready: "Готов", served: "Подан", paid: "Оплачен", cancelled: "Отменён" };
var ITEM_STATUS_NAMES = { new: "Новое", cooking: "Готовится", ready: "Готово", served: "Подано", cancelled: "Отменено" };
var TERMINAL_STATUS_NAMES = { pending: "Ожидает терминал", approved: "Оплачено", declined: "Отклонено", cancelled: "Отменено", error: "Ошибка терминала" };
var PRINT_KIND_NAMES = { kitchen: "Кухня", cancel: "Отмена", guest: "Счёт гостю", test: "Тест" };
var TERMINAL_WAIT_SECONDS = 180;
var POLL_SECONDS = 5;
var SYNC_FORMAT = 2;
var ConflictError = class extends HttpError {
  constructor(message, orderId = null) {
    super(409, message);
    this.orderId = orderId;
  }
};
var conflict = (message, orderId = null) => {
  throw new ConflictError(message, orderId);
};
/** Адрес приложения с префиксом пути воркера. */
var appUrl = (app, base = "") => `${base}/${app}/`;
var cleanText = (v, max) => {
  const s = String(v ?? "").trim();
  return s === "" ? null : s.slice(0, max);
};
var fmtMoney = (n) => String(Math.trunc(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
function fmtDayTime(tz, dbStr) {
  if (!dbStr) return "";
  const p = partsInTz(tz, parseDb(dbStr));
  return `${pad2(p.d)}.${pad2(p.mo)}.${p.y} ${pad2(p.h)}:${pad2(p.mi)}`;
}
var isoOrNull = (tz, v) => v ? clockIso(tz, v) : null;
async function getSettings(ctx) {
  let s = await ctx.db.first("SELECT * FROM restaurant_settings WHERE store_id = ?", ctx.storeId);
  if (!s) {
    const t = nowDb();
    const ins = await ctx.db.run(
      "INSERT INTO restaurant_settings (store_id, uuid, created_at, updated_at) VALUES (?, ?, ?, ?)",
      ctx.storeId,
      crypto.randomUUID(),
      t,
      t
    );
    s = await ctx.db.first("SELECT * FROM restaurant_settings WHERE id = ?", ins.lastRowId);
  }
  return s;
}
/** В облаке печатает только экран кухни через браузер: сетевой принтер ESC/POS (TCP 9100) из Cloudflare недоступен. */
var printingEnabled = (s) => s.printer_mode === "browser";
var NETWORK_PRINT_OFF = "Сетевая печать ESC/POS из облака недоступна: у облачного сервера нет доступа к принтеру в сети ресторана. Выберите печать из браузера на экране кухни";
var REAL_TERMINAL_OFF = "В облачной версии работает только тестовый режим терминала (эмулятор): к терминалу в сети ресторана облачный сервер подключиться не может";
var terminalOn = (s) => !!Number(s.terminal_enabled);
function settingsPresent(s) {
  return {
    cook_minutes: Number(s.cook_minutes),
    receipt_header: s.receipt_header ?? null,
    receipt_footer: s.receipt_footer ?? null,
    printer_mode: s.printer_mode,
    printer_host: s.printer_host ?? null,
    printer_port: Number(s.printer_port),
    printer_codepage: s.printer_codepage,
    printer_width: Number(s.printer_width),
    terminal_enabled: !!Number(s.terminal_enabled),
    terminal_host: s.terminal_host ?? null,
    terminal_port: s.terminal_port !== null && s.terminal_port !== void 0 ? Number(s.terminal_port) : null,
    terminal_test: !!Number(s.terminal_test),
    unsynced: s.synced_at === null || s.synced_at === void 0
  };
}
var categoryPresent = (c) => ({
  id: c.id,
  name: c.name,
  sort: Number(c.sort),
  unsynced: c.synced_at === null || c.synced_at === void 0
});
var dishPresent = (d) => ({
  id: d.id,
  category_id: d.category_id !== null && d.category_id !== void 0 ? Number(d.category_id) : null,
  name: d.name,
  description: d.description ?? null,
  price: Number(d.price),
  active: !!Number(d.active),
  stop: !!Number(d.stop),
  sort: Number(d.sort),
  unsynced: d.synced_at === null || d.synced_at === void 0
});
function staffPresent(e) {
  return {
    id: e.id,
    name: e.name,
    role: e.role,
    role_name: ROLE_NAMES[e.role] || e.role,
    phone: e.phone ?? null,
    active: !!Number(e.active),
    global: e.store_id === null || e.store_id === void 0,
    unsynced: e.store_id !== null && e.store_id !== void 0 && (e.synced_at === null || e.synced_at === void 0)
  };
}
function orderPlace(o) {
  return o.type === "takeaway" ? "Навынос" : "Стол " + (o.table_name ?? "");
}
function itemPresent(i) {
  return {
    id: i.id,
    dish_id: i.dish_id !== null && i.dish_id !== void 0 ? Number(i.dish_id) : null,
    name: i.name,
    price: Number(i.price),
    qty: Number(i.qty),
    sum: Number(i.price) * Number(i.qty),
    comment: i.comment ?? null,
    status: i.status,
    batch: Number(i.batch),
    ticket_id: i.ticket_id !== null && i.ticket_id !== void 0 ? Number(i.ticket_id) : null,
    sent_at: null,
    cooking_at: null,
    ready_at: null,
    served_at: null
    // заполняет orderFull через ctx.tz
  };
}
function aggregateStatus(items) {
  const active = items.filter((i) => i.status !== "cancelled");
  if (!active.length) return "new";
  const pending = active.filter((i) => i.status !== "served");
  if (!pending.length) return "served";
  if (pending.every((i) => i.status === "ready")) return "ready";
  if (pending.every((i) => i.status === "new")) return "new";
  return "cooking";
}
/** Presenter::orderSummary: items = null — позиции не загружены (items_count и ready_count = null). */
async function orderSummary(ctx, o, items) {
  const has = items !== null && items !== void 0;
  const active = has ? items.filter((i) => i.status !== "cancelled") : [];
  return {
    id: o.id,
    number: Number(o.number),
    type: o.type,
    place: orderPlace(o),
    table_id: o.table_id !== null && o.table_id !== void 0 ? Number(o.table_id) : null,
    table_name: o.table_name ?? null,
    waiter: { id: o.waiter_id !== null && o.waiter_id !== void 0 ? Number(o.waiter_id) : null, name: o.waiter_name ?? null },
    guests: o.guests !== null && o.guests !== void 0 ? Number(o.guests) : null,
    comment: o.comment ?? null,
    status: o.status,
    status_name: ORDER_STATUS_NAMES[o.status] || o.status,
    total: Number(o.total),
    items_count: has ? active.reduce((s, i) => s + Number(i.qty), 0) : null,
    ready_count: has ? active.filter((i) => i.status === "ready").reduce((s, i) => s + Number(i.qty), 0) : null,
    payment: o.payment ?? null,
    paid: o.status === "paid" || o.sale_id !== null && o.sale_id !== void 0,
    created_at: clockIso(ctx.tz, o.created_at),
    bill_at: isoOrNull(ctx.tz, o.bill_at),
    paid_at: isoOrNull(ctx.tz, o.paid_at),
    cancelled_at: isoOrNull(ctx.tz, o.cancelled_at)
  };
}
async function orderFull(ctx, o) {
  const items = await ctx.db.all("SELECT * FROM restaurant_order_items WHERE order_id = ? ORDER BY id", o.id);
  const tickets = await ctx.db.all("SELECT * FROM restaurant_kitchen_tickets WHERE order_id = ? ORDER BY batch", o.id);
  const base = await orderSummary(ctx, o, items);
  const sale = o.sale_id ? await ctx.db.first("SELECT number FROM kassa_sales WHERE id = ?", o.sale_id) : null;
  const payments = await ctx.db.all("SELECT * FROM restaurant_terminal_payments WHERE order_id = ? ORDER BY id DESC", o.id);
  const ticketRows = [];
  for (const t of tickets) {
    const emp = t.employee_id ? await ctx.empWho(t.employee_id) : null;
    ticketRows.push({
      id: t.id,
      batch: Number(t.batch),
      comment: t.comment ?? null,
      sent_at: clockIso(ctx.tz, t.sent_at),
      employee: emp ? emp.name : null
    });
  }
  return {
    ...base,
    received: o.received !== null && o.received !== void 0 ? Number(o.received) : null,
    change: Number(o.change_amount || 0),
    cancel_reason: o.cancel_reason ?? null,
    sale_number: sale ? Number(sale.number) : null,
    terminal: payments.map((p) => terminalPresent(ctx, p)),
    items: items.map((i) => ({
      ...itemPresent(i),
      sent_at: isoOrNull(ctx.tz, i.sent_at),
      cooking_at: isoOrNull(ctx.tz, i.cooking_at),
      ready_at: isoOrNull(ctx.tz, i.ready_at),
      served_at: isoOrNull(ctx.tz, i.served_at)
    })),
    tickets: ticketRows
  };
}
function tablePresent(ctx, t, order) {
  return {
    id: t.id,
    name: t.name,
    seats: Number(t.seats),
    active: !!Number(t.active),
    sort: Number(t.sort),
    status: !order ? "free" : order.bill_at ? "bill" : "busy",
    order: order || null,
    unsynced: t.synced_at === null || t.synced_at === void 0
  };
}
/** Оплата через терминал кассы для экрана кассира и админки (Presenter::terminalPayment). */
function terminalPresent(ctx, p) {
  return {
    id: p.id,
    order_id: Number(p.order_id),
    amount: Number(p.amount),
    status: p.status,
    status_name: TERMINAL_STATUS_NAMES[p.status] || p.status,
    message: p.message ?? null,
    reference: p.reference ?? null,
    auth_code: p.auth_code ?? null,
    card: p.card ?? null,
    test: p.driver === "emulator",
    created_at: clockIso(ctx.tz, p.created_at),
    finished_at: isoOrNull(ctx.tz, p.finished_at)
  };
}
function printJobPresent(ctx, j, withDocument = false) {
  const out = {
    id: j.id,
    kind: j.kind,
    kind_name: PRINT_KIND_NAMES[j.kind] || j.kind,
    title: j.title,
    status: j.status,
    attempts: Number(j.attempts),
    last_error: j.last_error ?? null,
    next_attempt_at: isoOrNull(ctx.tz, j.next_attempt_at),
    printed_at: isoOrNull(ctx.tz, j.printed_at),
    printed_via: j.printed_via ?? null,
    created_at: clockIso(ctx.tz, j.created_at)
  };
  if (withDocument) {
    try {
      out.document = JSON.parse(j.document);
    } catch {
      out.document = null;
    }
  }
  return out;
}
function syncLogPresent(ctx, l) {
  const parse = (v) => {
    try {
      return v ? JSON.parse(v) : {};
    } catch {
      return {};
    }
  };
  return {
    id: l.id,
    direction: l.direction,
    trigger: l.trigger ?? null,
    status: l.status,
    sent: parse(l.sent),
    received: parse(l.received),
    error: l.error ?? null,
    started_at: clockIso(ctx.tz, l.started_at),
    finished_at: isoOrNull(ctx.tz, l.finished_at)
  };
}
/*
 * Чеки для ленты 80 мм — порт ReceiptTemplates.php/Receipt.php: строки text / row / rule / feed со стилями.
 * Размер: n — обычный, t — двойная высота, l — двойная ширина и высота. Документ печатает экран кухни (common.js).
 */
var docText = (text, align = "left", size = "n", bold = false, invert = false) => ({ t: "text", text: String(text), align, size, bold, invert });
var docRow = (left, right, size = "n", bold = false) => ({ t: "row", left: String(left), right: String(right), size, bold });
var docRule = (char = "-") => ({ t: "rule", char });
/** Время ресторана в формате PHP: d.m.Y H:i (withSeconds — d.m.Y H:i:s). */
function fmtLocal(tz, dbStr, withSeconds = false) {
  const p = partsInTz(tz, parseDb(dbStr));
  return `${pad2(p.d)}.${pad2(p.mo)}.${p.y} ${pad2(p.h)}:${pad2(p.mi)}` + (withSeconds ? `:${pad2(p.s)}` : "");
}
var upperRu = (v) => String(v).toUpperCase();
var lowerRu = (v) => String(v).toLowerCase();
/** Кухонный чек отправки: номер заказа, столик или «НАВЫНОС», кто отправил, позиции крупно, без цен. */
function kitchenDocument(ctx, settings, order, ticket, items, reprint, ticketEmployee) {
  const takeaway = order.type === "takeaway";
  const lines = [
    docText("КУХНЯ", "center", "l", true),
    docText(Number(ticket.batch) > 1 ? `ДОЗАКАЗ К №${order.number}` : `ЗАКАЗ №${order.number}`, "center", "l", true),
    docText(upperRu(orderPlace(order)), "center", "l", true, takeaway)
  ];
  if (Number(order.guests)) lines.push(docText("Гостей: " + order.guests, "center"));
  lines.push(docRule());
  lines.push(docRow(takeaway ? "Кассир" : "Официант", ticketEmployee ?? String(order.waiter_name ?? "")));
  lines.push(docRow("Отправлен", fmtLocal(ctx.tz, ticket.sent_at)));
  if (reprint) {
    const p = partsInTz(ctx.tz, nowMs());
    lines.push(docText(`ПОВТОРНАЯ ПЕЧАТЬ · ${pad2(p.h)}:${pad2(p.mi)}`, "center", "n", true, true));
  }
  lines.push(docRule("="));
  for (const i of items) {
    lines.push(docText(`${Number(i.qty)} × ${i.name}`, "left", "t", true));
    if (i.comment) lines.push(docText(">> " + i.comment, "left", "t", true, true));
  }
  lines.push(docRule("="));
  if (ticket.comment) {
    lines.push(docText("К ЗАКАЗУ:", "left", "n", true));
    lines.push(docText(ticket.comment, "left", "t", true, true));
  }
  return { width: Number(settings.printer_width), lines };
}
/** Отмена: какие позиции больше не готовить. */
function cancelDocument(ctx, settings, order, items, by, reason) {
  const lines = [
    docText("ОТМЕНА", "center", "l", true, true),
    docText(`ЗАКАЗ №${order.number}`, "center", "l", true),
    docText(upperRu(orderPlace(order)), "center", "l", true),
    docRule(),
    docRow("Отменил", String(by ?? "")),
    docRow("Время", fmtLocal(ctx.tz, nowDb())),
    docRule("="),
    docText("НЕ ГОТОВИТЬ:", "left", "n", true)
  ];
  for (const i of items) lines.push(docText(`${Number(i.qty)} × ${i.name}`, "left", "t", true));
  lines.push(docRule("="));
  if (reason) lines.push(docText("Причина: " + reason));
  return { width: Number(settings.printer_width), lines };
}
var firstName = (name) => String(name ?? "").trim().split(/\s+/u)[0] || "—";
/** Гостевой счёт: позиции с ценами (одинаковые блюда по одной цене — одной строкой), итог, оплата. */
function guestDocument(ctx, store, settings, order, items) {
  const lines = [docText(store.name, "center", "l", true)];
  if (store.address) lines.push(docText(store.address, "center"));
  if (settings.receipt_header) lines.push(docText(settings.receipt_header, "center"));
  const takeaway = order.type === "takeaway";
  lines.push(docRule());
  lines.push(docRow("Счёт № " + order.number, fmtLocal(ctx.tz, order.paid_at ?? order.bill_at ?? nowDb())));
  lines.push(docRow(
    orderPlace(order) + (Number(order.guests) ? " · гостей " + order.guests : ""),
    (takeaway ? "Кассир: " : "Официант: ") + firstName(order.waiter_name)
  ));
  lines.push(docRule());
  const groups = /* @__PURE__ */ new Map();
  for (const i of items.filter((x) => x.status !== "cancelled")) {
    const key = i.name + "|" + i.price;
    const g = groups.get(key) || { name: i.name, price: Number(i.price), qty: 0 };
    g.qty += Number(i.qty);
    groups.set(key, g);
  }
  let total = 0;
  for (const g of groups.values()) {
    const sum = g.qty * g.price;
    total += sum;
    lines.push(docText(g.name));
    lines.push(docRow(`   ${g.qty} × ${fmtMoney(g.price)}`, fmtMoney(sum)));
  }
  lines.push(docRule("="));
  lines.push(docRow("ИТОГО", fmtMoney(total), "t", true));
  if (isPaidOrder(order)) {
    lines.push(docRow("Оплата", order.payment === "cash" ? "наличные" : "карта"));
    if (order.payment === "cash" && Number(order.received)) {
      lines.push(docRow("Получено", fmtMoney(order.received)));
      lines.push(docRow("Сдача", fmtMoney(order.change_amount)));
    }
  }
  lines.push(docRule());
  lines.push(docText(settings.receipt_footer || "Спасибо, что были у нас!", "center"));
  return { width: Number(settings.printer_width), lines };
}
function testDocument(ctx, store, settings) {
  return {
    width: Number(settings.printer_width),
    lines: [
      docText("ТЕСТОВАЯ ПЕЧАТЬ", "center", "l", true),
      docText(store.name, "center"),
      docRule(),
      docRow("Кодовая страница", settings.printer_codepage),
      docRow("Ширина строки", settings.printer_width + " симв."),
      docRow("Время", fmtLocal(ctx.tz, nowDb(), true)),
      docRule(),
      docText("АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ"),
      docText("абвгдеёжзийклмнопрстуфхцчшщъыьэюя № 0123456789"),
      docText("2 × Плов чайханский", "left", "t", true),
      docText("Крупно: СТОЛ 5", "left", "l", true),
      docText(">> без лука, острое", "left", "n", true, true),
      docRule("="),
      docText("Видны русские буквы и линия во всю ширину — принтер настроен. Если вместо букв непонятные символы, смените кодовую страницу.", "center")
    ]
  };
}
/** Поставить чек в очередь печати, если печать включена (PrintQueue::enqueue). */
async function printEnqueue(ctx, settings, { orderId = null, ticketId = null, kind, title, document }) {
  if (!printingEnabled(settings)) return null;
  const t = nowDb();
  const ins = await ctx.db.run(
    `INSERT INTO restaurant_print_jobs (store_id, order_id, ticket_id, kind, title, document, status, attempts, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)`,
    ctx.storeId,
    orderId,
    ticketId,
    kind,
    String(title).slice(0, 80),
    JSON.stringify(document),
    t,
    t
  );
  return ctx.db.first("SELECT * FROM restaurant_print_jobs WHERE id = ?", ins.lastRowId);
}
/** Кухонный чек отправки (заказ или дозаказ) — только её позиции, без отменённых (PrintQueue::kitchenTicket). */
async function printKitchenTicket(ctx, settings, order, ticket, reprint = false) {
  if (!printingEnabled(settings)) return null;
  const items = await ctx.db.all(
    "SELECT * FROM restaurant_order_items WHERE ticket_id = ? AND status != 'cancelled' ORDER BY id",
    ticket.id
  );
  if (!items.length) return null;
  const emp = ticket.employee_id ? await ctx.empWho(ticket.employee_id) : null;
  const title = (Number(ticket.batch) > 1 ? "Дозаказ к №" : "Заказ №") + order.number + " · " + lowerRu(orderPlace(order)) + (reprint ? " (повторно)" : "");
  return printEnqueue(ctx, settings, {
    orderId: order.id,
    ticketId: ticket.id,
    kind: "kitchen",
    title,
    document: kitchenDocument(ctx, settings, order, ticket, items, reprint, emp ? emp.name : null)
  });
}
/** Чек «ОТМЕНА» на кухню (OrderService::printCancel). */
async function printCancelNotice(ctx, settings, order, items, byName, reason) {
  if (!items.length) return null;
  return printEnqueue(ctx, settings, {
    orderId: order.id,
    kind: "cancel",
    title: "Отмена · заказ №" + order.number + " · " + lowerRu(orderPlace(order)),
    document: cancelDocument(ctx, settings, order, items, byName, cleanText(reason, 100))
  });
}
async function printClaimForBrowser(ctx, job) {
  const t = nowDb();
  const r = await ctx.db.run(
    `UPDATE restaurant_print_jobs SET status = 'done', printed_at = ?, printed_via = 'browser', attempts = attempts + 1, locked_until = NULL, updated_at = ?
     WHERE id = ? AND status = 'pending'`,
    t,
    t,
    job.id
  );
  if (!r.changes) throw new HttpError(409, "Этот чек уже напечатан другим экраном");
  return ctx.db.first("SELECT * FROM restaurant_print_jobs WHERE id = ?", job.id);
}
var orderRow = (ctx, id) => ctx.db.first("SELECT * FROM restaurant_orders WHERE id = ? AND store_id = ?", id, ctx.storeId);
var orderItems = (ctx, orderId) => ctx.db.all("SELECT * FROM restaurant_order_items WHERE order_id = ? ORDER BY id", orderId);
var isPaidOrder = (o) => o.status === "paid" || o.sale_id !== null && o.sale_id !== void 0;
var isManager = (e) => !!e && (e.role === "owner" || e.role === "admin");
var activeOf = (items) => items.filter((i) => i.status !== "cancelled");
var uniqueNames = (items) => [...new Set(items.map((i) => i.name))].join(", ");
var OPEN_IN = "('new', 'cooking', 'ready', 'served')";
var BOARD_IN = "('new', 'cooking', 'ready')";
/*
 * Жизненный цикл заказа — порт OrderService: открыть на столик или навынос → дозаказ → готовится → готово →
 * подано (выдано) → счёт → оплата (чек в kassa_sales) или отмена. Каждая операция — один пакет D1 (атомарно);
 * условия в самих запросах защищают от параллельных правок с других устройств. Цены — только из меню на сервере.
 * Отправка на кухню идемпотентна по client_uuid: повтор запроса с устройства не создаёт второй чек.
 */
/** Заказ ещё открыт — иначе 409, как lockOpen в OrderService. */
function ensureOpen(order) {
  if (!ORDER_OPEN.includes(order.status)) {
    conflict(`Заказ №${order.number} уже ${order.status === "paid" ? "оплачен" : "отменён"}`, order.id);
  }
}
/** Пока оплата ждёт банковский терминал, заказ не меняется и не оплачивается иначе. */
async function ensureNoTerminal(ctx, order, exceptId = null) {
  const p = await ctx.db.first(
    "SELECT id FROM restaurant_terminal_payments WHERE order_id = ? AND status = 'pending' AND id <> ? LIMIT 1",
    order.id,
    exceptId ?? 0
  );
  if (p) fail("terminal", "Идёт оплата на терминале — дождитесь результата или отмените её на экране оплаты");
}
/** Оплаченный заказ не меняется: деньги уже в продажах кассы. */
async function ensureChangeable(ctx, order) {
  if (isPaidOrder(order)) {
    fail("order", `Заказ №${order.number} уже оплачен — отменить нельзя`);
  }
  await ensureNoTerminal(ctx, order);
}
/**
 * Пересчёт суммы и статуса открытого заказа по позициям (Order::refreshStatus: отменённые не считаются, поданные
 * не влияют на «готовность») и закрытие навынос, оплаченного заранее, когда всё выдано (OrderService::saveOrder).
 */
function orderRecalc(orderId, byId, t) {
  const total = "(SELECT COALESCE(SUM(qty * price), 0) FROM restaurant_order_items WHERE order_id = ?1 AND status <> 'cancelled')";
  const has = (cond) => `EXISTS (SELECT 1 FROM restaurant_order_items WHERE order_id = ?1 AND status <> 'cancelled'${cond})`;
  const status = `(CASE WHEN NOT ${has("")} THEN 'new'
    WHEN NOT ${has(" AND status <> 'served'")} THEN 'served'
    WHEN NOT ${has(" AND status NOT IN ('served', 'ready')")} THEN 'ready'
    WHEN NOT ${has(" AND status NOT IN ('served', 'new')")} THEN 'new'
    ELSE 'cooking' END)`;
  return [
    [
      `UPDATE restaurant_orders SET total = ${total}, status = ${status}, updated_at = ?2
       WHERE id = ?1 AND status IN ${OPEN_IN} AND (total IS NOT ${total} OR status IS NOT ${status})`,
      [orderId, t]
    ],
    [
      `UPDATE restaurant_orders SET status = 'paid', closed_by = COALESCE(closed_by, ?2), updated_at = ?3
       WHERE id = ?1 AND type = 'takeaway' AND sale_id IS NOT NULL AND status = 'served'`,
      [orderId, byId ?? null, t]
    ]
  ];
}
/**
 * Позиции → новый статус (OrderService::move): cooking — время начала, если его не было; ready, served,
 * cancelled — своё время; назад в cooking/new — сбрасывает «готово». from — допустимые текущие статусы.
 */
function itemsMove(items, to, t, { from = null, orderId = null, changeable = false } = {}) {
  const sets = {
    cooking: "cooking_at = COALESCE(cooking_at, ?1), ready_at = NULL",
    ready: "ready_at = ?1",
    served: "served_at = ?1",
    new: "cooking_at = NULL, ready_at = NULL",
    cancelled: "cancelled_at = ?1"
  }[to];
  let guard = from ? ` AND status IN (${from.map((s) => `'${s}'`).join(", ")})` : "";
  const binds = [t, JSON.stringify(items.map((i) => i.id))];
  if (orderId !== null) {
    // заказ всё ещё открыт (changeable — и не оплачен, и не ждёт терминал): иначе позиции не трогаем
    guard += ` AND EXISTS (SELECT 1 FROM restaurant_orders o WHERE o.id = ?3 AND o.status IN ${OPEN_IN}` + (changeable ? " AND o.sale_id IS NULL AND NOT EXISTS (SELECT 1 FROM restaurant_terminal_payments WHERE order_id = o.id AND status = 'pending'))" : ")");
    binds.push(orderId);
  }
  return [
    `UPDATE restaurant_order_items SET status = '${to}', ${sets}, updated_at = ?1
     WHERE id IN (SELECT value FROM json_each(?2)) AND status <> '${to}'${guard}`,
    binds
  ];
}
/** Заказ по client_uuid отправки на кухню — повтор того же запроса с устройства. */
async function replayOrder(ctx, clientUuid) {
  if (!clientUuid) return null;
  const t = await ctx.db.first("SELECT order_id FROM restaurant_kitchen_tickets WHERE client_uuid = ? AND store_id = ?", clientUuid, ctx.storeId);
  return t ? orderRow(ctx, t.order_id) : null;
}
/** Блюда заказа: есть в меню и не в стоп-листе (OrderService::dishes). */
async function orderDishes(ctx, lines) {
  if (!lines.length) fail("items", "Добавьте хотя бы одно блюдо");
  const ids = [...new Set(lines.map((l) => Number(l.dish_id)))];
  const rows = await ctx.db.all(
    "SELECT * FROM restaurant_dishes WHERE store_id = ?1 AND id IN (SELECT value FROM json_each(?2))",
    ctx.storeId,
    JSON.stringify(ids)
  );
  const byId = new Map(rows.map((d) => [d.id, d]));
  for (const l of lines) {
    const d = byId.get(Number(l.dish_id));
    if (!d || d.deleted_at || !Number(d.active)) fail("items", (d ? `«${d.name}»` : "Блюдо") + " больше нет в меню — уберите его из заказа");
    if (Number(d.stop)) fail("items", `«${d.name}» в стоп-листе — уберите его из заказа`);
  }
  return byId;
}
/** Позиции отправки: блюдо, цена из меню, количество, комментарий. */
var sendLines = (lines, dishes) => lines.map((l) => {
  const d = dishes.get(Number(l.dish_id));
  return { dish_id: d.id, name: d.name, price: Number(d.price), qty: Number(l.qty), comment: cleanText(l.comment, 120) };
});
/** Позиции отправки на кухню (заказ order_id, номер отправки batch) — из JSON, в порядке строк заказа. */
var sendItemsSql = (orderRef) => `INSERT INTO restaurant_order_items (store_id, order_id, ticket_id, batch, dish_id, name, price, qty, comment, status, sent_at, created_at, updated_at)
  SELECT k.store_id, k.order_id, k.id, k.batch, json_extract(j.value, '$.dish_id'), json_extract(j.value, '$.name'),
    json_extract(j.value, '$.price'), json_extract(j.value, '$.qty'), json_extract(j.value, '$.comment'), 'new', k.sent_at, k.sent_at, k.sent_at
  FROM restaurant_kitchen_tickets k, json_each(?3) j WHERE k.order_id = ${orderRef} AND k.batch = ?2 ORDER BY j.key`;
var ticketOf = (ctx, orderId, batch) => ctx.db.first("SELECT * FROM restaurant_kitchen_tickets WHERE order_id = ? AND batch = ?", orderId, batch);
async function tableOpenOrder(ctx, tableId) {
  return ctx.db.first(
    `SELECT * FROM restaurant_orders WHERE store_id = ? AND table_id = ? AND status IN ${OPEN_IN} ORDER BY id LIMIT 1`,
    ctx.storeId,
    tableId
  );
}
/**
 * Новый заказ и его первая отправка на кухню (OrderService::create): столик (open) или навынос (openTakeaway).
 * Номер заказа, заказ, отправка и позиции — один пакет: при ошибке не остаётся ни заказа, ни пропуска в номерах.
 */
async function orderCreate(ctx, settings, by, { table = null, guests = null, comment = null, lines, clientUuid = null }) {
  const replay = await replayOrder(ctx, clientUuid);
  if (replay) return { order: replay, replay: true };
  if (table) {
    const fresh = await ctx.db.first("SELECT * FROM restaurant_tables WHERE id = ? AND store_id = ? AND deleted_at IS NULL", table.id, ctx.storeId);
    if (!fresh || !Number(fresh.active)) fail("table_id", "Столик недоступен — обновите схему зала");
    table = fresh;
    const open = await tableOpenOrder(ctx, table.id);
    if (open) conflict(`На столике ${table.name} уже открыт заказ №${open.number} — добавьте блюда в него`, open.id);
  }
  const dishes = await orderDishes(ctx, lines);
  const items = sendLines(lines, dishes);
  const total = items.reduce((s, i) => s + i.qty * i.price, 0);
  const note = cleanText(comment, 200);
  const uuid = crypto.randomUUID();
  const t = nowDb();
  const tableId = table ? table.id : null;
  const orderIdSql = "(SELECT id FROM restaurant_orders WHERE uuid = ?)";
  try {
    await ctx.db.batchWrite([
      ["UPDATE kassa_stores SET next_order_no = next_order_no + 1, updated_at = ? WHERE id = ?", [t, ctx.storeId]],
      // на столике может быть только один открытый заказ: если его открыли параллельно, заказ не создаётся,
      // отправка ниже упирается в NOT NULL order_id, и пакет откатывается целиком (вместе с номером)
      [
        `INSERT INTO restaurant_orders (store_id, uuid, number, type, table_id, table_name, waiter_id, waiter_name, guests, comment, status, total, created_at, updated_at)
         SELECT s.id, ?, s.next_order_no - 1, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ? FROM kassa_stores s
         WHERE s.id = ? AND (? IS NULL OR NOT EXISTS (SELECT 1 FROM restaurant_orders WHERE store_id = s.id AND table_id = ? AND status IN ${OPEN_IN}))`,
        [uuid, table ? "table" : "takeaway", tableId, table ? table.name : null, by.id, by.name, table ? guests || null : null, note, total, t, t, ctx.storeId, tableId, tableId]
      ],
      [
        `INSERT INTO restaurant_kitchen_tickets (store_id, order_id, batch, employee_id, comment, client_uuid, sent_at, created_at, updated_at)
         VALUES (?, ${orderIdSql}, 1, ?, ?, ?, ?, ?, ?)`,
        [ctx.storeId, uuid, by.id, note, clientUuid, t, t, t]
      ],
      [sendItemsSql("(SELECT id FROM restaurant_orders WHERE uuid = ?1)"), [uuid, 1, JSON.stringify(items)]]
    ]);
  } catch (e) {
    if (!isConstraintError(e)) throw e;
    const again = await replayOrder(ctx, clientUuid);
    if (again) return { order: again, replay: true };
    const open = table ? await tableOpenOrder(ctx, table.id) : null;
    if (open) conflict(`На столике ${table.name} уже открыт заказ №${open.number} — добавьте блюда в него`, open.id);
    throw e;
  }
  const order = await ctx.db.first("SELECT * FROM restaurant_orders WHERE uuid = ?", uuid);
  await printKitchenTicket(ctx, settings, order, await ticketOf(ctx, order.id, 1));
  return { order, replay: false };
}
/** Дозаказ к открытому заказу: отдельная отправка на кухню и отдельный кухонный чек только на новые позиции. */
async function orderAddItems(ctx, settings, by, order, { lines, comment = null, clientUuid = null }) {
  const replay = await replayOrder(ctx, clientUuid);
  if (replay) return { order: replay, replay: true };
  for (let attempt = 0; ; attempt++) {
    ensureOpen(order);
    if (isPaidOrder(order)) fail("items", `Заказ №${order.number} уже оплачен — оформите новый заказ`);
    await ensureNoTerminal(ctx, order);
    const items = sendLines(lines, await orderDishes(ctx, lines));
    const batch = Number((await ctx.db.first("SELECT COALESCE(MAX(batch), 0) + 1 AS b FROM restaurant_kitchen_tickets WHERE order_id = ?", order.id)).b);
    const t = nowDb();
    let res;
    try {
      res = await ctx.db.batch([
        // отправка создаётся, только если заказ всё ещё открыт, не оплачен и не ждёт терминал
        [
          `INSERT INTO restaurant_kitchen_tickets (store_id, order_id, batch, employee_id, comment, client_uuid, sent_at, created_at, updated_at)
           SELECT o.store_id, o.id, ?, ?, ?, ?, ?, ?, ? FROM restaurant_orders o
           WHERE o.id = ? AND o.status IN ${OPEN_IN} AND o.sale_id IS NULL
             AND NOT EXISTS (SELECT 1 FROM restaurant_terminal_payments WHERE order_id = o.id AND status = 'pending')`,
          [batch, by.id, cleanText(comment, 200), clientUuid, t, t, t, order.id]
        ],
        [sendItemsSql("?1"), [order.id, batch, JSON.stringify(items)]],
        // гости заказали ещё — счёт будет новым
        [
          "UPDATE restaurant_orders SET bill_at = NULL, updated_at = ? WHERE id = ? AND bill_at IS NOT NULL AND EXISTS (SELECT 1 FROM restaurant_kitchen_tickets WHERE order_id = ? AND batch = ?)",
          [t, order.id, order.id, batch]
        ],
        ...orderRecalc(order.id, null, t)
      ]);
    } catch (e) {
      if (!isConstraintError(e)) throw e;
      const again = await replayOrder(ctx, clientUuid);
      if (again) return { order: again, replay: true };
      if (attempt >= 2) throw e;
      order = await orderRow(ctx, order.id);
      continue;
    }
    if (!res[0].meta.changes) {
      // заказ изменился, пока собирали дозаказ: проверки ещё раз по свежим данным
      order = await orderRow(ctx, order.id);
      if (attempt >= 2) conflict(`Заказ №${order.number} изменился — обновите его и повторите`, order.id);
      continue;
    }
    const fresh = await orderRow(ctx, order.id);
    await printKitchenTicket(ctx, settings, fresh, await ticketOf(ctx, order.id, batch));
    return { order: fresh, replay: false };
  }
}
/**
 * Отметки вместо кухонного экрана (OrderService::setStatus): выбранные позиции — new, cooking, ready, served
 * (назад можно, кроме поданных); весь заказ или одна отправка — только вперёд: cooking ← new; ready ← new, cooking;
 * served ← ready. Навынос, оплаченный заранее, закрывается, когда всё выдано.
 */
async function orderSetStatus(ctx, by, order, status, ticketId = null, itemIds = null) {
  if (!["new", "cooking", "ready", "served"].includes(status)) fail("status", "Недопустимый статус");
  if (itemIds === null && status === "new") fail("status", "Вернуть в «новые» можно только отдельные позиции");
  ensureOpen(order);
  let items = (await orderItems(ctx, order.id)).filter((i) => ITEM_ON_BOARD.includes(i.status));
  if (ticketId !== null) items = items.filter((i) => Number(i.ticket_id) === Number(ticketId));
  if (itemIds !== null) {
    const want = new Set(itemIds.map(Number));
    items = items.filter((i) => want.has(i.id));
  } else {
    const from = { cooking: ["new"], ready: ["new", "cooking"], served: ["ready"] }[status];
    items = items.filter((i) => from.includes(i.status));
  }
  if (!items.length) {
    fail("status", status === "served" ? "Нет готовых блюд — сначала отметьте «Готово»" : `Нет блюд, которые можно отметить «${ITEM_STATUS_NAMES[status]}»`);
  }
  const t = nowDb();
  const res = await ctx.db.batch([itemsMove(items, status, t, { from: ITEM_ON_BOARD, orderId: order.id }), ...orderRecalc(order.id, by.id, t)]);
  const fresh = await orderRow(ctx, order.id);
  if (!res[0].meta.changes) ensureOpen(fresh);
  return fresh;
}
/** Официант: готовые позиции подал гостям (по умолчанию — все готовые). */
async function orderServe(ctx, by, order, itemIds = null) {
  ensureOpen(order);
  let items = (await orderItems(ctx, order.id)).filter((i) => i.status === "ready");
  if (itemIds !== null) {
    const want = new Set(itemIds.map(Number));
    items = items.filter((i) => want.has(i.id));
  }
  const t = nowDb();
  await ctx.db.batchWrite([...items.length ? [itemsMove(items, "served", t, { from: ["ready"], orderId: order.id })] : [], ...orderRecalc(order.id, by.id, t)]);
  return orderRow(ctx, order.id);
}
/** Навынос: «Выдан» — гость забрал заказ; всё должно быть готово. Оплаченный заказ закрывается, иначе ждёт оплаты. */
async function orderHandOut(ctx, by, order) {
  ensureOpen(order);
  if (order.type !== "takeaway") fail("order", "Это заказ столика — отметьте «Подано»");
  const active = activeOf(await orderItems(ctx, order.id));
  const cooking = active.filter((i) => i.status === "new" || i.status === "cooking");
  if (cooking.length) fail("items", `Ещё не готово: ${uniqueNames(cooking)}. Отметьте «Готово», когда кухня отдаст заказ`);
  const ready = active.filter((i) => i.status === "ready");
  const t = nowDb();
  await ctx.db.batchWrite([...ready.length ? [itemsMove(ready, "served", t, { from: ["ready"], orderId: order.id })] : [], ...orderRecalc(order.id, by.id, t)]);
  return orderRow(ctx, order.id);
}
/** Счёт гостю: столик «ждёт счёт», гостевой чек — на принтер (если включён) и на экран. */
async function orderBill(ctx, settings, order, print) {
  ensureOpen(order);
  const items = await orderItems(ctx, order.id);
  if (!activeOf(items).length) fail("items", "В заказе нет блюд — счёт не нужен");
  if (!order.bill_at) {
    const t = nowDb();
    await ctx.db.run("UPDATE restaurant_orders SET bill_at = ?, updated_at = ? WHERE id = ? AND bill_at IS NULL", t, t, order.id);
  }
  const fresh = await orderRow(ctx, order.id);
  const receipt = guestDocument(ctx, ctx.store, settings, fresh, items);
  if (print) {
    await printEnqueue(ctx, settings, { orderId: fresh.id, kind: "guest", title: "Счёт №" + fresh.number + " · " + lowerRu(orderPlace(fresh)), document: receipt });
  }
  return { order: fresh, receipt };
}
/**
 * Сумма к оплате (OrderService::payableTotal): заказ открыт и не оплачен, есть блюда, у заказа столика
 * ничего не готовится.
 */
function payableTotal(order, items) {
  if (!ORDER_OPEN.includes(order.status) || isPaidOrder(order)) {
    conflict(`Заказ №${order.number} уже ${order.status === "cancelled" ? "отменён" : "оплачен"}`, order.id);
  }
  const active = activeOf(items);
  if (!active.length) fail("items", "В заказе нет блюд к оплате");
  const cooking = active.filter((i) => i.status === "new" || i.status === "cooking");
  if (order.type !== "takeaway" && cooking.length) {
    fail("items", `Ещё готовятся: ${uniqueNames(cooking)}. Отметьте «Готово», когда кухня отдаст блюда, или отмените эти позиции`);
  }
  return active.reduce((s, i) => s + Number(i.qty) * Number(i.price), 0);
}
/**
 * Оплата (OrderService::pay): чек кассы kassa_sales со следующим номером (№ 1001, 1002, …) и позициями заказа.
 * Заказ столика оплата закрывает; навынос, оплаченный заранее, закроется, когда его выдадут.
 * Повторная оплата уже оплаченного заказа возвращает его без второго чека (replay).
 */
async function orderPay(ctx, by, order, payment, received = null, terminalPayment = null) {
  if (isPaidOrder(order)) return { order, replay: true };
  if (order.status === "cancelled") conflict(`Заказ №${order.number} отменён`, order.id);
  await ensureNoTerminal(ctx, order, terminalPayment ? terminalPayment.id : null);
  const items = await orderItems(ctx, order.id);
  const total = payableTotal(order, items);
  if (terminalPayment && Number(terminalPayment.amount) !== total) fail("total", "Сумма заказа изменилась, пока шла оплата на терминале");
  let change = 0;
  let got = null;
  if (payment === "cash") {
    got = Number(received) || total;
    if (got < total) fail("received", "Получено меньше суммы счёта");
    change = got - total;
  }
  const t = nowDb();
  const active = activeOf(items);
  const isTable = order.type !== "takeaway";
  const customer = (orderPlace(order) + " · заказ №" + order.number).slice(0, 60);
  // uuid чека выводится из uuid заказа: второй платёж того же заказа упрётся в UNIQUE и откатится целиком
  const saleUuid = await derivedUuid("restaurant-order-sale:" + order.uuid);
  const saleIdSql = "(SELECT id FROM kassa_sales WHERE uuid = ?)";
  const writes = [
    // номер чека берётся из счётчика ресторана в той же транзакции: без пропусков и повторов (№ 1001, 1002, …)
    ["UPDATE kassa_stores SET next_sale_no = next_sale_no + 1, updated_at = ? WHERE id = ?", [t, ctx.storeId]],
    // чек создаётся, только если заказ всё ещё открыт, не оплачен и состав не поменялся с момента проверки
    [
      `INSERT INTO kassa_sales (number, employee_id, customer, payment, total, cost_total, received, change_amount, client_uuid, uuid, store_id, created_at, updated_at)
       SELECT s.next_sale_no - 1, ?, ?, ?, ?, 0, ?, ?, NULL, ?, s.id, ?, ? FROM kassa_stores s
       WHERE s.id = ? AND EXISTS (
         SELECT 1 FROM restaurant_orders o WHERE o.id = ? AND o.sale_id IS NULL AND o.status IN ${OPEN_IN}
           AND (SELECT COALESCE(SUM(qty * price), 0) FROM restaurant_order_items WHERE order_id = o.id AND status <> 'cancelled') = ?
           AND (? = 0 OR NOT EXISTS (SELECT 1 FROM restaurant_order_items WHERE order_id = o.id AND status IN ('new', 'cooking')))
           AND NOT EXISTS (SELECT 1 FROM restaurant_terminal_payments WHERE order_id = o.id AND status = 'pending' AND id <> ?))`,
      [order.waiter_id ?? by.id, customer, payment, total, got, change, saleUuid, t, t, ctx.storeId, order.id, total, isTable ? 1 : 0, terminalPayment ? terminalPayment.id : 0]
    ],
    // позиции ссылаются на чек по uuid: если чек не создан, sale_id = NULL нарушит NOT NULL и откатит весь пакет
    ...active.map((i) => [
      `INSERT INTO kassa_sale_items (sale_id, product_id, name, qty, price, cost, shortage, uuid, store_id) VALUES (${saleIdSql}, NULL, ?, ?, ?, 0, 0, ?, ?)`,
      [saleUuid, i.name, Number(i.qty), Number(i.price), crypto.randomUUID(), ctx.storeId]
    ]),
    // у заказа столика готовое считается поданным
    ...isTable ? [itemsMove(active.filter((i) => i.status === "ready"), "served", t, { from: ["ready"] })] : [],
    [
      `UPDATE restaurant_orders SET total = ?, payment = ?, received = ?, change_amount = ?, sale_id = ${saleIdSql}, paid_at = ?,
         bill_at = COALESCE(bill_at, ?)${isTable ? ", status = 'paid', closed_by = ?" : ""}, updated_at = ?
       WHERE id = ? AND EXISTS (SELECT 1 FROM kassa_sales WHERE uuid = ?)`,
      [total, payment, got, change, saleUuid, t, t, ...isTable ? [by.id] : [], t, order.id, saleUuid]
    ],
    // навынос закроется сразу, если всё уже выдано
    ...isTable ? [] : orderRecalc(order.id, by.id, t)
  ];
  try {
    await ctx.db.batchWrite(writes);
  } catch (e) {
    if (!isConstraintError(e)) throw e;
    // пакет откатился: заказ оплатили параллельно (повтор) или его состав изменился во время оплаты
    const fresh = await orderRow(ctx, order.id);
    if (fresh && isPaidOrder(fresh)) return { order: fresh, replay: true };
    conflict(`Заказ №${order.number} изменился во время оплаты — проверьте счёт и повторите`, order.id);
  }
  return { order: await orderRow(ctx, order.id), replay: false };
}
/**
 * Отменить позицию: официант — только то, что кухня ещё не начала; администратор — любую (гость отказался).
 * Кухня получает чек «ОТМЕНА».
 */
async function orderCancelItem(ctx, settings, by, order, item, reason) {
  ensureOpen(order);
  await ensureChangeable(ctx, order);
  if (item.status === "cancelled") fail("item", "Позиция уже отменена");
  if (item.status !== "new" && !isManager(by)) fail("item", `Кухня уже начала «${item.name}» — отменить может администратор`);
  const toKitchen = ITEM_ON_BOARD.includes(item.status) ? [item] : [];
  const t = nowDb();
  const res = await ctx.db.batch([itemsMove([item], "cancelled", t, { orderId: order.id, changeable: true }), ...orderRecalc(order.id, null, t)]);
  const fresh = await orderRow(ctx, order.id);
  if (!res[0].meta.changes) {
    // заказ изменился параллельно: те же проверки по свежим данным
    ensureOpen(fresh);
    await ensureChangeable(ctx, fresh);
    fail("item", "Позиция уже отменена");
  }
  await printCancelNotice(ctx, settings, fresh, toKitchen, by.name, reason);
  return fresh;
}
/** Отменить заказ целиком: официант — пока кухня ничего не начала; администратор — в любой момент до оплаты. */
async function orderCancel(ctx, settings, by, order, reason) {
  ensureOpen(order);
  await ensureChangeable(ctx, order);
  const active = activeOf(await orderItems(ctx, order.id));
  if (active.some((i) => i.status !== "new") && !isManager(by)) {
    fail("order", "Часть блюд уже готовится или подана — отменить заказ может администратор");
  }
  const toKitchen = active.filter((i) => ITEM_ON_BOARD.includes(i.status));
  const t = nowDb();
  const res = await ctx.db.batch([
    [
      `UPDATE restaurant_orders SET status = 'cancelled', cancelled_at = ?, cancel_reason = ?, closed_by = ?, updated_at = ?
       WHERE id = ? AND status IN ${OPEN_IN} AND sale_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM restaurant_terminal_payments WHERE order_id = ? AND status = 'pending')`,
      [t, cleanText(reason, 100), by.id, t, order.id, order.id]
    ],
    // поданное остаётся поданным, остальное отменяется — только если заказ отменён этим же пакетом
    [
      `UPDATE restaurant_order_items SET status = 'cancelled', cancelled_at = ?1, updated_at = ?1
       WHERE order_id = ?2 AND status IN ('new', 'cooking', 'ready')
         AND EXISTS (SELECT 1 FROM restaurant_orders WHERE id = ?2 AND status = 'cancelled' AND cancelled_at = ?1)`,
      [t, order.id]
    ]
  ]);
  const fresh = await orderRow(ctx, order.id);
  if (!res[0].meta.changes) {
    ensureOpen(fresh);
    await ensureChangeable(ctx, fresh);
    conflict(`Заказ №${fresh.number} изменился — обновите его и повторите`, fresh.id);
  }
  await printCancelNotice(ctx, settings, fresh, toKitchen, by.name, reason);
  return fresh;
}
/** Повторная печать кухонного чека отправки (из заказа у официанта, кассира или в админке). */
async function orderReprint(ctx, settings, order, ticket) {
  if (!printingEnabled(settings)) fail("printer", "Печать выключена — включите принтер в админке: Настройки → Принтер");
  return printKitchenTicket(ctx, settings, order, ticket, true);
}
// ---------------------------------------------------------------- платёжный терминал (только эмулятор)
/*
 * Порт TerminalService + EmulatorTerminal: «Отправить на терминал» → ожидание → оплачено / отклонено / отмена.
 * Заказ закрывается (оплата картой) только когда терминал подтвердил оплату. В облаке работает только тестовый
 * режим: настоящий терминал стоит в сети ресторана, облачный сервер до него не достаёт.
 */
var terminalRow = (ctx, id) => ctx.db.first("SELECT * FROM restaurant_terminal_payments WHERE id = ? AND store_id = ?", id, ctx.storeId);
function terminalMeta(p) {
  try {
    const m = p.meta ? JSON.parse(p.meta) : {};
    return m && typeof m === "object" && !Array.isArray(m) ? m : {};
  } catch {
    return {};
  }
}
/** EmulatorTerminal::status — исход, который кассир выбрал на экране оплаты. */
function emulatorStatus(p) {
  const meta = terminalMeta(p);
  if (meta.outcome === "approved") {
    return {
      status: "approved",
      message: "Оплачено (эмулятор терминала)",
      reference: String(1e11 + Number(p.id)).padStart(12, "0"),
      authCode: String(Number(p.id) * 7919 % 1e6).padStart(6, "0"),
      card: "•••• 4242",
      meta
    };
  }
  if (meta.outcome === "declined") return { status: "declined", message: "Отказ банка: недостаточно средств (эмулятор терминала)", meta };
  return { status: "pending", message: null, meta };
}
/** EmulatorTerminal::cancel — до исхода оплата отменяется. */
function emulatorCancel(p) {
  const now = emulatorStatus(p);
  return now.status !== "pending" ? now : { status: "cancelled", message: "Оплата отменена на кассе", meta: terminalMeta(p) };
}
async function terminalFinish(ctx, p, status, message, result = null) {
  const t = nowDb();
  await ctx.db.run(
    `UPDATE restaurant_terminal_payments SET status = ?, message = ?, reference = COALESCE(?, reference), auth_code = COALESCE(?, auth_code),
       card = COALESCE(?, card), meta = COALESCE(?, meta), finished_at = ?, updated_at = ? WHERE id = ?`,
    status,
    message !== null && message !== void 0 ? String(message).slice(0, 200) : null,
    result?.reference ?? null,
    result?.authCode ?? null,
    result?.card ?? null,
    result && result.meta && Object.keys(result.meta).length ? JSON.stringify(result.meta) : null,
    t,
    t,
    p.id
  );
}
/** Ответ терминала применяется к оплате (TerminalService::apply); «оплачено» закрывает заказ картой. */
async function terminalApply(ctx, p, result) {
  if (result.status === "pending") {
    await ctx.db.run(
      "UPDATE restaurant_terminal_payments SET meta = COALESCE(?, meta), message = ?, errors = 0, updated_at = ? WHERE id = ?",
      result.meta && Object.keys(result.meta).length ? JSON.stringify(result.meta) : null,
      result.message ?? null,
      nowDb(),
      p.id
    );
    return;
  }
  if (result.status !== "approved") {
    await terminalFinish(ctx, p, result.status, result.message ?? TERMINAL_STATUS_NAMES[result.status], result);
    return;
  }
  const locked = await terminalRow(ctx, p.id);
  if (!locked || locked.status !== "pending") return;
  const order = await orderRow(ctx, locked.order_id);
  try {
    const by = (locked.employee_id ? await ctx.empRow(locked.employee_id) : null) || (order.waiter_id ? await ctx.empRow(order.waiter_id) : null) || { id: order.waiter_id, name: order.waiter_name };
    await orderPay(ctx, by, order, "card", null, locked);
    await terminalFinish(ctx, locked, "approved", result.message ?? "Оплачено", result);
  } catch (e) {
    if (!(e instanceof HttpError) && !(e instanceof ValidationError)) console.error("terminal approve:", e);
    const reason = e instanceof ValidationError ? e.first : e.message;
    await terminalFinish(ctx, locked, "error", `Терминал подтвердил оплату, но заказ не закрыт: ${reason}. Обратитесь к администратору`, result);
  }
}
/** Чем закончилась оплата: спросить терминал; после срока ожидания оплата отменяется (TerminalService::refresh). */
async function terminalRefresh(ctx, p) {
  if (p.status !== "pending") return p;
  if (p.driver !== "emulator") {
    await terminalFinish(ctx, p, "error", REAL_TERMINAL_OFF);
    return terminalRow(ctx, p.id);
  }
  await terminalApply(ctx, p, emulatorStatus(p));
  p = await terminalRow(ctx, p.id);
  const wait = Math.max(30, TERMINAL_WAIT_SECONDS);
  if (p.status === "pending" && parseDb(p.created_at) < nowMs() - wait * 1e3) {
    await terminalApply(ctx, p, emulatorCancel(p));
    p = await terminalRow(ctx, p.id);
    if (p.status === "pending") {
      await terminalFinish(ctx, p, "error", `Терминал не ответил за ${Math.floor(wait / 60)} мин. Проверьте экран и чек терминала: если оплата прошла, обратитесь к администратору`);
    }
  }
  return terminalRow(ctx, p.id);
}
/** «Отправить на терминал»: сумма заказа уходит на терминал; если оплата по заказу уже ждёт — возвращается она. */
async function terminalStart(ctx, settings, by, order) {
  if (!terminalOn(settings)) fail("terminal", "Терминал выключен — включите его в админке: Настройки → Платёжный терминал");
  if (!Number(settings.terminal_test)) fail("terminal", REAL_TERMINAL_OFF);
  const pendingSql = "SELECT * FROM restaurant_terminal_payments WHERE order_id = ? AND status = 'pending' ORDER BY id LIMIT 1";
  const pending = await ctx.db.first(pendingSql, order.id);
  if (pending) return pending;
  const amount = payableTotal(order, await orderItems(ctx, order.id));
  const t = nowDb();
  // EmulatorTerminal::purchase — оплата ждёт, исход кассир имитирует на экране оплаты
  const ins = await ctx.db.run(
    `INSERT INTO restaurant_terminal_payments (store_id, order_id, employee_id, amount, driver, status, message, meta, errors, created_at, updated_at)
     SELECT ?, ?, ?, ?, 'emulator', 'pending', ?, ?, 0, ?, ?
     WHERE NOT EXISTS (SELECT 1 FROM restaurant_terminal_payments WHERE order_id = ? AND status = 'pending')`,
    ctx.storeId,
    order.id,
    by.id,
    amount,
    "Эмулятор: ждём «оплату» гостя",
    JSON.stringify({ outcome: null }),
    t,
    t,
    order.id
  );
  return ins.changes ? terminalRow(ctx, ins.lastRowId) : ctx.db.first(pendingSql, order.id);
}
/** Кассир отменяет оплату, пока гость не оплатил; если гость успел оплатить — заказ закрывается. */
async function terminalCancel(ctx, p) {
  if (p.status !== "pending") return p;
  if (p.driver !== "emulator") {
    await terminalFinish(ctx, p, "error", REAL_TERMINAL_OFF);
  } else {
    await terminalApply(ctx, p, emulatorCancel(p));
  }
  return terminalRow(ctx, p.id);
}
/** Тестовый режим: имитировать исход на эмуляторе — «гость оплатил» (approved) или «банк отказал» (declined). */
async function terminalEmulate(ctx, p, outcome) {
  if (p.driver !== "emulator") fail("terminal", "Имитация доступна только в тестовом режиме терминала");
  if (!["approved", "declined"].includes(outcome)) fail("result", "Исход: approved или declined");
  if (p.status === "pending") {
    await ctx.db.run(
      "UPDATE restaurant_terminal_payments SET meta = ?, updated_at = ? WHERE id = ?",
      JSON.stringify({ ...terminalMeta(p), outcome }),
      nowDb(),
      p.id
    );
  }
  return terminalRefresh(ctx, await terminalRow(ctx, p.id));
}
async function pinLogin(ctx, employeeId, pin) {
  const db = ctx.db;
  const now = nowMs();
  const att = await db.first("SELECT * FROM kassa_login_attempts WHERE employee_id = ?", employeeId);
  if (att && att.locked_until && parseDb(att.locked_until) > now) {
    const secs = Math.ceil((parseDb(att.locked_until) - now) / 1e3);
    throw new HttpError(429, `Слишком много попыток. Попробуйте через ${secs} сек.`);
  }
  const employee = await db.first("SELECT * FROM kassa_employees WHERE id = ? AND active = 1", employeeId);
  if (!employee || !await verifyPin(pin, employee.pin)) {
    let attempts = 1, windowStart = now;
    if (att && now - parseDb(att.window_start) < PIN_LOCK_SECONDS * 1e3) {
      attempts = Number(att.attempts) + 1;
      windowStart = parseDb(att.window_start);
    }
    const lockedUntil = attempts >= MAX_PIN_ATTEMPTS ? fmtDb(windowStart + PIN_LOCK_SECONDS * 1e3) : null;
    await db.run(
      `INSERT INTO kassa_login_attempts (employee_id, attempts, window_start, locked_until) VALUES (?, ?, ?, ?)
       ON CONFLICT(employee_id) DO UPDATE SET attempts = excluded.attempts, window_start = excluded.window_start, locked_until = excluded.locked_until`,
      employeeId,
      attempts,
      fmtDb(windowStart),
      lockedUntil
    );
    fail("pin", "Неверный PIN");
  }
  await db.run("DELETE FROM kassa_login_attempts WHERE employee_id = ?", employeeId);
  return employee;
}
/** Экран входа приложения (AuthController::options): ресторан, сотрудники с доступом, нужна ли первая настройка. */
async function restOptions(ctx, url) {
  const data = validate(queryOf(url), { app: "required|in:" + RESTAURANT_APPS.join(","), store_id: "nullable|integer" });
  const app = data.app;
  const store = await storeFor(ctx.db, data.store_id ?? null);
  const anyEmployee = await ctx.db.first("SELECT id FROM kassa_employees LIMIT 1");
  const homeRole = { admin: "admin", waiter: "waiter", cashier: "cashier", kitchen: "cook" }[app];
  const roles = APP_ACCESS[app];
  const ph = roles.map(() => "?").join(",");
  const employees = await ctx.db.all(
    `SELECT * FROM kassa_employees WHERE active = 1 AND (store_id = ? OR store_id IS NULL) AND role IN (${ph})
     ORDER BY CASE WHEN role = ? THEN 0 WHEN role = 'admin' THEN 1 ELSE 2 END, name`,
    store.id,
    ...roles,
    homeRole
  );
  const stores = await ctx.db.all("SELECT id, name FROM kassa_stores ORDER BY id");
  const st = setupState(ctx.env);
  return json({
    app,
    mode: deployModeOf(ctx.env),
    store: P.store(store),
    stores: stores.map((s) => ({ id: s.id, name: s.name })),
    needs_setup: !anyEmployee,
    setup_code_required: st.required,
    setup_ready: st.ready,
    setup_code_hint: SETUP_CODE_HINT,
    setup_closed_hint: SETUP_CLOSED_HINT,
    employees: employees.map((e) => ({ id: e.id, name: e.name, role: e.role, role_name: ROLE_NAMES[e.role] || e.role })),
    demo_hint: store.is_demo && isDemoEnv(ctx.env) ? DEMO_HINT : null
  });
}
async function restLogin(ctx, body) {
  const data = validate(body, {
    employee_id: "required|integer",
    pin: "required|digits_between:4,6",
    store_id: "nullable|integer",
    app: "required|in:" + RESTAURANT_APPS.join(",")
  });
  const employee = await pinLogin(ctx, data.employee_id, data.pin);
  // своё приложение или то, в которое вошли, если роль его открывает
  const app = APP_ACCESS[data.app].includes(employee.role) ? data.app : HOME_APP[employee.role];
  if (!app) fail("employee_id", `У роли «${ROLE_NAMES[employee.role] || employee.role}» нет приложения в «Ресторане»`);
  const store = employee.role === "owner" ? await storeFor(ctx.db, data.store_id ?? null) : await storeById(ctx.db, employee.store_id);
  if (!store) fail("employee_id", "Ресторан сотрудника не найден — обратитесь к администратору");
  const plain = randomToken(48);
  const t = nowDb();
  await ctx.db.run(
    "INSERT INTO kassa_tokens (employee_id, store_id, token_hash, last_used_at, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    employee.id,
    store.id,
    await sha256Hex(plain),
    t,
    fmtDb(nowMs() + TOKEN_TTL_DAYS * 864e5),
    t,
    t
  );
  return json({
    token: plain,
    employee: staffPresent(employee),
    store: P.store(store),
    app,
    home: appUrl(app, ctx.base),
    redirect: app !== data.app
  });
}
async function syncConfigured(ctx, settings) {
  return deployModeOf(ctx.env) === "local" && syncConfiguredNow(ctx, settings);
}
async function restMe(ctx) {
  const me = ctx.employee;
  const settings = await getSettings(ctx);
  const stores = me.role === "owner" ? (await ctx.db.all("SELECT * FROM kassa_stores ORDER BY id")).map((s) => P.store(s)) : [P.store(ctx.store)];
  const apps = RESTAURANT_APPS.filter((a) => APP_ACCESS[a].includes(me.role)).map((a) => ({ app: a, url: appUrl(a, ctx.base), name: APP_NAMES[a] }));
  const configured = await syncConfigured(ctx, settings);
  const local = deployModeOf(ctx.env) === "local";
  const status = local && APP_ACCESS.admin.includes(me.role) ? await syncStatus(ctx, settings) : null;
  return json({
    employee: staffPresent(me),
    store: P.store(ctx.store),
    stores,
    apps,
    mode: deployModeOf(ctx.env),
    mode_name: deployModeName(deployModeOf(ctx.env)),
    timezone: ctx.tz,
    settings: {
      cook_minutes: Number(settings.cook_minutes),
      printer_mode: settings.printer_mode,
      terminal: { enabled: terminalOn(settings), test: !!Number(settings.terminal_test) }
    },
    poll_seconds: POLL_SECONDS,
    sync_configured: configured,
    sync_attention: status ? !!status.attention : false
  });
}
/** Доступ к приложению по роли (как EnsureKassaApp): в ответе 403 — адрес «своего» интерфейса сотрудника. */
function requireAppRole(ctx, app) {
  const role = ctx.employee ? ctx.employee.role : null;
  if (!role || !APP_ACCESS[app].includes(role)) {
    const home = HOME_APP[role] ? appUrl(HOME_APP[role], ctx.base) : null;
    throw new HttpError(403, `Нет доступа: ${APP_NAMES[app]} не для роли «${ROLE_NAMES[role] || "—"}».` + (home ? ` Ваш интерфейс — ${home}` : ""), { home });
  }
}
/** Меняется при любой правке категорий и блюд, в том числе стоп-листа (WaiterController::menuVersion). */
async function menuVersion(ctx) {
  const parts = [];
  for (const table of ["restaurant_categories", "restaurant_dishes"]) {
    const r = await ctx.db.first(`SELECT COUNT(*) AS n, MAX(updated_at) AS t, MAX(id) AS i FROM ${table} WHERE store_id = ?`, ctx.storeId);
    parts.push(`${r.n}.${r.t ?? ""}.${r.i ?? ""}`);
  }
  const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(parts.join("|")));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 12);
}
/** Открытые заказы по id. */
async function openOrders(ctx) {
  return ctx.db.all(
    `SELECT * FROM restaurant_orders WHERE store_id = ? AND status IN (${ORDER_OPEN.map(() => "?").join(",")}) ORDER BY id`,
    ctx.storeId,
    ...ORDER_OPEN
  );
}
/** Позиции заказов одним запросом (Order::with('items')): order_id → позиции по id. */
async function itemsByOrder(ctx, orders) {
  const map = new Map(orders.map((o) => [o.id, []]));
  if (!orders.length) return map;
  const rows = await ctx.db.all(
    "SELECT * FROM restaurant_order_items WHERE order_id IN (SELECT value FROM json_each(?)) ORDER BY id",
    JSON.stringify(orders.map((o) => o.id))
  );
  for (const r of rows) map.get(r.order_id)?.push(r);
  return map;
}
/** Короткий состав заказа без отменённого (Presenter::lines) — очередь навынос у кассира. */
var orderLines = (items) => items.filter((i) => i.status !== "cancelled").map((i) => ({ name: i.name, qty: Number(i.qty), status: i.status }));
/**
 * Схема зала (WaiterController::state): активные столики со статусом и открытыми заказами,
 * заказы без столика (orphans) и открытые заказы навынос.
 */
async function floorState(ctx) {
  const settings = await getSettings(ctx);
  const all = await openOrders(ctx);
  const items = await itemsByOrder(ctx, all);
  const open = new Map();
  for (const o of all) if (o.type === "table") open.set(o.table_id, o);
  const tables = await ctx.db.all(
    "SELECT * FROM restaurant_tables WHERE store_id = ? AND deleted_at IS NULL AND active = 1 ORDER BY sort, id",
    ctx.storeId
  );
  const tableIds = new Set(tables.map((t) => t.id));
  const tablesOut = [];
  for (const t of tables) {
    const o = open.get(t.id);
    tablesOut.push(tablePresent(ctx, t, o ? await orderSummary(ctx, o, items.get(o.id)) : null));
  }
  const orphans = [];
  for (const [tableId, o] of open) if (!tableIds.has(tableId)) orphans.push(await orderSummary(ctx, o, items.get(o.id)));
  const takeaway = [];
  for (const o of all.filter((x) => x.type === "takeaway")) {
    takeaway.push({ ...await orderSummary(ctx, o, items.get(o.id)), lines: orderLines(items.get(o.id)) });
  }
  return json({
    server_time: clockIso(ctx.tz, nowDb()),
    mode: deployModeOf(ctx.env),
    printer_mode: settings.printer_mode,
    terminal: { enabled: terminalOn(settings), test: !!Number(settings.terminal_test) },
    menu_version: await menuVersion(ctx),
    tables: tablesOut,
    orphans,
    takeaway
  });
}
async function floorMenu(ctx) {
  const categories = await ctx.db.all(
    "SELECT * FROM restaurant_categories WHERE store_id = ? AND deleted_at IS NULL ORDER BY sort, name",
    ctx.storeId
  );
  const dishes = await ctx.db.all(
    "SELECT * FROM restaurant_dishes WHERE store_id = ? AND deleted_at IS NULL AND active = 1 ORDER BY sort, name",
    ctx.storeId
  );
  return json({
    menu_version: await menuVersion(ctx),
    categories: categories.map(categoryPresent),
    dishes: dishes.map(dishPresent)
  });
}
/** Позиции отправки на кухню — общие правила открытия заказа, навынос и дозаказа (WaiterController::itemRules). */
var ITEM_RULES = {
  items: "required|array|min:1|max:100",
  "items.*.dish_id": "required|integer",
  "items.*.qty": "required|integer|min:1|max:99",
  "items.*.comment": "nullable|string|max:120",
  comment: "nullable|string|max:200",
  client_uuid: "nullable|uuid"
};
async function floorOrderOr404(ctx, id) {
  const order = await orderRow(ctx, id);
  if (!order) throw notFound("Заказ не найден");
  return order;
}
/** Ответ «заказ + повтор?»: новый — 201, повтор того же запроса с устройства — 200. */
var orderReplayResponse = async (ctx, order, replay) => json({ order: await orderFull(ctx, order), replay }, replay ? 200 : 201);
/** Ответ экрана оплаты на терминале (CashierController::terminalResponse). */
async function terminalResponse(ctx, payment, status = 200) {
  const order = await floorOrderOr404(ctx, payment.order_id);
  return json({ payment: terminalPresent(ctx, payment), order: await orderFull(ctx, order), poll_ms: 1500 }, status);
}
/** Отметки статусов, «Выдан» и повторная печать — одинаково у официанта, кассира и в админке (OrderStatusActions). */
async function orderStatusAction(ctx, req, seg, settings, order, body) {
  const m = req.method;
  const me = ctx.employee;
  if (seg.length === 3 && seg[2] === "status" && m === "POST") {
    const data = validate(body, {
      status: "required|in:new,cooking,ready,served",
      ticket_id: "nullable|integer",
      item_ids: "nullable|array|min:1|max:200",
      "item_ids.*": "integer"
    });
    const fresh = await orderSetStatus(ctx, me, order, data.status, data.ticket_id ?? null, data.item_ids ?? null);
    return json({ order: await orderFull(ctx, fresh) });
  }
  if (seg.length === 3 && seg[2] === "handout" && m === "POST") {
    return json({ order: await orderFull(ctx, await orderHandOut(ctx, me, order)) });
  }
  if (seg.length === 5 && seg[2] === "tickets" && /^\d+$/.test(seg[3]) && seg[4] === "reprint" && m === "POST") {
    const ticket = await ctx.db.first("SELECT * FROM restaurant_kitchen_tickets WHERE id = ? AND store_id = ?", Number(seg[3]), ctx.storeId);
    if (!ticket || ticket.order_id !== order.id) throw notFound("Отправка не из этого заказа");
    await orderReprint(ctx, settings, order, ticket);
    return json({ ok: true });
  }
  return null;
}
/**
 * Зал официанта и кассира (WaiterController, CashierController): схема зала, меню, заказ на столик, дозаказ,
 * отметки, счёт, оплата, отмена; у кассира ещё навынос, «Выдан» и оплата картой через терминал (эмулятор).
 */
async function handleFloor(ctx, req, seg, app) {
  const m = req.method;
  const body = ctx._body || {};
  const me = ctx.employee;
  const cashier = app === "cashier";
  const settings = await getSettings(ctx);
  if (seg.length === 1 && seg[0] === "state" && m === "GET") return floorState(ctx);
  if (seg.length === 1 && seg[0] === "menu" && m === "GET") return floorMenu(ctx);
  if (seg.length === 1 && seg[0] === "orders" && m === "POST") {
    const data = validate(body, { ...ITEM_RULES, table_id: "required|integer", guests: "nullable|integer|min:0|max:99" });
    const table = await ctx.db.first(
      "SELECT * FROM restaurant_tables WHERE id = ? AND store_id = ? AND deleted_at IS NULL",
      data.table_id,
      ctx.storeId
    );
    if (!table) throw notFound("Столик не найден — обновите схему зала");
    const { order, replay } = await orderCreate(ctx, settings, me, {
      table,
      guests: data.guests ?? null,
      comment: data.comment ?? null,
      lines: data.items,
      clientUuid: data.client_uuid ?? null
    });
    return orderReplayResponse(ctx, order, replay);
  }
  if (cashier && seg.length === 1 && seg[0] === "takeaway" && m === "POST") {
    const data = validate(body, ITEM_RULES);
    const { order, replay } = await orderCreate(ctx, settings, me, {
      comment: data.comment ?? null,
      lines: data.items,
      clientUuid: data.client_uuid ?? null
    });
    return orderReplayResponse(ctx, order, replay);
  }
  if (seg.length >= 2 && seg[0] === "orders" && /^\d+$/.test(seg[1])) {
    const order = await floorOrderOr404(ctx, Number(seg[1]));
    if (seg.length === 2 && m === "GET") return json({ order: await orderFull(ctx, order) });
    if (seg.length === 3 && seg[2] === "items" && m === "POST") {
      const data = validate(body, ITEM_RULES);
      const { order: fresh, replay } = await orderAddItems(ctx, settings, me, order, {
        lines: data.items,
        comment: data.comment ?? null,
        clientUuid: data.client_uuid ?? null
      });
      return orderReplayResponse(ctx, fresh, replay);
    }
    if (seg.length === 5 && seg[2] === "items" && /^\d+$/.test(seg[3]) && seg[4] === "cancel" && m === "POST") {
      const item = await ctx.db.first("SELECT * FROM restaurant_order_items WHERE id = ? AND store_id = ?", Number(seg[3]), ctx.storeId);
      if (!item || item.order_id !== order.id) throw notFound("Позиция не из этого заказа");
      const data = validate(body, { reason: "nullable|string|max:100" });
      const fresh = await orderCancelItem(ctx, settings, me, order, item, data.reason ?? null);
      return json({ order: await orderFull(ctx, fresh) });
    }
    if (seg.length === 3 && seg[2] === "handout" && !cashier) throw notFound("Маршрут не найден");
    const action = await orderStatusAction(ctx, req, seg, settings, order, body);
    if (action) return action;
    if (seg.length === 3 && seg[2] === "serve" && m === "POST") {
      const data = validate(body, { item_ids: "nullable|array|max:200", "item_ids.*": "integer" });
      const fresh = await orderServe(ctx, me, order, data.item_ids ?? null);
      return json({ order: await orderFull(ctx, fresh) });
    }
    if (seg.length === 3 && seg[2] === "bill" && m === "POST") {
      const data = validate(body, { print: "nullable|boolean" });
      const print = data.print ?? true;
      const { order: fresh, receipt } = await orderBill(ctx, settings, order, print);
      return json({
        order: await orderFull(ctx, fresh),
        receipt,
        printer_mode: settings.printer_mode,
        printed: print && settings.printer_mode !== "off"
      });
    }
    if (seg.length === 3 && seg[2] === "receipt" && m === "GET") {
      return json({ receipt: guestDocument(ctx, ctx.store, settings, order, await orderItems(ctx, order.id)) });
    }
    if (seg.length === 3 && seg[2] === "pay" && m === "POST") {
      // у кассира с включённым терминалом карта проходит только через терминал (CashierController::pay)
      if (cashier && body.payment === "card" && terminalOn(settings)) {
        fail("payment", "Карта принимается через терминал: нажмите «Отправить на терминал»");
      }
      const data = validate(body, {
        payment: "required|in:cash,card",
        received: "nullable|integer|min:0|max:100000000000"
      });
      const { order: fresh, replay } = await orderPay(ctx, me, order, data.payment, data.received ?? null);
      return json({ order: await orderFull(ctx, fresh), replay });
    }
    if (seg.length === 3 && seg[2] === "cancel" && m === "POST") {
      const data = validate(body, { reason: "nullable|string|max:100" });
      const fresh = await orderCancel(ctx, settings, me, order, data.reason ?? null);
      return json({ order: await orderFull(ctx, fresh) });
    }
    if (cashier && seg.length === 3 && seg[2] === "terminal" && m === "POST") {
      return terminalResponse(ctx, await terminalStart(ctx, settings, me, order), 201);
    }
  }
  if (cashier && seg.length >= 2 && seg[0] === "terminal" && /^\d+$/.test(seg[1])) {
    const payment = await terminalRow(ctx, Number(seg[1]));
    if (!payment) throw notFound("Оплата не найдена");
    if (seg.length === 2 && m === "GET") return terminalResponse(ctx, await terminalRefresh(ctx, payment));
    if (seg.length === 3 && seg[2] === "cancel" && m === "POST") return terminalResponse(ctx, await terminalCancel(ctx, payment));
    if (seg.length === 3 && seg[2] === "emulate" && m === "POST") {
      const data = validate(body, { result: "required|in:approved,declined" });
      return terminalResponse(ctx, await terminalEmulate(ctx, payment, data.result));
    }
  }
  throw notFound("Маршрут не найден");
}
/**
 * Доска кухни (KitchenBoard::build): карточки отправок открытых заказов по колонкам «Новые → Готовятся → Готово»,
 * отмены за 10 минут, стоп-лист и — при печати из браузера — чеки, которые экран кухни печатает сам.
 */
async function kitchenBoard(ctx) {
  const settings = await getSettings(ctx);
  const tickets = await ctx.db.all(
    `SELECT t.* FROM restaurant_kitchen_tickets t
     WHERE t.store_id = ?1 AND t.id IN (SELECT DISTINCT ticket_id FROM restaurant_order_items WHERE store_id = ?1 AND status IN ${BOARD_IN} AND ticket_id IS NOT NULL)
     ORDER BY t.id`,
    ctx.storeId
  );
  const orders = new Map();
  const itemsOf = new Map(tickets.map((t) => [t.id, []]));
  if (tickets.length) {
    const ids = JSON.stringify([...new Set(tickets.map((t) => t.order_id))]);
    for (const o of await ctx.db.all("SELECT * FROM restaurant_orders WHERE id IN (SELECT value FROM json_each(?))", ids)) orders.set(o.id, o);
    const items = await ctx.db.all(
      "SELECT * FROM restaurant_order_items WHERE ticket_id IN (SELECT value FROM json_each(?)) ORDER BY id",
      JSON.stringify(tickets.map((t) => t.id))
    );
    for (const i of items) itemsOf.get(i.ticket_id)?.push(i);
  }
  const cards = [];
  for (const t of tickets) {
    const order = orders.get(t.order_id);
    if (!order || !ORDER_OPEN.includes(order.status)) continue;
    const items = itemsOf.get(t.id);
    const active = activeOf(items);
    const column = aggregateStatus(active);
    if (!ITEM_ON_BOARD.includes(column)) continue;
    const cookingAt = active.map((i) => i.cooking_at).filter(Boolean).sort();
    const readyAt = active.map((i) => i.ready_at).filter(Boolean).sort();
    const emp = t.employee_id ? await ctx.empWho(t.employee_id) : null;
    cards.push({
      id: t.id,
      order_id: order.id,
      number: Number(order.number),
      batch: Number(t.batch),
      takeaway: order.type === "takeaway",
      place: orderPlace(order),
      table_name: order.table_name ?? null,
      guests: order.guests !== null && order.guests !== void 0 ? Number(order.guests) : null,
      waiter: emp?.name ?? order.waiter_name ?? null,
      comment: t.comment ?? null,
      column,
      sent_at: isoOrNull(ctx.tz, t.sent_at),
      started_at: cookingAt.length ? clockIso(ctx.tz, cookingAt[0]) : null,
      ready_at: active.every((i) => i.status === "ready" || i.status === "served") && readyAt.length ? clockIso(ctx.tz, readyAt[readyAt.length - 1]) : null,
      items: items.map((i) => ({ id: i.id, name: i.name, qty: Number(i.qty), comment: i.comment ?? null, status: i.status }))
    });
  }
  cards.sort((a, b) => (a.sent_at < b.sent_at ? -1 : a.sent_at > b.sent_at ? 1 : 0) || a.id - b.id);
  const cancelled = await ctx.db.all(
    `SELECT i.*, o.number AS onum, o.type AS otype, o.table_name AS otname FROM restaurant_order_items i
     LEFT JOIN restaurant_orders o ON o.id = i.order_id
     WHERE i.store_id = ? AND i.status = 'cancelled' AND i.sent_at IS NOT NULL AND i.cancelled_at >= ?
     ORDER BY i.cancelled_at DESC, i.id DESC LIMIT 20`,
    ctx.storeId,
    fmtDb(nowMs() - 10 * 6e4)
  );
  const stopList = await ctx.db.all(
    "SELECT name FROM restaurant_dishes WHERE store_id = ? AND deleted_at IS NULL AND stop = 1 AND active = 1 ORDER BY name",
    ctx.storeId
  );
  let printJobs = [];
  if (settings.printer_mode === "browser") {
    const jobs = await ctx.db.all("SELECT * FROM restaurant_print_jobs WHERE store_id = ? AND status = 'pending' ORDER BY id LIMIT 10", ctx.storeId);
    printJobs = jobs.map((j) => printJobPresent(ctx, j, true));
  }
  let printerProblem = null;
  if (settings.printer_mode === "network") {
    const bad = await ctx.db.first(
      "SELECT last_error FROM restaurant_print_jobs WHERE store_id = ? AND status IN ('pending', 'failed') AND last_error IS NOT NULL ORDER BY id DESC LIMIT 1",
      ctx.storeId
    );
    if (bad) {
      const waiting = await ctx.db.first("SELECT COUNT(*) AS c FROM restaurant_print_jobs WHERE store_id = ? AND status = 'pending'", ctx.storeId);
      const failedDay = await ctx.db.first(
        "SELECT COUNT(*) AS c FROM restaurant_print_jobs WHERE store_id = ? AND status = 'failed' AND created_at >= ?",
        ctx.storeId,
        fmtDb(nowMs() - 864e5)
      );
      printerProblem = { message: bad.last_error, waiting: Number(waiting.c), failed: Number(failedDay.c) };
    }
  }
  return json({
    server_time: clockIso(ctx.tz, nowDb()),
    cook_minutes: Number(settings.cook_minutes),
    printer_mode: settings.printer_mode,
    cards,
    cancelled: cancelled.map((r) => ({
      id: r.id,
      number: r.onum !== null && r.onum !== void 0 ? Number(r.onum) : null,
      place: r.onum !== null && r.onum !== void 0 ? lowerRu(orderPlace({ type: r.otype, table_name: r.otname })) : null,
      table_name: r.otname ?? null,
      name: r.name,
      qty: Number(r.qty),
      at: isoOrNull(ctx.tz, r.cancelled_at)
    })),
    stop_list: stopList.map((r) => r.name),
    print_jobs: printJobs,
    printer_problem: printerProblem
  });
}
async function handleKitchen(ctx, req, seg) {
  const m = req.method;
  if (seg.length === 1 && seg[0] === "board" && m === "GET") return kitchenBoard(ctx);
  if (seg.length === 3 && seg[0] === "print-jobs" && /^\d+$/.test(seg[1]) && seg[2] === "claim" && m === "POST") {
    const job = await ctx.db.first("SELECT * FROM restaurant_print_jobs WHERE id = ? AND store_id = ?", Number(seg[1]), ctx.storeId);
    if (!job) throw notFound("Задание печати не найдено");
    const fresh = await printClaimForBrowser(ctx, job);
    return json({ job: printJobPresent(ctx, fresh, true) });
  }
  throw notFound("Маршрут не найден");
}
var ymdOf = (s) => {
  const [y, mo, d] = s.split("-").map(Number);
  return { y, mo, d };
};
/** Период отчёта (ReportController::show): по умолчанию последние 7 дней, не больше года. */
function reportRangeValidate(ctx, url) {
  const data = validate(queryOf(url), { from: "nullable|date_format:Y-m-d", to: "nullable|date_format:Y-m-d" });
  const today = todayLocal(ctx.tz);
  const from = data.from ?? dateStr(datePlusDays(today, -6));
  const to = data.to ?? dateStr(today);
  if (from > to) fail("from", "Начало периода позже конца");
  if (daysDiff(ymdOf(from), ymdOf(to)) >= 366) fail("from", "Период — не больше года");
  return { from, to };
}
/**
 * Отчёт по оплаченным заказам (RestaurantReportService::report): дата оплаты в часовом поясе ресторана,
 * выручка по дням, сотрудникам, столикам и навынос, по способу оплаты, средний чек, популярные блюда.
 */
async function restaurantReport(ctx, from, to) {
  const fromDate = ymdOf(from);
  const toDate = ymdOf(to);
  const startDb = dayStartDb(ctx.tz, fromDate);
  const endDb = dayStartDb(ctx.tz, datePlusDays(toDate, 1));
  const orders = await ctx.db.all(
    `SELECT id, type, total, guests, waiter_id, waiter_name, table_id, table_name, payment, paid_at FROM restaurant_orders
     WHERE store_id = ? AND status <> 'cancelled' AND paid_at >= ? AND paid_at < ? ORDER BY id`,
    ctx.storeId,
    startDb,
    endDb
  );
  const sum = (list) => list.reduce((s, o) => s + Number(o.total), 0);
  const avg = (revenue, n) => n ? phpRound(revenue / n) : 0;
  const revenue = sum(orders);
  const cancelled = await ctx.db.first(
    "SELECT COUNT(*) AS c FROM restaurant_orders WHERE store_id = ? AND status = 'cancelled' AND cancelled_at >= ? AND cancelled_at < ?",
    ctx.storeId,
    startDb,
    endDb
  );
  const days = new Map();
  for (let d = fromDate, i = 0, n = daysDiff(fromDate, toDate); i <= n; d = datePlusDays(d, 1), i++) {
    days.set(dateStr(d), { day: dateStr(d), revenue: 0, orders: 0 });
  }
  for (const o of orders) {
    const g = days.get(clockDay(ctx.tz, o.paid_at));
    if (g) {
      g.revenue += Number(o.total);
      g.orders++;
    }
  }
  // группы в порядке первого заказа, затем по выручке (сортировка устойчивая); имя — из последнего оплаченного
  const group = (keyOf, idKey, nameOf) => {
    const groups = new Map();
    for (const o of orders) {
      const k = String(keyOf(o));
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(o);
    }
    return [...groups.values()].map((g) => {
      const rev = sum(g);
      let last = g[0];
      for (const o of g) if (String(o.paid_at) > String(last.paid_at)) last = o;
      return { id: g[0][idKey] ?? null, name: nameOf(last), revenue: rev, orders: g.length, avg: avg(rev, g.length) };
    }).sort((a, b) => b.revenue - a.revenue);
  };
  const top = await ctx.db.all(
    `SELECT i.dish_id AS dish_id, i.name AS name, SUM(i.qty) AS qty, SUM(i.qty * i.price) AS revenue
     FROM restaurant_order_items i JOIN restaurant_orders o ON o.id = i.order_id
     WHERE o.store_id = ? AND o.status <> 'cancelled' AND o.paid_at >= ? AND o.paid_at < ? AND i.status <> 'cancelled'
     GROUP BY i.dish_id, i.name ORDER BY qty DESC, revenue DESC LIMIT 10`,
    ctx.storeId,
    startDb,
    endDb
  );
  return {
    from,
    to,
    summary: {
      revenue,
      orders: orders.length,
      avg: avg(revenue, orders.length),
      guests: orders.reduce((s, o) => s + Number(o.guests || 0), 0),
      cancelled: Number(cancelled.c)
    },
    by_day: [...days.values()].map((d) => ({ ...d, avg: avg(d.revenue, d.orders) })),
    by_waiter: group((o) => o.waiter_id ?? "none:" + (o.waiter_name ?? ""), "waiter_id", (o) => o.waiter_name || "Без официанта"),
    by_table: group(
      (o) => o.type === "takeaway" ? "takeaway" : o.table_id ?? "none:" + (o.table_name ?? ""),
      "table_id",
      (o) => o.type === "takeaway" ? "Навынос" : o.table_name || "Без столика"
    ),
    by_payment: ORDER_PAYMENTS.map((p) => {
      const rows = orders.filter((o) => o.payment === p);
      return { payment: p, revenue: sum(rows), orders: rows.length };
    }),
    top_dishes: top.map((r) => ({ dish_id: r.dish_id ? Number(r.dish_id) : null, name: r.name, qty: Number(r.qty), revenue: Number(r.revenue) }))
  };
}
/** Главный экран админки (DashboardController::show). */
async function adminDashboard(ctx) {
  const settings = await getSettings(ctx);
  const today = dateStr(todayLocal(ctx.tz));
  const report = await restaurantReport(ctx, today, today);
  const open = await openOrders(ctx);
  const items = await itemsByOrder(ctx, open);
  const tablesTotal = await ctx.db.first(
    "SELECT COUNT(*) AS c FROM restaurant_tables WHERE store_id = ? AND deleted_at IS NULL AND active = 1",
    ctx.storeId
  );
  const tableOrders = open.filter((o) => o.type === "table");
  const takeaway = open.filter((o) => o.type === "takeaway");
  const kitchen = { new: 0, cooking: 0, ready: 0 };
  const rows = await ctx.db.all(
    `SELECT status, COALESCE(SUM(qty), 0) AS q FROM restaurant_order_items WHERE store_id = ? AND status IN ${BOARD_IN} GROUP BY status`,
    ctx.storeId
  );
  for (const r of rows) kitchen[r.status] = Number(r.q);
  const openOut = [];
  for (const o of open) openOut.push(await orderSummary(ctx, o, items.get(o.id)));
  const pending = await ctx.db.first("SELECT COUNT(*) AS c FROM restaurant_print_jobs WHERE store_id = ? AND status = 'pending'", ctx.storeId);
  const failed = await ctx.db.first(
    "SELECT COUNT(*) AS c FROM restaurant_print_jobs WHERE store_id = ? AND status = 'failed' AND created_at >= ?",
    ctx.storeId,
    fmtDb(nowMs() - 864e5)
  );
  const lastErr = await ctx.db.first(
    "SELECT last_error FROM restaurant_print_jobs WHERE store_id = ? AND status IN ('pending', 'failed') AND last_error IS NOT NULL ORDER BY id DESC LIMIT 1",
    ctx.storeId
  );
  return json({
    today: report.summary,
    tables: {
      total: Number(tablesTotal.c),
      busy: new Set(tableOrders.map((o) => o.table_id).filter((id) => id)).size,
      bill: tableOrders.filter((o) => o.bill_at).length
    },
    takeaway: { open: takeaway.length, ready: takeaway.filter((o) => o.status === "ready").length },
    kitchen,
    open_orders: openOut,
    printer: {
      mode: settings.printer_mode,
      pending: Number(pending.c),
      failed: Number(failed.c),
      last_error: lastErr ? lastErr.last_error : null
    },
    sync: await syncStatus(ctx, settings)
  });
}
/** Поля справочников, изменение которых уходит между серверами (syncFields моделей). */
var SYNC_FIELDS = {
  restaurant_categories: ["name", "sort", "deleted_at"],
  restaurant_dishes: ["category_id", "name", "description", "price", "active", "stop", "sort", "deleted_at"],
  restaurant_tables: ["name", "seats", "active", "sort", "deleted_at"],
  restaurant_settings: ["cook_minutes", "receipt_header", "receipt_footer"],
  kassa_employees: ["name", "role", "phone", "pin", "active"]
};
/** Правка пользователя (SyncsFromOnline::markChangedForSync): на локальном сервере — ждёт отправки, на онлайн — новая версия. */
var syncMarkSql = (ctx) => deployModeOf(ctx.env) === "online" ? "version = version + 1" : "synced_at = NULL";
/** Значение в базе равно новому — как проверка «грязных» полей Eloquent (числа и флаги сравниваются как числа). */
function sameValue(old, v) {
  if (old === null || old === void 0 || v === null || v === void 0) return (old ?? null) === (v ?? null);
  if (typeof v === "boolean") return !!Number(old) === v;
  if (typeof v === "number") return Number(old) === v;
  return String(old) === String(v);
}
/**
 * Model::update справочника: пишутся только изменённые поля, updated_at — только если что-то изменилось;
 * изменение полей синхронизации (или forceMark) помечает запись для синхронизации.
 */
async function masterUpdate(ctx, table, row, values, forceMark = false) {
  const changed = Object.keys(values).filter((k) => !sameValue(row[k], values[k]));
  const mark = forceMark || changed.some((k) => SYNC_FIELDS[table].includes(k));
  const online = deployModeOf(ctx.env) === "online";
  if (!changed.length && !(mark && (online || row.synced_at !== null))) return row;
  const sets = changed.map((k) => `${k} = ?`);
  const binds = changed.map((k) => typeof values[k] === "boolean" ? values[k] ? 1 : 0 : values[k]);
  if (mark) sets.push(syncMarkSql(ctx));
  sets.push("updated_at = ?");
  await ctx.db.run(`UPDATE ${table} SET ${sets.join(", ")} WHERE id = ?`, ...binds, nowDb(), row.id);
  return ctx.db.first(`SELECT * FROM ${table} WHERE id = ?`, row.id);
}
/** Мягкое удаление справочника (SoftDeletes + пометка для синхронизации). */
async function masterSoftDelete(ctx, table, id) {
  const t = nowDb();
  await ctx.db.run(`UPDATE ${table} SET deleted_at = ?, updated_at = ?, ${syncMarkSql(ctx)} WHERE id = ? AND deleted_at IS NULL`, t, t, id);
}
/** Имя уже занято (без учёта регистра, в том числе кириллицы) — сравнение в коде, как в Laravel. */
async function nameTakenCI(ctx, table, name, exceptId = null) {
  const rows = await ctx.db.all(`SELECT id, name FROM ${table} WHERE store_id = ? AND deleted_at IS NULL`, ctx.storeId);
  const lower = String(name).toLowerCase();
  return rows.some((r) => String(r.name).toLowerCase() === lower && r.id !== exceptId);
}
async function nextSort(ctx, table) {
  const r = await ctx.db.first(`SELECT MAX(sort) AS s FROM ${table} WHERE store_id = ? AND deleted_at IS NULL`, ctx.storeId);
  return Number(r.s || 0) + 10;
}
async function adminMenuIndex(ctx) {
  const categories = await ctx.db.all(
    "SELECT * FROM restaurant_categories WHERE store_id = ? AND deleted_at IS NULL ORDER BY sort, name",
    ctx.storeId
  );
  const counts = await ctx.db.all(
    "SELECT category_id, COUNT(*) AS c FROM restaurant_dishes WHERE store_id = ? AND deleted_at IS NULL GROUP BY category_id",
    ctx.storeId
  );
  const countMap = new Map(counts.map((r) => [r.category_id, Number(r.c)]));
  const dishes = await ctx.db.all("SELECT * FROM restaurant_dishes WHERE store_id = ? AND deleted_at IS NULL ORDER BY sort, name", ctx.storeId);
  return json({
    categories: categories.map((c) => ({ ...categoryPresent(c), dishes: countMap.get(c.id) || 0 })),
    dishes: dishes.map(dishPresent)
  });
}
/** Категория: название без повторов, порядок — указанный, прежний или следующий после последней (MenuController::categoryData). */
async function categoryData(ctx, body, current = null) {
  const data = validate(body, { name: "required|string|max:40", sort: "nullable|integer|min:0|max:100000" });
  const name = data.name.trim();
  if (await nameTakenCI(ctx, "restaurant_categories", name, current ? current.id : null)) fail("name", `Категория «${name}» уже есть`);
  return { name, sort: data.sort ?? (current ? Number(current.sort) : await nextSort(ctx, "restaurant_categories")) };
}
/** Блюдо (MenuController::dishData): категория из списка, цена из меню, в меню и не в стоп-листе по умолчанию. */
async function dishData(ctx, body) {
  const data = validate(body, {
    category_id: "required|integer",
    name: "required|string|max:80",
    description: "nullable|string|max:300",
    price: "required|integer|min:0|max:100000000",
    active: "nullable|boolean",
    stop: "nullable|boolean",
    sort: "nullable|integer|min:0|max:100000"
  });
  const cat = await ctx.db.first("SELECT id FROM restaurant_categories WHERE id = ? AND store_id = ? AND deleted_at IS NULL", data.category_id, ctx.storeId);
  if (!cat) fail("category_id", "Выберите категорию из списка");
  const description = String(data.description ?? "").trim();
  return {
    category_id: data.category_id,
    name: data.name.trim(),
    description: description === "" ? null : description,
    price: data.price,
    active: data.active ?? true,
    stop: data.stop ?? false,
    sort: data.sort ?? 0
  };
}
/** Столик (TableController::data): название без повторов, мест, в зале по умолчанию. */
async function tableData(ctx, body, current = null) {
  const data = validate(body, {
    name: "required|string|max:20",
    seats: "required|integer|min:1|max:100",
    active: "nullable|boolean",
    sort: "nullable|integer|min:0|max:100000"
  });
  const name = data.name.trim();
  if (await nameTakenCI(ctx, "restaurant_tables", name, current ? current.id : null)) fail("name", `Столик «${name}» уже есть`);
  return {
    name,
    seats: data.seats,
    active: data.active ?? true,
    sort: data.sort ?? (current ? Number(current.sort) : await nextSort(ctx, "restaurant_tables"))
  };
}
/** Сотрудник (StaffController::data): PIN по правилам кассы, телефон «+998» без номера — пустой. */
async function staffData(ctx, body, pinRequired) {
  const data = validate(body, {
    name: "required|string|max:60",
    role: "required|in:" + STAFF_ROLES.join(","),
    phone: "nullable|string|max:20",
    pin: [pinRequired ? "required" : "nullable", (v) => pinProblem(v)]
  });
  const phone = String(data.phone ?? "").trim();
  const out = { name: data.name.trim(), role: data.role, phone: phone === "" || phone === "+998" ? null : phone };
  if (data.pin) out.pin = await hashPin(String(data.pin));
  return out;
}
/** Владельца меняют только в «Кассе и складе» (StaffController::editable). */
function staffEditable(e) {
  if (e.role === "owner") fail("employee_id", "Владельца меняют в кассе: Ещё → Сотрудники");
}
/** Экран настроек (SettingsController::show) — им же отвечают все сохранения настроек. */
async function settingsShow(ctx) {
  return json({
    store: P.store(ctx.store),
    settings: settingsPresent(await getSettings(ctx)),
    codepages: ["cp866", "cp1251"],
    widths: [48, 42, 32],
    terminal_driver: "json"
  });
}
/** Открытые заказы по столикам без позиций (TableController::index: Order::whereIn(OPEN)->keyBy('table_id')). */
async function openByTable(ctx) {
  const map = new Map();
  for (const o of await openOrders(ctx)) map.set(o.table_id, o);
  return map;
}
async function adminTablePresent(ctx, t, open) {
  return tablePresent(ctx, t, open ? await orderSummary(ctx, open, null) : null);
}
/**
 * Админка (DashboardController, MenuController, TableController, StaffController, ReportController,
 * SettingsController, SyncController): владелец и администратор.
 */
async function handleAdmin(ctx, req, seg) {
  const m = req.method;
  const url = new URL(req.url);
  const body = ctx._body || {};
  const me = ctx.employee;
  const settings = await getSettings(ctx);
  if (seg.length === 1 && seg[0] === "dashboard" && m === "GET") return adminDashboard(ctx);
  if (seg.length === 1 && seg[0] === "orders" && m === "GET") {
    const data = validate(queryOf(url), { filter: "nullable|in:open,day", date: "nullable|date_format:Y-m-d" });
    let rows;
    if ((data.filter ?? "day") === "open") {
      rows = await ctx.db.all(`SELECT * FROM restaurant_orders WHERE store_id = ? AND status IN ${OPEN_IN} ORDER BY id DESC LIMIT 300`, ctx.storeId);
    } else {
      const day = ymdOf(data.date ?? dateStr(todayLocal(ctx.tz)));
      rows = await ctx.db.all(
        "SELECT * FROM restaurant_orders WHERE store_id = ? AND created_at >= ? AND created_at < ? ORDER BY id DESC LIMIT 300",
        ctx.storeId,
        dayStartDb(ctx.tz, day),
        dayStartDb(ctx.tz, datePlusDays(day, 1))
      );
    }
    const items = await itemsByOrder(ctx, rows);
    const out = [];
    for (const o of rows) out.push(await orderSummary(ctx, o, items.get(o.id)));
    return json({ orders: out });
  }
  if (seg.length >= 2 && seg[0] === "orders" && /^\d+$/.test(seg[1])) {
    const order = await floorOrderOr404(ctx, Number(seg[1]));
    if (seg.length === 2 && m === "GET") return json({ order: await orderFull(ctx, order) });
    const action = await orderStatusAction(ctx, req, seg, settings, order, body);
    if (action) return action;
  }
  if (seg.length === 1 && seg[0] === "menu" && m === "GET") return adminMenuIndex(ctx);
  if (seg.length === 1 && seg[0] === "categories" && m === "POST") {
    const d = await categoryData(ctx, body);
    const t = nowDb();
    const ins = await ctx.db.run(
      "INSERT INTO restaurant_categories (store_id, uuid, name, sort, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      ctx.storeId,
      crypto.randomUUID(),
      d.name,
      d.sort,
      t,
      t
    );
    return json({ category: categoryPresent(await ctx.db.first("SELECT * FROM restaurant_categories WHERE id = ?", ins.lastRowId)) }, 201);
  }
  if (seg.length === 2 && seg[0] === "categories" && /^\d+$/.test(seg[1])) {
    const c = await ctx.db.first("SELECT * FROM restaurant_categories WHERE id = ? AND store_id = ? AND deleted_at IS NULL", Number(seg[1]), ctx.storeId);
    if (!c) throw notFound("Категория не найдена");
    if (m === "PUT") {
      const fresh = await masterUpdate(ctx, "restaurant_categories", c, await categoryData(ctx, body, c));
      return json({ category: categoryPresent(fresh) });
    }
    if (m === "DELETE") {
      const busy = await ctx.db.first("SELECT 1 AS x FROM restaurant_dishes WHERE category_id = ? AND store_id = ? AND deleted_at IS NULL LIMIT 1", c.id, ctx.storeId);
      if (busy) fail("category_id", "В категории есть блюда — перенесите или удалите их");
      await masterSoftDelete(ctx, "restaurant_categories", c.id);
      return json({ ok: true });
    }
  }
  if (seg.length === 1 && seg[0] === "dishes" && m === "POST") {
    const d = await dishData(ctx, body);
    const t = nowDb();
    const ins = await ctx.db.run(
      `INSERT INTO restaurant_dishes (store_id, uuid, category_id, name, description, price, active, stop, sort, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ctx.storeId,
      crypto.randomUUID(),
      d.category_id,
      d.name,
      d.description,
      d.price,
      d.active ? 1 : 0,
      d.stop ? 1 : 0,
      d.sort,
      t,
      t
    );
    return json({ dish: dishPresent(await ctx.db.first("SELECT * FROM restaurant_dishes WHERE id = ?", ins.lastRowId)) }, 201);
  }
  if (seg.length >= 2 && seg[0] === "dishes" && /^\d+$/.test(seg[1])) {
    const d = await ctx.db.first("SELECT * FROM restaurant_dishes WHERE id = ? AND store_id = ? AND deleted_at IS NULL", Number(seg[1]), ctx.storeId);
    if (!d) throw notFound("Блюдо не найдено");
    if (seg.length === 2 && m === "PUT") {
      return json({ dish: dishPresent(await masterUpdate(ctx, "restaurant_dishes", d, await dishData(ctx, body))) });
    }
    if (seg.length === 2 && m === "DELETE") {
      await masterSoftDelete(ctx, "restaurant_dishes", d.id);
      return json({ ok: true });
    }
    if (seg.length === 3 && seg[2] === "stop" && m === "POST") {
      const data = validate(body, { stop: "required|boolean" });
      return json({ dish: dishPresent(await masterUpdate(ctx, "restaurant_dishes", d, { stop: data.stop })) });
    }
  }
  if (seg.length === 1 && seg[0] === "tables" && m === "GET") {
    const tables = await ctx.db.all("SELECT * FROM restaurant_tables WHERE store_id = ? AND deleted_at IS NULL ORDER BY sort, id", ctx.storeId);
    const open = await openByTable(ctx);
    const out = [];
    for (const t of tables) out.push(await adminTablePresent(ctx, t, open.get(t.id)));
    return json({ tables: out });
  }
  if (seg.length === 1 && seg[0] === "tables" && m === "POST") {
    const d = await tableData(ctx, body);
    const t = nowDb();
    const ins = await ctx.db.run(
      "INSERT INTO restaurant_tables (store_id, uuid, name, seats, active, sort, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ctx.storeId,
      crypto.randomUUID(),
      d.name,
      d.seats,
      d.active ? 1 : 0,
      d.sort,
      t,
      t
    );
    return json({ table: tablePresent(ctx, await ctx.db.first("SELECT * FROM restaurant_tables WHERE id = ?", ins.lastRowId), null) }, 201);
  }
  if (seg.length === 2 && seg[0] === "tables" && /^\d+$/.test(seg[1])) {
    const tbl = await ctx.db.first("SELECT * FROM restaurant_tables WHERE id = ? AND store_id = ? AND deleted_at IS NULL", Number(seg[1]), ctx.storeId);
    if (!tbl) throw notFound("Столик не найден");
    if (m === "PUT") {
      const fresh = await masterUpdate(ctx, "restaurant_tables", tbl, await tableData(ctx, body, tbl));
      return json({ table: await adminTablePresent(ctx, fresh, await tableOpenOrder(ctx, tbl.id)) });
    }
    if (m === "DELETE") {
      const open = await tableOpenOrder(ctx, tbl.id);
      if (open) fail("table_id", `За столиком открыт заказ №${open.number} — сначала закройте его`);
      await masterSoftDelete(ctx, "restaurant_tables", tbl.id);
      return json({ ok: true });
    }
  }
  if (seg.length === 1 && seg[0] === "staff" && m === "GET") {
    const rows = await ctx.db.all(
      `SELECT * FROM kassa_employees WHERE store_id = ? OR store_id IS NULL
       ORDER BY active DESC,
         CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'cashier' THEN 2 WHEN 'waiter' THEN 3 WHEN 'cook' THEN 4 ELSE 5 END, name`,
      ctx.storeId
    );
    return json({ staff: rows.map(staffPresent) });
  }
  if (seg.length === 1 && seg[0] === "staff" && m === "POST") {
    const d = await staffData(ctx, body, true);
    const t = nowDb();
    const ins = await ctx.db.run(
      "INSERT INTO kassa_employees (name, role, phone, pin, active, store_id, uuid, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)",
      d.name,
      d.role,
      d.phone,
      d.pin,
      ctx.storeId,
      crypto.randomUUID(),
      t,
      t
    );
    return json({ employee: staffPresent(await ctx.db.first("SELECT * FROM kassa_employees WHERE id = ?", ins.lastRowId)) }, 201);
  }
  if (seg.length >= 2 && seg[0] === "staff" && /^\d+$/.test(seg[1])) {
    const e = await ctx.db.first("SELECT * FROM kassa_employees WHERE id = ? AND (store_id = ? OR store_id IS NULL)", Number(seg[1]), ctx.storeId);
    if (!e) throw notFound("Сотрудник не найден");
    if (seg.length === 2 && m === "PUT") {
      staffEditable(e);
      return json({ employee: staffPresent(await masterUpdate(ctx, "kassa_employees", e, await staffData(ctx, body, false))) });
    }
    if (seg.length === 3 && seg[2] === "toggle" && m === "POST") {
      staffEditable(e);
      if (e.id === me.id) fail("employee_id", "Нельзя отключить самого себя");
      const fresh = await masterUpdate(ctx, "kassa_employees", e, { active: !Number(e.active) });
      // отключённый сразу теряет вход на всех устройствах
      if (!Number(fresh.active)) await ctx.db.run("DELETE FROM kassa_tokens WHERE employee_id = ?", e.id);
      return json({ employee: staffPresent(fresh) });
    }
  }
  if (seg.length === 1 && seg[0] === "reports" && m === "GET") {
    const { from, to } = reportRangeValidate(ctx, url);
    return json(await restaurantReport(ctx, from, to));
  }
  if (seg.length === 1 && seg[0] === "settings" && m === "GET") return settingsShow(ctx);
  if (seg.length === 2 && seg[0] === "settings" && seg[1] === "restaurant" && m === "PUT") {
    const data = validate(body, {
      name: "required|string|max:60",
      address: "nullable|string|max:120",
      cook_minutes: "required|integer|min:1|max:240",
      receipt_header: "nullable|string|max:120",
      receipt_footer: "nullable|string|max:120"
    });
    const name = data.name.trim();
    const address = String(data.address ?? "").trim() || null;
    // название и адрес — часть настроек ресторана, которые синхронизируются
    const storeDirty = name !== ctx.store.name || address !== (ctx.store.address ?? null);
    if (storeDirty) {
      await ctx.db.run("UPDATE kassa_stores SET name = ?, address = ?, updated_at = ? WHERE id = ?", name, address, nowDb(), ctx.storeId);
      ctx.store = await storeById(ctx.db, ctx.storeId);
    }
    await masterUpdate(
      ctx,
      "restaurant_settings",
      settings,
      {
        cook_minutes: data.cook_minutes,
        receipt_header: String(data.receipt_header ?? "").trim() || null,
        receipt_footer: String(data.receipt_footer ?? "").trim() || null
      },
      storeDirty
    );
    return settingsShow(ctx);
  }
  if (seg.length === 2 && seg[0] === "settings" && seg[1] === "printer" && m === "PUT") {
    const data = validate(body, {
      printer_mode: "required|in:off,network,browser",
      printer_host: ["nullable", "string", "max:100", "regex:/^[A-Za-z0-9.\\-:]+$/"],
      printer_port: "nullable|integer|min:1|max:65535",
      printer_codepage: "required|in:cp866,cp1251",
      printer_width: ["required", "integer", "in:48,42,32"]
    });
    if (data.printer_mode === "network" && !data.printer_host) fail("printer_host", "Укажите IP-адрес принтера, например 192.168.1.50");
    // облако: до принтера в сети ресторана облачный сервер не достаёт
    if (data.printer_mode === "network") fail("printer_mode", NETWORK_PRINT_OFF);
    await masterUpdate(ctx, "restaurant_settings", settings, {
      printer_mode: data.printer_mode,
      printer_host: data.printer_host ?? null,
      printer_port: data.printer_port ?? 9100,
      printer_codepage: data.printer_codepage,
      printer_width: data.printer_width
    });
    return settingsShow(ctx);
  }
  if (seg.length === 3 && seg[0] === "settings" && seg[1] === "printer" && seg[2] === "test" && m === "POST") {
    if (!printingEnabled(settings)) {
      fail("printer_mode", settings.printer_mode === "network" ? NETWORK_PRINT_OFF : "Печать выключена — выберите сетевой принтер или печать из браузера");
    }
    const document = testDocument(ctx, ctx.store, settings);
    const job = await printEnqueue(ctx, settings, { kind: "test", title: "Тестовая печать", document });
    return json({
      ok: true,
      message: "Задание отправлено на экран кухни — он напечатает его через браузер",
      job: printJobPresent(ctx, job),
      document
    });
  }
  if (seg.length === 2 && seg[0] === "settings" && seg[1] === "terminal" && m === "PUT") {
    const data = validate(body, {
      terminal_enabled: "required|boolean",
      terminal_test: "required|boolean",
      terminal_host: ["nullable", "string", "max:100", "regex:/^[A-Za-z0-9.\\-:]+$/"],
      terminal_port: "nullable|integer|min:1|max:65535"
    });
    const enabled = data.terminal_enabled;
    const test = data.terminal_test;
    if (enabled && !test && (!data.terminal_host || !data.terminal_port)) {
      fail("terminal_host", "Укажите адрес и порт терминала в локальной сети, например 192.168.1.60 и 8888, или включите тестовый режим");
    }
    // облако: к терминалу в сети ресторана облачный сервер не подключится — только эмулятор
    if (enabled && !test) fail("terminal_test", REAL_TERMINAL_OFF);
    if (!enabled) {
      const pending = await ctx.db.first("SELECT id FROM restaurant_terminal_payments WHERE store_id = ? AND status = 'pending' LIMIT 1", ctx.storeId);
      if (pending) fail("terminal_enabled", "Сейчас идёт оплата на терминале — дождитесь её окончания");
    }
    await masterUpdate(ctx, "restaurant_settings", settings, {
      terminal_enabled: enabled,
      terminal_test: test,
      terminal_host: data.terminal_host ?? null,
      terminal_port: data.terminal_port ?? null
    });
    return settingsShow(ctx);
  }
  if (seg.length === 3 && seg[0] === "settings" && seg[1] === "terminal" && seg[2] === "test" && m === "POST") {
    if (!terminalOn(settings)) fail("terminal_enabled", "Терминал выключен — включите его и сохраните настройки");
    if (Number(settings.terminal_test)) {
      return json({ ok: true, message: "Тестовый режим: работает эмулятор терминала — оплата и отказ имитируются, деньги не списываются" });
    }
    return json({ ok: false, message: REAL_TERMINAL_OFF }, 422);
  }
  if (seg.length === 1 && seg[0] === "print-jobs" && m === "GET") {
    const jobs = await ctx.db.all("SELECT * FROM restaurant_print_jobs WHERE store_id = ? ORDER BY id DESC LIMIT 50", ctx.storeId);
    return json({ jobs: jobs.map((j) => printJobPresent(ctx, j)) });
  }
  if (seg.length === 3 && seg[0] === "print-jobs" && /^\d+$/.test(seg[1]) && seg[2] === "retry" && m === "POST") {
    const job = await ctx.db.first("SELECT * FROM restaurant_print_jobs WHERE id = ? AND store_id = ?", Number(seg[1]), ctx.storeId);
    if (!job) throw notFound("Задание печати не найдено");
    if (job.status === "done") fail("job", "Этот чек уже напечатан — для копии используйте повторную печать на экране кухни");
    await ctx.db.run(
      "UPDATE restaurant_print_jobs SET status = 'pending', attempts = 0, next_attempt_at = NULL, locked_until = NULL, last_error = NULL, updated_at = ? WHERE id = ?",
      nowDb(),
      job.id
    );
    return json({ job: printJobPresent(ctx, await ctx.db.first("SELECT * FROM restaurant_print_jobs WHERE id = ?", job.id)) });
  }
  if (seg[0] === "sync") return handleAdminSync(ctx, req, seg, settings);
  throw notFound("Маршрут не найден");
}
// ---------------------------------------------------------------- синхронизация (формат v2, как SyncFormat/SyncServer/SyncClient в Laravel)
/*
 * restaurant (DEPLOY_MODE=local) раз в день и по кнопке в админке отправляет на restaurant-online завершённые заказы,
 * чеки, возвраты, приходы и инвентаризации, снимок склада и свои правки справочников (push), затем забирает меню,
 * столики, сотрудников и настройки (pull). Записи узнаются по uuid: повторная отправка — «дубль», а не новая запись.
 * Sync-токен — только секрет SYNC_TOKEN (wrangler secret put SYNC_TOKEN), одинаковый у обоих воркеров; в базе — лишь адрес.
 * Каждый документ записывается одним пакетом D1 (атомарно): чек целиком или ничего.
 */
var SYNC_DOC_TYPES = ["sales", "returns", "incomes", "audits", "orders"];
var SYNC_BATCH = 200;
var SYNC_TIMEOUT_MS = 30000;
var SYNC_TIME = "03:40";
var SYNC_STALE_HOURS = 26;
var ORDER_FINAL = ["paid", "cancelled"];
var ORDER_TYPES = ["table", "takeaway"];
var ORDER_PAYMENTS = ["cash", "card"];
var ORDER_ITEM_STATUSES = ["new", "cooking", "ready", "served", "cancelled"];
var SYNC_TOKEN_SECRET_HINT = "Sync-токен хранится только в секрете воркера: wrangler secret put SYNC_TOKEN (одинаковый у воркеров restaurant и restaurant-online). Оставьте поле пустым";
var SYNC_TOKEN_MISSING = "Sync-токен не задан: выполните wrangler secret put SYNC_TOKEN у воркеров restaurant и restaurant-online";
var SyncError = class extends Error {
};
var syncToken = (env) => String(env && env.SYNC_TOKEN || "").trim();
var isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
var listOf = (v) => Array.isArray(v) ? v : isObj(v) ? Object.values(v) : [];
var countOf = (v) => Array.isArray(v) ? v.length : isObj(v) ? Object.keys(v).length : 0;
var isSyncUuid = (v) => typeof v === "string" && UUID_RE.test(v);
var phpTrim = (s) => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, "");
/** (string) + trim + пусто → null + первые max символов (SyncFormat::str). */
function syncStr(v, max) {
  if (v === null || v === void 0 || v === false || typeof v === "object") return null;
  const s = phpTrim(v === true ? "1" : String(v));
  if (s === "") return null;
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max).join("") : s;
}
/** (int) как в PHP: "12abc" → 12, 1.9 → 1, true → 1. */
function phpInt(v) {
  let n = 0;
  if (typeof v === "number") n = Number.isFinite(v) ? Math.trunc(v) : 0;
  else if (typeof v === "boolean") n = v ? 1 : 0;
  else if (typeof v === "string") {
    const t = v.trim();
    if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) n = Math.trunc(Number(t));
    else {
      const m = /^\s*([+-]?\d+)/.exec(v);
      n = m ? parseInt(m[1], 10) : 0;
    }
  } else if (Array.isArray(v)) n = v.length ? 1 : 0;
  if (!Number.isFinite(n)) return 0;
  return Math.max(-Number.MAX_SAFE_INTEGER, Math.min(Number.MAX_SAFE_INTEGER, n));
}
var syncInt = (v) => Math.max(0, phpInt(v));
/** (bool) как в PHP: false, 0, "", "0", null, [] — ложь. */
function phpBool(v) {
  if (v === null || v === void 0 || v === false || v === 0 || v === "" || v === "0") return false;
  if (Array.isArray(v)) return v.length > 0;
  return true;
}
var syncTime = (ctx, v) => v ? clockIso(ctx.tz, v) : null;
function parseSyncTime(v) {
  if (typeof v !== "string" || v === "") return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? fmtDb(ms) : null;
}
/** uuid v4 средствами SQLite — для записей, созданных без uuid. */
var SQL_UUID = "lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', 1 + (random() & 3), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))";
var J = (list) => JSON.stringify(list);
var IN_JSON = "(SELECT value FROM json_each(?))";

// справочники → массив (одинаково в обе стороны)
var categoryRowOf = (c) => ({ uuid: c.uuid, version: Number(c.version), deleted: !!c.deleted_at, name: c.name, sort: Number(c.sort) });
var dishRowOf = (d) => ({
  uuid: d.uuid,
  version: Number(d.version),
  deleted: !!d.deleted_at,
  category_uuid: d.category_uuid ?? null,
  name: d.name,
  description: d.description ?? null,
  price: Number(d.price),
  active: !!Number(d.active),
  stop: !!Number(d.stop),
  sort: Number(d.sort)
});
var tableRowOf = (t) => ({ uuid: t.uuid, version: Number(t.version), deleted: !!t.deleted_at, name: t.name, seats: Number(t.seats), active: !!Number(t.active), sort: Number(t.sort) });
/** PIN передаётся только хешем — открытого PIN нет ни на одном сервере. */
var staffRowOf = (e) => ({ uuid: e.uuid, version: Number(e.version), name: e.name, role: e.role, phone: e.phone ?? null, active: !!Number(e.active), pin: e.pin ?? null });
var settingsRowOf = (s, store) => ({
  uuid: s.uuid,
  version: Number(s.version),
  store_name: store.name,
  store_address: store.address ?? null,
  cook_minutes: Number(s.cook_minutes),
  receipt_header: s.receipt_header ?? null,
  receipt_footer: s.receipt_footer ?? null
});

// массив → колонки справочника (SyncFormat::fill*)
var SYNC_KINDS = {
  categories: {
    table: "restaurant_categories",
    soft: true,
    cols: ["name", "sort"],
    fill: (r) => ({ name: syncStr(r.name ?? "", 40) ?? "Без названия", sort: syncInt(r.sort ?? 0) })
  },
  dishes: {
    table: "restaurant_dishes",
    soft: true,
    cols: ["category_id", "name", "description", "price", "active", "stop", "sort"],
    fill: (r) => ({
      name: syncStr(r.name ?? "", 80) ?? "Без названия",
      description: syncStr(r.description ?? null, 300),
      price: syncInt(r.price ?? 0),
      active: phpBool(r.active ?? true) ? 1 : 0,
      stop: phpBool(r.stop ?? false) ? 1 : 0,
      sort: syncInt(r.sort ?? 0)
    })
  },
  tables: {
    table: "restaurant_tables",
    soft: true,
    cols: ["name", "seats", "active", "sort"],
    fill: (r) => ({
      name: syncStr(r.name ?? "", 20) ?? "?",
      seats: Math.max(1, Math.min(100, syncInt(r.seats ?? 4))),
      active: phpBool(r.active ?? true) ? 1 : 0,
      sort: syncInt(r.sort ?? 0)
    })
  },
  staff: {
    table: "kassa_employees",
    soft: false,
    cols: ["name", "role", "phone", "pin", "active"],
    fill: (r) => {
      const out = {
        name: syncStr(r.name ?? "", 60) ?? "Сотрудник",
        role: SYNC_STAFF_ROLES.includes(r.role) ? r.role : "waiter",
        phone: syncStr(r.phone ?? null, 20),
        active: phpBool(r.active ?? true) ? 1 : 0
      };
      if (typeof r.pin === "string" && r.pin !== "") out.pin = r.pin;
      return out;
    }
  }
};
var syncSettingsFill = (r) => ({
  cook_minutes: Math.max(1, Math.min(240, syncInt(r.cook_minutes ?? 15))),
  receipt_header: syncStr(r.receipt_header ?? null, 120),
  receipt_footer: syncStr(r.receipt_footer ?? null, 120)
});
var syncStoreFill = (r, store) => {
  const name = syncStr(r.store_name ?? null, 60);
  return { name: name !== null ? name : store.name, address: syncStr(r.store_address ?? null, 120) };
};
/** Записи справочника с этими uuid: свои (для сотрудников — и владельцы) и «есть ли такой uuid вообще». */
async function syncLoadRows(ctx, kind, uuids) {
  if (!uuids.length) return { mine: /* @__PURE__ */ new Map(), anywhere: /* @__PURE__ */ new Set() };
  const k = SYNC_KINDS[kind];
  const sql = kind === "dishes" ? `SELECT d.*, c.uuid AS category_uuid FROM restaurant_dishes d LEFT JOIN restaurant_categories c ON c.id = d.category_id WHERE d.uuid IN ${IN_JSON}` : `SELECT * FROM ${k.table} WHERE uuid IN ${IN_JSON}`;
  const rows = await ctx.db.all(sql, J(uuids));
  const mine = /* @__PURE__ */ new Map();
  const anywhere = /* @__PURE__ */ new Set();
  for (const r of rows) {
    anywhere.add(r.uuid);
    const own = Number(r.store_id) === ctx.storeId || kind === "staff" && (r.store_id === null || r.store_id === void 0);
    if (own) mine.set(r.uuid, r);
  }
  return { mine, anywhere };
}
/** Колонки записи справочника: SQL-фрагменты и параметры (категория блюда — по uuid в момент записи). */
function syncKindSet(ctx, kind, values, r) {
  const sets = [];
  const binds = [];
  for (const [col, v] of Object.entries(values)) {
    sets.push(col);
    binds.push(v);
  }
  if (kind === "dishes") {
    sets.push("category_id");
    binds.push({ sql: "(SELECT id FROM restaurant_categories WHERE store_id = ? AND uuid = ?)", binds: [ctx.storeId, isSyncUuid(r.category_uuid) ? r.category_uuid : null] });
  }
  return { sets, binds };
}
/** UPDATE/INSERT с поддержкой подзапросов вместо значений. */
function syncUpdateStmt(table, sets, binds, where, whereBinds) {
  const parts = [];
  const all = [];
  sets.forEach((col, i) => {
    const b = binds[i];
    if (b && typeof b === "object" && "sql" in b) {
      parts.push(`${col} = ${b.sql}`);
      all.push(...b.binds);
    } else {
      parts.push(`${col} = ?`);
      all.push(b);
    }
  });
  return [`UPDATE ${table} SET ${parts.join(", ")} WHERE ${where}`, [...all, ...whereBinds]];
}
function syncInsertStmt(table, sets, binds) {
  const vals = [];
  const all = [];
  sets.forEach((col, i) => {
    const b = binds[i];
    if (b && typeof b === "object" && "sql" in b) {
      vals.push(b.sql);
      all.push(...b.binds);
    } else {
      vals.push("?");
      all.push(b);
    }
  });
  return [`INSERT INTO ${table} (${sets.join(", ")}) VALUES (${vals.join(", ")})`, all];
}

// ---------------------------------------------------------------- онлайн-сервер (restaurant-online)
/** Приём синхронизации: только DEPLOY_MODE=online и только с секретом SYNC_TOKEN. Ресторан — первый в базе. */
async function syncServerAuth(ctx, req) {
  if (deployModeOf(ctx.env) !== "online") {
    throw new HttpError(404, "Это локальный сервер ресторана: приём синхронизации работает только на онлайн-сервере (DEPLOY_MODE=online)");
  }
  const auth = req.headers.get("Authorization") || "";
  const plain = /^Bearer\s+/i.test(auth) ? auth.replace(/^Bearer\s+/i, "").trim() : "";
  const secret = syncToken(ctx.env);
  const ok = plain !== "" && secret !== "" && hashEquals(await sha256Hex(plain), await sha256Hex(secret));
  if (!ok) throw new HttpError(401, "Неверный sync-токен — у воркеров restaurant и restaurant-online должен быть один и тот же секрет SYNC_TOKEN");
  ctx.store = await firstStoreOrCreate(ctx.db);
}
async function handleSyncServer(ctx, req, seg) {
  await syncServerAuth(ctx, req);
  const m = req.method;
  if (seg.length === 1 && seg[0] === "ping" && m === "GET") {
    return json({ ok: true, mode: deployModeOf(ctx.env), store: P.store(ctx.store), server_time: clockIso(ctx.tz, nowDb()) });
  }
  if (seg.length === 1 && seg[0] === "push" && m === "POST") return syncServerPushResponse(ctx, ctx._body || {});
  if (seg.length === 1 && seg[0] === "pull" && m === "GET") {
    const data = await syncServerPull(ctx);
    const t = nowDb();
    await ctx.db.run(
      `INSERT INTO restaurant_sync_logs (store_id, direction, "trigger", status, sent, started_at, finished_at, created_at, updated_at) VALUES (?, 'pull', 'remote', 'ok', ?, ?, ?, ?, ?)`,
      ctx.storeId,
      JSON.stringify({ categories: data.categories.length, dishes: data.dishes.length, tables: data.tables.length, staff: data.staff.length }),
      t,
      t,
      t,
      t
    );
    return json(data);
  }
  throw notFound("Маршрут не найден");
}
/**
 * Справочники для локального сервера. Настройки отдаются, только когда онлайн-сервер уже принял их от локального
 * (synced_at): у безынтерфейсного онлайн-воркера нет своей админки, и его заготовка («Мой магазин») не должна
 * переименовать ресторан.
 */
async function syncServerPull(ctx) {
  const sid = ctx.storeId;
  const settings = await getSettings(ctx);
  const [cats, dishes, tables, staff] = await ctx.db.batch([
    ["SELECT * FROM restaurant_categories WHERE store_id = ? ORDER BY id", [sid]],
    ["SELECT d.*, c.uuid AS category_uuid FROM restaurant_dishes d LEFT JOIN restaurant_categories c ON c.id = d.category_id AND c.store_id = d.store_id WHERE d.store_id = ? ORDER BY d.id", [sid]],
    ["SELECT * FROM restaurant_tables WHERE store_id = ? ORDER BY id", [sid]],
    [`SELECT * FROM kassa_employees WHERE store_id = ? AND role IN ${IN_JSON} ORDER BY id`, [sid, J(SYNC_STAFF_ROLES)]]
  ]);
  return {
    format: SYNC_FORMAT,
    server_time: clockIso(ctx.tz, nowDb()),
    settings: settings.synced_at ? settingsRowOf(settings, ctx.store) : null,
    categories: (cats.results || []).map(categoryRowOf),
    dishes: (dishes.results || []).map(dishRowOf),
    tables: (tables.results || []).map(tableRowOf),
    staff: (staff.results || []).map(staffRowOf)
  };
}
async function syncServerPushResponse(ctx, data) {
  const t0 = nowDb();
  const ins = await ctx.db.run(
    `INSERT INTO restaurant_sync_logs (store_id, direction, "trigger", status, started_at, created_at, updated_at) VALUES (?, 'push', 'remote', 'running', ?, ?, ?)`,
    ctx.storeId,
    t0,
    t0,
    t0
  );
  const logId = ins.lastRowId;
  let result;
  try {
    result = await syncServerPush(ctx, data);
  } catch (e) {
    const message = e instanceof SyncError ? e.message : "Ошибка сервера при приёме данных";
    await ctx.db.run("UPDATE restaurant_sync_logs SET status = 'failed', error = ?, finished_at = ?, updated_at = ? WHERE id = ?", String(message).slice(0, 1e3), nowDb(), nowDb(), logId);
    if (e instanceof SyncError) return json({ message: e.message }, 422);
    throw e;
  }
  const received = {};
  for (const type of SYNC_DOC_TYPES) received[type] = result.counts[type].created;
  Object.assign(received, {
    products: result.products,
    menu: result.master.accepted.length,
    conflicts: result.master.conflicts.length,
    rejected: result.rejected.length
  });
  const errors = [...new Set(result.rejected.map((r) => r.message))].slice(0, 3).join("; ");
  await syncLogFinish(ctx, logId, result.rejected.length ? "failed" : "ok", { received, error: result.rejected.length ? errors : null });
  return json(result);
}
async function syncServerPush(ctx, data) {
  if (!isObj(data) || phpInt(data.format ?? 0) !== SYNC_FORMAT) {
    throw new SyncError("Неизвестный формат синхронизации — обновите программу на обоих серверах до одной версии");
  }
  const result = {
    master: { accepted: [], conflicts: [] },
    products: 0,
    accepted: { sales: [], returns: [], incomes: [], audits: [], orders: [] },
    counts: {},
    rejected: []
  };
  await syncApplyMaster(ctx, isObj(data.master) ? data.master : {}, result);
  result.products = await syncApplyProducts(ctx, listOf(data.products), result);
  for (const type of SYNC_DOC_TYPES) {
    result.counts[type] = await syncApplyDocs(ctx, type, listOf(data[type]), result);
  }
  return result;
}
/** Правки справочников с локального сервера: новая запись создаётся, существующая меняется, только если её версия здесь та же. */
async function syncApplyMaster(ctx, master, result) {
  const accept = (uuid) => result.master.accepted.push(uuid);
  const conflict = (uuid) => result.master.conflicts.push(uuid);
  for (const kind of ["categories", "dishes", "tables", "staff"]) {
    const rows = listOf(master[kind]).filter(isObj);
    if (!rows.length) continue;
    for (let attempt = 0; ; attempt++) {
      try {
        await syncProposals(ctx, kind, rows, accept, conflict);
        break;
      } catch (e) {
        if (attempt > 0 || !isConstraintError(e)) throw e;
      }
    }
  }
  const s = master.settings;
  if (isObj(s) && isSyncUuid(s.uuid)) {
    const settings = await getSettings(ctx);
    const store = await storeById(ctx.db, ctx.storeId);
    const sameVersion = settings.uuid === s.uuid && Number(settings.version) === phpInt(s.version ?? 0);
    const adopt = !settings.synced_at;
    if (sameVersion || adopt) {
      const f = syncSettingsFill(s);
      const st = syncStoreFill(s, store);
      const version = (sameVersion ? Number(settings.version) : phpInt(s.version ?? 0)) + 1;
      const t = nowDb();
      const res = await ctx.db.batch([
        [
          "UPDATE restaurant_settings SET uuid = ?, version = ?, cook_minutes = ?, receipt_header = ?, receipt_footer = ?, synced_at = COALESCE(synced_at, ?), updated_at = ? WHERE id = ? AND version = ? AND uuid IS ?",
          [s.uuid, version, f.cook_minutes, f.receipt_header, f.receipt_footer, t, t, settings.id, settings.version, settings.uuid]
        ],
        [
          "UPDATE kassa_stores SET name = ?, address = ?, updated_at = ? WHERE id = ? AND EXISTS (SELECT 1 FROM restaurant_settings WHERE store_id = ? AND uuid = ? AND version = ?)",
          [st.name, st.address, t, ctx.storeId, ctx.storeId, s.uuid, version]
        ]
      ]);
      if (res[0].meta.changes === 1) accept(s.uuid);
      else conflict(s.uuid);
    } else {
      conflict(s.uuid);
    }
  }
}
async function syncProposals(ctx, kind, rows, accept, conflict) {
  const k = SYNC_KINDS[kind];
  const uuids = [...new Set(rows.map((r) => r.uuid).filter(isSyncUuid))];
  const { mine, anywhere } = await syncLoadRows(ctx, kind, uuids);
  const t = nowDb();
  const stmts = [];
  const outcome = [];
  const pending = /* @__PURE__ */ new Map();
  for (const r of rows) {
    if (kind === "staff" && (!SYNC_STAFF_ROLES.includes(r.role) || typeof r.pin !== "string")) {
      outcome.push({ uuid: String(r.uuid ?? ""), kind: "conflict" });
      continue;
    }
    const uuid = r.uuid;
    if (!isSyncUuid(uuid)) continue;
    const row = pending.get(uuid) ?? mine.get(uuid) ?? null;
    const deleted = phpBool(r.deleted ?? false);
    if (!row) {
      if (anywhere.has(uuid)) {
        outcome.push({ uuid, kind: "conflict" });
        continue;
      }
      if (deleted) {
        outcome.push({ uuid, kind: "accept" });
        continue;
      }
      const { sets, binds } = syncKindSet(ctx, kind, k.fill(r), r);
      if (kind === "staff" && !sets.includes("pin")) {
        sets.push("pin");
        binds.push("");
      }
      sets.push("uuid", "version", "store_id", "created_at", "updated_at");
      binds.push(uuid, 1, ctx.storeId, t, t);
      stmts.push(syncInsertStmt(k.table, sets, binds));
      outcome.push({ uuid, kind: "accept", stmt: stmts.length - 1 });
      pending.set(uuid, { uuid, version: 1, deleted_at: null, fresh: true });
      continue;
    }
    if (Number(row.version) !== phpInt(r.version ?? 0)) {
      outcome.push({ uuid, kind: "conflict" });
      continue;
    }
    const { sets, binds } = syncKindSet(ctx, kind, k.fill(r), r);
    const deletedAt = k.soft ? deleted ? row.deleted_at ?? t : null : void 0;
    if (k.soft) {
      sets.push("deleted_at");
      binds.push(deletedAt);
    }
    sets.push("version", "updated_at");
    binds.push(Number(row.version) + 1, t);
    stmts.push(row.fresh ? syncUpdateStmt(k.table, sets, binds, "uuid = ? AND version = ?", [uuid, Number(row.version)]) : syncUpdateStmt(k.table, sets, binds, "id = ? AND version = ?", [row.id, Number(row.version)]));
    outcome.push({ uuid, kind: "accept", stmt: stmts.length - 1 });
    pending.set(uuid, { ...row, version: Number(row.version) + 1, deleted_at: k.soft ? deletedAt : row.deleted_at });
  }
  const res = await ctx.db.batch(stmts);
  for (const o of outcome) {
    if (o.kind === "conflict") conflict(o.uuid);
    else if (o.stmt === void 0 || res[o.stmt].meta.changes === 1) accept(o.uuid);
    else conflict(o.uuid);
  }
}
/** Снимок склада с локального сервера (склад ведётся там). */
async function syncApplyProducts(ctx, products, result) {
  const list = products.filter((p) => isObj(p) && isSyncUuid(p.uuid));
  if (!list.length) return 0;
  for (let attempt = 0; ; attempt++) {
    try {
      return await syncProductsOnce(ctx, list, result);
    } catch (e) {
      if (attempt > 0 || !isConstraintError(e)) throw e;
    }
  }
}
async function syncProductsOnce(ctx, list, result) {
  const sid = ctx.storeId;
  const [own, foreign] = await ctx.db.batch([
    ["SELECT id, uuid, barcode FROM kassa_products WHERE store_id = ?", [sid]],
    [`SELECT uuid FROM kassa_products WHERE (store_id IS NOT ? ) AND uuid IN ${IN_JSON}`, [sid, J(list.map((p) => p.uuid))]]
  ]);
  const byUuid = new Map((own.results || []).map((p) => [p.uuid, p]));
  const byBarcode = new Map((own.results || []).map((p) => [p.barcode, p.id ?? p.uuid]));
  const elsewhere = new Set((foreign.results || []).map((p) => p.uuid));
  const t = nowDb();
  const stmts = [];
  const rejected = [];
  let n = 0;
  let fresh = 0;
  for (const p of list) {
    const row = byUuid.get(p.uuid) ?? null;
    if (!row && elsewhere.has(p.uuid)) continue;
    const barcode = p.barcode === null || p.barcode === void 0 || p.barcode === false ? "" : typeof p.barcode === "object" ? "" : String(p.barcode === true ? "1" : p.barcode);
    const holder = byBarcode.get(barcode);
    const self = row ? row.id ?? row.uuid : null;
    if (holder !== void 0 && holder !== self) {
      rejected.push({ type: "products", uuid: p.uuid, message: `Штрих-код ${barcode} уже занят другим товаром` });
      continue;
    }
    const v = {
      name: syncStr(p.name ?? "", 80) ?? "Товар",
      category: CATEGORIES.includes(p.category) ? p.category : "accessories",
      barcode,
      buy_price: syncInt(p.buy_price ?? 0),
      sell_price: syncInt(p.sell_price ?? 0),
      stock: syncInt(p.stock ?? 0),
      min_stock: syncInt(p.min_stock ?? 0)
    };
    if (row) {
      stmts.push([
        "UPDATE kassa_products SET name = ?, category = ?, barcode = ?, buy_price = ?, sell_price = ?, stock = ?, min_stock = ?, updated_at = ? WHERE uuid = ? AND store_id = ?",
        [v.name, v.category, v.barcode, v.buy_price, v.sell_price, v.stock, v.min_stock, t, p.uuid, sid]
      ]);
      if (row.barcode !== barcode) {
        if (byBarcode.get(row.barcode) === self) byBarcode.delete(row.barcode);
        byBarcode.set(barcode, self);
        row.barcode = barcode;
      }
    } else {
      stmts.push([
        "INSERT INTO kassa_products (name, category, barcode, buy_price, sell_price, stock, min_stock, store_id, uuid, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [v.name, v.category, v.barcode, v.buy_price, v.sell_price, v.stock, v.min_stock, sid, p.uuid, t, t]
      ]);
      const key = "new:" + fresh++;
      byUuid.set(p.uuid, { id: key, uuid: p.uuid, barcode });
      byBarcode.set(barcode, key);
    }
    n++;
  }
  await ctx.db.batchWrite(stmts);
  result.rejected.push(...rejected);
  return n;
}
/** Номер документа: присланный, если свободен (счётчик уходит вперёд), иначе следующий по счётчику ресторана. */
function syncNumberStmts(kind, table, wanted, storeId, t) {
  const col = { sale: "next_sale_no", return: "next_return_no", income: "next_income_no", audit: "next_audit_no", order: "next_order_no" }[kind];
  const free = `(?1 > 0 AND NOT EXISTS (SELECT 1 FROM ${table} WHERE store_id = ?2 AND number = ?1))`;
  return {
    counter: [
      `UPDATE kassa_stores SET ${col} = CASE WHEN ${free} THEN MAX(${col}, ?1 + 1) ELSE MAX(${col}, COALESCE((SELECT MAX(number) FROM ${table} WHERE store_id = ?2), 0) + 1) + 1 END, updated_at = ?3 WHERE id = ?2`,
      [wanted, storeId, t]
    ],
    number: `CASE WHEN ${free} THEN ?1 ELSE (SELECT ${col} - 1 FROM kassa_stores WHERE id = ?2) END`
  };
}
var SYNC_DOC_TABLES = { sales: "kassa_sales", returns: "kassa_returns", incomes: "kassa_incomes", audits: "kassa_audits", orders: "restaurant_orders" };
/** Ссылки документов (uuid → id этого ресторана) одним пакетом. */
async function syncDocRefs(ctx, docs, type) {
  const sid = ctx.storeId;
  const uuids = { employees: /* @__PURE__ */ new Set(), products: /* @__PURE__ */ new Set(), sales: /* @__PURE__ */ new Set(), sale_items: /* @__PURE__ */ new Set(), tables: /* @__PURE__ */ new Set(), dishes: /* @__PURE__ */ new Set() };
  const add = (set, v) => {
    if (isSyncUuid(v)) set.add(v);
  };
  for (const { doc, items } of docs) {
    add(uuids.employees, doc.employee_uuid);
    add(uuids.employees, doc.waiter_uuid);
    add(uuids.employees, doc.closed_by_uuid);
    add(uuids.sales, doc.sale_uuid);
    add(uuids.tables, doc.table_uuid);
    for (const i of items) {
      add(uuids.products, i.product_uuid);
      add(uuids.sale_items, i.sale_item_uuid);
      add(uuids.dishes, i.dish_uuid);
    }
  }
  const queries = [
    ["employees", `SELECT id, uuid FROM kassa_employees WHERE (store_id = ? OR store_id IS NULL) AND uuid IN ${IN_JSON}`],
    ["products", `SELECT id, uuid FROM kassa_products WHERE store_id = ? AND uuid IN ${IN_JSON}`],
    ["sales", `SELECT id, uuid FROM kassa_sales WHERE store_id = ? AND uuid IN ${IN_JSON}`],
    ["sale_items", `SELECT id, uuid FROM kassa_sale_items WHERE store_id = ? AND uuid IN ${IN_JSON}`],
    ["tables", `SELECT id, uuid FROM restaurant_tables WHERE store_id = ? AND uuid IN ${IN_JSON}`],
    ["dishes", `SELECT id, uuid FROM restaurant_dishes WHERE store_id = ? AND uuid IN ${IN_JSON}`]
  ].filter(([key]) => uuids[key].size);
  const docUuids = docs.map((d) => d.uuid);
  const res = await ctx.db.batch([
    [`SELECT uuid FROM ${SYNC_DOC_TABLES[type]} WHERE uuid IN ${IN_JSON}`, [J(docUuids)]],
    ...queries.map(([key, sql]) => [sql, [sid, J([...uuids[key]])]])
  ]);
  const maps = {};
  queries.forEach(([key], i) => {
    maps[key] = new Map((res[i + 1].results || []).map((r) => [r.uuid, r.id]));
  });
  const ref = (key, uuid) => isSyncUuid(uuid) && maps[key] ? maps[key].get(uuid) ?? null : null;
  return { existing: new Set((res[0].results || []).map((r) => r.uuid)), ref };
}
/** Документы: только добавление. Каждый — одним пакетом D1; при гонке — по одному с повторной проверкой дубля. */
async function syncApplyDocs(ctx, type, list, result) {
  let created = 0;
  let duplicate = 0;
  const docs = [];
  for (const doc of list) {
    const uuid = isObj(doc) ? doc.uuid ?? null : null;
    if (!isSyncUuid(uuid)) {
      result.rejected.push({ type, uuid: typeof uuid === "string" ? uuid : null, message: "Нет uuid" });
      continue;
    }
    docs.push({ uuid, doc, items: listOf(doc.items).filter(isObj) });
  }
  if (!docs.length) return { created, duplicate };
  const { existing, ref } = await syncDocRefs(ctx, docs, type);
  const seen = /* @__PURE__ */ new Set();
  const plan = [];
  for (const d of docs) {
    if (existing.has(d.uuid) || seen.has(d.uuid)) {
      plan.push({ d, status: "duplicate" });
      continue;
    }
    try {
      plan.push({ d, status: "created", stmts: syncDocStmts(ctx, type, d, ref) });
      seen.add(d.uuid);
    } catch (e) {
      if (!(e instanceof SyncError)) throw e;
      plan.push({ d, status: "rejected", message: e.message });
    }
  }
  const all = plan.filter((p) => p.status === "created").flatMap((p) => p.stmts);
  let together = true;
  try {
    await ctx.db.batchWrite(all);
  } catch (e) {
    if (!isConstraintError(e)) throw e;
    together = false;
  }
  for (const p of plan) {
    if (p.status === "created" && !together) {
      const again = await ctx.db.first(`SELECT 1 AS x FROM ${SYNC_DOC_TABLES[type]} WHERE uuid = ?`, p.d.uuid);
      if (again) p.status = "duplicate";
      else {
        try {
          await ctx.db.batchWrite(p.stmts);
        } catch (e) {
          if (!isConstraintError(e) || !await ctx.db.first(`SELECT 1 AS x FROM ${SYNC_DOC_TABLES[type]} WHERE uuid = ?`, p.d.uuid)) throw e;
          p.status = "duplicate";
        }
      }
    }
    if (p.status === "rejected") {
      result.rejected.push({ type, uuid: p.d.uuid, message: p.message });
      continue;
    }
    if (p.status === "created") created++;
    else duplicate++;
    result.accepted[type].push(p.d.uuid);
  }
  return { created, duplicate };
}
/** Запросы одного документа (SyncServer::save*). */
function syncDocStmts(ctx, type, { uuid, doc: d, items }, ref) {
  const sid = ctx.storeId;
  const now = nowDb();
  const created = parseSyncTime(d.created_at) ?? now;
  const updated = parseSyncTime(d.updated_at) ?? now;
  const isset = (v) => v !== null && v !== void 0;
  const stmts = [];
  if (type === "sales") {
    const num = syncNumberStmts("sale", "kassa_sales", syncInt(d.number ?? 0), sid, now);
    const clientUuid = isSyncUuid(d.client_uuid) ? d.client_uuid : null;
    stmts.push(num.counter);
    stmts.push([
      `INSERT INTO kassa_sales (number, employee_id, customer, payment, total, cost_total, received, change_amount, client_uuid, client_total, synced_at, uuid, store_id, created_at, updated_at)
       VALUES (${num.number}, ?4, ?5, ?6, ?7, ?8, ?9, ?10, CASE WHEN ?11 IS NOT NULL AND NOT EXISTS (SELECT 1 FROM kassa_sales WHERE client_uuid = ?11) THEN ?11 END, ?12, ?13, ?14, ?2, ?15, ?16)`,
      [
        syncInt(d.number ?? 0),
        sid,
        now,
        ref("employees", d.employee_uuid),
        syncStr(d.customer ?? null, 60),
        PAYMENTS.includes(d.payment) ? d.payment : "cash",
        syncInt(d.total ?? 0),
        syncInt(d.cost_total ?? 0),
        isset(d.received) ? syncInt(d.received) : null,
        syncInt(d.change_amount ?? 0),
        clientUuid,
        isset(d.client_total) ? syncInt(d.client_total) : null,
        parseSyncTime(d.synced_at),
        uuid,
        created,
        updated
      ]
    ]);
    for (const i of items) {
      const itemUuid = isSyncUuid(i.uuid) ? i.uuid : null;
      stmts.push([
        `INSERT INTO kassa_sale_items (sale_id, product_id, name, qty, price, cost, shortage, store_id, uuid)
         VALUES ((SELECT id FROM kassa_sales WHERE uuid = ?1), ?2, ?3, ?4, ?5, ?6, ?7, ?8, CASE WHEN ?9 IS NOT NULL AND NOT EXISTS (SELECT 1 FROM kassa_sale_items WHERE uuid = ?9) THEN ?9 END)`,
        [uuid, ref("products", i.product_uuid), syncStr(i.name ?? "", 80) ?? "Позиция", Math.max(1, syncInt(i.qty ?? 1)), syncInt(i.price ?? 0), syncInt(i.cost ?? 0), syncInt(i.shortage ?? 0), sid, itemUuid]
      ]);
    }
    return stmts;
  }
  if (type === "returns") {
    const saleId = ref("sales", d.sale_uuid);
    if (!saleId) throw new SyncError("Чек этого возврата ещё не получен онлайн-сервером");
    const lines = items.map((i) => {
      const saleItemId = ref("sale_items", i.sale_item_uuid);
      if (!saleItemId) throw new SyncError("Позиция чека этого возврата не найдена на онлайн-сервере");
      return [i, saleItemId];
    });
    const num = syncNumberStmts("return", "kassa_returns", syncInt(d.number ?? 0), sid, now);
    stmts.push(num.counter);
    stmts.push([
      `INSERT INTO kassa_returns (number, sale_id, employee_id, payment, reason, total, cost_total, uuid, store_id, created_at, updated_at)
       VALUES (${num.number}, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?2, ?11, ?12)`,
      [syncInt(d.number ?? 0), sid, now, saleId, ref("employees", d.employee_uuid), PAYMENTS.includes(d.payment) ? d.payment : "cash", syncStr(d.reason ?? null, 40) ?? "Другое", syncInt(d.total ?? 0), syncInt(d.cost_total ?? 0), uuid, created, updated]
    ]);
    for (const [i, saleItemId] of lines) {
      stmts.push([
        "INSERT INTO kassa_return_items (return_id, sale_item_id, product_id, name, qty, price, cost, store_id) VALUES ((SELECT id FROM kassa_returns WHERE uuid = ?), ?, ?, ?, ?, ?, ?, ?)",
        [uuid, saleItemId, ref("products", i.product_uuid), syncStr(i.name ?? "", 80) ?? "Позиция", Math.max(1, syncInt(i.qty ?? 1)), syncInt(i.price ?? 0), syncInt(i.cost ?? 0), sid]
      ]);
    }
    return stmts;
  }
  if (type === "incomes") {
    const num = syncNumberStmts("income", "kassa_incomes", syncInt(d.number ?? 0), sid, now);
    stmts.push(num.counter);
    stmts.push([
      `INSERT INTO kassa_incomes (number, employee_id, supplier, total, uuid, store_id, created_at, updated_at) VALUES (${num.number}, ?4, ?5, ?6, ?7, ?2, ?8, ?9)`,
      [syncInt(d.number ?? 0), sid, now, ref("employees", d.employee_uuid), syncStr(d.supplier ?? null, 60), syncInt(d.total ?? 0), uuid, created, updated]
    ]);
    for (const i of items) {
      stmts.push([
        "INSERT INTO kassa_income_items (income_id, product_id, name, qty, cost, store_id) VALUES ((SELECT id FROM kassa_incomes WHERE uuid = ?), ?, ?, ?, ?, ?)",
        [uuid, ref("products", i.product_uuid), syncStr(i.name ?? "", 80) ?? "Товар", syncInt(i.qty ?? 0), syncInt(i.cost ?? 0), sid]
      ]);
    }
    return stmts;
  }
  if (type === "audits") {
    const num = syncNumberStmts("audit", "kassa_audits", syncInt(d.number ?? 0), sid, now);
    stmts.push(num.counter);
    stmts.push([
      `INSERT INTO kassa_audits (number, employee_id, uuid, store_id, created_at, updated_at) VALUES (${num.number}, ?4, ?5, ?2, ?6, ?7)`,
      [syncInt(d.number ?? 0), sid, now, ref("employees", d.employee_uuid), uuid, created, updated]
    ]);
    for (const i of items) {
      stmts.push([
        "INSERT INTO kassa_audit_items (audit_id, product_id, name, expected, actual, cost, store_id) VALUES ((SELECT id FROM kassa_audits WHERE uuid = ?), ?, ?, ?, ?, ?, ?)",
        [uuid, ref("products", i.product_uuid), syncStr(i.name ?? "", 80) ?? "Товар", syncInt(i.expected ?? 0), syncInt(i.actual ?? 0), syncInt(i.cost ?? 0), sid]
      ]);
    }
    return stmts;
  }
  // orders
  if (!ORDER_FINAL.includes(d.status)) throw new SyncError("Принимаются только завершённые заказы (оплаченные или отменённые)");
  const wanted = Math.max(1, syncInt(d.number ?? 1));
  const num = syncNumberStmts("order", "restaurant_orders", wanted, sid, now);
  stmts.push(num.counter);
  stmts.push([
    `INSERT INTO restaurant_orders (number, store_id, uuid, type, table_id, table_name, waiter_id, waiter_name, guests, comment, status, total, payment, received, change_amount,
       sale_id, closed_by, bill_at, paid_at, cancelled_at, cancel_reason, created_at, updated_at)
     VALUES (${num.number}, ?2, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24)`,
    [
      wanted,
      sid,
      now,
      uuid,
      ORDER_TYPES.includes(d.type) ? d.type : "table",
      ref("tables", d.table_uuid),
      syncStr(d.table_name ?? null, 20),
      ref("employees", d.waiter_uuid),
      syncStr(d.waiter_name ?? null, 60),
      isset(d.guests) ? syncInt(d.guests) : null,
      syncStr(d.comment ?? null, 200),
      d.status,
      syncInt(d.total ?? 0),
      ORDER_PAYMENTS.includes(d.payment) ? d.payment : null,
      isset(d.received) ? syncInt(d.received) : null,
      syncInt(d.change_amount ?? 0),
      ref("sales", d.sale_uuid),
      ref("employees", d.closed_by_uuid),
      parseSyncTime(d.bill_at),
      parseSyncTime(d.paid_at),
      parseSyncTime(d.cancelled_at),
      syncStr(d.cancel_reason ?? null, 100),
      created,
      updated
    ]
  ]);
  for (const i of items) {
    stmts.push([
      `INSERT INTO restaurant_order_items (store_id, order_id, batch, dish_id, name, price, qty, comment, status, sent_at, cooking_at, ready_at, served_at, cancelled_at, created_at, updated_at)
       VALUES (?, (SELECT id FROM restaurant_orders WHERE uuid = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        sid,
        uuid,
        Math.max(1, syncInt(i.batch ?? 1)),
        ref("dishes", i.dish_uuid),
        syncStr(i.name ?? "", 80) ?? "Блюдо",
        syncInt(i.price ?? 0),
        Math.max(1, syncInt(i.qty ?? 1)),
        syncStr(i.comment ?? null, 120),
        ORDER_ITEM_STATUSES.includes(i.status) ? i.status : "served",
        parseSyncTime(i.sent_at),
        parseSyncTime(i.cooking_at),
        parseSyncTime(i.ready_at),
        parseSyncTime(i.served_at),
        parseSyncTime(i.cancelled_at),
        now,
        now
      ]
    ]);
  }
  return stmts;
}

// ---------------------------------------------------------------- локальный сервер (restaurant)
async function syncPending(ctx) {
  const r = await ctx.db.first(
    `SELECT
      (SELECT COUNT(*) FROM restaurant_orders WHERE store_id = ?1 AND status IN ('paid', 'cancelled') AND synced_at IS NULL) AS orders,
      (SELECT COUNT(*) FROM kassa_sales WHERE store_id = ?1 AND cloud_synced_at IS NULL) AS sales,
      (SELECT COUNT(*) FROM kassa_returns WHERE store_id = ?1 AND cloud_synced_at IS NULL)
        + (SELECT COUNT(*) FROM kassa_incomes WHERE store_id = ?1 AND cloud_synced_at IS NULL)
        + (SELECT COUNT(*) FROM kassa_audits WHERE store_id = ?1 AND cloud_synced_at IS NULL) AS stock,
      (SELECT COUNT(*) FROM restaurant_categories WHERE store_id = ?1 AND synced_at IS NULL)
        + (SELECT COUNT(*) FROM restaurant_dishes WHERE store_id = ?1 AND synced_at IS NULL)
        + (SELECT COUNT(*) FROM restaurant_tables WHERE store_id = ?1 AND synced_at IS NULL)
        + (SELECT COUNT(*) FROM kassa_employees WHERE store_id = ?1 AND synced_at IS NULL)
        + (CASE WHEN EXISTS (SELECT 1 FROM restaurant_settings WHERE store_id = ?1 AND synced_at IS NOT NULL) THEN 0 ELSE 1 END) AS menu`,
    ctx.storeId
  );
  return { orders: Number(r.orders), sales: Number(r.sales), stock: Number(r.stock), menu: Number(r.menu) };
}
/** Экран «Сервер и синхронизация» и пометка «есть неотправленные данные» (SyncStatus::summary). */
async function syncStatus(ctx, settings) {
  settings = settings || await getSettings(ctx);
  const mode = deployModeOf(ctx.env);
  const base = { mode, mode_name: deployModeName(mode), schedule: SYNC_TIME, timezone: ctx.tz, server_time: clockIso(ctx.tz, nowDb()) };
  const lastOf = (dir, okOnly = false) => ctx.db.first(
    `SELECT * FROM restaurant_sync_logs WHERE store_id = ? AND direction = ?${okOnly ? " AND status = 'ok'" : ""} ORDER BY id DESC LIMIT 1`,
    ctx.storeId,
    dir
  );
  if (mode === "online") {
    const [push, pull] = [await lastOf("push"), await lastOf("pull")];
    return {
      ...base,
      token_issued: syncToken(ctx.env) !== "",
      token_hint: null,
      token_issued_at: null,
      last_push: push ? syncLogPresent(ctx, push) : null,
      last_pull: pull ? syncLogPresent(ctx, pull) : null,
      attention: false
    };
  }
  const configured = syncConfiguredNow(ctx, settings);
  const pending = await syncPending(ctx);
  const docs = pending.orders + pending.sales + pending.stock;
  const last = await lastOf("sync");
  const lastOk = await lastOf("sync", true);
  const stale = !lastOk || !lastOk.finished_at || parseDb(lastOk.finished_at) < nowMs() - SYNC_STALE_HOURS * 36e5;
  return {
    ...base,
    configured,
    url: settings.sync_url ?? null,
    token_set: syncToken(ctx.env) !== "",
    pending,
    pending_total: docs + pending.menu,
    last: last ? syncLogPresent(ctx, last) : null,
    last_ok_at: lastOk ? isoOrNull(ctx.tz, lastOk.finished_at) : null,
    attention: configured && docs + pending.menu > 0 && (!!last && last.status === "failed" || stale)
  };
}
var syncConfiguredNow = (ctx, settings) => String(settings.sync_url || "") !== "" && syncToken(ctx.env) !== "";
async function syncLogStart(ctx, direction, trigger) {
  const t = nowDb();
  const ins = await ctx.db.run(
    `INSERT INTO restaurant_sync_logs (store_id, direction, "trigger", status, started_at, created_at, updated_at) VALUES (?, ?, ?, 'running', ?, ?, ?)`,
    ctx.storeId,
    direction,
    trigger,
    t,
    t,
    t
  );
  return ins.lastRowId;
}
async function syncLogFinish(ctx, id, status, { sent = null, received = null, error = null } = {}) {
  const t = nowDb();
  await ctx.db.run(
    "UPDATE restaurant_sync_logs SET status = ?, sent = COALESCE(?, sent), received = COALESCE(?, received), error = ?, finished_at = ?, updated_at = ? WHERE id = ?",
    status,
    sent === null ? null : JSON.stringify(sent),
    received === null ? null : JSON.stringify(received),
    error,
    t,
    t,
    id
  );
}
/** Канал к онлайн-серверу: GET ping/pull, POST push, Authorization: Bearer SYNC_TOKEN (HttpSyncTransport). */
function syncRemote(ctx, settings) {
  const url = String(settings.sync_url || "").trim().replace(/\/+$/, "");
  const token = syncToken(ctx.env);
  if (!url || !token) {
    throw new SyncError("Синхронизация не настроена: укажите адрес онлайн-сервера и задайте секрет SYNC_TOKEN (wrangler secret put SYNC_TOKEN)");
  }
  return async (method, path, body) => {
    let res;
    try {
      res = await fetch(`${url}/api/restaurant/sync/${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          "User-Agent": "restaurant-local-server",
          ...body !== void 0 ? { "Content-Type": "application/json" } : {}
        },
        body: body !== void 0 ? JSON.stringify(body) : void 0,
        redirect: "manual",
        signal: AbortSignal.timeout(SYNC_TIMEOUT_MS)
      });
    } catch (e) {
      throw new SyncError(`Нет связи с онлайн-сервером (${url}): ${e && e.message || e}`);
    }
    let data = null;
    try {
      const text = await res.text();
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    const message = isObj(data) && typeof data.message === "string" ? data.message : "";
    if (res.status === 401) throw new SyncError("Онлайн-сервер не принял sync-токен: у воркеров restaurant и restaurant-online должен быть один и тот же секрет SYNC_TOKEN");
    if (res.status === 404) throw new SyncError(`По адресу ${url} нет онлайн-сервера ресторана` + (message ? `: ${message}` : " — проверьте адрес и DEPLOY_MODE=online на нём"));
    if (res.status >= 400) throw new SyncError(`Онлайн-сервер ответил ошибкой ${res.status}` + (message ? `: ${message}` : ""));
    if (res.status >= 300) throw new SyncError(`Онлайн-сервер ответил перенаправлением (${res.status}) — проверьте адрес`);
    if (!isObj(data)) throw new SyncError("Онлайн-сервер вернул неожиданный ответ — проверьте адрес");
    return data;
  };
}
/** Записям, созданным без uuid (старые данные), — свои uuid. */
async function syncEnsureUuids(ctx) {
  const tables = ["kassa_products", "kassa_sales", "kassa_sale_items", "kassa_returns", "kassa_incomes", "kassa_audits", "kassa_employees", "restaurant_categories", "restaurant_dishes", "restaurant_tables", "restaurant_orders", "restaurant_settings"];
  await ctx.db.batchWrite(tables.map((t) => [`UPDATE ${t} SET uuid = ${SQL_UUID} WHERE store_id = ? AND uuid IS NULL`, [ctx.storeId]]));
}
/** Синхронизация ресторана (SyncClient::run): push пачками, затем pull. Возвращает запись журнала. */
async function syncClientRun(ctx, trigger = "manual") {
  const logId = await syncLogStart(ctx, "sync", trigger);
  const sent = { sales: 0, returns: 0, incomes: 0, audits: 0, orders: 0, products: 0, menu: 0, conflicts: 0, rejected: 0 };
  let received = {};
  try {
    if (deployModeOf(ctx.env) === "online") throw new SyncError("Это онлайн-сервер: синхронизацию запускает локальный сервер ресторана");
    const remote = syncRemote(ctx, await getSettings(ctx));
    await syncEnsureUuids(ctx);
    const rejected = [];
    for (let round = 0; round < 1e3; round++) {
      const { payload, manifest, more } = await syncBuildPush(ctx, SYNC_BATCH, round === 0);
      if (manifest.empty) break;
      const response = await remote("POST", "push", payload);
      const accepted = await syncMarkDelivered(ctx, manifest, response);
      for (const type of SYNC_DOC_TYPES) sent[type] += countOf(isObj(response.accepted) ? response.accepted[type] : null);
      sent.products += phpInt(response.products ?? 0);
      sent.menu += countOf(isObj(response.master) ? response.master.accepted : null);
      sent.conflicts += countOf(isObj(response.master) ? response.master.conflicts : null);
      sent.rejected += countOf(response.rejected);
      rejected.push(...listOf(response.rejected));
      if (!more || accepted === 0) break;
    }
    received = await syncApplyPull(ctx, await remote("GET", "pull"));
    const messages = [...new Set(rejected.map((r) => isObj(r) ? r.message : null).filter(Boolean))].slice(0, 3).join("; ");
    await syncLogFinish(ctx, logId, rejected.length ? "failed" : "ok", {
      sent,
      received,
      error: rejected.length ? `Онлайн-сервер не принял ${rejected.length} зап.: ${messages}` : null
    });
  } catch (e) {
    if (!(e instanceof SyncError)) console.error("restaurant sync error:", e);
    await syncLogFinish(ctx, logId, "failed", { sent, received, error: String(e && e.message || e).slice(0, 1e3) });
  }
  return syncLogPresent(ctx, await ctx.db.first("SELECT * FROM restaurant_sync_logs WHERE id = ?", logId));
}
/** Пакет для онлайн-сервера (SyncClient::buildPush): [пакет, что пометить после ответа, есть ли ещё документы]. */
async function syncBuildPush(ctx, limit, first) {
  const sid = ctx.storeId;
  const manifest = { master: [], empty: true };
  const payload = { format: SYNC_FORMAT, master: {}, products: [] };
  if (first) {
    payload.master = await syncMasterChanges(ctx, manifest);
    payload.products = (await ctx.db.all("SELECT * FROM kassa_products WHERE store_id = ? ORDER BY id", sid)).map((p) => ({
      uuid: p.uuid,
      name: p.name,
      category: p.category,
      barcode: p.barcode,
      buy_price: Number(p.buy_price),
      sell_price: Number(p.sell_price),
      stock: Number(p.stock),
      min_stock: Number(p.min_stock)
    }));
    manifest.empty = manifest.master.length === 0 && payload.products.length === 0;
  }
  const finalOrders = `SELECT id FROM restaurant_orders WHERE store_id = ?1 AND status IN ('paid', 'cancelled') AND synced_at IS NULL ORDER BY id LIMIT ?2`;
  const firstSales = `SELECT id FROM kassa_sales WHERE store_id = ?1 AND cloud_synced_at IS NULL ORDER BY id LIMIT ?2`;
  const [ordersR, salesR, extraR, returnsR, incomesR, auditsR] = await ctx.db.batch([
    [
      `SELECT o.*, t.uuid AS table_uuid, w.uuid AS waiter_uuid, s.uuid AS sale_uuid, c.uuid AS closed_by_uuid FROM restaurant_orders o
       LEFT JOIN restaurant_tables t ON t.id = o.table_id AND t.store_id = o.store_id LEFT JOIN kassa_employees w ON w.id = o.waiter_id
       LEFT JOIN kassa_sales s ON s.id = o.sale_id AND s.store_id = o.store_id LEFT JOIN kassa_employees c ON c.id = o.closed_by
       WHERE o.id IN (${finalOrders}) ORDER BY o.id`,
      [sid, limit]
    ],
    [`SELECT s.*, e.uuid AS employee_uuid FROM kassa_sales s LEFT JOIN kassa_employees e ON e.id = s.employee_id WHERE s.id IN (${firstSales}) ORDER BY s.id`, [sid, limit]],
    [
      `SELECT s.*, e.uuid AS employee_uuid FROM kassa_sales s LEFT JOIN kassa_employees e ON e.id = s.employee_id
       WHERE s.store_id = ?1 AND s.cloud_synced_at IS NULL AND s.id IN (SELECT sale_id FROM restaurant_orders WHERE id IN (${finalOrders})) AND s.id NOT IN (${firstSales}) ORDER BY s.id`,
      [sid, limit]
    ],
    [
      `SELECT r.*, e.uuid AS employee_uuid, s.uuid AS sale_uuid FROM kassa_returns r LEFT JOIN kassa_employees e ON e.id = r.employee_id
       LEFT JOIN kassa_sales s ON s.id = r.sale_id AND s.store_id = r.store_id WHERE r.store_id = ? AND r.cloud_synced_at IS NULL ORDER BY r.id LIMIT ?`,
      [sid, limit]
    ],
    [`SELECT d.*, e.uuid AS employee_uuid FROM kassa_incomes d LEFT JOIN kassa_employees e ON e.id = d.employee_id WHERE d.store_id = ? AND d.cloud_synced_at IS NULL ORDER BY d.id LIMIT ?`, [sid, limit]],
    [`SELECT a.*, e.uuid AS employee_uuid FROM kassa_audits a LEFT JOIN kassa_employees e ON e.id = a.employee_id WHERE a.store_id = ? AND a.cloud_synced_at IS NULL ORDER BY a.id LIMIT ?`, [sid, limit]]
  ]);
  const orders = ordersR.results || [];
  const sales = [...salesR.results || [], ...extraR.results || []];
  const returns = returnsR.results || [];
  const incomes = incomesR.results || [];
  const audits = auditsR.results || [];
  const ids = (list) => J(list.map((x) => x.id));
  const [saleItemsR, returnItemsR, incomeItemsR, auditItemsR, orderItemsR] = await ctx.db.batch([
    [`SELECT i.*, p.uuid AS product_uuid FROM kassa_sale_items i LEFT JOIN kassa_products p ON p.id = i.product_id AND p.store_id = ? WHERE i.sale_id IN ${IN_JSON} ORDER BY i.id`, [sid, ids(sales)]],
    [
      `SELECT i.*, p.uuid AS product_uuid, si.uuid AS sale_item_uuid FROM kassa_return_items i LEFT JOIN kassa_products p ON p.id = i.product_id AND p.store_id = ?1
       LEFT JOIN kassa_sale_items si ON si.id = i.sale_item_id AND si.store_id = ?1 WHERE i.return_id IN (SELECT value FROM json_each(?2)) ORDER BY i.id`,
      [sid, ids(returns)]
    ],
    [`SELECT i.*, p.uuid AS product_uuid FROM kassa_income_items i LEFT JOIN kassa_products p ON p.id = i.product_id AND p.store_id = ? WHERE i.income_id IN ${IN_JSON} ORDER BY i.id`, [sid, ids(incomes)]],
    [`SELECT i.*, p.uuid AS product_uuid FROM kassa_audit_items i LEFT JOIN kassa_products p ON p.id = i.product_id AND p.store_id = ? WHERE i.audit_id IN ${IN_JSON} ORDER BY i.id`, [sid, ids(audits)]],
    [`SELECT i.*, d.uuid AS dish_uuid FROM restaurant_order_items i LEFT JOIN restaurant_dishes d ON d.id = i.dish_id AND d.store_id = ? WHERE i.order_id IN ${IN_JSON} ORDER BY i.id`, [sid, ids(orders)]]
  ]);
  const group = (r, key) => {
    const m = /* @__PURE__ */ new Map();
    for (const row of r.results || []) {
      if (!m.has(row[key])) m.set(row[key], []);
      m.get(row[key]).push(row);
    }
    return m;
  };
  const saleItems = group(saleItemsR, "sale_id");
  const returnItems = group(returnItemsR, "return_id");
  const incomeItems = group(incomeItemsR, "income_id");
  const auditItems = group(auditItemsR, "audit_id");
  const orderItems = group(orderItemsR, "order_id");
  const time = (v) => syncTime(ctx, v);
  payload.sales = sales.map((s) => ({
    uuid: s.uuid,
    number: Number(s.number),
    employee_uuid: s.employee_id ? s.employee_uuid ?? null : null,
    customer: s.customer ?? null,
    payment: s.payment,
    total: Number(s.total),
    cost_total: Number(s.cost_total),
    received: s.received ?? null,
    change_amount: Number(s.change_amount),
    client_uuid: s.client_uuid ?? null,
    client_total: s.client_total ?? null,
    synced_at: time(s.synced_at),
    created_at: time(s.created_at),
    updated_at: time(s.updated_at),
    items: (saleItems.get(s.id) || []).map((i) => ({
      uuid: i.uuid ?? null,
      product_uuid: i.product_id ? i.product_uuid ?? null : null,
      name: i.name,
      qty: Number(i.qty),
      price: Number(i.price),
      cost: Number(i.cost),
      shortage: Number(i.shortage)
    }))
  }));
  payload.returns = returns.map((r) => ({
    uuid: r.uuid,
    number: Number(r.number),
    sale_uuid: r.sale_uuid ?? null,
    employee_uuid: r.employee_id ? r.employee_uuid ?? null : null,
    payment: r.payment,
    reason: r.reason,
    total: Number(r.total),
    cost_total: Number(r.cost_total),
    created_at: time(r.created_at),
    updated_at: time(r.updated_at),
    items: (returnItems.get(r.id) || []).map((i) => ({
      sale_item_uuid: i.sale_item_uuid ?? null,
      product_uuid: i.product_id ? i.product_uuid ?? null : null,
      name: i.name,
      qty: Number(i.qty),
      price: Number(i.price),
      cost: Number(i.cost)
    }))
  }));
  payload.incomes = incomes.map((d) => ({
    uuid: d.uuid,
    number: Number(d.number),
    employee_uuid: d.employee_id ? d.employee_uuid ?? null : null,
    supplier: d.supplier ?? null,
    total: Number(d.total),
    created_at: time(d.created_at),
    updated_at: time(d.updated_at),
    items: (incomeItems.get(d.id) || []).map((i) => ({ product_uuid: i.product_id ? i.product_uuid ?? null : null, name: i.name, qty: Number(i.qty), cost: Number(i.cost) }))
  }));
  payload.audits = audits.map((a) => ({
    uuid: a.uuid,
    number: Number(a.number),
    employee_uuid: a.employee_id ? a.employee_uuid ?? null : null,
    created_at: time(a.created_at),
    updated_at: time(a.updated_at),
    items: (auditItems.get(a.id) || []).map((i) => ({
      product_uuid: i.product_id ? i.product_uuid ?? null : null,
      name: i.name,
      expected: Number(i.expected),
      actual: Number(i.actual),
      cost: Number(i.cost)
    }))
  }));
  payload.orders = orders.map((o) => ({
    uuid: o.uuid,
    number: Number(o.number),
    type: o.type,
    table_uuid: o.table_id ? o.table_uuid ?? null : null,
    table_name: o.table_name ?? null,
    waiter_uuid: o.waiter_id ? o.waiter_uuid ?? null : null,
    waiter_name: o.waiter_name ?? null,
    guests: o.guests ?? null,
    comment: o.comment ?? null,
    status: o.status,
    total: Number(o.total),
    payment: o.payment ?? null,
    received: o.received ?? null,
    change_amount: Number(o.change_amount),
    sale_uuid: o.sale_id ? o.sale_uuid ?? null : null,
    closed_by_uuid: o.closed_by ? o.closed_by_uuid ?? null : null,
    bill_at: time(o.bill_at),
    paid_at: time(o.paid_at),
    cancelled_at: time(o.cancelled_at),
    cancel_reason: o.cancel_reason ?? null,
    created_at: time(o.created_at),
    updated_at: time(o.updated_at),
    items: (orderItems.get(o.id) || []).map((i) => ({
      dish_uuid: i.dish_id ? i.dish_uuid ?? null : null,
      batch: Number(i.batch),
      name: i.name,
      price: Number(i.price),
      qty: Number(i.qty),
      comment: i.comment ?? null,
      status: i.status,
      sent_at: time(i.sent_at),
      cooking_at: time(i.cooking_at),
      ready_at: time(i.ready_at),
      served_at: time(i.served_at),
      cancelled_at: time(i.cancelled_at)
    }))
  }));
  let docs = 0;
  let more = false;
  for (const type of SYNC_DOC_TYPES) {
    docs += payload[type].length;
    more = more || payload[type].length >= limit;
  }
  manifest.empty = manifest.empty && docs === 0;
  return { payload, manifest, more };
}
/** Локальные правки справочников (synced_at пуст); в манифест — uuid и updated_at, чтобы не пометить правку, сделанную во время отправки. */
async function syncMasterChanges(ctx, manifest) {
  const sid = ctx.storeId;
  const [cats, dishes, tables, staff] = await ctx.db.batch([
    ["SELECT * FROM restaurant_categories WHERE store_id = ? AND synced_at IS NULL ORDER BY id", [sid]],
    [
      "SELECT d.*, c.uuid AS category_uuid FROM restaurant_dishes d LEFT JOIN restaurant_categories c ON c.id = d.category_id AND c.store_id = d.store_id WHERE d.store_id = ? AND d.synced_at IS NULL ORDER BY d.id",
      [sid]
    ],
    ["SELECT * FROM restaurant_tables WHERE store_id = ? AND synced_at IS NULL ORDER BY id", [sid]],
    [`SELECT * FROM kassa_employees WHERE store_id = ? AND role IN ${IN_JSON} AND synced_at IS NULL ORDER BY id`, [sid, J(SYNC_STAFF_ROLES)]]
  ]);
  const note = (table) => (r) => {
    manifest.master.push([table, r.uuid, r.updated_at ?? null]);
    return r;
  };
  const master = {
    categories: (cats.results || []).map(note("restaurant_categories")).map(categoryRowOf),
    dishes: (dishes.results || []).map(note("restaurant_dishes")).map(dishRowOf),
    tables: (tables.results || []).map(note("restaurant_tables")).map(tableRowOf),
    staff: (staff.results || []).map(note("kassa_employees")).map(staffRowOf)
  };
  const settings = await getSettings(ctx);
  if (!settings.synced_at) {
    note("restaurant_settings")(settings);
    master.settings = settingsRowOf(settings, await storeById(ctx.db, sid));
  }
  for (const k of Object.keys(master)) if (Array.isArray(master[k]) && !master[k].length) delete master[k];
  return master;
}
/** Помечает принятое онлайн-сервером. Возвращает, сколько записей ушло. */
async function syncMarkDelivered(ctx, manifest, response) {
  const t = nowDb();
  const columns = { sales: ["kassa_sales", "cloud_synced_at"], returns: ["kassa_returns", "cloud_synced_at"], incomes: ["kassa_incomes", "cloud_synced_at"], audits: ["kassa_audits", "cloud_synced_at"], orders: ["restaurant_orders", "synced_at"] };
  const stmts = [];
  let accepted = 0;
  for (const [type, [table, col]] of Object.entries(columns)) {
    const uuids = listOf(isObj(response.accepted) ? response.accepted[type] : null).filter((u) => typeof u === "string");
    if (uuids.length) stmts.push([`UPDATE ${table} SET ${col} = ? WHERE store_id = ? AND uuid IN ${IN_JSON}`, [t, ctx.storeId, J(uuids)]]);
    accepted += uuids.length;
  }
  // правки справочников доставлены (приняты или проиграли конфликт) — дальше их состояние определит pull
  for (const [table, uuid, updatedAt] of manifest.master) {
    stmts.push([`UPDATE ${table} SET synced_at = ? WHERE store_id = ? AND uuid = ? AND synced_at IS NULL AND updated_at IS ?`, [t, ctx.storeId, uuid, updatedAt]]);
  }
  await ctx.db.batchWrite(stmts);
  return accepted + manifest.master.length + phpInt(response.products ?? 0);
}
/**
 * Справочники онлайн-сервера (SyncClient::applyPull) — одним пакетом D1. Онлайн-версия побеждает; исключение — запись
 * изменена здесь и ещё не отправлена, а там с тех пор не менялась (версии совпадают): она уйдёт при следующем push.
 */
async function syncApplyPull(ctx, data) {
  if (!isObj(data) || phpInt(data.format ?? 0) !== SYNC_FORMAT) {
    throw new SyncError("Онлайн-сервер прислал данные в неизвестном формате — обновите программу на обоих серверах до одной версии");
  }
  const sid = ctx.storeId;
  const t = nowDb();
  const changed = { settings: 0, categories: 0, dishes: 0, tables: 0, staff: 0 };
  const stmts = [];
  const s = data.settings;
  if (isObj(s) && isSyncUuid(s.uuid)) {
    const settings = await getSettings(ctx);
    const keep = !settings.synced_at && settings.uuid === s.uuid && Number(settings.version) === phpInt(s.version ?? 0);
    if (!keep) {
      const store = await storeById(ctx.db, sid);
      const f = syncSettingsFill(s);
      const st = syncStoreFill(s, store);
      changed.settings = f.cook_minutes !== Number(settings.cook_minutes) || f.receipt_header !== (settings.receipt_header ?? null) || f.receipt_footer !== (settings.receipt_footer ?? null) || s.uuid !== settings.uuid || st.name !== store.name || st.address !== (store.address ?? null) ? 1 : 0;
      stmts.push([
        "UPDATE restaurant_settings SET uuid = ?, version = ?, cook_minutes = ?, receipt_header = ?, receipt_footer = ?, synced_at = ?, updated_at = ? WHERE id = ?",
        [s.uuid, phpInt(s.version ?? 1), f.cook_minutes, f.receipt_header, f.receipt_footer, t, t, settings.id]
      ]);
      stmts.push(["UPDATE kassa_stores SET name = ?, address = ?, updated_at = ? WHERE id = ?", [st.name, st.address, t, sid]]);
    }
  }
  const rowsOf = (kind) => listOf(data[kind]).filter(isObj);
  const loaded = {};
  for (const kind of ["categories", "dishes", "tables", "staff"]) {
    loaded[kind] = await syncLoadRows(ctx, kind, [...new Set(rowsOf(kind).map((r) => r.uuid).filter(isSyncUuid))]);
  }
  const categoryUuids = new Set((await ctx.db.all("SELECT uuid FROM restaurant_categories WHERE store_id = ?", sid)).map((r) => r.uuid));
  for (const kind of ["categories", "dishes", "tables", "staff"]) {
    const k = SYNC_KINDS[kind];
    const { mine, anywhere } = loaded[kind];
    for (const r of rowsOf(kind)) {
      if (kind === "staff" && (!SYNC_STAFF_ROLES.includes(r.role) || typeof r.pin !== "string")) continue;
      const uuid = r.uuid;
      if (!isSyncUuid(uuid)) continue;
      const m = mine.get(uuid) ?? null;
      const deleted = phpBool(r.deleted ?? false);
      if (!m && (deleted || anywhere.has(uuid))) continue;
      if (m && !m.synced_at && Number(m.version) === phpInt(r.version ?? 0)) continue;
      const values = k.fill(r);
      if (k.soft) values.deleted_at = deleted ? m && m.deleted_at || t : null;
      let isChanged = !m;
      if (m) {
        for (const [col, v] of Object.entries(values)) if ((m[col] ?? null) !== v && !(col === "deleted_at" && !!m[col] === !!v)) isChanged = true;
        if (kind === "dishes") {
          const target = isSyncUuid(r.category_uuid) && categoryUuids.has(r.category_uuid) ? r.category_uuid : null;
          if ((m.category_uuid ?? null) !== target) isChanged = true;
        }
      }
      const { sets, binds } = syncKindSet(ctx, kind, values, r);
      sets.push("version", "synced_at", "updated_at");
      binds.push(phpInt(r.version ?? 1), t, t);
      if (m) {
        stmts.push(syncUpdateStmt(k.table, sets, binds, m.id ? "id = ?" : "uuid = ?", [m.id || uuid]));
      } else {
        if (kind === "staff" && !sets.includes("pin")) {
          sets.push("pin");
          binds.push("");
        }
        sets.push("uuid", "store_id", "created_at");
        binds.push(uuid, sid, t);
        stmts.push(syncInsertStmt(k.table, sets, binds));
        mine.set(uuid, { id: null, uuid, version: phpInt(r.version ?? 1), synced_at: t });
        if (kind === "categories") categoryUuids.add(uuid);
      }
      if (isChanged) changed[kind] += 1;
    }
  }
  // отключённые на онлайн-сервере сотрудники сразу теряют вход
  stmts.push(["DELETE FROM kassa_tokens WHERE employee_id IN (SELECT id FROM kassa_employees WHERE store_id = ? AND active = 0)", [sid]]);
  await ctx.db.batchWrite(stmts);
  return changed;
}
async function adminSyncShow(ctx) {
  const logs = await ctx.db.all("SELECT * FROM restaurant_sync_logs WHERE store_id = ? ORDER BY id DESC LIMIT 30", ctx.storeId);
  return { status: await syncStatus(ctx), log: logs.map((l) => syncLogPresent(ctx, l)) };
}
function syncOnlyLocal(ctx) {
  if (deployModeOf(ctx.env) === "online") throw new HttpError(409, "Это онлайн-сервер: синхронизацию запускает локальный сервер ресторана");
}
var isLocalHost = (h) => h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h.endsWith(".localhost");
async function handleAdminSync(ctx, req, seg, settings) {
  const m = req.method;
  const body = ctx._body || {};
  if (seg.length === 1 && m === "GET") return json(await adminSyncShow(ctx));
  if (seg.length === 1 && m === "PUT") {
    syncOnlyLocal(ctx);
    const data = validate(body, { url: "required|string|max:200", token: "nullable|string|min:20|max:200" });
    const url = String(data.url).trim().replace(/\/+$/, "");
    let parsed = null;
    try {
      parsed = new URL(url);
    } catch {
    }
    if (!parsed || !/^https?:$/.test(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) {
      fail("url", "Поле «адрес онлайн-сервера» должно быть адресом вида https://…");
    }
    if (parsed.protocol !== "https:" && !isLocalHost(parsed.hostname)) fail("url", "Нужен адрес с https:// — токен нельзя передавать открытым текстом");
    if (String(data.token ?? "").trim() !== "") fail("token", SYNC_TOKEN_SECRET_HINT);
    if (!syncToken(ctx.env)) fail("token", SYNC_TOKEN_MISSING);
    await ctx.db.run("UPDATE restaurant_settings SET sync_url = ?, sync_token = NULL, updated_at = ? WHERE id = ?", url, nowDb(), settings.id);
    return json(await adminSyncShow(ctx));
  }
  if (seg.length === 2 && seg[1] === "ping" && m === "POST") {
    syncOnlyLocal(ctx);
    try {
      const answer = await syncRemote(ctx, settings)("GET", "ping");
      return json({ ok: true, message: `Связь есть: онлайн-сервер ресторана «${isObj(answer.store) && answer.store.name ? answer.store.name : "?"}»`, answer });
    } catch (e) {
      if (e instanceof SyncError) return json({ ok: false, message: e.message }, 422);
      throw e;
    }
  }
  if (seg.length === 2 && seg[1] === "run" && m === "POST") {
    syncOnlyLocal(ctx);
    const run = await syncClientRun(ctx, "manual");
    const ok = run.status === "ok";
    return json({ ok, run, status: await syncStatus(ctx), ...ok ? {} : { message: run.error } }, ok ? 200 : 422);
  }
  if (seg.length === 2 && seg[1] === "token" && (m === "POST" || m === "DELETE")) {
    throw new HttpError(409, "Sync-токен задаётся секретом SYNC_TOKEN у воркеров restaurant и restaurant-online (wrangler secret put SYNC_TOKEN), а не в админке");
  }
  throw notFound("Маршрут не найден");
}
/** Плановая синхронизация (cron каждый час в :40): в 03:40 по времени ресторана — ежедневная, в остальные часы — повтор неудавшейся. */
async function scheduledSync(env, scheduledTime) {
  if (deployModeOf(env) !== "local" || isDemoEnv(env) || !syncToken(env)) return;
  const db = new Db(env.DB);
  const tz = timezoneOf(env);
  const [hh, mm] = SYNC_TIME.split(":").map(Number);
  const now = partsInTz(tz, scheduledTime || nowMs());
  const daily = now.h === hh && Math.abs(now.mi - mm) <= 10;
  const stores = await db.all(
    "SELECT s.* FROM kassa_stores s JOIN restaurant_settings r ON r.store_id = s.id WHERE r.sync_url IS NOT NULL AND r.sync_url <> '' ORDER BY s.id"
  );
  for (const store of stores) {
    const ctx = new Ctx(env, db);
    ctx.store = store;
    if (!daily) {
      const last = await db.first("SELECT status FROM restaurant_sync_logs WHERE store_id = ? AND direction = 'sync' ORDER BY id DESC LIMIT 1", store.id);
      if (!last || last.status !== "failed") continue;
    }
    const run = await syncClientRun(ctx, daily ? "schedule" : "retry");
    console.log(`restaurant sync «${store.name}» (${daily ? "schedule" : "retry"}): ${run.status}${run.error ? " — " + run.error : ""}`);
  }
}
async function handleRestaurantApi(ctx, req, url, sub) {
  const seg = sub.split("/").filter(Boolean);
  const m = req.method;
  const body = m === "POST" || m === "PUT" || m === "DELETE" ? await readBody(req) : {};
  ctx._body = body;
  if (seg.length === 1 && seg[0] === "options" && m === "GET") return restOptions(ctx, url);
  if (seg.length === 1 && seg[0] === "login" && m === "POST") return restLogin(ctx, body);
  if (seg[0] === "sync") return handleSyncServer(ctx, req, seg.slice(1));
  await authenticate(ctx, req);
  if (seg.length === 1 && seg[0] === "logout" && m === "POST") {
    await ctx.db.run("DELETE FROM kassa_tokens WHERE id = ?", ctx.token.id);
    return json({ ok: true });
  }
  if (seg.length === 1 && seg[0] === "me" && m === "GET") return restMe(ctx);
  if (seg[0] === "waiter" || seg[0] === "cashier") {
    requireAppRole(ctx, seg[0]);
    return handleFloor(ctx, req, seg.slice(1), seg[0]);
  }
  if (seg[0] === "kitchen") {
    requireAppRole(ctx, "kitchen");
    return handleKitchen(ctx, req, seg.slice(1));
  }
  if (seg[0] === "admin") {
    requireAppRole(ctx, "admin");
    return handleAdmin(ctx, req, seg.slice(1));
  }
  throw notFound("Маршрут не найден");
}
// ---------------------------------------------------------------- демо-ресторан (воркер restaurant-demo, DEMO=1)
/*
 * Порт RestaurantDemoService: «Навруз» — 22 блюда в 5 категориях, 8 столиков, по сотруднику каждой роли,
 * оплаченные заказы за две недели (чеки kassa_sales с № 1001) и открытые заказы в разных статусах.
 * Своя база restaurant-demo, боевые базы не трогает. Данные создаются при первом запросе и пересоздаются
 * относительно текущего времени, когда демо простаивает DEMO_IDLE_MINUTES (никто не работал с ним):
 * следующий посетитель видит «живой» ресторан. Сотрудники, категории, блюда и столики — с постоянными id,
 * поэтому экран входа, открытый до пересоздания, продолжает работать.
 * PIN демо открытые (1111/2222/3333/4444), в базе — только их PBKDF2-хеши.
 */
var DEMO_NAME = "Демо-ресторан «Навруз»";
var DEMO_IDLE_MINUTES = 30;
var DEMO_PIN_HASHES = {
  admin: "pbkdf2$100000$aFHJpspTtFywlqrUOaYbxQ==$LpS0ypzJ/0PwatsCqEBuxtrHiicPXYlStP7uLa/hK9o=",
  waiter: "pbkdf2$100000$KHuF0cmfTqnyEvVNKT0fIw==$3sXtgET/2NEdy61IKPYi3v9g8owzu/qWyzQKkiPRLlQ=",
  cook: "pbkdf2$100000$gjyFh4Rbyum0cHuLGljgCg==$wDSte8ORI2lmpNoH80ePsL3zen5WERpRM9y9BwtlnA4=",
  cashier: "pbkdf2$100000$ovKieyarTPUasdLLaP9/XQ==$6lAKkJBrtjBZKKMdKRmncIuWoxVyypj9x6wstChKw2g="
};
var DEMO_STAFF = [
  ["admin", "Дилшод Каримов", "+998 90 123-45-67"],
  ["waiter", "Азиз Рахимов", "+998 93 541-20-18"],
  ["cook", "Шахзода Юсупова", "+998 97 730-55-02"],
  ["cashier", "Малика Турсунова", "+998 99 812-33-40"]
];
// [категория, название, состав, цена, популярность]
var DEMO_MENU = [
  ["Салаты", "Ачичук", "Помидоры, репчатый лук, острый перец, базилик", 18e3, 6],
  ["Салаты", "Салат «Ташкент»", "Зелёная редька, отварная говядина, яйцо, жареный лук", 35e3, 4],
  ["Салаты", "Цезарь с курицей", "Романо, куриное филе, пармезан, сухарики, соус цезарь", 42e3, 3],
  ["Салаты", "Овощной салат", "Огурцы, помидоры, перец, зелень, растительное масло", 25e3, 3],
  ["Супы", "Шурпа", "Баранина, картофель, морковь, нут, зелень", 38e3, 5],
  ["Супы", "Лагман", "Тянутая лапша, говядина, овощи, чеснок", 4e4, 7],
  ["Супы", "Мастава", "Рис, говядина, овощи, катык", 32e3, 3],
  ["Супы", "Мошхурда", "Маш, рис, говядина, овощи", 3e4, 2],
  ["Горячие блюда", "Плов чайханский", "Рис девзира, баранина, жёлтая морковь, нут, изюм", 45e3, 10],
  ["Горячие блюда", "Манты (5 шт.)", "Рубленая баранина, лук, курдючный жир; подаются со сметаной", 38e3, 6],
  ["Горячие блюда", "Шашлык из баранины", "Каре ягнёнка на мангале, лук, зелень", 35e3, 7],
  ["Горячие блюда", "Шашлык из курицы", "Куриное бедро в маринаде, на мангале", 28e3, 5],
  ["Горячие блюда", "Казан-кабоб", "Баранина с картофелем в казане", 65e3, 2],
  ["Горячие блюда", "Долма", "Виноградные листья, рубленое мясо, рис, катык", 42e3, 2],
  ["Выпечка", "Самса с мясом", "Слоёное тесто, баранина, лук; из тандыра", 12e3, 8],
  ["Выпечка", "Самса с тыквой", "Слоёное тесто, тыква, лук", 1e4, 3],
  ["Выпечка", "Лепёшка тандырная", "Горячая лепёшка из тандыра", 5e3, 9],
  ["Напитки", "Чай зелёный (чайник)", "Зелёный чай, 0,8 л", 8e3, 9],
  ["Напитки", "Чай чёрный с лимоном", "Чайник 0,8 л, лимон", 1e4, 5],
  ["Напитки", "Компот домашний", "Сухофрукты, 0,5 л", 9e3, 5],
  ["Напитки", "Айран", "Кисломолочный напиток, 0,3 л", 9e3, 4],
  ["Напитки", "Вода минеральная 0,5 л", "Без газа или с газом", 6e3, 4]
];
var DEMO_TABLES = [["1", 4], ["2", 4], ["3", 4], ["4", 4], ["5", 6], ["6", 6], ["7", 8], ["VIP", 12]];
var DEMO_COMMENTS = ["без лука", "острое", "без зелени", "поменьше соли", "хорошо прожарить", "соус отдельно"];
// [столик (индекс) или null — навынос, минут назад, гостей, [[блюдо, кол-во, комментарий, статус]], комментарий к заказу, счёт, оплачен]
var DEMO_OPEN = [
  [1, 3, 2, [["Лагман", 2, "без зелени", "new"], ["Самса с мясом", 2, null, "new"], ["Чай зелёный (чайник)", 1, null, "new"]], null, false, null],
  [2, 9, 4, [["Плов чайханский", 3, null, "cooking"], ["Ачичук", 2, null, "ready"], ["Лепёшка тандырная", 2, null, "cooking"], ["Шашлык из баранины", 4, "хорошо прожарить", "new"]], "у гостя аллергия на орехи", false, null],
  [4, 18, 3, [["Манты (5 шт.)", 2, null, "ready"], ["Шурпа", 1, "острое", "ready"], ["Компот домашний", 3, null, "ready"]], null, false, null],
  [6, 55, 5, [["Плов чайханский", 2, null, "served"], ["Шашлык из курицы", 3, null, "served"], ["Айран", 2, null, "served"], ["Чай чёрный с лимоном", 1, null, "served"]], null, true, null],
  [null, 6, null, [["Плов чайханский", 2, null, "cooking"], ["Самса с мясом", 4, null, "cooking"], ["Лепёшка тандырная", 1, null, "ready"]], "Анвар, заберёт в 13:30", false, "card"],
  [null, 12, null, [["Шашлык из курицы", 2, "соус отдельно", "ready"], ["Компот домашний", 2, null, "ready"]], "Гульнора", false, null]
];
/** Таблицы демо-базы: сначала зависимые (внешние ключи). */
var DEMO_WIPE = [
  "kassa_tokens", "kassa_login_attempts", "restaurant_terminal_payments", "restaurant_print_jobs", "restaurant_order_items", "restaurant_kitchen_tickets",
  "restaurant_orders", "restaurant_dishes", "restaurant_categories", "restaurant_tables", "restaurant_settings", "restaurant_sync_logs",
  "kassa_audit_items", "kassa_audits", "kassa_income_items", "kassa_incomes", "kassa_return_items", "kassa_returns", "kassa_sale_items", "kassa_sales",
  "kassa_products", "kassa_employees", "kassa_stores"
];
/** Детерминированный генератор (mulberry32), как Mt19937 с постоянным зерном в Laravel-версии. */
function demoRandom(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = a + 1831565813 >>> 0;
    let t = a;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
  return { float: next, int: (maxExclusive) => Math.floor(next() * maxExclusive) };
}
/** Строки демо-ресторана на момент now (мс): все id заданы явно, связи — по ним. */
function demoBuild(tz, now) {
  const rnd = demoRandom(20261104);
  const min = 6e4;
  const db = (ms) => fmtDb(ms);
  const staff = {};
  DEMO_STAFF.forEach(([role, name, phone], i) => {
    staff[role] = { id: i + 1, uuid: crypto.randomUUID(), role, name, phone, pin: DEMO_PIN_HASHES[role] };
  });
  const categories = [];
  const catId = {};
  const dishes = [];
  DEMO_MENU.forEach(([category, name, description, price, w], i) => {
    if (!catId[category]) {
      catId[category] = categories.length + 1;
      categories.push({ id: catId[category], uuid: crypto.randomUUID(), name: category, sort: categories.length * 10 + 10 });
    }
    dishes.push({ id: i + 1, uuid: crypto.randomUUID(), category_id: catId[category], name, description, price, w, stop: name === "Казан-кабоб" ? 1 : 0, sort: (i + 1) * 10 });
  });
  const tables = DEMO_TABLES.map(([name, seats], i) => ({ id: i + 1, uuid: crypto.randomUUID(), name, seats, sort: (i + 1) * 10 }));
  // несколько разных блюд с учётом популярности (количество и комментарий — только у нового блюда, как ??= в PHP)
  const available = dishes.filter((d) => !d.stop);
  const weightTotal = available.reduce((s, d) => s + d.w, 0);
  const pick = (n) => {
    const chosen = /* @__PURE__ */ new Map();
    for (let g = 0; chosen.size < n && g < 30; g++) {
      let x = rnd.float() * weightTotal;
      for (const d of available) {
        x -= d.w;
        if (x <= 0) {
          if (!chosen.has(d.id)) {
            const qty = 1 + (rnd.float() < 0.3 ? rnd.int(3) : 0);
            const comment = rnd.float() < 0.12 ? DEMO_COMMENTS[rnd.int(DEMO_COMMENTS.length)] : null;
            chosen.set(d.id, { dish: d, qty, comment });
          }
          break;
        }
      }
    }
    return [...chosen.values()];
  };
  const sales = [];
  const saleItems = [];
  const orders = [];
  const tickets = [];
  const items = [];
  const addSale = (fields, lines) => {
    const sale = { id: sales.length + 1, uuid: crypto.randomUUID(), number: 1001 + sales.length, ...fields };
    sales.push(sale);
    for (const l of lines) saleItems.push({ sale_id: sale.id, uuid: crypto.randomUUID(), name: l.name, qty: l.qty, price: l.price });
    return sale;
  };
  // оплаченные заказы за 14 прошлых дней и сегодня до текущего часа; примерно каждый шестой — навынос
  const today = localDate(tz, now);
  const todayStart = wallToUtcMs(tz, today.y, today.mo, today.d);
  const plans = [];
  for (let d = 14; d >= 0; d--) {
    const day = datePlusDays(today, -d);
    const weekday = new Date(Date.UTC(day.y, day.mo - 1, day.d)).getUTCDay();
    const count = d === 0 ? 4 : 8 + rnd.int(6) + (weekday === 0 || weekday === 6 ? 4 : 0);
    for (let k = 0; k < count; k++) {
      let opened = wallToUtcMs(tz, day.y, day.mo, day.d) + (11 * 3600 + rnd.int(10 * 3600)) * 1e3;
      if (d === 0) opened = Math.max(todayStart, now - (60 + rnd.int(240)) * min);
      plans.push(opened);
    }
  }
  plans.sort((a, b) => a - b);
  for (const opened of plans) {
    const paidAt = Math.max(opened + min, Math.min(opened + (35 + rnd.int(50)) * min, now - 5 * min));
    const takeaway = rnd.float() < 0.17;
    const table = takeaway ? null : tables[rnd.int(tables.length)];
    const waiter = takeaway ? staff.cashier : rnd.float() < 0.8 ? staff.waiter : staff.admin;
    const lines = pick(takeaway ? 1 + rnd.int(3) : 2 + rnd.int(4));
    const total = lines.reduce((s, l) => s + l.dish.price * l.qty, 0);
    const payment = rnd.float() < 0.55 ? "card" : "cash";
    const received = payment === "cash" ? Math.ceil(total / 5e4) * 5e4 : null;
    const number = orders.length + 1;
    const sale = addSale(
      { employee_id: waiter.id, customer: (takeaway ? "Навынос" : "Стол " + table.name) + " · заказ №" + number, payment, total, received, change_amount: received ? received - total : 0, at: db(paidAt) },
      lines.map((l) => ({ name: l.dish.name, qty: l.qty, price: l.dish.price }))
    );
    const order = {
      id: number,
      uuid: crypto.randomUUID(),
      number,
      type: takeaway ? "takeaway" : "table",
      table_id: table ? table.id : null,
      table_name: table ? table.name : null,
      waiter_id: waiter.id,
      waiter_name: waiter.name,
      guests: takeaway ? null : 1 + rnd.int(table.seats),
      comment: null,
      status: "paid",
      total,
      payment,
      received,
      change_amount: received ? received - total : 0,
      sale_id: sale.id,
      closed_by: waiter.id,
      bill_at: db(paidAt - 3 * min),
      paid_at: db(paidAt),
      created_at: db(opened),
      updated_at: db(paidAt)
    };
    orders.push(order);
    for (const l of lines) {
      items.push({
        order_id: order.id, ticket_id: null, dish_id: l.dish.id, name: l.dish.name, price: l.dish.price, qty: l.qty, comment: l.comment, status: "served",
        sent_at: db(opened), cooking_at: db(opened + 2 * min), ready_at: db(opened + 14 * min), served_at: db(opened + 16 * min),
        created_at: db(opened), updated_at: db(paidAt)
      });
    }
  }
  // открытые заказы: за столиками — новый, готовится, готов, ждёт счёт; навынос — готовится (оплачен заранее картой) и готов к выдаче
  const byName = new Map(dishes.map((d) => [d.name, d]));
  for (const [tableIndex, minutes, guests, lines, comment, bill, paid] of DEMO_OPEN) {
    const table = tableIndex === null ? null : tables[tableIndex];
    const sent = now - minutes * min;
    const waiter = table ? staff.waiter : staff.cashier;
    const number = orders.length + 1;
    const ticket = { id: tickets.length + 1, order_id: number, employee_id: waiter.id, comment, sent_at: db(sent) };
    tickets.push(ticket);
    const orderItems = lines.map(([name, qty, itemComment, status]) => {
      const dish = byName.get(name);
      return {
        order_id: number, ticket_id: ticket.id, dish_id: dish.id, name: dish.name, price: dish.price, qty, comment: itemComment, status,
        sent_at: db(sent),
        cooking_at: status !== "new" ? db(sent + min) : null,
        ready_at: status === "ready" || status === "served" ? db(sent + Math.min(minutes - 1, 14) * min) : null,
        served_at: status === "served" ? db(sent + Math.min(minutes - 1, 16) * min) : null,
        created_at: db(now), updated_at: db(now)
      };
    });
    items.push(...orderItems);
    const total = orderItems.reduce((s, i) => s + i.price * i.qty, 0);
    const order = {
      id: number, uuid: crypto.randomUUID(), number, type: table ? "table" : "takeaway", table_id: table ? table.id : null, table_name: table ? table.name : null,
      waiter_id: waiter.id, waiter_name: waiter.name, guests, comment, status: aggregateStatus(orderItems), total,
      payment: null, received: null, change_amount: 0, sale_id: null, closed_by: null,
      bill_at: bill ? db(now - 2 * min) : null, paid_at: null, created_at: db(sent), updated_at: db(now)
    };
    if (paid) {
      // навынос, оплаченный заранее: продажа уже в кассе, заказ закроется при выдаче
      const paidAt = sent + min;
      const sale = addSale({ employee_id: waiter.id, customer: "Навынос · заказ №" + number, payment: paid, total, received: null, change_amount: 0, at: db(paidAt) }, orderItems);
      Object.assign(order, { payment: paid, sale_id: sale.id, paid_at: db(paidAt), bill_at: db(paidAt) });
    }
    orders.push(order);
  }
  return { staff: Object.values(staff), categories, dishes, tables, sales, saleItems, orders, tickets, items, next_order_no: orders.length + 1, next_sale_no: 1001 + sales.length };
}
/** Пересоздаёт демо-базу одним пакетом D1 (одна транзакция: либо прежние данные, либо новые целиком). */
async function demoReset(env, now = nowMs()) {
  const db = new Db(env.DB);
  const d = demoBuild(timezoneOf(env), now);
  const t = fmtDb(now);
  const x = (field) => `json_extract(value, '$.${field}')`;
  const insert = (table, cols, rows, extra = {}) => {
    const names = [...cols, ...Object.keys(extra)];
    const values = [...cols.map(x), ...Object.values(extra)];
    const sql = `INSERT INTO ${table} (${names.join(", ")}) SELECT ${values.join(", ")} FROM json_each(?1)`;
    // D1 требует столько значений, сколько параметров в запросе: ?2 (время) — только где он есть
    return [sql, sql.includes("?2") ? [J(rows), t] : [J(rows)]];
  };
  const stamps = { created_at: "?2", updated_at: "?2" };
  await db.batchWrite([
    ...DEMO_WIPE.map((table) => [`DELETE FROM ${table}`]),
    [
      "INSERT INTO kassa_stores (id, name, address, is_demo, next_sale_no, next_order_no, created_at, updated_at) VALUES (1, ?, ?, 1, ?, ?, ?, ?)",
      [DEMO_NAME, "г. Ташкент, ул. Навои, 30", d.next_sale_no, d.next_order_no, t, t]
    ],
    [
      "INSERT INTO restaurant_settings (store_id, uuid, cook_minutes, receipt_footer, printer_mode, terminal_enabled, terminal_test, created_at, updated_at) VALUES (1, ?, 15, ?, 'off', 1, 1, ?, ?)",
      [crypto.randomUUID(), "Спасибо, что были у нас! Ждём снова", t, t]
    ],
    insert("kassa_employees", ["id", "uuid", "name", "role", "phone", "pin"], d.staff, { active: 1, store_id: 1, ...stamps }),
    insert("restaurant_categories", ["id", "uuid", "name", "sort"], d.categories, { store_id: 1, ...stamps }),
    insert("restaurant_dishes", ["id", "uuid", "category_id", "name", "description", "price", "stop", "sort"], d.dishes.map(({ w, ...dish }) => dish), { store_id: 1, active: 1, ...stamps }),
    insert("restaurant_tables", ["id", "uuid", "name", "seats", "sort"], d.tables, { store_id: 1, active: 1, ...stamps }),
    insert("kassa_sales", ["id", "uuid", "number", "employee_id", "customer", "payment", "total", "received", "change_amount"], d.sales, {
      store_id: 1, cost_total: 0, created_at: x("at"), updated_at: x("at")
    }),
    insert("kassa_sale_items", ["sale_id", "uuid", "name", "qty", "price"], d.saleItems, { store_id: 1, cost: 0, shortage: 0 }),
    insert("restaurant_orders", [
      "id", "uuid", "number", "type", "table_id", "table_name", "waiter_id", "waiter_name", "guests", "comment", "status", "total",
      "payment", "received", "change_amount", "sale_id", "closed_by", "bill_at", "paid_at", "created_at", "updated_at"
    ], d.orders, { store_id: 1 }),
    insert("restaurant_kitchen_tickets", ["id", "order_id", "employee_id", "comment", "sent_at"], d.tickets, { store_id: 1, batch: 1, ...stamps }),
    insert("restaurant_order_items", [
      "order_id", "ticket_id", "dish_id", "name", "price", "qty", "comment", "status", "sent_at", "cooking_at", "ready_at", "served_at", "created_at", "updated_at"
    ], d.items, { store_id: 1, batch: 1 })
  ]);
  return d;
}
/**
 * Перед запросом к API демо: пустая база — заполнить; демо простаивало DEMO_IDLE_MINUTES — пересоздать
 * относительно текущего времени. Пересоздаёт один запрос (атомарный «захват» по updated_at магазина), остальные
 * параллельные запросы работают с прежними данными.
 */
async function demoFresh(env) {
  const db = new Db(env.DB);
  const row = await db.first("SELECT updated_at, (SELECT MAX(last_used_at) FROM kassa_tokens) AS used FROM kassa_stores WHERE id = 1");
  const now = nowMs();
  if (row) {
    const last = Math.max(row.updated_at ? parseDb(row.updated_at) : 0, row.used ? parseDb(row.used) : 0);
    if (now - last < DEMO_IDLE_MINUTES * 6e4) return;
    const claim = await db.run("UPDATE kassa_stores SET updated_at = ? WHERE id = 1 AND updated_at IS ?", fmtDb(now), row.updated_at);
    if (!claim.changes) return;
  }
  await demoReset(env, now);
}
// ---------------------------------------------------------------- страницы, PWA, заголовки безопасности, маршрутизация
/** Приложения ресторана — как PageController::APPS в Laravel. */
var APP_META = {
  admin: { name: "Ресторан · Админка", short: "Админка", description: "Меню, столики, сотрудники, отчёты, принтер и синхронизация ресторана", theme: "#3730a3", background: "#f4f5fb", display: "standalone", orientation: "any" },
  waiter: { name: "Ресторан · Официант", short: "Официант", description: "Схема зала, заказы на столики, отправка на кухню, счёт и оплата", theme: "#0f766e", background: "#f2f6f5", display: "standalone", orientation: "any" },
  cashier: { name: "Ресторан · Кассир", short: "Кассир", description: "Зал и открытые заказы, заказы навынос, приём оплаты наличными и картой через терминал", theme: "#0369a1", background: "#f2f6f9", display: "standalone", orientation: "any" },
  kitchen: { name: "Ресторан · Кухня", short: "Кухня", description: "Экран кухни: заказы колонками «Новые → Готовятся → Готово», только просмотр", theme: "#ffffff", background: "#ffffff", display: "fullscreen", orientation: "landscape" }
};
/** Официант и кассир работают с залом одинаково: общий модуль floor.js. */
var FLOOR_APPS = ["waiter", "cashier"];
/**
 * Путь приложения — BASE_PATH из настроек воркера: им задают папку на своём домене (/projects/restaurant). Без неё, а также
 * по адресу workers.dev без этой папки приложения открываются в корне адреса.
 */
function basePathOf(env, path) {
  const base = "/" + String(env.BASE_PATH || "").replace(/^\/+|\/+$/g, "");
  return base !== "/" && (path === base || path.startsWith(base + "/")) ? base : "";
}
/** Манифест PWA (PageController::manifest): у каждого приложения свой id и область — ставятся как отдельные приложения. */
function manifestFor(app, base) {
  const meta = APP_META[app];
  const icon = (file, sizes, type, purpose) => ({ src: `${base}/assets/icons/${file}`, sizes, type, purpose });
  const body = {
    id: `${base}/${app}/`,
    name: meta.name,
    short_name: meta.short,
    description: meta.description,
    lang: "ru",
    dir: "ltr",
    start_url: `${base}/${app}/`,
    scope: `${base}/${app}/`,
    display: meta.display,
    orientation: meta.orientation,
    background_color: meta.background,
    theme_color: meta.theme,
    categories: ["business", "food"],
    icons: [
      icon(`${app}.svg`, "any", "image/svg+xml", "any"),
      icon(`${app}-192.png`, "192x192", "image/png", "any"),
      icon(`${app}-512.png`, "512x512", "image/png", "any"),
      icon(`${app}-512.png`, "512x512", "image/png", "maskable")
    ]
  };
  return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/manifest+json", "Cache-Control": "no-cache" } });
}
/**
 * Service worker приложения (sw.blade.php): сначала сеть, без сети — сохранённая копия оболочки; API не кэшируется.
 * Область — адрес приложения без завершающего «/» (заголовок Service-Worker-Allowed), версия кэша — версия ресурсов.
 */
function swFor(app, base) {
  const v = ASSET_VERSION;
  const shell = [
    `${base}/${app}/`,
    `${base}/${app}/manifest.webmanifest`,
    `${base}/assets/restaurant.css?v=${v}`,
    `${base}/assets/common.js?v=${v}`,
    ...FLOOR_APPS.includes(app) ? [`${base}/assets/floor.js?v=${v}`] : [],
    `${base}/assets/${app}.js?v=${v}`,
    `${base}/assets/icons/${app}.svg`,
    `${base}/assets/icons/${app}-192.png`
  ];
  const js = `/* Service worker приложения «${app}» ресторана.
   Сначала сеть (сервер ресторана), при её отсутствии — сохранённая копия оболочки:
   приложение откроется и покажет, что нет связи с сервером. Запросы к API не кэшируются. */
const CACHE = ${JSON.stringify(`restoran-${app}-${v}`)};
const SHELL = ${JSON.stringify(shell)};
const PREFIX = ${JSON.stringify(`restoran-${app}-`)};
const API = ${JSON.stringify(`${base}/api/`)};

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith(API)) return;
  const cached = () => caches.match(req).then((hit) => hit || caches.match(req, { ignoreSearch: true }))
    .then((hit) => hit || (req.mode === 'navigate' ? caches.match(${JSON.stringify(`${base}/${app}/`)}) : undefined));
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
          return res;
        }
        if (res.status >= 500) return cached().then((hit) => hit || res);
        return res;
      })
      .catch(() => cached().then((hit) => hit || Response.error())),
  );
});
`;
  return new Response(js, {
    headers: { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-cache", "Service-Worker-Allowed": `${base}/${app}` }
  });
}
var escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
/** Главная демо-версии: четыре приложения и их PIN. Данные — в отдельной базе restaurant-demo. */
function demoLanding(base) {
  const apps = [["admin", "1111"], ["waiter", "2222"], ["kitchen", "3333"], ["cashier", "4444"]];
  const cards = apps.map(([app, pin]) => `
    <a class="app" href="${escHtml(`${base}/${app}/`)}">
      <img src="${escHtml(`${base}/assets/icons/${app}.svg`)}" alt="" width="48" height="48">
      <span class="text"><b>${escHtml(APP_META[app].short)}</b><small>${escHtml(APP_META[app].description)}</small></span>
      <span class="pin">PIN <b>${pin}</b></span>
    </a>`).join("");
  const html = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<title>${escHtml(DEMO_NAME)} — демо</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="theme-color" content="#3730a3">
<link rel="icon" href="${escHtml(`${base}/assets/icons/admin.svg`)}" type="image/svg+xml">
<style>
  :root { color-scheme: light; --ink: #1f2433; --muted: #5b6275; --line: #e3e6ef; --bg: #f4f5fb; --card: #fff; --accent: #3730a3; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 16px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--ink); background: var(--bg); }
  main { max-width: 760px; margin: 0 auto; padding: 32px 16px 48px; }
  h1 { font-size: 26px; line-height: 1.2; margin: 0 0 8px; }
  p { margin: 0 0 16px; color: var(--muted); }
  .apps { display: grid; gap: 12px; margin: 24px 0; }
  .app { display: flex; align-items: center; gap: 14px; padding: 14px 16px; border: 1px solid var(--line); border-radius: 14px; background: var(--card); color: inherit; text-decoration: none; }
  .app:hover, .app:focus-visible { border-color: var(--accent); outline: none; box-shadow: 0 0 0 3px rgba(55, 48, 163, .12); }
  .app img { flex: none; }
  .text { flex: 1; min-width: 0; }
  .text b { display: block; font-size: 18px; }
  .text small { display: block; color: var(--muted); font-size: 14px; }
  .pin { flex: none; font-size: 14px; color: var(--muted); white-space: nowrap; }
  .pin b { font-size: 18px; color: var(--ink); letter-spacing: .08em; }
  .note { font-size: 14px; }
  @media (max-width: 480px) { .app { flex-wrap: wrap; } .pin { width: 100%; padding-left: 62px; } }
</style>
</head>
<body>
<main>
  <h1>${escHtml(DEMO_NAME)}</h1>
  <p>Демо-версия ресторанной системы: админка, официант, кухня и кассир работают на одних данных. Откройте приложение и войдите по PIN.</p>
  <nav class="apps" aria-label="Приложения ресторана">${cards}
  </nav>
  <p class="note">Это отдельная демо-база: рабочий ресторан она не затрагивает. Когда с демо никто не работает ${DEMO_IDLE_MINUTES} минут, данные создаются заново.</p>
</main>
</body>
</html>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" } });
}
/** Корень sync-воркера: JSON-статус без данных ресторана (API синхронизации — только по токену). */
async function onlineStatus(env) {
  let database = "ok";
  try {
    await env.DB.prepare("SELECT 1").first();
  } catch (e) {
    console.error("restaurant-online: база недоступна", e);
    database = "error";
  }
  return json({
    service: "restaurant-sync",
    mode: "online",
    status: database === "ok" ? "ok" : "error",
    format: SYNC_FORMAT,
    database,
    sync_token: syncToken(env) ? "configured" : "missing",
    server_time: isoUtc(nowMs())
  }, database === "ok" ? 200 : 503);
}
function apiError(e) {
  if (e instanceof ValidationError) return json({ message: e.message, errors: e.errors }, 422);
  if (e instanceof ConflictError) return json({ message: e.message, order_id: e.orderId ?? null }, 409);
  if (e instanceof HttpError) return json({ message: e.message, ...e.extra || {} }, e.status);
  console.error("restaurant worker error:", e);
  return json({ message: "Ошибка сервера" }, 500);
}
var redirectTo = (loc) => new Response(null, { status: 302, headers: { Location: loc } });
var pageNotFound = () => new Response("Страница не найдена", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
/** Файл из статических ресурсов воркера (cloudflare/public): страницы приложений и assets. */
async function assetFetch(env, req, assetPath, cacheControl = null) {
  if (!env.ASSETS || req.method !== "GET" && req.method !== "HEAD") return pageNotFound();
  const u = new URL(req.url);
  u.pathname = assetPath;
  const res = await env.ASSETS.fetch(new Request(u.toString(), req));
  if (!cacheControl || !res.ok) return res;
  const out = new Response(res.body, res);
  out.headers.set("Cache-Control", cacheControl);
  return out;
}
/** Заголовки безопасности — на каждом ответе всех трёх воркеров (страницы, ресурсы, API, ошибки, редиректы). */
var SECURITY_HEADERS = {
  "Strict-Transport-Security": "max-age=63072000",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "SAMEORIGIN",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Permitted-Cross-Domain-Policies": "none"
};
/** Страницы и скрипты: только свои ресурсы (внешних нет); inline-стили — у разметки приложений и печати из браузера. */
var CSP_PAGE = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'";
/** JSON, картинки, стили и прочие данные: ничего не исполняется и не встраивается. */
var CSP_DATA = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
function secured(res) {
  const out = new Response(res.body, res);
  const h = out.headers;
  for (const k in SECURITY_HEADERS) h.set(k, SECURITY_HEADERS[k]);
  h.set("Content-Security-Policy", /html|javascript/i.test(h.get("Content-Type") || "") ? CSP_PAGE : CSP_DATA);
  return out;
}
var worker_default = {
  async fetch(req, env) {
    let res;
    try {
      res = await mainFetch(req, env);
    } catch (e) {
      console.error("restaurant worker error:", e);
      res = json({ message: "Ошибка сервера" }, 500);
    }
    return secured(res);
  },
  /** Cron (только у воркера restaurant): синхронизация в 03:40 по времени ресторана и повтор после сбоя каждый час. */
  async scheduled(event, env, ctx) {
    ctx.waitUntil(scheduledSync(env, event.scheduledTime));
  }
};
async function mainFetch(req, env) {
  const url = new URL(req.url);
  const path = url.pathname;
  const base = basePathOf(env, path);
  const rest = path.slice(base.length) || "/";
  const under = (prefix) => rest === prefix || rest.startsWith(prefix + "/");
  if (deployModeOf(env) === "online") {
    // sync-воркер: только API синхронизации и JSON-статус в корне, интерфейса нет
    if (rest === "/") return onlineStatus(env);
    if (!under("/api/restaurant/sync")) return json({ message: "Здесь только API синхронизации ресторана: /api/restaurant/sync/*" }, 404);
  }
  for (const group of ["restaurant", "kassa"]) {
    if (!under("/api/" + group)) continue;
    if (isDemoEnv(env)) await demoFresh(env);
    const ctx = new Ctx(env, new Db(env.DB));
    ctx.base = base;
    const sub = rest.slice(("/api/" + group).length) || "/";
    let res;
    try {
      res = group === "kassa" ? await handleApi(ctx, req, url, sub) : await handleRestaurantApi(ctx, req, url, sub);
    } catch (e) {
      res = apiError(e);
    }
    if (res.headers.has("Cache-Control")) return res;
    const out = new Response(res.body, res);
    out.headers.set("Cache-Control", "no-store");
    return out;
  }
  if (rest === "/") return isDemoEnv(env) ? demoLanding(base) : redirectTo(base + "/waiter/");
  const seg = rest.split("/").filter(Boolean);
  if (RESTAURANT_APPS.includes(seg[0])) {
    const app = seg[0];
    if (seg.length === 1 && !rest.endsWith("/")) return redirectTo(`${base}/${app}/${url.search}`);
    if (seg.length === 1) return assetFetch(env, req, `/${app}/`, "no-cache");
    if (seg.length === 2 && seg[1] === "manifest.webmanifest") return manifestFor(app, base);
    if (seg.length === 2 && seg[1] === "sw.js") return swFor(app, base);
    return pageNotFound();
  }
  if (seg[0] === "assets" && seg.length > 1) return assetFetch(env, req, rest);
  return pageNotFound();
}
export {
  worker_default as default
};
