// Cloudflare Worker «Кассы и склада»: API /api/kassa (то же, что у серверной версии на Laravel) и страницы из public/.
// Данные — в D1 (binding DB). Установочный код — секрет KASSA_SETUP_CODE (wrangler secret), в коде и логах его нет.

import { PinGuard } from '../../shared/pin.js';
import { handleApi } from './api.js';
import { Clock } from './clock.js';
import { Db } from './db.js';
import * as demo from './demo.js';
import { HttpError, ValidationError, sha256Hex } from './util.js';

const MAX_BODY = 2 * 1024 * 1024;

/** Группы лимитов запросов (те же, что в Laravel) → привязки Workers Rate Limiting из wrangler.jsonc. */
const LIMITERS = { 'kassa-public': 'LIMIT_PUBLIC', 'kassa-setup': 'LIMIT_SETUP', 'kassa-login': 'LIMIT_LOGIN', 'kassa-api': 'LIMIT_API' };

const TRUE = ['1', 'true', 'on', 'yes'];

/** Путь без «/» в конце; пустой — по умолчанию: страницы и API живут в разных папках, корень не подходит. */
const cleanBase = (v, def) => {
  const s = String(v ?? '').trim().replace(/^\/+|\/+$/g, '');
  return s ? `/${s}` : def;
};

export function config(env) {
  const appEnv = String(env.APP_ENV || 'production');
  const production = appEnv === 'production';
  const demoEnabled = TRUE.includes(String(env.KASSA_DEMO_ENABLED ?? '').trim().toLowerCase());
  const ttl = parseInt(env.KASSA_TOKEN_TTL_DAYS ?? '30', 10);
  return {
    production,
    demoAllowed: demoEnabled && !production,
    // Установочный код — секрет KASSA_SETUP_CODE; INSTALL_SECRET — тот же ключ прежнего воркера kassa.
    setupCode: [env.KASSA_SETUP_CODE, env.INSTALL_SECRET].find((v) => typeof v === 'string' && v !== '') ?? '',
    tokenTtlDays: Number.isFinite(ttl) ? ttl : 30,
    tz: String(env.KASSA_TIMEZONE || 'Asia/Tashkent'),
    base: cleanBase(env.KASSA_BASE, '/kassa'),
    apiBase: cleanBase(env.KASSA_API_BASE, '/api/kassa'),
    injectApi: TRUE.includes(String(env.KASSA_INJECT_API ?? '').trim().toLowerCase()),
    appId: env.KASSA_APP_ID ? String(env.KASSA_APP_ID) : null,
  };
}

// ---------------------------------------------------------------- заголовки безопасности

const FONTS_CSS = 'https://fonts.googleapis.com';
const FONTS = 'https://fonts.gstatic.com';

