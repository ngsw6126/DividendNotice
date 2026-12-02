const $ = (s) => document.querySelector(s);
const cfg = window.APP_CONFIG || {};

function fatal(msg) {
  $('#setup-error').textContent = msg;
  $('#setup-error').hidden = false;
}

if (!cfg.supabaseUrl || !cfg.supabaseAnonKey || !cfg.vapidPublicKey) {
  fatal('設定がまだ済んでいません。public/config.js に Supabase のURL・キーと通知用の公開鍵を入れてください（README の手順を参照）。');
  throw new Error('config missing');
}

const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
  auth: { persistSession: true, autoRefreshToken: true },
});

// Use an anonymous account: no sign-up needed, and each device is a different user
async function ensureUser() {
  const { data } = await sb.auth.getSession();
  if (data.session) return data.session.user;
  const { data: d, error } = await sb.auth.signInAnonymously();
  if (error) throw new Error(`ログインできませんでした: ${error.message}`);
  return d.user;
}

const yen = (n) => `${Number(n).toLocaleString('ja-JP', { maximumFractionDigits: 2 })}円`;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Show a value; before any check has run show "—", and if a check ran but the value is missing, show it in words
const show = (v, fmt, checked, missing) => (v == null ? (checked ? `<span class="na">${missing}</span>` : '—') : fmt(v));

// Turn a 4-digit Japanese stock code into a Yahoo symbol (7203 -> 7203.T)
function normalizeSymbol(input) {
  const s = String(input).trim().toUpperCase();
  if (/^\d{4}$/.test(s) || /^\d{3}[A-Z]$/.test(s)) return `${s}.T`;
  return s;
}

function nextCheck() {
  const jst = 9 * 3600e3, now = Date.now();
  for (let i = 0; i < 8; i++) {
    const day = Math.floor((now + jst) / 86400e3) * 86400e3 + i * 86400e3;
    const wd = new Date(day).getUTCDay();
    if (wd === 0 || wd === 6) continue;
    for (const m of [9 * 60 + 53, 12 * 60, 14 * 60 + 53]) {
      const t = day + m * 60e3 - jst;
      if (t > now) return new Date(t);
    }
  }
}

// ---------- Notifications ----------
const swReady = 'serviceWorker' in navigator ? navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready) : null;

function urlB64ToUint8Array(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

async function saveSubscription(sub) {
  const j = sub.toJSON();
  const { error } = await sb.from('subscriptions').upsert(
    { endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth },
    { onConflict: 'user_id,endpoint' },
  );
  if (error) throw new Error(error.message);
}

async function refreshNotifyUI() {
  const status = $('#notify-status');
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  $('#ios-hint').hidden = !(isIOS && !standalone);

  if (!swReady || !('PushManager' in window)) {
    status.textContent = isIOS && !standalone
      ? 'ホーム画面に追加してから開くと、通知を使えます。'
      : 'このブラウザはプッシュ通知に対応していません。';
    $('#btn-enable').hidden = true;
    return;
  }
  const reg = await swReady;
  const sub = await reg.pushManager.getSubscription();
  const on = !!sub && Notification.permission === 'granted';
  if (Notification.permission === 'denied') status.textContent = '通知がブロックされています。ブラウザのサイト設定から許可してください。';
  else status.textContent = on ? '✅ この端末で通知を受け取ります' : '通知はオフです';
  $('#btn-enable').hidden = on;
  $('#btn-test').hidden = !on;
  $('#btn-disable').hidden = !on;
  if (on) saveSubscription(sub).catch(() => {});
}

$('#btn-enable').onclick = async () => {
  try {
    const perm = await Notification.requestPermission();
    if (perm === 'granted') {
      const reg = await swReady;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8Array(cfg.vapidPublicKey) });
      await saveSubscription(sub);
    }
  } catch (e) { $('#notify-status').textContent = `通知を設定できませんでした: ${e.message}`; return; }
  refreshNotifyUI();
};

$('#btn-disable').onclick = async () => {
  const reg = await swReady;
  const sub = await reg.pushManager.getSubscription();
  if (sub) {
    await sb.from('subscriptions').delete().eq('endpoint', sub.endpoint);
    await sub.unsubscribe();
  }
  refreshNotifyUI();
};

// Shows a notification on this device directly (to check how notifications look)
$('#btn-test').onclick = async () => {
  const reg = await swReady;
  reg.showNotification('配当アラート', { body: 'テスト表示です。条件を満たすと、このような通知が届きます。', icon: 'icon-192.png' });
};

