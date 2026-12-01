-- Asks GitHub to run the stock check on weekdays at 9:53 and 14:53 (Japan time)
-- Replace 「ここにトークンを貼る」 with your GitHub token (github_pat_...), then run once in the SQL Editor
-- (Running it again with a new token updates it)

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Store the token in Supabase's encrypted vault
delete from vault.secrets where name = 'gh_token';
select vault.create_secret('ここにトークンを貼る', 'gh_token');

create or replace function public.dispatch_stock_check() returns void
language sql security definer set search_path = public as $$
  select net.http_post(
    url := 'https://api.github.com/repos/ngsw6126/DividendNotice/actions/workflows/check.yml/dispatches',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'gh_token'),
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'dividend-alert',
      'Content-Type', 'application/json'
    ),
    body := '{"ref":"main","inputs":{"source":"auto"}}'::jsonb
  );
$$;
revoke all on function public.dispatch_stock_check() from public, anon, authenticated;

-- Times are in UTC: 00:53 = 9:53 and 05:53 = 14:53 Japan time (weekdays)
select cron.schedule('dividend-check-morning', '53 0 * * 1-5', 'select public.dispatch_stock_check()');
select cron.schedule('dividend-check-afternoon', '53 5 * * 1-5', 'select public.dispatch_stock_check()');
