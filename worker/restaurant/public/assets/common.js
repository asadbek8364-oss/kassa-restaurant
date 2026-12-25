/*
 * Общее для приложений ресторана (/admin, /waiter, /cashier, /kitchen): запросы к /api/restaurant с токеном,
 * вход по PIN (роль определяет приложение), диалоги и «шторки», уведомления, сдержанные анимации (переходы экранов,
 * появление и перестановка карточек, подсветка смены статуса; при prefers-reduced-motion — без движения),
 * чек (экран и печать из браузера), звук (WebAudio), service worker.
 * Без библиотек и внешних файлов — работает в локальной сети без интернета.
 *
 * Демо-версия (demo/): если перед этим файлом подключён эмулятор сервера (window.RESTAURANT_DEMO),
 * запросы идут в него, а не на сервер, адреса приложений и ресурсов — относительные.
 *
 * Версия для Cloudflare Workers (папка worker/) работает на этих же файлах; её страницы помечены
 * <body data-edition="worker">. Приложения могут жить под префиксом пути (/projects/restaurant/admin/) — он
 * выводится из адреса страницы; PIN вводят системной клавиатурой устройства; «Касса и склад» там — отдельная
 * установка со своей базой, ссылок на неё нет.
 */
'use strict';
(function () {
  const R = (window.R = {});
  R.app = document.body.dataset.app;
  R.demo = window.RESTAURANT_DEMO || null;
  R.worker = document.body.dataset.edition === 'worker';
  const PREFIX = R.worker ? location.pathname.slice(0, Math.max(0, location.pathname.indexOf('/' + R.app + '/'))) : '';
  const API = PREFIX + '/api/restaurant';
  const KEY = 'restoran:';
  R.me = null;
  // Вход сотрудника. На общем устройстве люди сменяют друг друга без перезагрузки страницы, поэтому приложение
  // вешает слушатели один раз, а в R.onStop гасит таймеры и забывает данные того, кто вышел.
  // Номер входа отличает ответы на его запросы, которые пришли уже после выхода.
  let session = 0;
  R.onStop = null;
  const appUrl = (app) => PREFIX + '/' + app + (R.worker ? '/' : '');
  R.urls = Object.assign({ admin: appUrl('admin'), waiter: appUrl('waiter'), cashier: appUrl('cashier'), kitchen: appUrl('kitchen'), kassa: '/kassa/' }, R.demo ? R.demo.urls : {});
  R.assets = R.demo ? R.demo.assets : R.worker ? PREFIX + '/assets/' : '/restaurant/';

  // ---------------------------------------------------------------- хранилище устройства
  R.local = {
    get(key, fallback = null) {
      try { const v = localStorage.getItem(KEY + key); return v === null ? fallback : JSON.parse(v); } catch (e) { return fallback; }
    },
    set(key, value) { try { localStorage.setItem(KEY + key, JSON.stringify(value)); } catch (e) { /* хранилище недоступно */ } },
    del(key) { try { localStorage.removeItem(KEY + key); } catch (e) { /* */ } },
  };
  const tokenKey = (app) => (app || R.app) + ':token';
  R.token = () => R.local.get(tokenKey());

  // ---------------------------------------------------------------- HTML с экранированием
  class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
  R.raw = (s) => new Raw(String(s));
  R.esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const val = (v) => (v instanceof Raw ? v.s : Array.isArray(v) ? v.map(val).join('') : v === null || v === undefined || v === false ? '' : R.esc(v));
  R.html = (strings, ...values) => new Raw(strings.reduce((out, s, i) => out + s + (i < values.length ? val(values[i]) : ''), ''));
  R.$ = (sel, root = document) => root.querySelector(sel);
  R.$$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  R.set = (el, content) => { if (el) el.innerHTML = val(content); };

  // ---------------------------------------------------------------- форматы
  R.money = (n) => Math.round(Number(n) || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  R.sum = (n) => R.money(n) + ' сум';
  const pad = (n) => String(n).padStart(2, '0');
  // Время приходит с сервера в часовом поясе ресторана (ISO со смещением) — показываем его как есть,
  // независимо от настроек часового пояса устройства.
  R.tz = null;
  R.time = (iso) => (iso ? String(iso).slice(11, 16) : '');
  R.date = (iso) => (iso ? String(iso).slice(8, 10) + '.' + String(iso).slice(5, 7) + '.' + String(iso).slice(0, 4) : '');
  R.dateTime = (iso) => (iso ? R.date(iso) + ' ' + R.time(iso) : '');
  R.ymd = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const zoned = (opts, locale) => { try { return new Intl.DateTimeFormat(locale, Object.assign({ timeZone: R.tz || undefined }, opts)); } catch (e) { return new Intl.DateTimeFormat(locale, opts); } };
  // «сегодня» ресторана (YYYY-MM-DD), со сдвигом в днях
  R.today = (shiftDays = 0) => zoned({ year: 'numeric', month: '2-digit', day: '2-digit' }, 'en-CA').format(new Date(Date.now() + R.skew + shiftDays * 864e5));
  R.clock = () => zoned({ hour: '2-digit', minute: '2-digit', hour12: false }, 'ru-RU').format(new Date(Date.now() + R.skew));
  R.initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  R.firstName = (name) => String(name || '').trim().split(/\s+/)[0] || '';
  R.plural = (n, one, few, many) => {
    const a = Math.abs(n) % 100; const b = a % 10;
    return a > 10 && a < 20 ? many : b > 1 && b < 5 ? few : b === 1 ? one : many;
  };
  R.uuid = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = (Math.random() * 16) | 0; return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16); }));
  // разница часов устройства и сервера — таймеры кухни считаются по серверному времени
  R.skew = 0;
  R.syncClock = (serverIso) => { if (serverIso) R.skew = new Date(serverIso).getTime() - Date.now(); };
  R.now = () => Date.now() + R.skew;
  R.elapsed = (iso) => (iso ? Math.max(0, Math.floor((R.now() - new Date(iso).getTime()) / 1000)) : 0);
  R.mmss = (sec) => { const m = Math.floor(sec / 60); return m >= 60 ? Math.floor(m / 60) + ':' + pad(m % 60) + ':' + pad(sec % 60) : m + ':' + pad(sec % 60); };
  R.ago = (iso) => { const m = Math.floor(R.elapsed(iso) / 60); return m < 1 ? 'только что' : m < 60 ? m + ' мин' : Math.floor(m / 60) + ' ч ' + (m % 60) + ' мин'; };
  R.STATUS = { new: 'Новый', cooking: 'Готовится', ready: 'Готово', served: 'Подано', paid: 'Оплачен', cancelled: 'Отменён' };
  R.ITEM_STATUS = { new: 'Новое', cooking: 'Готовится', ready: 'Готово', served: 'Подано', cancelled: 'Отменено' };
  R.ROLE = { owner: 'Владелец', admin: 'Администратор', waiter: 'Официант', cashier: 'Кассир', cook: 'Повар', seller: 'Продавец' };
  // статус заказа словами: у навынос «подано» — «выдан»
  R.statusName = (o) => (o.type === 'takeaway' && o.status === 'served' ? 'Выдан' : R.STATUS[o.status] || o.status);
  R.place = (o) => o.place || (o.type === 'takeaway' ? 'Навынос' : 'Стол ' + o.table_name);

  // ---------------------------------------------------------------- движение
  // Сдержанно: переход экрана — fade/slide 220 мс, новые карточки появляются мягко, остальные плавно сдвигаются
  // на новое место (FLIP), смена статуса подсвечивается. При prefers-reduced-motion всё мгновенно.
  const reduceQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  R.still = () => !!(reduceQuery && reduceQuery.matches);
  const EASE = 'cubic-bezier(.2,.8,.2,1)';
  const restart = (el, cls) => {
    if (!el) return;
    el.classList.remove(cls);
    void el.offsetWidth; // новый кадр — анимация начнётся заново
    el.classList.add(cls);
    el.addEventListener('animationend', () => el.classList.remove(cls), { once: true });
  };
  R.restart = restart;
  // переход между экранами: вперёд — подъём с затуханием, назад — только затухание
  R.enter = (el, back = false) => { if (!R.still()) restart(el, back ? 'view-back' : 'view-enter'); };

  /**
   * Отрисовать список с ключами (data-key) и плавными изменениями:
   *  - элементы, которые остались, едут со старого места на новое (FLIP; opts.flip);
   *  - новые появляются мягко (класс is-new), кроме первой отрисовки;
   *  - у кого изменился data-sig (статус) — короткая подсветка (is-changed);
   *  - ушедшие тихо гаснут на старом месте (opts.leave).
   */
  R.keyed = (root, content, opts = {}) => {
    if (!root) return;
    const sel = opts.selector || '[data-key]';
    const before = new Map();
    R.$$(sel, root).forEach((el) => before.set(el.dataset.key, { el, rect: el.getBoundingClientRect(), sig: el.dataset.sig }));
    const first = !root.dataset.keyed;
    R.set(root, content);
    root.dataset.keyed = '1';
    if (first || R.still()) return;
    const seen = new Set();
    R.$$(sel, root).forEach((el) => {
      const key = el.dataset.key;
      seen.add(key);
      const was = before.get(key);
      if (!was) { el.classList.add('is-new'); el.addEventListener('animationend', () => el.classList.remove('is-new'), { once: true }); return; }
      if (opts.changed !== false && was.sig !== undefined && was.sig !== el.dataset.sig) restart(el, 'is-changed');
      if (opts.flip && el.animate) {
        const now = el.getBoundingClientRect();
        const dx = was.rect.left - now.left;
        const dy = was.rect.top - now.top;
        if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
          el.animate([{ transform: 'translate(' + dx + 'px,' + dy + 'px)' }, { transform: 'none' }], { duration: 320, easing: EASE });
        }
      }
    });
    if (opts.leave) {
      before.forEach((was, key) => {
        if (seen.has(key) || !was.el.animate || !was.rect.width) return;
        const ghost = was.el;
        Object.assign(ghost.style, { position: 'fixed', left: was.rect.left + 'px', top: was.rect.top + 'px', width: was.rect.width + 'px', height: was.rect.height + 'px', margin: '0', zIndex: 5, pointerEvents: 'none' });
        document.body.appendChild(ghost);
        ghost.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.97)' }], { duration: 220, easing: 'ease-out', fill: 'forwards' })
          .finished.then(() => ghost.remove(), () => ghost.remove());
      });
    }
  };

  // ---------------------------------------------------------------- API
  class ApiError extends Error {
    constructor(message, status, data) { super(message); this.status = status; this.data = data; }
  }
  R.ApiError = ApiError;
  R.online = true;
  R.onNetwork = null;
  const setOnline = (ok) => { if (R.online !== ok) { R.online = ok; if (R.onNetwork) R.onNetwork(ok); } };

  // запрос к серверу (или к эмулятору демо-версии) → { status, data }
  async function send(method, url, body, token, timeout) {
    if (R.demo) return R.demo.request(method, url, body, token);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout || 15000);
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = 'Bearer ' + token;
    try {
      const res = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, signal: ctrl.signal, cache: 'no-store' });
      let data = null;
      try { data = await res.json(); } catch (e) { /* пустой ответ */ }
      return { status: res.status, data };
    } finally {
      clearTimeout(timer);
    }
  }

  R.api = async (method, path, body, opts = {}) => {
    const token = opts.token !== undefined ? opts.token : R.token();
    const started = session;
    const ensureSame = () => { if (!opts.public && started !== session) throw new ApiError('Сотрудник уже вышел', 401); };
    let status;
    let data;
    try {
      ({ status, data } = await send(method, (opts.base ? PREFIX + opts.base : API) + path, body, token, opts.timeout));
    } catch (e) {
      ensureSame();
      setOnline(false);
      throw new ApiError('Нет связи с сервером ресторана — проверьте Wi-Fi', 0);
    }
    ensureSame();
    setOnline(true);
    if (status === 401 && !opts.public) {
      R.local.del(tokenKey());
      R.showLogin('Войдите заново');
      throw new ApiError((data && data.message) || 'Войдите заново', 401, data);
    }
    if (status >= 400) {
      const first = data && data.errors ? Object.values(data.errors).flat()[0] : null;
      throw new ApiError(first || (data && data.message) || 'Ошибка сервера (' + status + ')', status, data);
    }
    return data;
  };
  // демо: данные общие для вкладок — изменение в соседней вкладке сразу обновляет экран (R.live задаёт приложение)
  R.live = null;
  if (R.demo) {
    window.addEventListener('storage', (ev) => { if (ev.key === R.demo.key && R.live && R.me) R.live(); });
  }

  // ---------------------------------------------------------------- уведомления и диалоги
  let toastTimer = null;
  R.toast = (message, kind = '') => {
    const el = R.$('#toast');
    if (!el) return;
    el.textContent = message;
    el.className = 'toast show' + (kind ? ' ' + kind : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = 'toast'; }, kind === 'bad' ? 5200 : 2800);
  };
  R.fail = (e) => { if (e && e.status !== 401) R.toast((e && e.message) || 'Ошибка', 'bad'); };

  let modalClose = null;
  let modalTimer = null;
  // диалог; opts.sheet — на телефоне «шторка» снизу; opts.keep — обновить содержимое открытого диалога без анимации
  R.modal = (content, opts = {}) => {
    const layer = R.$('#modal');
    const box = R.$('#modal-box');
    const reopen = !layer.hidden && !layer.classList.contains('closing');
    clearTimeout(modalTimer);
    layer.classList.remove('closing');
    layer.classList.toggle('sheet-layer', !!opts.sheet);
    box.className = 'modal' + (opts.wide ? ' wide' : '') + (opts.sheet ? ' sheet' : '');
    if (reopen && opts.keep) box.style.animation = 'none';
    else box.style.animation = '';
    const scroll = reopen && opts.keep ? box.scrollTop : 0;
    R.set(box, R.html`<button class="modal-x" data-act="modalClose" aria-label="Закрыть">×</button>${content}`);
    box.scrollTop = scroll;
    layer.hidden = false;
    modalClose = opts.onClose || null;
    const focus = box.querySelector('[autofocus]') || box.querySelector('input, select, textarea');
    if (focus && opts.focus !== false && !(reopen && opts.keep)) setTimeout(() => focus.focus(), 30);
    return box;
  };
  R.closeModal = () => {
    const layer = R.$('#modal');
    if (!layer || layer.hidden || layer.classList.contains('closing')) return;
    const cb = modalClose;
    modalClose = null;
    const done = () => { layer.hidden = true; layer.classList.remove('closing', 'sheet-layer'); R.set(R.$('#modal-box'), ''); };
    if (R.still()) done();
    else { layer.classList.add('closing'); modalTimer = setTimeout(done, 170); }
    if (cb) cb();
  };
  R.confirm = (title, text, okLabel = 'Да', danger = false) => new Promise((resolve) => {
    let answered = false;
    const box = R.modal(R.html`<h2>${title}</h2>${text ? R.html`<p class="sub">${text}</p>` : ''}
      <div class="form-actions"><button class="btn" data-confirm="0">Отмена</button><button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-confirm="1" autofocus>${okLabel}</button></div>`,
    { onClose: () => { if (!answered) resolve(false); } });
    box.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-confirm]');
      if (!b) return;
      answered = true;
      R.closeModal();
      resolve(b.dataset.confirm === '1');
    });
  });
  // кнопка «занята», пока идёт запрос
  R.busy = async (btn, fn) => {
    if (btn && btn.disabled) return undefined;
    if (btn) { btn.disabled = true; btn.classList.add('busy'); }
    try { return await fn(); } finally { if (btn) { btn.disabled = false; btn.classList.remove('busy'); } }
  };
  R.formData = (form) => {
    const out = {};
    new FormData(form).forEach((v, k) => { out[k] = typeof v === 'string' ? v.trim() : v; });
    R.$$('input[type=checkbox]', form).forEach((c) => { if (c.name) out[c.name] = c.checked; });
    return out;
  };

  // делегирование действий: data-act="имя" → R.actions[имя](элемент, событие)
  R.actions = {
    modalClose: () => R.closeModal(),
  };
  document.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-act]');
    if (!el || el.disabled) return;
    const fn = R.actions[el.dataset.act];
    if (fn) { ev.preventDefault(); fn(el, ev); }
  });
  document.addEventListener('submit', (ev) => {
    const form = ev.target.closest('form[data-submit]');
    if (!form) return;
    ev.preventDefault();
    const fn = R.actions[form.dataset.submit];
    if (fn) fn(form, ev);
  });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') R.closeModal(); });

  // ---------------------------------------------------------------- чек: тот же документ, что печатает ESC/POS
  R.receiptHtml = (doc) => {
    const width = (doc && doc.width) || 48;
    const lines = (doc && doc.lines) || [];
    const out = lines.map((l) => {
      if (l.t === 'rule') return R.html`<div class="rl rule">${(l.char || '-').repeat(width)}</div>`;
      if (l.t === 'feed') return R.html`<div class="feed"></div>`;
      const cls = ['rl', l.size === 'l' ? 'l' : l.size === 't' ? 't' : '', l.bold ? 'b' : '', l.invert ? 'inv' : '',
        l.align === 'center' ? 'c' : l.align === 'right' ? 'r' : ''].filter(Boolean).join(' ');
      if (l.t === 'row') return R.html`<div class="${cls} rrow"><span>${l.left}</span><span>${l.right}</span></div>`;
      return R.html`<div class="${cls}">${l.text}</div>`;
    });
    return R.html`<div class="receipt">${out}</div>`;
  };
  // печать из браузера: чек в скрытом фрейме + window.print() (в Chrome с --kiosk-printing — без диалога)
  R.printDoc = (doc) => new Promise((resolve) => {
    const frame = R.$('#print-frame');
    const css = `@page{size:80mm auto;margin:2mm}body{margin:0;background:#fff}
      .receipt{font-family:ui-monospace,Menlo,Consolas,"Liberation Mono",monospace;font-size:12px;line-height:1.3;color:#000;width:76mm}
      .rl{white-space:pre-wrap;word-break:break-word}.c{text-align:center}.r{text-align:right}.b{font-weight:800}
      .t{font-size:1.45em}.l{font-size:1.9em;line-height:1.1}.inv{background:#000;color:#fff;padding:0 3px;-webkit-print-color-adjust:exact;print-color-adjust:exact}
      .rrow{display:flex;justify-content:space-between;gap:8px}.rrow span:last-child{white-space:nowrap}.rule{overflow:hidden;white-space:nowrap}.feed{height:1em}`;
    frame.srcdoc = '<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Чек</title><style>' + css + '</style></head><body>' + R.receiptHtml(doc) + '</body></html>';
    frame.onload = () => {
      try {
        frame.contentWindow.focus();
        frame.contentWindow.print();
      } catch (e) { R.toast('Браузер не дал напечатать чек', 'bad'); }
      setTimeout(resolve, 500);
    };
  });

  // ---------------------------------------------------------------- звук (WebAudio, без файлов)
  let audio = null;
  R.unlockAudio = () => {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === 'suspended') audio.resume();
      return true;
    } catch (e) { return false; }
  };
  R.audioReady = () => !!audio && audio.state === 'running';
  R.beep = (kind = 'new') => {
    if (!audio) return;
    const notes = kind === 'new' ? [[880, 0], [1175, 0.16], [1568, 0.32]] : kind === 'ready' ? [[1046, 0], [1318, 0.14]] : [[440, 0], [330, 0.2]];
    const t0 = audio.currentTime + 0.02;
    notes.forEach(([freq, at]) => {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t0 + at);
      gain.gain.exponentialRampToValueAtTime(0.45, t0 + at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.3);
      osc.connect(gain).connect(audio.destination);
      osc.start(t0 + at);
      osc.stop(t0 + at + 0.32);
    });
  };

  // экран не гаснет (кухня, официант) — только в защищённом контексте
  let wake = null;
  R.keepAwake = async () => {
    try { if ('wakeLock' in navigator && document.visibilityState === 'visible') wake = await navigator.wakeLock.request('screen'); } catch (e) { /* не поддерживается */ }
  };
  const releaseAwake = () => { const lock = wake; wake = null; if (lock) lock.release().catch(() => { /* уже отпущен */ }); };
  document.addEventListener('visibilitychange', () => { if (wake !== null && document.visibilityState === 'visible') R.keepAwake(); });

  // ---------------------------------------------------------------- PWA
  R.registerSW = () => {
    if (!R.demo && 'serviceWorker' in navigator && window.isSecureContext) {
      navigator.serviceWorker.register(PREFIX + '/' + R.app + '/sw.js', { scope: PREFIX + '/' + R.app }).catch(() => { /* без офлайн-оболочки */ });
    }
  };

  // ---------------------------------------------------------------- вход по PIN
  const L = { options: null, pick: null, pin: '', error: '', storeId: R.local.get('store'), onReady: null, setup: false };
  const APP_TITLE = { admin: 'Админка ресторана', waiter: 'Официант', cashier: 'Кассир', kitchen: 'Кухня' };

  // конец входа: ответы на прежние запросы больше не нужны, приложение гасит таймеры и забывает данные сотрудника
  function stop() {
    session += 1;
    if (!R.me) return;
    R.me = null;
    releaseAwake();
    if (R.onStop) R.onStop();
  }

  R.showLogin = (message) => {
    stop();
    const shell = R.$('#shell');
    if (shell) shell.hidden = true;
    R.closeModal();
    L.pin = '';
    L.pick = null;
    L.error = message || '';
    R.$('#login').hidden = false;
    loadOptions();
  };

  async function loadOptions() {
    try {
      L.options = await R.api('GET', '/options?app=' + R.app + (L.storeId ? '&store_id=' + L.storeId : ''), undefined, { public: true, token: null });
      L.storeId = L.options.store.id; // null — ресторан ещё не создан мастером
      R.local.set('store', L.storeId);
    } catch (e) {
      L.options = null;
      L.error = e.message;
    }
    renderLogin();
  }

  function renderLogin() {
    const o = L.options;
    const box = R.$('#login');
    if (!o) {
      R.set(box, R.html`<div class="login-box card"><div class="login-head"><h1>${APP_TITLE[R.app]}</h1><p class="sub">${L.error || 'Загрузка…'}</p></div>
        <div class="form-actions" style="justify-content:center"><button class="btn btn-primary" data-act="loginRetry">Повторить</button></div></div>`);
      return;
    }
    if (o.needs_setup) { renderSetup(box, o); return; }
    const staff = o.employees || [];
    const picked = staff.find((e) => e.id === L.pick);
    R.set(box, R.html`<div class="login-box">
      <div class="login-head"><img src="${R.assets}icons/${R.app}.svg" alt=""><h1>${APP_TITLE[R.app]}</h1>
        <p class="sub">${o.store.name}${o.mode === 'online' ? ' · онлайн-сервер' : ''}</p></div>
      ${o.stores.length > 1 ? R.html`<div class="field" style="max-width:360px;margin:0 auto 14px"><label for="login-store">Ресторан</label>
        <select class="select" id="login-store" data-change="loginStore">${o.stores.map((s) => R.html`<option value="${s.id}"${R.raw(s.id === o.store.id ? ' selected' : '')}>${s.name}</option>`)}</select></div>` : ''}
      ${staff.length ? R.html`<div class="staff-grid">${staff.map((e) => R.html`<button class="staff-tile${e.id === L.pick ? ' on' : ''}" data-act="loginPick" data-id="${e.id}">
          <span class="avatar ${e.role}">${R.initials(e.name)}</span><span>${e.name}</span><span class="role">${e.role_name}</span></button>`)}</div>`
        : R.html`<div class="card empty">В этом ресторане нет сотрудников с доступом к этому приложению.<br>Администратор добавляет их в админке: /admin → Сотрудники.</div>`}
      ${picked ? (R.worker ? pinField(picked) : pinPad(picked)) : (L.error ? R.html`<div class="pin-error" style="text-align:center">${L.error}</div>` : '')}
      ${o.demo_hint ? R.html`<div class="demo-hint">${o.demo_hint}</div>` : ''}
      <div class="login-foot">Приложения ресторана: <a href="${R.urls.admin}">админка</a> · <a href="${R.urls.waiter}">официант</a> · <a href="${R.urls.cashier}">кассир</a> · <a href="${R.urls.kitchen}">кухня</a>${R.demo ? R.html` · <a href="${R.demo.urls.launcher}" target="_top">лаунчер демо-версии</a>` : ''}</div>
    </div>`);
    const field = R.$('#login-pin');
    if (field) field.focus();
  }

  // серверная версия: нарисованная цифровая панель
  const pinPad = (picked) => R.html`<div class="pin-box card"><div><b>${picked.name}</b> — введите PIN</div>
        <div class="pin-dots">${[0, 1, 2, 3, 4, 5].slice(0, Math.max(4, L.pin.length)).map((i) => R.html`<i class="${i < L.pin.length ? 'on' : ''}"></i>`)}</div>
        <div class="pin-pad">${['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '⌫'].map((d) => R.html`<button data-act="pinKey" data-key="${d}" aria-label="${d === '⌫' ? 'Стереть' : d === 'C' ? 'Очистить' : d}">${d}</button>`)}</div>
        <button class="btn btn-primary btn-block btn-lg" style="margin-top:12px" data-act="pinSubmit"${R.raw(L.pin.length < 4 ? ' disabled' : '')}>Войти</button>
        <div class="pin-error">${L.error}</div></div>`;
  // версия для Cloudflare: обычное поле, на телефоне и планшете открывается системная цифровая клавиатура
  const pinField = (picked) => R.html`<form class="pin-box card" data-submit="pinSubmit" autocomplete="off" novalidate>
        <label for="login-pin"><b>${picked.name}</b> — введите PIN</label>
        <input class="input pin-input" id="login-pin" name="pin" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="off" enterkeyhint="go" aria-describedby="login-pin-error">
        <button class="btn btn-primary btn-block btn-lg" style="margin-top:12px">Войти</button>
        <div class="pin-error" id="login-pin-error" role="alert">${L.error}</div></form>`;

  function renderSetup(box, o) {
    if (R.app !== 'admin') {
      R.set(box, R.html`<div class="login-box card"><div class="login-head"><h1>${APP_TITLE[R.app]}</h1>
        <p class="sub">Ресторан ещё не настроен. Откройте админку и создайте ресторан и администратора.</p></div>
        <div class="form-actions" style="justify-content:center"><a class="btn btn-primary" href="${R.urls.admin}">Открыть админку</a></div></div>`);
      return;
    }
    R.set(box, R.html`<div class="login-box card" style="max-width:520px">
      <div class="login-head"><img src="${R.assets}icons/admin.svg" alt=""><h1>Первая настройка</h1>
        <p class="sub">Создайте ресторан и владельца. Владелец входит по PIN и добавляет администраторов, официантов и поваров.</p></div>
      ${o.setup_ready ? R.html`<form data-submit="setup">
        ${o.setup_code_required ? R.html`<div class="field"><label for="su-code">Код установки</label><input class="input" id="su-code" name="setup_code" required autocomplete="off">
          <span class="hint">${o.setup_code_hint || 'Задан в KASSA_SETUP_CODE в файле .env на сервере'}</span></div>` : ''}
        <div class="field"><label for="su-name">Название ресторана</label><input class="input" id="su-name" name="store_name" required maxlength="60" placeholder="Ресторан «Навруз»"></div>
        <div class="field"><label for="su-owner">Ваше имя</label><input class="input" id="su-owner" name="owner_name" required maxlength="60"></div>
        <div class="field"><label for="su-pin">PIN (4–6 цифр)</label><input class="input" id="su-pin" name="pin" required inputmode="numeric" pattern="\\d{4,6}" maxlength="6" autocomplete="off">
          <span class="hint">Простые PIN (1111, 1234, 2580…) не принимаются</span></div>
        <button class="btn btn-primary btn-block btn-lg">Создать ресторан</button>
        <div class="pin-error">${L.error}</div></form>`
        : R.html`<p class="pin-error">Мастер установки закрыт: ${o.setup_closed_hint || 'задайте KASSA_SETUP_CODE в файле .env на сервере'}.</p>`}
    </div>`);
  }

  async function finishLogin(res) {
    if (res.redirect && res.app !== R.app) {
      // роль сотрудника открывает другой интерфейс — передаём ему вход и переходим
      if (res.app === 'kassa') {
        try { localStorage.setItem('kassa-sklad:token', res.token); } catch (e) { /* войдёт в кассе заново */ }
      } else {
        R.local.set(tokenKey(res.app), res.token);
      }
      location.href = res.home;
      return;
    }
    R.local.set(tokenKey(), res.token);
    R.local.set('store', res.store.id);
    await R.boot();
  }

  Object.assign(R.actions, {
    loginRetry: () => loadOptions(),
    loginPick(el) { L.pick = Number(el.dataset.id); L.pin = ''; L.error = ''; renderLogin(); },
    pinKey(el) {
      const k = el.dataset.key;
      if (k === 'C') L.pin = '';
      else if (k === '⌫') L.pin = L.pin.slice(0, -1);
      else if (L.pin.length < 6) L.pin += k;
      L.error = '';
      renderLogin();
    },
    async pinSubmit(el) {
      const field = R.$('#login-pin'); // el — кнопка панели или форма с полем PIN
      if (field) L.pin = field.value.trim();
      if (!/^\d{4,6}$/.test(L.pin)) {
        R.set(R.$('#login .pin-error'), 'PIN — от 4 до 6 цифр');
        if (field) field.focus();
        return;
      }
      await R.busy(field ? R.$('button', el) : el, async () => {
        try {
          const res = await R.api('POST', '/login', { employee_id: L.pick, pin: L.pin, app: R.app, store_id: L.storeId }, { public: true, token: null });
          L.pin = '';
          await finishLogin(res);
        } catch (e) {
          L.pin = '';
          L.error = e.message;
          renderLogin();
        }
      });
    },
    async setup(form) {
      const data = R.formData(form);
      const btn = R.$('button', form);
      await R.busy(btn, async () => {
        try {
          const res = await R.api('POST', '/setup', data, { base: '/api/kassa', public: true, token: null });
          R.local.set(tokenKey(), res.token);
          R.local.set('store', res.store.id);
          await R.boot();
        } catch (e) { L.error = e.message; renderLogin(); }
      });
    },
    logout() {
      const token = R.token();
      R.local.del(tokenKey());
      history.replaceState(null, '', location.pathname + location.search); // следующий сотрудник начнёт с первого экрана
      R.showLogin();
      // сервер забывает вход; если связи нет — выходим всё равно
      if (token) R.api('POST', '/logout', undefined, { token, public: true }).catch(() => { /* */ });
    },
  });
  document.addEventListener('change', (ev) => {
    const el = ev.target.closest('[data-change]');
    if (!el) return;
    if (el.dataset.change === 'loginStore') { L.storeId = Number(el.value); L.pick = null; loadOptions(); return; }
    const fn = R.actions[el.dataset.change];
    if (fn) fn(el, ev);
  });
  // PIN с физической клавиатуры
  document.addEventListener('keydown', (ev) => {
    if (R.$('#login').hidden || !L.pick || ev.target.closest('input, select, textarea')) return;
    const field = R.$('#login-pin');
    if (field) { if (/^\d$/.test(ev.key)) field.focus(); return; } // цифра, набранная вне поля, попадёт в него
    if (/^\d$/.test(ev.key) && L.pin.length < 6) { L.pin += ev.key; L.error = ''; renderLogin(); }
    else if (ev.key === 'Backspace') { L.pin = L.pin.slice(0, -1); renderLogin(); }
    else if (ev.key === 'Enter' && L.pin.length >= 4) { const b = R.$('[data-act=pinSubmit]'); if (b) b.click(); }
  });

  // ---------------------------------------------------------------- запуск приложения
  R.start = async (onReady) => {
    L.onReady = onReady;
    R.registerSW();
    // /{app}?logout — выйти без кнопки (настенный экран кухни, на котором нет кнопок)
    const params = new URLSearchParams(location.search);
    if (params.has('logout')) {
      params.delete('logout');
      history.replaceState(null, '', location.pathname + (params.toString() ? '?' + params : '') + location.hash);
      if (R.token()) { try { await R.api('POST', '/logout'); } catch (e) { /* выходим в любом случае */ } }
      R.local.del(tokenKey());
    }
    R.boot();
  };
  R.boot = async () => {
    stop();
    if (!R.token()) { R.showLogin(); return; }
    try {
      R.me = await R.api('GET', '/me');
      R.tz = R.me.timezone || null;
    } catch (e) {
      if (e.status === 401) return;
      R.$('#login').hidden = false;
      R.set(R.$('#login'), R.html`<div class="login-box card"><div class="login-head"><h1>Нет связи</h1><p class="sub">${e.message}</p></div>
        <div class="form-actions" style="justify-content:center"><button class="btn btn-primary" data-act="reboot">Повторить</button></div></div>`);
      return;
    }
    if (!R.me.apps.some((a) => a.app === R.app)) {
      // приложение не для этой роли — открываем «своё»
      const home = R.me.apps[0];
      if (home) { R.local.set(tokenKey(home.app), R.token()); location.href = home.url; return; }
    }
    R.$('#login').hidden = true;
    R.$('#shell').hidden = false;
    if (L.onReady) L.onReady(R.me);
  };
  R.actions.reboot = () => R.boot();
})();
