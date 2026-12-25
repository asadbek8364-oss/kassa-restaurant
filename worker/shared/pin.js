// PIN сотрудников — общее для воркеров «Кассы» и «Ресторана»: хэш, проверка и защита входа от перебора
// (в серверной версии — App\Support\Kassa\PinGuard).

import { bcryptVerify } from './bcrypt.js';

const ITERATIONS = 100000; // предел PBKDF2 в Workers
const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function pbkdf2(pin, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
}

/** Хэш PIN: pbkdf2$100000$<соль base64>$<хэш base64>. */
export async function hashPin(pin) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${ITERATIONS}$${b64(salt)}$${b64(await pbkdf2(String(pin), salt, ITERATIONS))}`;
}

/** Подходит ли PIN к хэшу: PBKDF2 (воркер) или bcrypt (сотрудники с сервера Laravel). */
export async function checkPin(pin, stored) {
  if (typeof stored !== 'string') return false;
  if (stored.startsWith('$2')) return bcryptVerify(String(pin), stored);
  try {
    const [kind, iter, salt, hash] = stored.split('$');
    if (kind !== 'pbkdf2') return false;
    const n = Number(iter);
    if (!Number.isInteger(n) || n < 1 || n > ITERATIONS) return false;
    const expected = unb64(hash);
    const actual = new Uint8Array(await pbkdf2(String(pin), unb64(salt), n));
    if (actual.length !== expected.length) return false;
    let d = 0;
    for (let i = 0; i < actual.length; i++) d |= actual[i] ^ expected[i];
    return d === 0;
  } catch {
    return false;
  }
}

export const needsRehash = (stored) => typeof stored === 'string' && !stored.startsWith(`pbkdf2$${ITERATIONS}$`);

const PBKDF2_HASH = new RegExp(`^pbkdf2\\$${ITERATIONS}\\$[A-Za-z0-9+/]{22}==\\$[A-Za-z0-9+/]{43}=$`);
const BCRYPT_HASH = /^\$2y\$(0[4-9]|1[0-5])\$[./A-Za-z0-9]{53}$/;

/**
 * Настоящий хэш PIN: такой, как делает воркер, или bcrypt сервера Laravel с разумной стоимостью. Другую строку,
 * присланную при синхронизации, записывать нельзя: сотрудник не вошёл бы, а дорогой хэш занимал бы процессор.
 */
export const isPinHash = (v) => typeof v === 'string' && (PBKDF2_HASH.test(v) || BCRYPT_HASH.test(v));

// ---------------------------------------------------------------- вход

/** Неверных PIN одного сотрудника с одного адреса или устройства, после которых вход закрыт на LOCK_SECONDS. */
const ATTEMPTS = 5;
const LOCK_SECONDS = 900;
/** Неверных PIN одного сотрудника со всех незнакомых адресов вместе за час. */
const COMMON_ATTEMPTS = 30;
const COMMON_SECONDS = 3600;
/** Случайный номер устройства; сам по себе ничего не открывает, только отделяет его попытки от чужих. */
const COOKIE = 'kassa_device';
const DEVICE_SECONDS = 180 * 86400;

async function sha256(text) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Вход по PIN: защита от перебора, которой посторонний не закроет вход сотруднику.
 *
 * Неверные PIN считаются по каждому адресу отдельно, а на устройстве, где сотрудник уже входил, — по устройству.
 * Гость в Wi-Fi ресторана блокирует только себя, даже если воркер видит всех под одним адресом (так бывает, когда
 * перед ним стоит другой сайт). Перебор с многих адресов останавливает общий предел на сотрудника; знакомых
 * устройств он не касается.
 *
 * Счётчики и устройства — в таблице cache (key, value, expiration в секундах).
 */
export class PinGuard {
  /** db — обёртка D1 приложения (all, run); nowMs — время; path — путь API, для которого действует cookie. */
  constructor(db, request, nowMs, path) {
    this.db = db;
    this.now = Math.floor(nowMs / 1000);
    this.path = path;
    this.secure = new URL(request.url).protocol === 'https:';
    this.ip = request.headers.get('CF-Connecting-IP') || '127.0.0.1';
    const cookie = new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9]{40})(?:;|$)`).exec(request.headers.get('Cookie') || '');
    this.device = cookie ? cookie[1] : null;
  }

  /** Чьи попытки считаются вместе: устройство, где этот сотрудник уже входил, иначе адрес. */
  async caller(employeeId) {
    const key = this.device && (await this.#deviceKey(employeeId));
    return key && key in (await this.#read([key])) ? `device|${await sha256(this.device)}` : `ip|${this.ip}`;
  }

  /** PIN сотрудника (null — такого нет): { ok } или { wait } — попытки кончились, ждать столько секунд. */
  async verify(employee, pin) {
    if (!employee) return { ok: false };
    const caller = await this.caller(employee.id);
    const common = `kassa-pin|${employee.id}`;
    const own = `${common}|${caller}`;
    const limits = [[own, ATTEMPTS, LOCK_SECONDS]];
    if (caller.startsWith('ip|')) limits.push([common, COMMON_ATTEMPTS, COMMON_SECONDS]);

    const now = await this.#read(limits.map(([key]) => key));
    for (const [key, max] of limits) {
      if (now[key]?.count >= max) return { ok: false, wait: now[key].wait };
    }
    // попытка засчитывается до проверки PIN — иначе пачка одновременных запросов обошла бы предел
    for (const [key, max, seconds] of limits) {
      const mine = await this.#hit(key, seconds);
      if (mine.count > max) return { ok: false, wait: mine.wait };
    }

    if (!(await checkPin(pin, employee.pin))) return { ok: false };
    await this.db.run('DELETE FROM cache WHERE key = ?', own);
    if (limits.length > 1) await this.db.run('UPDATE cache SET value = CAST(value - 1 AS TEXT) WHERE key = ? AND CAST(value AS INTEGER) > 0', common);
    return { ok: true };
  }

  /** Запоминает устройство за сотрудником, который на нём вошёл; возвращает значение Set-Cookie. */
  async remember(employeeId) {
    this.device ??= `${crypto.randomUUID()}${crypto.randomUUID()}`.replaceAll('-', '').slice(0, 40);
    await this.db.run('DELETE FROM cache WHERE expiration <= ?', this.now);
    await this.db.run(
      "INSERT INTO cache (key, value, expiration) VALUES (?1, '1', ?2) ON CONFLICT(key) DO UPDATE SET expiration = ?2",
      await this.#deviceKey(employeeId), this.now + DEVICE_SECONDS,
    );
    return `${COOKIE}=${this.device}; Max-Age=${DEVICE_SECONDS}; Path=${this.path}; HttpOnly; SameSite=Strict${this.secure ? '; Secure' : ''}`;
  }

  async #deviceKey(employeeId) {
    return `kassa-device|${await sha256(this.device)}|${employeeId}`;
  }

  async #read(keys) {
    const rows = await this.db.all(
      'SELECT key, value, expiration FROM cache WHERE key IN (SELECT value FROM json_each(?)) AND expiration > ?',
      JSON.stringify(keys), this.now,
    );
    return Object.fromEntries(rows.map((r) => [r.key, this.#counter(r)]));
  }

  /** Одна попытка. Счётчик живёт seconds от первой из них; одной командой — параллельные попытки не теряются. */
  async #hit(key, seconds) {
    const [row] = await this.db.all(
      `INSERT INTO cache (key, value, expiration) VALUES (?1, '1', ?2) ON CONFLICT(key) DO UPDATE SET
         value = CASE WHEN expiration > ?3 THEN CAST(value + 1 AS TEXT) ELSE '1' END,
         expiration = CASE WHEN expiration > ?3 THEN expiration ELSE ?2 END
       RETURNING value, expiration`,
      key, this.now + seconds, this.now,
    );
    return this.#counter(row);
  }

  #counter(row) {
    return { count: Number(row.value), wait: row.expiration - this.now };
  }
}
