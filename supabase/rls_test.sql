-- Проверка безопасности (RLS) на двух тестовых пользователях — без второй почты.
-- Как запустить: Supabase → SQL Editor → New query → вставить весь файл → Run.
-- Запускать ПОСЛЕ schema.sql и ДО входа своим основным аккаунтом.
--
-- Всё выполняется в одной транзакции и в конце откатывается: тестовые пользователи и данные не сохраняются.
-- Результат:
--   • «Success. No rows returned» (без красной ошибки) — все проверки пройдены;
--   • красная ошибка, начинающаяся с «ОШИБКА RLS:» — найдена дыра, не подключай реальные данные.
-- Почему не два настоящих аккаунта: встроенная почта Supabase шлёт коды только на адрес владельца проекта.
--
-- Проверен на PGlite (настоящий PostgreSQL) с имитацией окружения Supabase: на правильной схеме проходит,
-- а пять разных испорченных вариантов схемы ловит. На живом Supabase ещё не запускался (проекта пока нет):
-- если он упадёт с ошибкой, которая НЕ начинается с «ОШИБКА RLS:», — это ошибка самого скрипта, пришли её Claude.

begin;

-- Два тестовых пользователя (только внутри этой транзакции).
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000000a', 'rls-test-a@example.invalid'),
  ('00000000-0000-4000-8000-00000000000b', 'rls-test-b@example.invalid');

-- ---------- Пользователь A создаёт свою привычку и отметку ----------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000000a","role":"authenticated"}', true);

insert into public.habits (id, name) values ('10000000-0000-4000-8000-00000000000a', 'Привычка A');
insert into public.checks (habit_id, day, value) values ('10000000-0000-4000-8000-00000000000a', current_date, 1);

do $$
declare n int;
begin
  select count(*) into n from public.habits where user_id = '00000000-0000-4000-8000-00000000000a';
  if n <> 1 then raise exception 'ОШИБКА RLS: A не видит свою привычку (видно %)', n; end if;
end $$;

-- ---------- Пользователь B пытается добраться до данных A ----------
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000000b","role":"authenticated"}', true);

do $$
declare n int;
begin
  -- 1. Чтение чужого
  select count(*) into n from public.habits;
  if n <> 0 then raise exception 'ОШИБКА RLS: B видит чужие привычки (%)', n; end if;
  select count(*) into n from public.checks;
  if n <> 0 then raise exception 'ОШИБКА RLS: B видит чужие отметки (%)', n; end if;

  -- 2. Изменение и удаление чужого (должно затронуть 0 строк)
  update public.habits set name = 'взлом' where id = '10000000-0000-4000-8000-00000000000a';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'ОШИБКА RLS: B изменил чужую привычку'; end if;
  update public.checks set value = 5 where habit_id = '10000000-0000-4000-8000-00000000000a';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'ОШИБКА RLS: B изменил чужую отметку'; end if;
  delete from public.checks where habit_id = '10000000-0000-4000-8000-00000000000a';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'ОШИБКА RLS: B удалил чужую отметку'; end if;
  delete from public.habits where id = '10000000-0000-4000-8000-00000000000a';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'ОШИБКА RLS: B удалил чужую привычку'; end if;

  -- 3. Запись от имени A
  begin
    insert into public.habits (name, user_id) values ('Подделка', '00000000-0000-4000-8000-00000000000a');
    raise exception 'ОШИБКА RLS: B создал привычку от имени A';
  exception when insufficient_privilege then null;
  end;

  -- 4. Отметка в чужой привычке
  begin
    insert into public.checks (habit_id, day, value) values ('10000000-0000-4000-8000-00000000000a', current_date - 1, 1);
    raise exception 'ОШИБКА RLS: B поставил отметку в чужую привычку';
  exception when insufficient_privilege then null;
  end;

  -- 5. Перезапись чужой привычки через upsert (как делает приложение)
  begin
    insert into public.habits (id, name) values ('10000000-0000-4000-8000-00000000000a', 'взлом')
      on conflict (id) do update set name = excluded.name;
    raise exception 'ОШИБКА RLS: B перезаписал чужую привычку через upsert';
  exception when insufficient_privilege then null;
  end;

  -- 6. Передача своей привычки другому пользователю (смена user_id)
  insert into public.habits (id, name) values ('10000000-0000-4000-8000-00000000000b', 'Привычка B');
  begin
    update public.habits set user_id = '00000000-0000-4000-8000-00000000000a' where id = '10000000-0000-4000-8000-00000000000b';
    raise exception 'ОШИБКА RLS: B сменил владельца привычки на A';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ---------- Данные A не пострадали ----------
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000000a","role":"authenticated"}', true);

do $$
declare n int;
begin
  select count(*) into n from public.habits where id = '10000000-0000-4000-8000-00000000000a' and name = 'Привычка A';
  if n <> 1 then raise exception 'ОШИБКА RLS: привычка A изменена или удалена'; end if;
  select count(*) into n from public.checks where habit_id = '10000000-0000-4000-8000-00000000000a' and value = 1;
  if n <> 1 then raise exception 'ОШИБКА RLS: отметка A изменена или удалена'; end if;
  select count(*) into n from public.habits;
  if n <> 1 then raise exception 'ОШИБКА RLS: A видит чужие привычки (%)', n; end if;
end $$;

-- ---------- Без входа (роль anon) доступа нет совсем ----------
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

do $$
begin
  begin
    perform 1 from public.habits limit 1;
    raise exception 'ОШИБКА RLS: без входа можно читать привычки';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.checks limit 1;
    raise exception 'ОШИБКА RLS: без входа можно читать отметки';
  exception when insufficient_privilege then null;
  end;
end $$;

rollback;
