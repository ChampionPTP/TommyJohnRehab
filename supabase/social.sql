-- Champion Tommy John: "Ask an expert" + Community.
-- Run once in the Supabase SQL editor AFTER schema.sql. Safe to re-run.
-- Needs public.profiles and public.is_coach() from schema.sql.

-- ============ Ask an expert ============
-- One conversation per patient. Patients see only their own; coaches (@champ.pt) see all and reply.
create table if not exists public.expert_messages (
  id            bigint generated always as identity primary key,
  patient_id    uuid not null references public.profiles(id) on delete cascade,
  sender_id     uuid not null references public.profiles(id) on delete cascade,
  body          text not null check (char_length(body) between 1 and 4000),
  context       text check (char_length(context) <= 300),   -- e.g. "Hybrid · week 5 · Restore motion"
  read_by_coach boolean not null default false,
  read_by_patient boolean not null default false,
  created_at    timestamptz not null default now()
);
create index if not exists expert_messages_patient_time on public.expert_messages (patient_id, created_at);

alter table public.expert_messages enable row level security;
drop policy if exists "expert read"   on public.expert_messages;
drop policy if exists "expert insert" on public.expert_messages;
drop policy if exists "expert update" on public.expert_messages;
create policy "expert read" on public.expert_messages for select
  using (patient_id = auth.uid() or public.is_coach());
create policy "expert insert" on public.expert_messages for insert
  with check (sender_id = auth.uid() and (patient_id = auth.uid() or public.is_coach()));
-- Only the read flags may change; the trigger below blocks edits to anything else.
create policy "expert update" on public.expert_messages for update
  using (patient_id = auth.uid() or public.is_coach());

create or replace function public.expert_only_flags() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.body is distinct from old.body or new.sender_id is distinct from old.sender_id
     or new.patient_id is distinct from old.patient_id or new.context is distinct from old.context
     or new.created_at is distinct from old.created_at then
    raise exception 'Messages cannot be edited';
  end if;
  return new;
end $$;
drop trigger if exists expert_flags_only on public.expert_messages;
create trigger expert_flags_only before update on public.expert_messages
  for each row execute function public.expert_only_flags();

-- ============ Community ============
create table if not exists public.community_posts (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  author_name text not null check (char_length(author_name) between 1 and 40),
  tag         text check (char_length(tag) <= 80),                 -- e.g. "Hybrid · week 18"
  kind        text not null default 'update'
              check (kind in ('update','question','first_throw','bullpen','game','velo')),
  body        text not null default '' check (char_length(body) <= 2000),
  velo        numeric(4,1) check (velo is null or velo between 30 and 110),
  media_path  text check (char_length(media_path) <= 300),
  media_type  text check (media_type in ('image','video')),
  hidden      boolean not null default false,
  created_at  timestamptz not null default now()
);
create index if not exists community_posts_time on public.community_posts (created_at desc);

