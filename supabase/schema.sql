-- 配当アラート: Supabase table definitions
-- Paste everything into Supabase's "SQL Editor" and run it once.

create table if not exists public.watchlist (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  symbol text not null check (char_length(symbol) between 1 and 12),
  name text check (char_length(name) <= 60),
  target_yield numeric check (target_yield >= 0),
  price_below numeric check (price_below >= 0),
  price_above numeric check (price_above >= 0),
  custom_dividend numeric check (custom_dividend >= 0),
  notify_dividend boolean not null default true,
  notify_earnings boolean not null default true,
  quote jsonb,                               -- Latest stock price and yield (written by the check job)
  state jsonb not null default '{}'::jsonb,  -- State used to avoid repeat notifications (written by the check job)
  created_at timestamptz not null default now(),
  unique (user_id, symbol)
);

create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now(),
  unique (user_id, endpoint)
);

create table if not exists public.alerts (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade,
  at timestamptz not null default now(),
  symbol text,
  type text,
  title text,
  body text
);
create index if not exists alerts_user_at on public.alerts (user_id, at desc);

-- Each person can see and change only their own rows
alter table public.watchlist enable row level security;
alter table public.subscriptions enable row level security;
alter table public.alerts enable row level security;

drop policy if exists "own watchlist" on public.watchlist;
create policy "own watchlist" on public.watchlist for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "own subscriptions" on public.subscriptions;
create policy "own subscriptions" on public.subscriptions for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "read own alerts" on public.alerts;
create policy "read own alerts" on public.alerts for select to authenticated
  using (user_id = auth.uid());

-- Limit each person to 50 stocks and 10 devices (to prevent abuse)
create or replace function public.limit_rows() returns trigger language plpgsql as $$
begin
  if tg_table_name = 'watchlist' and (select count(*) from public.watchlist where user_id = new.user_id) >= 50 then
    raise exception '登録できるのは50銘柄までです';
  end if;
  if tg_table_name = 'subscriptions' and (select count(*) from public.subscriptions where user_id = new.user_id) >= 10 then
    raise exception '通知を受け取れる端末は10台までです';
  end if;
  return new;
end $$;

drop trigger if exists watchlist_limit on public.watchlist;
create trigger watchlist_limit before insert on public.watchlist for each row execute function public.limit_rows();
drop trigger if exists subscriptions_limit on public.subscriptions;
create trigger subscriptions_limit before insert on public.subscriptions for each row execute function public.limit_rows();

-- Table access grants (new Supabase projects do not grant these automatically)
grant usage on schema public to authenticated, service_role;
grant select, insert, update, delete on public.watchlist, public.subscriptions to authenticated;
grant select on public.alerts to authenticated;
grant select, insert, update, delete on public.watchlist, public.subscriptions, public.alerts to service_role;
grant usage, select on all sequences in schema public to service_role;

-- Records when "今すぐ更新" was last pressed (used only by the Edge Function)
create table if not exists public.app_state (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.app_state enable row level security;
grant select, insert, update, delete on public.app_state to service_role;

-- Let the app read only the "last run" record
grant select on public.app_state to authenticated;
drop policy if exists "read last run" on public.app_state;
create policy "read last run" on public.app_state for select to authenticated using (key = 'last_run');
