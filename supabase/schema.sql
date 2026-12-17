-- Схема базы для Трекера привычек (Supabase / PostgreSQL).
-- Как применить: Supabase → SQL Editor → New query → вставить весь файл → Run.
-- Скрипт можно запускать повторно: он ничего не удаляет и не трогает существующие строки.

-- ---------- Таблица привычек ----------
create table if not exists public.habits (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name          text not null check (char_length(name) between 1 and 80),
  note          text not null default '' check (char_length(note) <= 120),
  description   text not null default '' check (char_length(description) <= 2000),
  type          text not null default 'check' check (type in ('check', 'counter')),
  target        smallint not null default 1 check (target between 1 and 99),
  category      text not null default '' check (char_length(category) <= 40),
  days          smallint[] not null default '{0,1,2,3,4,5,6}',  -- 0 = понедельник … 6 = воскресенье
  reminder_time text not null default '',
  position      integer not null default 0,
  created_on    date not null default current_date,            -- локальная дата создания (присылает клиент)
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create index if not exists habits_user_idx on public.habits (user_id);

-- ---------- Таблица отметок: одна строка = одна привычка в один день ----------
-- day — дата по ЛОКАЛЬНОМУ календарю пользователя (клиент сам считает её в своём часовом поясе).
-- value — 1 для обычной привычки, N для счётчика. Строки со значением 0 не храним.
create table if not exists public.checks (
  habit_id   uuid not null references public.habits (id) on delete cascade,
  day        date not null,
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  value      smallint not null check (value between 1 and 99),
  updated_at timestamptz not null default now(),
  primary key (habit_id, day)
);

create index if not exists checks_user_day_idx on public.checks (user_id, day);

-- ---------- updated_at выставляет сервер ----------
create or replace function public.touch_updated_at() returns trigger
language plpgsql
set search_path = ''  -- фиксированный путь поиска (рекомендация проверки безопасности Supabase)
as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists habits_touch on public.habits;
create trigger habits_touch before insert or update on public.habits
  for each row execute function public.touch_updated_at();

drop trigger if exists checks_touch on public.checks;
create trigger checks_touch before insert or update on public.checks
  for each row execute function public.touch_updated_at();

-- ---------- Row Level Security: каждый пользователь видит и меняет только свои строки ----------
alter table public.habits enable row level security;
alter table public.checks enable row level security;

drop policy if exists "habits: own rows" on public.habits;
create policy "habits: own rows" on public.habits
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "checks: own rows" on public.checks;
create policy "checks: own rows" on public.checks
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and exists (select 1 from public.habits h where h.id = habit_id and h.user_id = (select auth.uid()))
  );

-- Анонимным (не вошедшим) пользователям доступа нет вообще.
revoke all on public.habits from anon;
revoke all on public.checks from anon;
grant select, insert, update, delete on public.habits to authenticated;
grant select, insert, update, delete on public.checks to authenticated;

-- ---------- Realtime: сайт мгновенно узнаёт об изменениях с iPhone и наоборот ----------
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'habits') then
    alter publication supabase_realtime add table public.habits;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'checks') then
    alter publication supabase_realtime add table public.checks;
  end if;
end $$;