function uiCsp(scriptHash) {
  return [
    "default-src 'self'",
    `script-src 'self'${scriptHash ? ` '${scriptHash}'` : ''}`,
    `style-src 'self' 'unsafe-inline' ${FONTS_CSS}`,
    `font-src 'self' ${FONTS}`,
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    `connect-src 'self' ${FONTS_CSS} ${FONTS}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
    "frame-ancestors 'self'",
  ].join('; ');
}

const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

function secure(headers, kind, scriptHash) {
  headers.set('Content-Security-Policy', kind === 'api' ? API_CSP : uiCsp(scriptHash));
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('X-Frame-Options', kind === 'api' ? 'DENY' : 'SAMEORIGIN');
  headers.set('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), payment=(), usb=()');
  headers.set('Strict-Transport-Security', 'max-age=31536000');
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  if (kind === 'api') headers.set('Cache-Control', 'no-store, private');
  return headers;
}

const withHeaders = (res, kind, scriptHash) => {
  const out = new Response(res.body, res);
  secure(out.headers, kind, scriptHash);
  return out;
};

function jsonResponse(body, status, headers, head) {
  const h = new Headers(headers || {});
  let text = '';
  if (typeof body === 'string') {
    text = body;
  } else {
    text = JSON.stringify(body);
    h.set('Content-Type', 'application/json');
  }
  return new Response(head || status === 204 ? null : text, { status, headers: secure(h, 'api') });
}

// ---------------------------------------------------------------- разбор запроса как в Laravel

/** parse_str PHP: «a[]=1&a[]=2», «a[b]=c»; точки и пробелы в имени верхнего уровня → «_». */
export function parseQuery(search) {
  const out = {};
  const s = search.startsWith('?') ? search.slice(1) : search;
  if (!s) return out;
  for (const part of s.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const decode = (x) => {
      try {
        return decodeURIComponent(x.replace(/\+/g, ' '));
      } catch {
        return x;
      }
    };
    const rawKey = decode(eq < 0 ? part : part.slice(0, eq));
    const value = eq < 0 ? '' : decode(part.slice(eq + 1));
    const m = /^([^[]*)((?:\[[^\]]*\])*)/.exec(rawKey);
    let name = m[1].replace(/[ .]/g, '_');
    if (name === '') continue;
    const subs = [...m[2].matchAll(/\[([^\]]*)\]/g)].map((x) => x[1]);
    if (!subs.length) {
      out[name] = value;
      continue;
    }
    let node = out;
    for (let i = 0; i < subs.length; i++) {
      if (typeof node[name] !== 'object' || node[name] === null) node[name] = {};
      const target = node[name];
      let key = subs[i];
      if (key === '') key = String(Object.keys(target).filter((k) => /^\d+$/.test(k)).reduce((a, k) => Math.max(a, +k + 1), 0));
      if (i === subs.length - 1) target[key] = value;
      node = target;
      name = key;
    }
  }
  return listify(out);
}

/** Объекты с ключами 0..n-1 → массивы (как массивы PHP с последовательными ключами). */
function listify(v) {
  if (Array.isArray(v)) return v.map(listify);
  if (v && typeof v === 'object') {
    const keys = Object.keys(v);
    const out = {};
    for (const k of keys) out[k] = listify(v[k]);
    if (keys.length && keys.every((k, i) => k === String(i))) return keys.map((k) => out[k]);
    return out;
  }
  return v;
}

const TRIM = /^[\s﻿​‎]+|[\s﻿​‎]+$/gu;

/** TrimStrings + ConvertEmptyStringsToNull (рекурсивно). */
export function normalize(v) {
  if (typeof v === 'string') {
    const t = v.replace(TRIM, '');
    return t === '' ? null : t;
  }
  if (Array.isArray(v)) return v.map(normalize);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = normalize(x);
    return out;
  }
  return v;
}

async function readInput(request, query) {
  const type = (request.headers.get('Content-Type') || '').toLowerCase();
  if (request.method === 'GET' || request.method === 'HEAD') return { ...query };
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > MAX_BODY) throw new HttpError(413, 'Content Too Large');
  const text = request.body ? await request.text() : '';
  if (text.length > MAX_BODY) throw new HttpError(413, 'Content Too Large');
  let source = {};
  if (type.includes('/json') || type.includes('+json')) {
    let parsed = null;
    try {
      parsed = text === '' ? null : JSON.parse(text);
    } catch {
      parsed = null;
    }
    if (parsed && typeof parsed === 'object') source = Array.isArray(parsed) ? { ...parsed } : parsed;
    source = normalize(source);
  } else if (type.startsWith('application/x-www-form-urlencoded')) {
    source = normalize(parseQuery(text));
  }
  // $request->all(): тело + строка запроса, при совпадении ключей побеждает тело
  return { ...query, ...source };
}

// ---------------------------------------------------------------- API

function rateLimiter(env) {
  return async (group, key) => {
    const binding = env[LIMITERS[group]];
    if (!binding || typeof binding.limit !== 'function') return true;
    const { success } = await binding.limit({ key: await sha256Hex(key) });
    return success;
  };
}

async function api(request, env, cfg, url, sub) {
  const head = request.method === 'HEAD';
  const query = normalize(parseQuery(url.search));
  const db = new Db(env.DB);
  const clock = new Clock(cfg.tz);
  const ctx = {
    env,
    cfg,
    db,
    clock,
    guard: new PinGuard(db, request, clock.now(), cfg.apiBase),
    ip: request.headers.get('CF-Connecting-IP') || '127.0.0.1',
    store: null,
    employee: null,
    token: null,
  };
  try {
    const input = await readInput(request, query);
    const res = await handleApi(ctx, { method: request.method, query, input, raw: request }, sub, url.pathname.replace(/^\/+/, ''), rateLimiter(env));
    return jsonResponse(res.body, res.status, res.headers, head);
  } catch (e) {
    if (e instanceof ValidationError) {
      return jsonResponse({ message: e.summary(), errors: e.errors }, 422, null, head);
    }
    if (e instanceof HttpError) {
      return jsonResponse({ message: e.message, ...(e.extra || {}) }, e.status, e.headers, head);
    }
    // Как Laravel без APP_DEBUG: подробности — только в журнал воркера (без данных запроса).
    console.error('kassa api error', request.method, url.pathname, e && e.name, String((e && e.message) || e).slice(0, 300));
    return jsonResponse({ message: 'Server Error' }, 500, null, head);
  }
}

// ---------------------------------------------------------------- клиент (public/)

/**
 * Скрипт, который в демо направляет клиента на API демо (у клиента это window.KASSA_API). Путь — без домена:
 * сайт проксирует воркер (ablazov.org → *.workers.dev), и API должен остаться на адресе самой страницы.
 */
async function apiScript(cfg) {
  const code = `window.KASSA_API=${JSON.stringify(cfg.apiBase)};`;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code));
  const hash = `sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}`;
  return { code, hash };
}

async function asset(request, env, cfg, url, path) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: secure(new Headers({ Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' }), 'ui') });
  }
  const file = path === '/' ? '/index.html' : path;
  const headers = new Headers();
  for (const h of ['If-None-Match', 'If-Modified-Since', 'Range']) {
    const v = request.headers.get(h);
    if (v) headers.set(h, v);
  }
  // В демо клиент получает другой адрес API — тогда копия index.html меняется, и проверка ETag не нужна
  const html = file === '/index.html';
  if (html && cfg.injectApi) headers.delete('If-None-Match');
  const res = await env.ASSETS.fetch(new Request(new URL(file, url.origin), { method: request.method, headers }));
  if (res.status === 404) {
    return new Response('Not Found', { status: 404, headers: secure(new Headers({ 'Content-Type': 'text/plain; charset=utf-8' }), 'ui') });
  }
  if (html && cfg.injectApi && res.status === 200) {
    const { code, hash } = await apiScript(cfg);
    const out = new HTMLRewriter()
      .on('head', { element: (el) => el.prepend(`<script>${code}</script>`, { html: true }) })
      .transform(res);
    const final = withHeaders(out, 'ui', hash);
    final.headers.delete('ETag');
    final.headers.delete('Content-Length');
    final.headers.set('Cache-Control', 'no-cache');
    return final;
  }
  if (file === '/manifest.webmanifest' && cfg.appId && res.status === 200) {
    const manifest = await res.json();
    manifest.id = cfg.appId;
    const h = new Headers(res.headers);
    h.delete('ETag');
    h.delete('Content-Length');
    return new Response(request.method === 'HEAD' ? null : JSON.stringify(manifest, null, 2), { status: 200, headers: secure(h, 'ui') });
  }
  return withHeaders(res, 'ui');
}

// ---------------------------------------------------------------- точка входа

export default {
  async fetch(request, env) {
    const cfg = config(env);
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === cfg.apiBase || path.startsWith(`${cfg.apiBase}/`)) {
      return api(request, env, cfg, url, path.slice(cfg.apiBase.length) || '/');
    }
    if (path === cfg.base || path === '/') {
      return new Response(null, { status: path === '/' ? 302 : 301, headers: secure(new Headers({ Location: `${cfg.base}/${url.search}` }), 'ui') });
    }
    if (path.startsWith(`${cfg.base}/`)) {
      return asset(request, env, cfg, url, path.slice(cfg.base.length));
    }
    return new Response('Not Found', { status: 404, headers: secure(new Headers({ 'Content-Type': 'text/plain; charset=utf-8' }), 'ui') });
  },

  /** Демо: каждую ночь — свежие демо-магазины (как kassa:demo), чтобы посетители всегда видели полный набор. */
  async scheduled(event, env, ctx) {
    const cfg = config(env);
    if (!cfg.demoAllowed) return;
    const run = demo.load({ cfg, db: new Db(env.DB), clock: new Clock(cfg.tz), store: null });
    ctx.waitUntil(run);
    await run;
  },
};
