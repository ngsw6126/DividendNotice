// Supabase Edge Function "check-now"
// When someone presses "今すぐ更新" in the app, ask GitHub Actions to run the stock check right away.
// Required secret: GH_TOKEN (a GitHub fine-grained token with Actions read/write on this repository only)
// Turn off "Verify JWT" for this function (this code checks the user itself)

const REPO = 'ngsw6126/DividendNotice';
const WORKFLOW = 'check.yml';
const COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const SB_URL = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/+$/, '');
const SB_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const GH_TOKEN = (Deno.env.get('GH_TOKEN') ?? '').trim();

const sbHeaders = () => ({
  apikey: SB_KEY,
  ...(SB_KEY.startsWith('eyJ') ? { Authorization: `Bearer ${SB_KEY}` } : {}),
  'Content-Type': 'application/json',
});

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'POST だけ使えます' });
  if (!GH_TOKEN) return json(500, { error: 'GH_TOKEN が設定されていません' });

  // 1. Is this a logged-in user of the app? (anonymous logins count)
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const apikey = req.headers.get('apikey') ?? '';
  const who = await fetch(`${SB_URL}/auth/v1/user`, { headers: { apikey: apikey || SB_KEY, Authorization: `Bearer ${token}` } });
  if (!token || !who.ok) return json(401, { error: 'ログインが確認できませんでした。ページを開き直してください' });

  // 2. Allow at most one run per 10 minutes for everyone combined
  const r = await fetch(`${SB_URL}/rest/v1/app_state?key=eq.manual_check&select=updated_at`, { headers: sbHeaders() });
  if (!r.ok) return json(500, { error: `状態を読めませんでした (${r.status})` });
  const rows = await r.json();
  const last = rows[0]?.updated_at ? new Date(rows[0].updated_at).getTime() : 0;
  const wait = last + COOLDOWN_MS - Date.now();
  if (wait > 0) return json(429, { error: 'cooldown', retryAfterSec: Math.ceil(wait / 1000), lastStartedAt: new Date(last).toISOString() });

  const now = new Date().toISOString();
  const up = await fetch(`${SB_URL}/rest/v1/app_state?on_conflict=key`, {
    method: 'POST',
    headers: { ...sbHeaders(), Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ key: 'manual_check', value: {}, updated_at: now }),
  });
  if (!up.ok) return json(500, { error: `状態を書き込めませんでした (${up.status})` });

  // 3. Ask GitHub Actions to run the check
  const gh = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${GH_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'dividend-alert',
    },
    body: JSON.stringify({ ref: 'main' }),
  });
  if (gh.status !== 204) {
    // On failure, clear the record so the user can try again right away
    await fetch(`${SB_URL}/rest/v1/app_state?key=eq.manual_check`, { method: 'DELETE', headers: sbHeaders() });
    return json(502, { error: `GitHub に依頼できませんでした (${gh.status})` });
  }
  return json(202, { startedAt: now });
});