// ---------- Watchlist ----------
let items = [];
let editingId = null;
let armedDelete = null;

function chips(it) {
  const q = it.quote || {};
  const met = q.met || [];
  const out = [];
  if (it.target_yield != null) out.push(`<span class="chip ${met.includes('yield') ? 'hit' : ''}">利回り ${it.target_yield}%以上${met.includes('yield') ? ' 達成' : ''}</span>`);
  if (it.price_below != null) out.push(`<span class="chip ${met.includes('priceBelow') ? 'hit' : ''}">${yen(it.price_below)}以下${met.includes('priceBelow') ? ' 達成' : ''}</span>`);
  if (it.price_above != null) out.push(`<span class="chip ${met.includes('priceAbove') ? 'hit' : ''}">${yen(it.price_above)}以上${met.includes('priceAbove') ? ' 達成' : ''}</span>`);
  if (it.notify_dividend) out.push('<span class="chip">増減配</span>');
  if (it.notify_earnings) out.push(`<span class="chip">決算 ${it.quote ? esc(q.earningsDate || '日程未発表') : ''}</span>`);
  return out.join('');
}

function renderWatchlist() {
  $('#empty').hidden = items.length > 0;
  const nc = nextCheck();
  $('#next-check').textContent = nc ? `次回チェック ${nc.getMonth() + 1}/${nc.getDate()} ${nc.getHours()}:${String(nc.getMinutes()).padStart(2, '0')}ごろ` : '';
  const sorted = [...items].sort((a, b) => (b.quote?.met?.length ? 1 : 0) - (a.quote?.met?.length ? 1 : 0));
  $('#watchlist').innerHTML = sorted.map((it) => {
    const q = it.quote;
    const checked = !!q;
    const div = it.custom_dividend ?? q?.annualDividend;
    const hit = q?.met?.length > 0;
    return `
    <li class="item ${hit ? 'is-hit' : ''}" data-id="${esc(it.id)}">
      <div>
        <div class="name">${esc(it.name || q?.name || it.symbol.replace(/\.T$/, ''))}<span class="code">${esc(it.symbol.replace(/\.T$/, ''))}</span></div>
        <div class="nums">
          <span>株価 <b>${show(q?.price, yen, checked, '取得できず')}</b></span>
          <span>利回り <b>${show(q?.yield, (y) => `${Number(y).toFixed(2)}%`, checked, '計算できず')}</b></span>
          <span>年間配当 ${show(div, yen, checked, '不明')}${it.custom_dividend != null ? '（手入力）' : ''}</span>
        </div>
        ${q?.error ? `<p class="muted small">${esc(q.error)}</p>` : ''}
        ${q?.checkedAt ? `<p class="muted small">${new Date(q.checkedAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' })} 時点</p>` : ''}
      </div>
      <div class="actions">
        <button class="ghost" data-act="edit">編集</button>
        <button class="ghost ${armedDelete === it.id ? 'danger' : ''}" data-act="del">${armedDelete === it.id ? '本当に削除' : '削除'}</button>
      </div>
      <div class="targets">${chips(it)}</div>
    </li>`;
  }).join('');
}

async function loadWatchlist() {
  loadLastRun().catch(() => {});
  const { data, error } = await sb.from('watchlist').select('*').order('created_at');
  if (error) throw new Error(error.message);
  items = data;
  renderWatchlist();
  applyDefaultFold();
}

async function loadHistory() {
  const { data, error } = await sb.from('alerts').select('*').order('at', { ascending: false }).limit(50);
  if (error) return;
  $('#history-empty').hidden = data.length > 0;
  $('#history').innerHTML = data.map((e) => `
    <li><time>${new Date(e.at).toLocaleString('ja-JP')}</time><b>${esc(e.title)}</b><br>${esc(e.body)}</li>`).join('');
}

const num = (v) => (v === '' || v == null ? null : Number(v));
function formRow(form) {
  const f = new FormData(form);
  return {
    name: String(f.get('name') || '').trim() || null,
    target_yield: num(f.get('targetYield')),
    price_below: num(f.get('priceBelow')),
    price_above: num(f.get('priceAbove')),
    custom_dividend: num(f.get('customDividend')),
    notify_dividend: f.get('notifyDividend') === 'on',
    notify_earnings: f.get('notifyEarnings') === 'on',
  };
}

// ---------- Collapse / expand the "銘柄を追加" card ----------
// Default: collapsed when there are stocks, open when there are none. A toggle by the user is remembered on this device
let foldPref = null;
try { foldPref = localStorage.getItem('addFormOpen'); } catch {}
function setAddOpen(open, remember = false) {
  $('#add-card').classList.toggle('collapsed', !open);
  $('#add-toggle').setAttribute('aria-expanded', String(open));
  if (remember) { try { localStorage.setItem('addFormOpen', open ? '1' : '0'); } catch {} foldPref = open ? '1' : '0'; }
}
$('#add-toggle').onclick = () => setAddOpen($('#add-card').classList.contains('collapsed'), true);
function applyDefaultFold() {
  if (editingId) return;
  if (items.length === 0) setAddOpen(true);
  else setAddOpen(foldPref ? foldPref === '1' : false);
}

function resetForm() {
  editingId = null;
  const form = $('#add-form');
  form.reset();
  form.symbol.disabled = false;
  $('#form-title').textContent = '銘柄を追加';
  $('#add-submit').textContent = 'ウォッチリストに追加';
  $('#add-cancel').hidden = true;
  $('#add-error').hidden = true;
}

$('#add-cancel').onclick = () => { resetForm(); applyDefaultFold(); };

$('#add-form').onsubmit = async (e) => {
  e.preventDefault();
  const form = e.target;
  const row = formRow(form);
  const err = (m) => { $('#add-error').textContent = m; $('#add-error').hidden = false; };
  $('#add-error').hidden = true;
  if (row.target_yield == null && row.price_below == null && row.price_above == null && !row.notify_dividend && !row.notify_earnings) {
    return err('通知の条件を1つ以上入れてください。');
  }
  $('#add-submit').disabled = true;
  try {
    if (editingId) {
      // When a condition changes, reset its state and judge it again from scratch
      const cur = items.find((i) => i.id === editingId);
      const state = { ...(cur?.state || {}), met: {} };
      const quote = cur?.quote ? { ...cur.quote, met: [] } : null;
      const { error } = await sb.from('watchlist').update({ ...row, state, quote }).eq('id', editingId);
      if (error) throw error;
    } else {
      const symbol = normalizeSymbol(form.symbol.value);
      if (!/^[0-9A-Z.\-^=]{1,12}$/.test(symbol)) return err('銘柄コードは「7203」のように入力してください。');
      const { error } = await sb.from('watchlist').insert({ symbol, ...row });
      if (error) throw error;
    }
    resetForm();
    await loadWatchlist();
  } catch (ex) {
    err(ex.code === '23505' ? 'この銘柄はもう登録されています。' : ex.message || '保存できませんでした。');
  } finally { $('#add-submit').disabled = false; }
};

$('#watchlist').onclick = async (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  const id = btn.closest('.item').dataset.id;
  const it = items.find((x) => x.id === id);
  if (btn.dataset.act === 'edit') {
    editingId = id;
    const form = $('#add-form');
    form.symbol.value = it.symbol.replace(/\.T$/, '');
    form.symbol.disabled = true;
    form.name.value = it.name ?? '';
    form.targetYield.value = it.target_yield ?? '';
    form.priceBelow.value = it.price_below ?? '';
    form.priceAbove.value = it.price_above ?? '';
    form.customDividend.value = it.custom_dividend ?? '';
    form.notifyDividend.checked = it.notify_dividend;
    form.notifyEarnings.checked = it.notify_earnings;
    $('#form-title').textContent = `条件を編集（${it.name || it.quote?.name || it.symbol.replace(/\.T$/, '')}）`;
    $('#add-submit').textContent = '保存する';
    $('#add-cancel').hidden = false;
    setAddOpen(true);
    $('#add-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } else if (armedDelete === id) {
    armedDelete = null;
    await sb.from('watchlist').delete().eq('id', id);
    await loadWatchlist();
  } else {
    armedDelete = id;
    renderWatchlist();
    setTimeout(() => { if (armedDelete === id) { armedDelete = null; renderWatchlist(); } }, 4000);
  }
};

// ---------- Last check (lets the user see that scheduled checks ran) ----------
// The most recent scheduled time (weekdays 9:53 / 12:00 / 14:53 JST) that is more than 40 minutes ago
function lastScheduledBefore(nowMs) {
  const jst = 9 * 3600e3, limit = nowMs - 40 * 60e3;
  for (let i = 0; i < 8; i++) {
    const day = Math.floor((nowMs + jst) / 86400e3) * 86400e3 - i * 86400e3;
    const wd = new Date(day).getUTCDay();
    if (wd === 0 || wd === 6) continue;
    for (const m of [14 * 60 + 53, 12 * 60, 9 * 60 + 53]) {
      const t = day + m * 60e3 - jst;
      if (t <= limit) return t;
    }
  }
  return null;
}
const fmtTime = (d) => `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;

async function loadLastRun() {
  const el = $('#last-run');
  const { data } = await sb.from('app_state').select('value').eq('key', 'last_run').maybeSingle();
  const v = data?.value;
  el.classList.remove('warn');
  if (!v?.at) { el.hidden = true; return; }
  const at = new Date(v.at);
  const how = v.source === 'auto' ? '自動' : '手動';
  let text = v.ok
    ? `前回のチェック ${fmtTime(at)}（${how}）・正常${v.failed ? `（${v.failed}銘柄は株価を取得できず）` : ''}`
    : `前回のチェック ${fmtTime(at)}（${how}）・エラーで止まりました`;
  const due = lastScheduledBefore(Date.now());
  if (due && at.getTime() < due - 2 * 60e3) {
    text = `⚠ ${fmtTime(new Date(due))} の定期チェックが動いていないようです（${text}）`;
    el.classList.add('warn');
  } else if (!v.ok) el.classList.add('warn');
  el.textContent = text;
  el.hidden = false;
}

// ---------- "今すぐ更新" ----------
let refreshTimer = null;
function setRefreshStatus(msg) {
  $('#refresh-status').textContent = msg || '';
  $('#refresh-status').hidden = !msg;
}

$('#btn-refresh').onclick = async () => {
  const btn = $('#btn-refresh');
  btn.disabled = true;
  setRefreshStatus('チェックを依頼しています…');
  try {
    const { data } = await sb.auth.getSession();
    const res = await fetch(`${cfg.supabaseUrl.replace(/\/+$/, '')}/functions/v1/check-now`, {
      method: 'POST',
      headers: { apikey: cfg.supabaseAnonKey, Authorization: `Bearer ${data.session?.access_token || ''}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 202) {
      waitForUpdate(new Date(body.startedAt || Date.now()).getTime());
      return;
    }
    if (res.status === 429) {
      const min = Math.ceil((body.retryAfterSec || 60) / 60);
      setRefreshStatus(`少し前に更新したばかりです。あと${min}分ほどで、もう一度押せます。`);
      // Results of a run that is still in progress will show up soon, so reload once in a while
      setTimeout(() => { loadWatchlist().catch(() => {}); loadHistory(); }, 30000);
    } else if (res.status === 404) {
      setRefreshStatus('「今すぐ更新」の設定がまだ済んでいません。');
    } else {
      setRefreshStatus(`更新を始められませんでした（${body.error || res.status}）`);
    }
  } catch {
    setRefreshStatus('更新を始められませんでした。通信状態を確認してください。');
  }
  btn.disabled = false;
};

// GitHub Actions takes 1–2 minutes to finish, so reload every 15 seconds and stop when the data is newer
function waitForUpdate(startedAt) {
  const btn = $('#btn-refresh');
  const until = Date.now() + 4 * 60e3;
  setRefreshStatus('株価を調べています（1〜2分かかります）…');
  clearInterval(refreshTimer);
  refreshTimer = setInterval(async () => {
    await loadWatchlist().catch(() => {});
    const done = items.length === 0 || items.some((i) => i.quote?.checkedAt && new Date(i.quote.checkedAt).getTime() >= startedAt - 5000);
    if (done || Date.now() > until) {
      clearInterval(refreshTimer);
      loadHistory();
      setRefreshStatus(done ? '最新の株価に更新しました。' : '時間がかかっています。少したってから画面を開き直してください。');
      btn.disabled = false;
      setTimeout(() => setRefreshStatus(''), 15000);
    }
  }, 15000);
}

// Refresh when a notification arrives while the app is open
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data?.type === 'push') { loadWatchlist(); loadHistory(); }
});

(async () => {
  try {
    await ensureUser();
  } catch (e) {
    fatal(`${e.message}（Supabase で匿名ログインが有効になっているか確認してください）`);
    return;
  }
  refreshNotifyUI();
  loadWatchlist().catch((e) => fatal(`データを読み込めませんでした: ${e.message}`));
  loadHistory();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { loadWatchlist().catch(() => {}); loadHistory(); } });
})();
