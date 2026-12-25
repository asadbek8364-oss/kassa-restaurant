const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Client, LocalAuth } = require('whatsapp-web.js');
const QRCode = require('qrcode');
const app = express();
app.use(express.json());

const SERVICE_TOKEN = process.env.WA_SERVICE_TOKEN || '';

function timingSafeEqual(a, b) {
    const bufA = Buffer.from(String(a));
    const bufB = Buffer.from(String(b));
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

function requireServiceToken(req, res, next) {
    if (!SERVICE_TOKEN) {
        return res.status(503).json({ status: false, reason: 'service token not configured' });
    }

    const provided = req.header('X-Service-Token') || '';
    if (!timingSafeEqual(provided, SERVICE_TOKEN)) {
        return res.status(401).json({ status: false, reason: 'unauthorized' });
    }

    return next();
}

app.use(requireServiceToken);

// WhatsApp login data, relative to the directory the service is started from. Removed by /disconnect.
const SESSION_DIR = path.resolve('session');

let client = null;
let qrCodeData = null;
let isConnected = false;
let phoneNumber = null;
let isStarting = false;
let lastError = null;

function resetState(error = null) {
    qrCodeData = null;
    isConnected = false;
    phoneNumber = null;
    isStarting = false;
    lastError = error;
}

// The library also throws plain strings ("auth timeout").
function errorText(e) {
    return String(e?.message || e).replace(/\s+/g, ' ');
}

// Waits until Chromium is closed: the next one cannot open the same session directory before that.
async function closeClient() {
    const closing = client;
    client = null;
    if (!closing) return;
    try { await closing.destroy(); } catch (e) { console.error('WhatsApp client did not close cleanly:', e); }
}

async function openClient(chromiumArgs) {
    const wa = new Client({
        authStrategy: new LocalAuth({ dataPath: SESSION_DIR }),
        puppeteer: { headless: true, args: chromiumArgs },
    });
    client = wa;

    // A client that was replaced or closed may still report something: ignore it.
    const on = (event, handler) => wa.on(event, (data) => { if (client === wa) handler(data); });

    on('qr', async (qr) => {
        try { qrCodeData = await QRCode.toDataURL(qr); } catch (e) { qrCodeData = null; }
        isConnected = false;
        phoneNumber = null;
    });

    on('ready', () => {
        resetState();
        isConnected = true;
        const info = wa.info || {};
        phoneNumber = info.wid?.user || info.me?.user || null;
    });

    on('auth_failure', (message) => resetState(String(message || 'authentication failed')));
    on('disconnected', () => resetState());

    try {
        await wa.initialize();
    } catch (e) {
        if (client === wa) throw e;
    }
    // /disconnect came while Chromium was still opening.
    if (client !== wa) await wa.destroy().catch(() => {});
}

async function startClient() {
    await closeClient();
    try {
        await openClient([]);
    } catch (e) {
        // Chromium has no sandbox under root or where the system forbids user namespaces.
        if (!/sandbox/i.test(errorText(e))) throw e;
        console.warn('Chromium sandbox is not available, starting without it. Run the service as a regular user to have it.');
        await openClient(['--no-sandbox']);
    }
}

app.post('/start', (req, res) => {
    if (isStarting) return res.json({ status: true, message: 'already starting' });
    resetState();
    isStarting = true;
    startClient().catch(async (e) => {
        console.error('WhatsApp client failed to start:', e);
        await closeClient();
        resetState(errorText(e).slice(0, 300));
    });
    res.json({ status: true, message: 'starting' });
});

app.get('/status', (req, res) => {
    res.json({
        connected: isConnected,
        phone: phoneNumber,
        qr: qrCodeData,
        starting: isStarting,
        error: lastError,
    });
});

app.post('/send', async (req, res) => {
    if (!isConnected) return res.status(400).json({ status: false, reason: 'not connected' });

    const { target, message } = req.body;
    if (!target || !message) return res.status(400).json({ status: false, reason: 'target and message required' });

    try {
        const formatted = target.startsWith('0') ? '62' + target.slice(1) : target;
        const chatId = formatted.includes('@c.us') ? formatted : `${formatted}@c.us`;
        await client.sendMessage(chatId, message);
        res.json({ status: true });
    } catch (e) {
        res.status(500).json({ status: false, reason: e.message });
    }
});

app.post('/disconnect', async (req, res) => {
    await closeClient();
    try {
        await fs.promises.rm(SESSION_DIR, { recursive: true, force: true, maxRetries: 4 });
    } catch (e) {
        console.error('WhatsApp session was not removed:', e);
    }
    resetState();
    res.json({ status: true });
});

const PORT = process.env.PORT || 3001;
const HOST = process.env.HOST || '127.0.0.1';
app.listen(PORT, HOST, () => console.log(`WA service running on ${HOST}:${PORT}`));
