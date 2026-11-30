import express from 'express';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { createProvider, normalizeSymbol } from './provider.js';
import { evaluate, dividendYield, annualDividend } from './checker.js';
import { setupVapid, sendToUser } from './push.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const PORT = Number(process.env.PORT || 3000);
const INTERVAL_MIN = Number(process.env.CHECK_INTERVAL_MIN || 30);

const store = new Store(path.join(DATA_DIR, 'db.json'));
const provider = createProvider();
const publicKey = setupVapid(DATA_DIR);

// ---- Quote cache (avoids repeated requests for the same symbol within a short time) ----
const cache = new Map();
async function getQuote(symbol, maxAgeMs = 5 * 60e3) {
  const c = cache.get(symbol);
  if (c && Date.now() - c.at < maxAgeMs) return c.quote;
  const quote = await provider.getQuote(symbol);
  cache.set(symbol, { at: Date.now(), quote });
  return quote;
}

// ---- Checks every condition and sends notifications ----
async function runCheck({ force = false } = {}) {
  const symbols = new Set();
  for (const [, u] of store.allUsers()) u.watchlist.forEach((i) => symbols.add(i.symbol));
  const quotes = {};
  for (const s of symbols) {
    try { quotes[s] = await getQuote(s, force ? 0 : INTERVAL_MIN * 60e3 - 5000); }
    catch (e) { console.error(`quote ${s}:`, e.message); }
  }
  let total = 0;
  for (const [, user] of store.allUsers()) {
    for (const item of user.watchlist) {
      const q = quotes[item.symbol];
      if (!q) continue;
      const { events, state } = evaluate(item, q, item.state);
      item.state = state;
      for (const ev of events) {
        const entry = { id: crypto.randomUUID(), at: new Date().toISOString(), symbol: item.symbol, ...ev };
        user.history.unshift(entry);
        await sendToUser(user, { title: ev.title, body: ev.body, tag: `${item.symbol}-${ev.type}`, url: '/' });
        total++;
      }
    }
    user.history = user.history.slice(0, 200);
  }
  store.save();
  if (total) console.log(`[check] ${new Date().toISOString()} sent ${total} notification(s)`);
  return total;
}

// ---- API ----
const app = express();
app.use(express.json({ limit: '50kb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

// User ID: a random ID the browser generates and stores. It works without accounts, while keeping the ID unguessable.
app.use('/api', (req, res, next) => {
  if (req.path === '/vapid') return next();
  const id = req.get('X-User-Id');
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return res.status(400).json({ error: 'X-User-Id が必要です' });
  req.user = store.user(id);
  next();
});

const wrap = (fn) => (req, res) => fn(req, res).catch((e) => res.status(500).json({ error: e.message }));

app.get('/api/vapid', (req, res) => res.json({ publicKey }));

app.get('/api/quote/:symbol', wrap(async (req, res) => {
  res.json(await getQuote(normalizeSymbol(req.params.symbol)));
}));

function view(item, quote) {
  return {
    ...item,
    quote: quote ?? null,
    annualDividend: quote ? annualDividend(item, quote) : null,
    yield: quote ? dividendYield(item, quote) : null,
  };
}

app.get('/api/watchlist', wrap(async (req, res) => {
  const out = await Promise.all(req.user.watchlist.map(async (i) => {
    try { return view(i, await getQuote(i.symbol)); } catch { return view(i, null); }
  }));
  res.json(out);
}));

const num = (v) => (v === '' || v == null ? null : Number(v));
function pickFields(body) {
  return {
    name: body.name ? String(body.name).slice(0, 60) : undefined,
    targetYield: num(body.targetYield),
    priceBelow: num(body.priceBelow),
    priceAbove: num(body.priceAbove),
    customDividend: num(body.customDividend),
    notifyDividend: body.notifyDividend !== false,
    notifyEarnings: body.notifyEarnings !== false,
  };
}

app.post('/api/watchlist', wrap(async (req, res) => {
  const symbol = normalizeSymbol(req.body.symbol || '');
  if (!symbol) return res.status(400).json({ error: '銘柄コードを入力してください' });
  if (req.user.watchlist.some((i) => i.symbol === symbol)) return res.status(409).json({ error: 'すでに登録されています' });
  if (req.user.watchlist.length >= 100) return res.status(400).json({ error: '登録できるのは100銘柄までです' });
  const quote = await getQuote(symbol);
  const fields = pickFields(req.body);
  const item = { id: crypto.randomUUID(), symbol, ...fields, name: fields.name || quote.name, createdAt: new Date().toISOString() };
  // Save the current state when registering, so dividend changes are compared against now (the first price/yield check can still notify)
  item.state = { lastDividend: quote.forwardDividend ?? quote.trailingDividend ?? undefined, earningsDate: quote.earningsDate, initialized: true };
  req.user.watchlist.push(item);
  store.save();
  runCheck().catch(console.error);
  res.json(view(item, quote));
}));

app.put('/api/watchlist/:id', wrap(async (req, res) => {
  const item = req.user.watchlist.find((i) => i.id === req.params.id);
  if (!item) return res.status(404).json({ error: 'not found' });
  const fields = pickFields(req.body);
  Object.assign(item, fields, { name: fields.name || item.name });
  // When a condition changes, re-check from the start (if it is already met, the user is notified)
  item.state = { ...item.state, met: {} };
  store.save();
  runCheck().catch(console.error);
  res.json(item);
}));

app.delete('/api/watchlist/:id', (req, res) => {
  req.user.watchlist = req.user.watchlist.filter((i) => i.id !== req.params.id);
  store.save();
  res.json({ ok: true });
});

app.post('/api/subscribe', (req, res) => {
  const sub = req.body;
  if (!sub?.endpoint || !sub?.keys?.p256dh) return res.status(400).json({ error: 'invalid subscription' });
  req.user.subscriptions = req.user.subscriptions.filter((s) => s.endpoint !== sub.endpoint);
  req.user.subscriptions.push({ endpoint: sub.endpoint, keys: sub.keys });
  store.save();
  res.json({ ok: true, devices: req.user.subscriptions.length });
});

app.post('/api/unsubscribe', (req, res) => {
  req.user.subscriptions = req.user.subscriptions.filter((s) => s.endpoint !== req.body?.endpoint);
  store.save();
  res.json({ ok: true });
});

app.post('/api/test-push', wrap(async (req, res) => {
  const r = await sendToUser(req.user, { title: '配当アラート', body: 'テスト通知です。この通知が見えれば設定は完了です。', tag: 'test', url: '/' });
  store.save();
  res.json(r);
}));

app.get('/api/history', (req, res) => res.json(req.user.history.slice(0, 50)));

let lastManual = 0;
app.post('/api/check', wrap(async (req, res) => {
  if (Date.now() - lastManual < 30e3) return res.status(429).json({ error: '30秒ほど待ってから再度お試しください' });
  lastManual = Date.now();
  res.json({ sent: await runCheck({ force: true }) });
}));

app.listen(PORT, () => {
  console.log(`配当アラート http://localhost:${PORT}  (provider=${process.env.PROVIDER || 'yahoo'}, 間隔=${INTERVAL_MIN}分)`);
});
setInterval(() => runCheck().catch(console.error), INTERVAL_MIN * 60e3);
setTimeout(() => runCheck().catch(console.error), 3000);
