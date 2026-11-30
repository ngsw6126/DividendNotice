const $ = (s) => document.querySelector(s);

// Anonymous user ID for this device
let userId = localStorage.getItem('userId');
if (!userId) { userId = crypto.randomUUID(); localStorage.setItem('userId', userId); }

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', 'X-User-Id': userId, ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `エラー (${res.status})`);
  return data;
}

const yen = (n) => (n == null ? '—' : `${Number(n).toLocaleString('ja-JP', { maximumFractionDigits: 2 })}円`);
const pct = (n) => (n == null ? '—' : `${n.toFixed(2)}%`);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- Notification settings ----------
const swReady = 'serviceWorker' in navigator ? navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready) : null;

function urlB64ToUint8Array(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

async function refreshNotifyUI() {
  const status = $('#notify-status');
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  $('#ios-hint').hidden = !(isIOS && !standalone);

  if (!swReady || !('PushManager' in window)) {
    status.textContent = 'このブラウザはプッシュ通知に対応していません。';
    $('#btn-enable').hidden = true;
    return;
  }
  const reg = await swReady;
  const sub = await reg.pushManager.getSubscription();
  const on = !!sub && Notification.permission === 'granted';
  if (Notification.permission === 'denied') {
    status.textContent = '通知がブロックされています。ブラウザのサイト設定から許可してください。';
  } else {
    status.textContent = on ? '✅ この端末で通知を受け取ります' : '通知はオフです';
  }
  $('#btn-enable').hidden = on;
  $('#btn-test').hidden = !on;
  $('#btn-disable').hidden = !on;
  if (on) api('/api/subscribe', { method: 'POST', body: sub.toJSON() }).catch(() => {}); // Re-register in case the server lost it
}

$('#btn-enable').onclick = async () => {
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return refreshNotifyUI();
    const reg = await swReady;
    const { publicKey } = await api('/api/vapid');
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8Array(publicKey) });
    await api('/api/subscribe', { method: 'POST', body: sub.toJSON() });
  } catch (e) { alert(`通知を設定できませんでした: ${e.message}`); }
  refreshNotifyUI();
};

