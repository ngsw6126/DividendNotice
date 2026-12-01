// Run by GitHub Actions at 9:53 and 14:53: checks every user's conditions and sends push notifications.
// Required environment variables: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY
// Optional: VAPID_SUBJECT, PROVIDER=mock (demo data)
import * as webpush from 'web-push';
import { createProvider, fetchJapaneseName } from '../src/provider.js';
import { evaluate, annualDividend, dividendYield } from '../src/checker.js';

const env = (k) => {
  const v = process.env[k];
  if (!v) { console.error(`環境変数 ${k} が設定されていません`); process.exit(1); }
  return v;
};
const SB_URL = env('SUPABASE_URL').trim().replace(/\/+$/, '').replace(/\/rest\/v1$/, '');
const SB_KEY = env('SUPABASE_SERVICE_ROLE_KEY').trim();
// Normalize VAPID_SUBJECT: accept a bare email address, a full-width colon, or stray spaces
function vapidSubject(raw) {
  const v = String(raw || '').trim().replace(/\s+/g, '').replace(/：/g, ':');
  const fallback = 'mailto:admin@example.com';
  if (!v) return fallback;
  const candidate = /^(mailto:|https:\/\/)/i.test(v) ? v.replace(/^mailto:/i, 'mailto:') : (v.includes('@') ? `mailto:${v}` : v);
  try { new URL(candidate); return candidate; } catch {
    console.warn('VAPID_SUBJECT の形式が正しくないため、仮の連絡先を使います（mailto:メールアドレス の形で登録してください）');
    return fallback;
  }
}
webpush.setVapidDetails(vapidSubject(process.env.VAPID_SUBJECT), env('VAPID_PUBLIC_KEY').trim(), env('VAPID_PRIVATE_KEY').trim());

