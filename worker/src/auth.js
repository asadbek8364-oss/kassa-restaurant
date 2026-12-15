// Вход сотрудников: PIN (только хэш), токены входа (в базе — sha256), блокировка после 5 неверных PIN,
// роли и приложения. Порт AuthenticateKassa, EnsureKassaApp, EnsureKassaOwner, Token, KassaPin, Apps.

import { bcryptVerify } from './bcrypt.js';
import { fromDb, toDb } from './clock.js';
import { HttpError, randomString, sha256Hex } from './util.js';

// ---------------------------------------------------------------- приложения и роли

export const APPS = {
  ACCESS: {
    admin: ['owner', 'admin'],
    waiter: ['owner', 'admin', 'waiter'],
    cashier: ['owner', 'admin', 'cashier'],
    kitchen: ['owner', 'admin', 'cook'],
    kassa: ['owner', 'admin', 'seller'],
  },
  NAMES: {
    admin: 'админка ресторана',
    waiter: 'приложение официанта',
    cashier: 'приложение кассира',
    kitchen: 'экран кухни',
    kassa: 'касса и склад',
  },
  ROLE_NAMES: {
    owner: 'Владелец', admin: 'Администратор', waiter: 'Официант', cashier: 'Кассир', cook: 'Повар', seller: 'Продавец',
  },
  allows: (app, role) => (APPS.ACCESS[app] || []).includes(role),
  home: (role) => ({ owner: 'admin', admin: 'admin', waiter: 'waiter', cashier: 'cashier', cook: 'kitchen' })[role] || 'kassa',
  url: (app) => (app === 'kassa' ? '/kassa/' : `/${app}`),
};

export const ROLES = ['owner', 'seller', 'admin', 'waiter', 'cashier', 'cook'];

// ---------------------------------------------------------------- PIN

const COMMON = ['1212', '1122', '2580', '0852', '6969', '1004', '2000', '1010', '2001', '1313', '7777777', '121212', '112233', '123123', '654321', '696969'];

export function isWeakPin(pin) {
  if (COMMON.includes(pin) || new Set(pin).size === 1) return true;
  let up = true;
  let down = true;
  for (let i = 1; i < pin.length; i++) {
    const d = +pin[i] - +pin[i - 1];
    up = up && d === 1;
    down = down && d === -1;
  }
  return up || down;
}

/** Правило KassaPin: сообщение об ошибке или null. */
export const kassaPin = {
  custom(value) {
    const pin = value !== null && typeof value === 'object' ? 'Array' : value === true ? '1' : value === false || value === null ? '' : String(value);
    if (!/^\d{4,6}$/.test(pin)) return 'PIN — от 4 до 6 цифр';
    if (isWeakPin(pin)) return 'PIN слишком простой: не используйте одинаковые цифры, цифры подряд (1234, 4321) и частые комбинации';
    return null;
  },
};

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

/** Hash::check: PBKDF2 (воркер) или bcrypt (PIN, перенесённые из Laravel). */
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

// ---------------------------------------------------------------- токены

/** Bearer-токен как Request::bearerToken(). */
export function bearerToken(request) {
  const header = request.headers.get('Authorization') || '';
  const pos = header.toLowerCase().lastIndexOf('bearer ');
  if (pos < 0) return null;
  let t = header.slice(pos + 7);
  if (t.includes(',')) t = t.slice(0, t.indexOf(','));
  return t;
}