create table if not exists public.community_comments (
  id          bigint generated always as identity primary key,
  post_id     bigint not null references public.community_posts(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  author_name text not null check (char_length(author_name) between 1 and 40),
  body        text not null check (char_length(body) between 1 and 1000),
  hidden      boolean not null default false,
  created_at  timestamptz not null default now()
);
create index if not exists community_comments_post on public.community_comments (post_id, created_at);

create table if not exists public.community_likes (
  post_id    bigint not null references public.community_posts(id) on delete cascade,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

create table if not exists public.community_reports (
  id          bigint generated always as identity primary key,
  post_id     bigint references public.community_posts(id) on delete cascade,
  comment_id  bigint references public.community_comments(id) on delete cascade,
  reporter_id uuid not null references public.profiles(id) on delete cascade,
  reason      text check (char_length(reason) <= 300),
  created_at  timestamptz not null default now(),
  check ((post_id is null) <> (comment_id is null))
);
create unique index if not exists community_reports_once_post on public.community_reports (post_id, reporter_id) where post_id is not null;
create unique index if not exists community_reports_once_comment on public.community_reports (comment_id, reporter_id) where comment_id is not null;

-- Report-to-hide: 3 different people reporting a post or comment hides it until a coach reviews it.
create or replace function public.community_autohide() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.post_id is not null and (select count(*) from public.community_reports where post_id = new.post_id) >= 3 then
    update public.community_posts set hidden = true where id = new.post_id;
  end if;
  if new.comment_id is not null and (select count(*) from public.community_reports where comment_id = new.comment_id) >= 3 then
    update public.community_comments set hidden = true where id = new.comment_id;
  end if;
  return new;
end $$;
drop trigger if exists community_report_hide on public.community_reports;
create trigger community_report_hide after insert on public.community_reports
  for each row execute function public.community_autohide();

-- Members can't hide/unhide or edit others' content; only coaches change "hidden".
create or replace function public.community_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if not public.is_coach() then
    if new.hidden is distinct from old.hidden then raise exception 'Only coaches can hide or show posts'; end if;
  end if;
  return new;
end $$;
drop trigger if exists community_posts_guard on public.community_posts;
create trigger community_posts_guard before update on public.community_posts
  for each row execute function public.community_guard();
drop trigger if exists community_comments_guard on public.community_comments;
create trigger community_comments_guard before update on public.community_comments
  for each row execute function public.community_guard();

alter table public.community_posts    enable row level security;
alter table public.community_comments enable row level security;
alter table public.community_likes    enable row level security;
alter table public.community_reports  enable row level security;

drop policy if exists "posts read"   on public.community_posts;
drop policy if exists "posts insert" on public.community_posts;
drop policy if exists "posts update" on public.community_posts;
drop policy if exists "posts delete" on public.community_posts;
create policy "posts read"   on public.community_posts for select to authenticated
  using (not hidden or user_id = auth.uid() or public.is_coach());
create policy "posts insert" on public.community_posts for insert to authenticated
  with check (user_id = auth.uid() and hidden = false);
create policy "posts update" on public.community_posts for update to authenticated
  using (user_id = auth.uid() or public.is_coach());
create policy "posts delete" on public.community_posts for delete to authenticated
  using (user_id = auth.uid() or public.is_coach());

drop policy if exists "comments read"   on public.community_comments;
drop policy if exists "comments insert" on public.community_comments;
drop policy if exists "comments update" on public.community_comments;
drop policy if exists "comments delete" on public.community_comments;
create policy "comments read"   on public.community_comments for select to authenticated
  using (not hidden or user_id = auth.uid() or public.is_coach());
create policy "comments insert" on public.community_comments for insert to authenticated
  with check (user_id = auth.uid() and hidden = false);
create policy "comments update" on public.community_comments for update to authenticated
  using (user_id = auth.uid() or public.is_coach());
create policy "comments delete" on public.community_comments for delete to authenticated
  using (user_id = auth.uid() or public.is_coach());

drop policy if exists "likes read"   on public.community_likes;
drop policy if exists "likes insert" on public.community_likes;
drop policy if exists "likes delete" on public.community_likes;
create policy "likes read"   on public.community_likes for select to authenticated using (true);
create policy "likes insert" on public.community_likes for insert to authenticated with check (user_id = auth.uid());
create policy "likes delete" on public.community_likes for delete to authenticated using (user_id = auth.uid());

drop policy if exists "reports insert" on public.community_reports;
drop policy if exists "reports read"   on public.community_reports;
create policy "reports insert" on public.community_reports for insert to authenticated with check (reporter_id = auth.uid());
create policy "reports read"   on public.community_reports for select to authenticated using (public.is_coach());

-- ============ Photos and videos (private bucket, members only) ============
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('community', 'community', false, 52428800, array['image/jpeg','image/png','image/heic','image/webp','video/mp4','video/quicktime'])
on conflict (id) do update set file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "community media read"   on storage.objects;
drop policy if exists "community media upload" on storage.objects;
drop policy if exists "community media delete" on storage.objects;
create policy "community media read" on storage.objects for select to authenticated
  using (bucket_id = 'community');
create policy "community media upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'community' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "community media delete" on storage.objects for delete to authenticated
  using (bucket_id = 'community' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_coach()));

-- Account deletion also removes community content and messages (cascades from profiles).

-- Table access for signed-in users (newer Supabase projects don't grant this automatically).
-- Row-level security above still limits which rows each person can see or change.
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.expert_messages, public.community_posts, public.community_comments,
  public.community_likes, public.community_reports to authenticated;
grant usage, select on all sequences in schema public to authenticated;
grant execute on function public.is_coach() to authenticated;

notify pgrst, 'reload schema';
