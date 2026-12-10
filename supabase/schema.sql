-- Champion Tommy John: accounts + sync schema for a NEW Supabase project.
-- Paste the whole file into the Supabase SQL editor and run it once. Safe to re-run.

-- One row per signed-in person. Any @champ.pt account is a coach (can read patients' progress).
create table if not exists public.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  email      text,
  role       text not null default 'patient' check (role in ('patient', 'coach')),
  created_at timestamptz not null default now()
);

-- The patient's whole app state (the same JSON the app keeps on the phone), one row per person.
create table if not exists public.tj_state (
  user_id           uuid primary key references public.profiles(id) on delete cascade,
  state             jsonb not null,
  client_updated_at bigint not null default 0,
  updated_at        timestamptz not null default now()
);

-- Earlier copies, so a bad save can be undone from the SQL editor. Kept 30 days, unreadable from the app.
create table if not exists public.tj_state_history (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users(id) on delete cascade,
  state       jsonb not null,
  replaced_at timestamptz not null default now()
);
create index if not exists tj_state_history_user_time on public.tj_state_history (user_id, replaced_at desc);

create or replace function public.tj_touch_and_keep() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.updated_at = now();
  begin
    if not exists (select 1 from public.tj_state_history
                   where user_id = old.user_id and replaced_at > now() - interval '1 hour') then
      insert into public.tj_state_history (user_id, state) values (old.user_id, old.state);
    end if;
    delete from public.tj_state_history where replaced_at < now() - interval '30 days';
  exception when others then null;  -- history must never block a save
  end;
  return new;
end $$;

drop trigger if exists tj_state_touch on public.tj_state;
create trigger tj_state_touch before update on public.tj_state
  for each row execute function public.tj_touch_and_keep();

-- Create the profile when someone signs up.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, role)
  values (new.id, new.email, case when lower(new.email) like '%@champ.pt' then 'coach' else 'patient' end)
  on conflict (id) do update set email = excluded.email;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.is_coach() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'coach');
$$;

-- Row-level security: each person reads and writes only their own rows; coaches can read everyone's.
alter table public.profiles         enable row level security;
alter table public.tj_state         enable row level security;
alter table public.tj_state_history enable row level security;

drop policy if exists "own profile read"  on public.profiles;
drop policy if exists "coach reads profiles" on public.profiles;
create policy "own profile read"     on public.profiles for select using (id = auth.uid());
create policy "coach reads profiles" on public.profiles for select using (public.is_coach());

drop policy if exists "own state read"   on public.tj_state;
drop policy if exists "own state insert" on public.tj_state;
drop policy if exists "own state update" on public.tj_state;
drop policy if exists "coach reads state" on public.tj_state;
create policy "own state read"    on public.tj_state for select using (user_id = auth.uid());
create policy "own state insert"  on public.tj_state for insert with check (user_id = auth.uid());
create policy "own state update"  on public.tj_state for update using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "coach reads state" on public.tj_state for select using (public.is_coach());
-- tj_state_history: no policies, so nobody can read it from the app.

-- Account deletion (Apple requires in-app deletion for any app with sign-up).
create or replace function public.delete_own_account() returns void
language plpgsql security definer set search_path = public, auth as $$
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  delete from public.tj_state_history where user_id = auth.uid();
  delete from public.tj_state where user_id = auth.uid();
  delete from public.profiles where id = auth.uid();
  delete from auth.users where id = auth.uid();
end $$;
revoke all on function public.delete_own_account() from public;
grant execute on function public.delete_own_account() to authenticated;

-- Table access for signed-in users (newer Supabase projects don't grant this automatically).
-- Row-level security above still limits which rows each person can see or change.
grant usage on schema public to authenticated;
grant select on public.profiles to authenticated;
grant select, insert, update on public.tj_state to authenticated;
grant execute on function public.is_coach() to authenticated;

notify pgrst, 'reload schema';