/** Token::issue — открытое значение уходит клиенту, в базе только sha256. */
export async function issueToken(ctx, employee, store) {
  const plain = randomString(48);
  const now = ctx.clock.now();
  await ctx.db.run(
    `INSERT INTO kassa_tokens (employee_id, store_id, token_hash, last_used_at, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    employee.id, store.id, await sha256Hex(plain), toDb(now), toDb(now + ctx.cfg.tokenTtlDays * 86400000), toDb(now), toDb(now),
  );
  return plain;
}

/** AuthenticateKassa: сотрудник, его магазин и токен; иначе 401. */
export async function authenticate(ctx, request) {
  const plain = bearerToken(request);
  const now = ctx.clock.now();
  let token = null;
  let employee = null;
  if (plain) {
    token = await ctx.db.first('SELECT * FROM kassa_tokens WHERE token_hash = ? AND expires_at > ? LIMIT 1', await sha256Hex(plain), toDb(now));
    if (token) employee = await ctx.db.first('SELECT * FROM kassa_employees WHERE id = ?', token.employee_id);
  }
  if (!employee || !employee.active) throw new HttpError(401, 'Войдите в кассу заново');

  const isOwner = employee.role === 'owner';
  const storeId = isOwner ? token.store_id : employee.store_id;
  let store = storeId ? await ctx.db.first('SELECT * FROM kassa_stores WHERE id = ?', storeId) : null;
  if (!store && isOwner) store = await ctx.db.first('SELECT * FROM kassa_stores ORDER BY id LIMIT 1');
  if (!store) throw new HttpError(401, 'Магазин не найден — войдите в кассу заново');

  const sets = [];
  const params = [];
  if (token.store_id !== store.id) {
    sets.push('store_id = ?');
    params.push(store.id);
    token.store_id = store.id;
  }
  const last = fromDb(token.last_used_at);
  if (!last || last < now - 60000) {
    sets.push('last_used_at = ?', 'expires_at = ?');
    params.push(toDb(now), toDb(now + ctx.cfg.tokenTtlDays * 86400000));
  }
  if (sets.length) {
    sets.push('updated_at = ?');
    params.push(toDb(now));
    await ctx.db.run(`UPDATE kassa_tokens SET ${sets.join(', ')} WHERE id = ?`, ...params, token.id);
  }
  return { token, employee, store };
}

/** EnsureKassaApp:kassa. */
export function ensureApp(employee, app = 'kassa') {
  if (!employee || !APPS.allows(app, employee.role)) {
    const home = APPS.home(String(employee?.role ?? ''));
    throw new HttpError(403, `Нет доступа: ${APPS.NAMES[app]} не для роли «${APPS.ROLE_NAMES[employee?.role] ?? '—'}». Ваш интерфейс — ${APPS.url(home)}`, { home: APPS.url(home) });
  }
}

/** EnsureKassaOwner. */
export function ensureOwner(employee) {
  if (!employee || employee.role !== 'owner') throw new HttpError(403, 'Это доступно только владельцу магазина');
}

// ---------------------------------------------------------------- блокировка PIN (RateLimiter Laravel)

/**
 * Счётчик неверных PIN в таблице cache (как database-кэш Laravel): окно 15 минут от первой ошибки,
 * ключ «kassa-pin:{id}» и «kassa-pin:{id}:timer» со временем снятия блокировки.
 */
export const pinLimiter = {
  async tooManyAttempts(db, key, max, nowSec) {
    const rows = await db.all('SELECT key, value FROM cache WHERE key IN (?, ?) AND expiration > ?', key, `${key}:timer`, nowSec);
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    if (+(map[key] ?? 0) >= max) {
      if (map[`${key}:timer`] !== undefined) return true;
      await db.run('DELETE FROM cache WHERE key = ?', key);
    }
    return false;
  },

  async availableIn(db, key, nowSec) {
    const v = await db.value('SELECT value FROM cache WHERE key = ? AND expiration > ?', `${key}:timer`, nowSec);
    return Math.max(0, +(v ?? 0) - nowSec);
  },

  async hit(db, key, decay, nowSec) {
    await db.batch([
      db.stmt('DELETE FROM cache WHERE key IN (?, ?) AND expiration <= ?', key, `${key}:timer`, nowSec),
      db.stmt('INSERT OR IGNORE INTO cache (key, value, expiration) VALUES (?, ?, ?)', `${key}:timer`, String(nowSec + decay), nowSec + decay),
      db.stmt('INSERT OR IGNORE INTO cache (key, value, expiration) VALUES (?, ?, ?)', key, '0', nowSec + decay),
      db.stmt("UPDATE cache SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = ?", key),
    ]);
  },

  async clear(db, key) {
    await db.run('DELETE FROM cache WHERE key IN (?, ?)', key, `${key}:timer`);
  },
};
