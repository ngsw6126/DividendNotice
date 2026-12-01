-- Asks GitHub to run the stock check on weekdays at 9:53, 12:00 and 14:53 (Japan time)
-- Beforehand, register the GitHub token (github_pat_...) in Supabase's Vault under the name gh_token
--   Dashboard: Integrations → Vault → Add new secret (Name: gh_token)
--   To do it in SQL instead: select vault.create_secret('github_pat_...', 'gh_token');

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Let the app read only the "last run" record
grant select on public.app_state to authenticated;
drop policy if exists "read last run" on public.app_state;
create policy "read last run" on public.app_state for select to authenticated using (key = 'last_run');

create or replace function public.dispatch_stock_check() returns void
language plpgsql security definer set search_path = public as $$
begin
  perform net.http_post(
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
end;
$$;
revoke all on function public.dispatch_stock_check() from public, anon, authenticated;

-- Times are in UTC: 00:53 = 9:53, 03:00 = 12:00, 05:53 = 14:53 Japan time (weekdays)
select cron.schedule('dividend-check-morning', '53 0 * * 1-5', 'select public.dispatch_stock_check()');
select cron.schedule('dividend-check-noon', '0 3 * * 1-5', 'select public.dispatch_stock_check()');
select cron.schedule('dividend-check-afternoon', '53 5 * * 1-5', 'select public.dispatch_stock_check()');
