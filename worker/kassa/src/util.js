// Общие помощники воркера: ответы и ошибки в формате Laravel, приведение значений «как в PHP».

/** Ошибка с HTTP-статусом и телом ответа {message} (как abort() и ответы контроллеров Laravel). */
export class HttpError extends Error {
  constructor(status, message, extra = undefined, headers = undefined) {
    super(message);
    this.status = status;
    this.extra = extra;
    this.headers = headers;
  }
}

/** Ошибка проверки данных: 422 {message, errors} — как ValidationException. */
export class ValidationError extends Error {
  constructor(errors) {
    super('validation');
    this.errors = errors; // {поле: [сообщения]}
  }

  static withMessages(map) {
    const errors = {};
    for (const [k, v] of Object.entries(map)) errors[k] = Array.isArray(v) ? v : [v];
    return new ValidationError(errors);
  }

  /** Первая ошибка и «(and N more errors)» — как ValidationException::summarize (локаль en). */
  summary() {
    const all = Object.values(this.errors).flat();
    if (!all.length) return 'The given data was invalid.';
    const rest = all.length - 1;
    return rest ? `${all[0]} (and ${rest} more ${rest === 1 ? 'error' : 'errors'})` : all[0];
  }

  first() {
    return Object.values(this.errors).flat()[0] ?? null;
  }
}

export const fail = (field, message) => {
  throw ValidationError.withMessages({ [field]: message });
};

/** 404 привязки модели по маршруту — текст как у Laravel (NotFoundHttpException от ModelNotFoundException). */
export const modelNotFound = (model, id) => new HttpError(404, `No query results for model [App\\Models\\Kassa\\${model}] ${id}`);

// ---------------------------------------------------------------- значения «как в PHP»

/** trim() PHP: пробел, \t, \n, \r, \0, \x0B. */
export const phpTrim = (s) => String(s).replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

/** is_numeric() PHP 8: десятичное число, допускаются пробелы по краям и экспонента. */
export const isNumeric = (v) => {
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v !== 'string') return false;
  return /^[ \t\n\r\v\f]*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?[ \t\n\r\v\f]*$/.test(v);
};

/** (int) PHP: числовой префикс строки, отбрасывание дробной части, массивы → 0/1. */
export const toInt = (v) => {
  if (v === null || v === undefined || v === false) return 0;
  if (v === true) return 1;
  if (typeof v === 'number') return Number.isFinite(v) ? Math.trunc(v) : 0;
  if (Array.isArray(v)) return v.length ? 1 : 0;
  if (typeof v === 'object') return Object.keys(v).length ? 1 : 0;
  const m = /^[ \t\n\r\v\f]*([+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?)/.exec(String(v));
  if (!m) return 0;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return n > 0 ? Number.MAX_SAFE_INTEGER : Number.MIN_SAFE_INTEGER;
  return Math.trunc(n);
};

/** (string) PHP для скаляров. */
export const toStr = (v) => {
  if (v === null || v === undefined || v === false) return '';
  if (v === true) return '1';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(v);
  if (typeof v === 'object') return 'Array';
  return String(v);
};

/** Пусто ли значение для PHP (`empty()` / falsy): null, '', '0', 0, false, пустой массив. */
export const phpEmpty = (v) => v === null || v === undefined || v === false || v === 0 || v === '' || v === '0'
  || (Array.isArray(v) && v.length === 0) || (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0);

/** 10^p как php_intpow10: точные значения до 1e22. */
const pow10 = (p) => (p >= 0 && p <= 22 ? Number(`1e${p}`) : 10 ** p);

/** php_round_helper, PHP_ROUND_HALF_UP. */
const roundHelper = (v) => (v >= 0 ? Math.floor(v + 0.5) : Math.ceil(v - 0.5));

/**
 * round() PHP 8.3 (_php_math_round): сначала значение округляется до 15 значащих цифр, поэтому
 * 57.49999999999999 (= 69000 / 120000 * 100 в double) даёт 58, как в десятичной арифметике.
 */
export const phpRound = (value, places = 0) => {
  if (!Number.isFinite(value) || value === 0) return value;
  const precisionPlaces = 14 - Math.floor(Math.log10(Math.abs(value)));
  const f1 = pow10(Math.abs(places));
  let tmp;
  if (precisionPlaces > places && precisionPlaces - 15 < places) {
    const use = precisionPlaces < -60 ? -60 : precisionPlaces;
    tmp = roundHelper(use >= 0 ? value * pow10(use) : value / pow10(-use));
    tmp /= pow10(Math.abs(Math.max(-60, places - use)));
  } else {
    tmp = places >= 0 ? value * f1 : value / f1;
    if (Math.abs(tmp) >= 1e15) return value;
  }
  tmp = roundHelper(tmp);
  if (Math.abs(places) < 23) tmp = places > 0 ? tmp / f1 : tmp * f1;
  else tmp = Number(`${tmp}e${-places}`);
  return tmp === 0 ? 0 : tmp;
};

/** mb_strlen: количество символов (кодовых точек). */
export const mbLen = (s) => {
  let n = 0;
  for (const _ of String(s)) n++; // eslint-disable-line no-unused-vars
  return n;
};

/** mb_substr(s, 0, n). */
export const mbHead = (s, n) => Array.from(String(s)).slice(0, n).join('');

/** Сравнение строк как memcmp по UTF-8 (= по кодовым точкам). */
export const cmpBytes = (a, b) => {
  const x = String(a);
  const y = String(b);
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    const cx = x.codePointAt(i);
    const cy = y.codePointAt(j);
    if (cx !== cy) return cx < cy ? -1 : 1;
    i += cx > 0xffff ? 2 : 1;
    j += cy > 0xffff ? 2 : 1;
  }
  if (i < x.length) return 1;
  if (j < y.length) return -1;
  return 0;
};