$('#btn-disable').onclick = async () => {
  const reg = await swReady;
  const sub = await reg.pushManager.getSubscription();
  if (sub) {
    await api('/api/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {});
    await sub.unsubscribe();
  }
  refreshNotifyUI();
};

$('#btn-test').onclick = async () => {
  try {
    const r = await api('/api/test-push', { method: 'POST' });
    if (!r.sent) alert('送信先の端末がありません。通知をオンにし直してください。');
  } catch (e) { alert(e.message); }
};

// ---------- Watchlist ----------
let items = [];

function chips(it) {
  const st = it.state?.met ?? {};
  const out = [];
  if (it.targetYield != null) out.push(`<span class="chip ${st.yield ? 'hit' : ''}">利回り ${it.targetYield}%以上${st.yield ? ' 達成' : ''}</span>`);
  if (it.priceBelow != null) out.push(`<span class="chip ${st.priceBelow ? 'hit' : ''}">${yen(it.priceBelow)}以下${st.priceBelow ? ' 達成' : ''}</span>`);
  if (it.priceAbove != null) out.push(`<span class="chip ${st.priceAbove ? 'hit' : ''}">${yen(it.priceAbove)}以上${st.priceAbove ? ' 達成' : ''}</span>`);
  if (it.notifyDividend) out.push('<span class="chip">増減配</span>');
  if (it.notifyEarnings) out.push(`<span class="chip">決算${it.quote?.earningsDate ? ' ' + it.quote.earningsDate : ''}</span>`);
  return out.join('');
}

function renderWatchlist() {
  $('#empty').hidden = items.length > 0;
  $('#watchlist').innerHTML = items.map((it) => `
    <li class="item" data-id="${it.id}">
      <div>
        <div class="name">${esc(it.name)}<span class="code">${esc(it.symbol.replace(/\.T$/, ''))}</span></div>
        <div class="nums">
          <span>株価 <b>${yen(it.quote?.price)}</b></span>
          <span>利回り <b>${pct(it.yield)}</b></span>
          <span>年間配当 ${yen(it.annualDividend)}${it.customDividend != null ? '（手入力）' : ''}</span>
        </div>
      </div>
      <div class="actions">
        <button class="ghost" data-act="edit">編集</button>
        <button class="ghost" data-act="del">削除</button>
      </div>
      <div class="targets">${chips(it)}</div>
    </li>`).join('');
}

async function loadWatchlist() {
  items = await api('/api/watchlist');
  renderWatchlist();
}

async function loadHistory() {
  const h = await api('/api/history');
  $('#history-empty').hidden = h.length > 0;
  $('#history').innerHTML = h.map((e) => `
    <li><time>${new Date(e.at).toLocaleString('ja-JP')}</time><b>${esc(e.title)}</b><br>${esc(e.body)}</li>`).join('');
}

function formData(form) {
  const f = new FormData(form);
  return {
    symbol: f.get('symbol'),
    name: f.get('name') ?? undefined,
    targetYield: f.get('targetYield'),
    priceBelow: f.get('priceBelow'),
    priceAbove: f.get('priceAbove'),
    customDividend: f.get('customDividend'),
    notifyDividend: f.get('notifyDividend') === 'on',
    notifyEarnings: f.get('notifyEarnings') === 'on',
  };
}

$('#add-form').onsubmit = async (e) => {
  e.preventDefault();
  const form = e.target;
  const btn = form.querySelector('button[type=submit]');
  $('#add-error').hidden = true;
  btn.disabled = true;
  try {
    await api('/api/watchlist', { method: 'POST', body: formData(form) });
    form.reset();
    await loadWatchlist();
    setTimeout(() => { loadWatchlist(); loadHistory(); }, 2000);
  } catch (err) {
    $('#add-error').textContent = err.message;
    $('#add-error').hidden = false;
  } finally { btn.disabled = false; }
};

$('#watchlist').onclick = async (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  const id = btn.closest('.item').dataset.id;
  const it = items.find((x) => x.id === id);
  if (btn.dataset.act === 'del') {
    if (!confirm(`${it.name} を削除しますか？`)) return;
    await api(`/api/watchlist/${id}`, { method: 'DELETE' });
    loadWatchlist();
  } else if (btn.dataset.act === 'edit') {
    openEdit(it);
  }
};

function openEdit(it) {
  const form = $('#edit-form');
  $('#edit-title').textContent = `${it.name}（${it.symbol.replace(/\.T$/, '')}）`;
  for (const k of ['name', 'targetYield', 'priceBelow', 'priceAbove', 'customDividend']) form[k].value = it[k] ?? '';
  form.notifyDividend.checked = !!it.notifyDividend;
  form.notifyEarnings.checked = !!it.notifyEarnings;
  const dlg = $('#edit-dialog');
  dlg.onclose = async () => {
    if (dlg.returnValue !== 'save') return;
    try {
      await api(`/api/watchlist/${it.id}`, { method: 'PUT', body: formData(form) });
      await loadWatchlist();
      setTimeout(() => { loadWatchlist(); loadHistory(); }, 2000);
    } catch (err) { alert(err.message); }
  };
  dlg.showModal();
}

$('#btn-check').onclick = async () => {
  const b = $('#btn-check');
  b.disabled = true;
  try {
    const r = await api('/api/check', { method: 'POST' });
    await Promise.all([loadWatchlist(), loadHistory()]);
    b.textContent = r.sent ? `${r.sent}件通知しました` : '条件達成なし';
  } catch (e) { b.textContent = e.message; }
  setTimeout(() => { b.textContent = '今すぐチェック'; b.disabled = false; }, 3000);
};

// Refresh when a notification arrives while the app is open
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data?.type === 'push') { loadWatchlist(); loadHistory(); }
});

refreshNotifyUI();
loadWatchlist().catch((e) => { $('#empty').textContent = e.message; $('#empty').hidden = false; });
loadHistory().catch(() => {});
setInterval(() => { if (!document.hidden) loadWatchlist().catch(() => {}); }, 5 * 60e3);