export async function sb(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${SB_URL}/rest/v1/${path}`, {
    method,
    // New-format keys (sb_secret_...) go only in the apikey header; old-format keys (JWT) also need the Authorization header
    headers: {
      apikey: SB_KEY,
      ...(SB_KEY.startsWith('eyJ') ? { Authorization: `Bearer ${SB_KEY}` } : {}),
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`Supabase ${method} ${path}: ${res.status} ${await res.text()}`);
  return method === 'GET' ? res.json() : null;
}

// Convert database column names to the names checker.js uses
const toItem = (r) => ({
  symbol: r.symbol, name: r.name, targetYield: r.target_yield, priceBelow: r.price_below,
  priceAbove: r.price_above, customDividend: r.custom_dividend,
  notifyDividend: r.notify_dividend, notifyEarnings: r.notify_earnings,
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Save the run result so the app can show it ("前回のチェック")
async function recordRun(info) {
  try {
    await fetch(`${SB_URL}/rest/v1/app_state?on_conflict=key`, {
      method: 'POST',
      headers: {
        apikey: SB_KEY,
        ...(SB_KEY.startsWith('eyJ') ? { Authorization: `Bearer ${SB_KEY}` } : {}),
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify({ key: 'last_run', value: { source: process.env.CHECK_SOURCE || 'manual', ...info }, updated_at: new Date().toISOString() }),
    });
  } catch (e) { console.error('実行記録の保存に失敗:', e.message); }
}

async function main() {
  const rows = await sb('watchlist?select=*');
  const subs = await sb('subscriptions?select=*');
  console.log(`銘柄 ${rows.length}件 / 通知先 ${subs.length}台 / 利用者 ${new Set(rows.map((r) => r.user_id)).size}人`);

  // Fetch each symbol only once
  const provider = createProvider();
  const quotes = {};
  for (const s of [...new Set(rows.map((r) => r.symbol))]) {
    try { quotes[s] = await provider.getQuote(s); }
    catch (e) { console.error(`株価取得失敗 ${s}: ${e.message}`); }
    await sleep(500);
  }

  // Use the Japanese name for Japanese stocks (fetch only names not yet known)
  const jpNames = {};
  let jpFetched = 0, jpMissed = 0;
  for (const r of rows) if (r.state?.jpName) jpNames[r.symbol] = r.state.jpName;
  for (const s of Object.keys(quotes)) {
    if (!jpNames[s] && /\.T$/.test(s) && process.env.PROVIDER !== 'mock') {
      try { jpNames[s] = await fetchJapaneseName(s); } catch { jpNames[s] = null; }
      if (jpNames[s]) jpFetched++; else jpMissed++;
      await sleep(300);
    }
    if (jpNames[s]) quotes[s].name = jpNames[s];
  }
  if (jpFetched || jpMissed) console.log(`日本語名 取得 ${jpFetched}件 / 取得できず ${jpMissed}件`);

  const now = new Date();
  const alerts = [];
  for (const r of rows) {
    const q = quotes[r.symbol];
    const item = toItem(r);
    if (!q) {
      await sb(`watchlist?id=eq.${r.id}`, { method: 'PATCH', body: { quote: { ...(r.quote || {}), error: '株価を取得できませんでした', checkedAt: now.toISOString() } } });
      continue;
    }
    const { events, state } = evaluate(item, q, r.state || {}, now);
    if (jpNames[r.symbol]) state.jpName = jpNames[r.symbol];
    const quote = {
      name: q.name, price: q.price, currency: q.currency, earningsDate: q.earningsDate,
      annualDividend: annualDividend(item, q), yield: dividendYield(item, q),
      met: Object.entries(state.met || {}).filter(([, v]) => v).map(([k]) => k),
      checkedAt: now.toISOString(),
    };
    await sb(`watchlist?id=eq.${r.id}`, { method: 'PATCH', body: { state, quote } });
    for (const ev of events) alerts.push({ user_id: r.user_id, symbol: r.symbol, type: ev.type, title: ev.title, body: ev.body, at: now.toISOString() });
  }

  if (alerts.length) await sb('alerts', { method: 'POST', body: alerts });

  // Group notifications by user so each person gets one notification
  const byUser = Map.groupBy ? Map.groupBy(alerts, (a) => a.user_id) : alerts.reduce((m, a) => m.set(a.user_id, [...(m.get(a.user_id) || []), a]), new Map());
  let sent = 0;
  for (const [userId, list] of byUser) {
    const payload = list.length === 1
      ? { title: list[0].title, body: list[0].body, tag: `${list[0].symbol}-${list[0].type}` }
      : { title: `配当アラート ${list.length}件`, body: list.map((a) => a.title).join('\n'), tag: 'multi' };
    const mine = subs.filter((x) => x.user_id === userId);
    if (!mine.length) console.log(`通知先が未登録の利用者がいます（${list.length}件の通知を送れませんでした）。同じ画面で「通知をオンにする」が必要です`);
    for (const s of mine) {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), { TTL: 6 * 3600 });
        sent++;
      } catch (e) {
        if (e.statusCode === 404 || e.statusCode === 410) {
          console.log('期限切れの通知先を削除しました（その端末でもう一度「通知をオンにする」が必要です）');
          await sb(`subscriptions?id=eq.${s.id}`, { method: 'DELETE' });
        }
        else console.error('push error', e.statusCode, e.body || e.message);
      }
    }
  }

  // Delete history older than 90 days
  const old = new Date(now.getTime() - 90 * 86400e3).toISOString();
  await sb(`alerts?at=lt.${old}`, { method: 'DELETE' });

  console.log(`通知 ${alerts.length}件 / 送信 ${sent}回`);
  const failed = rows.filter((r) => !quotes[r.symbol]).length;
  await recordRun({ at: now.toISOString(), ok: true, stocks: rows.length, failed, alerts: alerts.length, sent });
}

main().catch(async (e) => {
  console.error(e);
  await recordRun({ at: new Date().toISOString(), ok: false, error: String(e.message || e).slice(0, 200) });
  process.exit(1);
});