/** Оператор <=> PHP 8 для скаляров: числовые строки сравниваются как числа. */
export const spaceship = (a, b) => {
  if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : a > b ? 1 : 0;
  if (a === null || b === null) {
    if (a === b) return 0;
    return a === null ? (b ? -1 : 0) : (a ? 1 : 0);
  }
  if ((typeof a === 'number' || isNumeric(a)) && (typeof b === 'number' || isNumeric(b))) {
    const x = Number(typeof a === 'string' ? a.trim() : a);
    const y = Number(typeof b === 'string' ? b.trim() : b);
    return x < y ? -1 : x > y ? 1 : 0;
  }
  return cmpBytes(toStr(a), toStr(b));
};

/** Сравнение массивов PHP ([a, b] <=> [c, d]) поэлементно. */
export const cmpTuple = (a, b) => {
  for (let i = 0; i < a.length; i++) {
    const c = spaceship(a[i], b[i]);
    if (c) return c;
  }
  return 0;
};

/** Сравнение == для строк из in_array: числовые строки сравниваются как числа. */
export const looseEqStr = (a, b) => (isNumeric(a) && isNumeric(b) ? Number(a.trim()) === Number(b.trim()) : a === b);

/** Пустой массив PHP кодируется в JSON как [], непустой ассоциативный — как объект. */
export const assoc = (obj) => (Object.keys(obj).length ? obj : []);

// ---------------------------------------------------------------- криптография

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));
export const toHex = (buf) => {
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i++) s += HEX[b[i]];
  return s;
};

export const sha256Hex = async (text) => toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));

/** Случайное целое 0…max-1 без смещения (random_int). */
export const randomInt = (max) => {
  const lim = Math.floor(0x100000000 / max) * max;
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0] < lim) return buf[0] % max;
  }
};

const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
/** Str::random(n): буквы и цифры. */
export const randomString = (n) => {
  let s = '';
  for (let i = 0; i < n; i++) s += ALNUM[randomInt(ALNUM.length)];
  return s;
};

/** hash_equals: сравнение за постоянное время (длина не скрывается — как в PHP). */
export const timingSafeEqual = (a, b) => {
  const x = new TextEncoder().encode(String(a));
  const y = new TextEncoder().encode(String(b));
  if (x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
};
