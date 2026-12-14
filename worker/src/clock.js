// Время магазина (порт App\Support\Kassa\Clock). В базе — UTC «Y-m-d H:i:s» (часовой пояс приложения),
// «сегодня», дни и часы отчётов — в часовом поясе магазина (KASSA_TIMEZONE, по умолчанию Asia/Tashkent).
// Моменты времени — миллисекунды UTC; «стенное» время пояса — те же миллисекунды, как будто пояс = UTC.

const DAY = 86400000;
const FORMATS = new Map();

const pad = (n, w = 2) => String(n).padStart(w, '0');

function formatter(tz) {
  let f = FORMATS.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    FORMATS.set(tz, f);
  }
  return f;
}

/** Смещение пояса в момент t (мс). */
export function offsetAt(tz, t) {
  if (tz === 'UTC') return 0;
  const secs = Math.floor(t / 1000) * 1000;
  const p = {};
  for (const { type, value } of formatter(tz).formatToParts(new Date(secs))) p[type] = value;
  const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return wall - secs;
}

export class Clock {
  constructor(tz = 'Asia/Tashkent', now = Date.now()) {
    this.tz = tz;
    this.nowMs = Math.floor(now / 1000) * 1000;
  }

  /** Стенное время пояса для момента t. */
  wall(t) {
    return t + offsetAt(this.tz, t);
  }

  /** Момент по стенному времени пояса. */
  fromWall(w) {
    const o1 = offsetAt(this.tz, w);
    const t = w - o1;
    const o2 = offsetAt(this.tz, t);
    return o2 === o1 ? t : w - o2;
  }

  now() {
    return this.nowMs;
  }

  /** Начало суток пояса для момента t. */
  startOfDay(t) {
    const w = this.wall(t);
    return this.fromWall(w - (((w % DAY) + DAY) % DAY));
  }

  today() {
    return this.startOfDay(this.nowMs);
  }

  /** subDays/addDays Carbon: календарные сутки в поясе, стенное время сохраняется. */
  addDays(t, n) {
    return this.fromWall(this.wall(t) + n * DAY);
  }

  /** setTime(h, m) Carbon. */
  setTime(t, h, m = 0, s = 0) {
    const w = this.wall(t);
    const d = w - (((w % DAY) + DAY) % DAY);
    return this.fromWall(d + h * 3600000 + m * 60000 + s * 1000);
  }

  /** Номер суток пояса (для разницы в днях между началами суток). */
  dayNumber(t) {
    return Math.floor(this.wall(t) / DAY);
  }

  parts(t) {
    const d = new Date(this.wall(t));
    return {
      y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(),
      h: d.getUTCHours(), i: d.getUTCMinutes(), s: d.getUTCSeconds(),
    };
  }

  /** «Y-m-d» в поясе магазина. */
  date(t) {
    const p = this.parts(t);
    return `${pad(p.y, 4)}-${pad(p.m)}-${pad(p.d)}`;
  }

  /** toIso8601String(): 2026-12-14T18:58:27+05:00. */
  iso(t) {
    if (t === null || t === undefined) return null;
    const p = this.parts(t);
    const off = Math.round(offsetAt(this.tz, t) / 60000);
    const sign = off < 0 ? '-' : '+';
    const a = Math.abs(off);
    return `${pad(p.y, 4)}-${pad(p.m)}-${pad(p.d)}T${pad(p.h)}:${pad(p.i)}:${pad(p.s)}${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
  }

  /** Начало месяца пояса (startOfMonth). */
  startOfMonth(t) {
    const p = this.parts(t);
    return this.fromWall(Date.UTC(p.y, p.m - 1, 1));
  }

  /** addMonth для начала месяца. */
  addMonth(t) {
    const p = this.parts(t);
    return this.fromWall(Date.UTC(p.y, p.m, 1, p.h, p.i, p.s));
  }

  /** «Y-m» в поясе магазина. */
  month(t) {
    const p = this.parts(t);
    return `${pad(p.y, 4)}-${pad(p.m)}`;
  }

  /** Начало суток по строке «Y-m-d» в поясе магазина. */
  parseDay(day) {
    const [y, m, d] = day.split('-').map(Number);
    return this.fromWall(Date.UTC(y, m - 1, d));
  }
}

/** Момент → строка для базы (UTC, «Y-m-d H:i:s»). */
export function toDb(t) {
  const d = new Date(Math.floor(t / 1000) * 1000);
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

/** Строка из базы (UTC) → момент. Понимает «Y-m-d H:i:s», «Y-m-d» и ISO 8601. */
export function fromDb(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return value;
  const s = String(value).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(s);
  if (!m) {
    const t = Date.parse(s);
    return Number.isNaN(t) ? null : t;
  }
  let t = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  if (m[7] && m[7] !== 'Z') {
    const sign = m[7][0] === '-' ? -1 : 1;
    const hh = +m[7].slice(1, 3);
    const mm = +m[7].slice(-2);
    t -= sign * (hh * 60 + mm) * 60000;
  }
  return t;
}

/**
 * Дата с устройства (sold_at офлайн-чека): ISO 8601 или «Y-m-d H:i:s». Без смещения — UTC (как
 * CarbonImmutable::parse в поясе приложения). null — строка не похожа на дату или дата не существует.
 */
export function parseClientDate(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?)?\s*(Z|z|UTC|[+-]\d{2}(?::?\d{2})?)?$/.exec(s);
  if (!m) return null;
  const [y, mo, d, h = 0, mi = 0, sec = 0] = [m[1], m[2], m[3], m[4], m[5], m[6]].map((x) => (x === undefined ? 0 : +x));
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || sec > 59) return null;
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  let t = Date.UTC(y, mo - 1, d, h, mi, sec);
  const tz = m[8];
  if (tz && !/^(Z|z|UTC)$/.test(tz)) {
    const sign = tz[0] === '-' ? -1 : 1;
    const digits = tz.slice(1).replace(':', '');
    const hh = +digits.slice(0, 2);
    const mm = digits.length > 2 ? +digits.slice(2, 4) : 0;
    if (hh > 23 || mm > 59) return null;
    t -= sign * (hh * 60 + mm) * 60000;
  }
  return t;
}
