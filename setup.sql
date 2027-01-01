-- Push-ups 2027: friends mode.
-- Paste all of this into Supabase > SQL Editor and press Run.
-- The result shows your OWNER KEY (keep it private) and the INVITE CODE.
-- Safe to run again: it keeps your data and keys, and shows them again.

create schema if not exists pushups;   -- not exposed to the web; only the functions below are

create table if not exists pushups.settings (
  only_row    boolean primary key default true check (only_row),
  owner_key   text not null default replace(gen_random_uuid()::text, '-', ''),
  invite_code text not null default left(replace(gen_random_uuid()::text, '-', ''), 12)
);
insert into pushups.settings default values on conflict do nothing;

create table if not exists pushups.days (
  day  date primary key check (day between '2027-01-01' and '2027-12-31'),
  reps int  not null check (reps between 0 and 5000),
  note text not null default '' check (char_length(note) <= 280)
);

create table if not exists pushups.comments (
  id         bigint generated always as identity primary key,
  day        date not null,
  friend     text not null,          -- hash of a random id kept on the friend's device
  is_owner   boolean not null,
  name       text not null check (char_length(name) between 1 and 24),
  body       text not null check (char_length(body) between 1 and 280),
  created_at timestamptz not null default now()
);

create table if not exists pushups.reactions (
  day    date not null,
  friend text not null,
  emoji  text not null check (emoji in ('💪', '🔥', '🐔')),
  primary key (day, friend, emoji)
);

alter table pushups.settings  enable row level security;
alter table pushups.days      enable row level security;
alter table pushups.comments  enable row level security;
alter table pushups.reactions enable row level security;

create or replace function pushups.today() returns date
language sql stable as $$ select (now() at time zone 'Europe/London')::date $$;

-- true = owner, false = friend with the invite link, error = neither
create or replace function pushups.check_key(p_key text) returns boolean
language plpgsql stable set search_path = '' as $$
begin
  if exists (select 1 from pushups.settings where owner_key = p_key) then return true; end if;
  if exists (select 1 from pushups.settings where invite_code = p_key) then return false; end if;
  raise exception 'bad_key';
end $$;

create or replace function pushups.who(p_friend text) returns text
language plpgsql immutable set search_path = '' as $$
begin
  if p_friend is null or char_length(p_friend) not between 16 and 100 then
    raise exception 'Missing device id';
  end if;
  return encode(sha256(convert_to(p_friend, 'UTF8')), 'hex');
end $$;

create or replace function pushups.check_day(p_day date) returns void
language plpgsql stable set search_path = '' as $$
begin
  if p_day is null or p_day < '2027-01-01' or p_day > '2027-12-31' or p_day > pushups.today() then
    raise exception 'That day is not open yet';
  end if;
end $$;

create or replace function public.pushups_feed(p_key text, p_friend text) returns json
language plpgsql stable security definer set search_path = '' as $$
declare v_owner boolean := pushups.check_key(p_key); v_me text := pushups.who(p_friend);
begin
  return json_build_object(
    'owner', v_owner,
    'invite', (select invite_code from pushups.settings),
    'days', (select coalesce(json_agg(json_build_object('day', day, 'reps', reps, 'note', note) order by day), '[]') from pushups.days),
    'comments', (select coalesce(json_agg(json_build_object(
        'id', id, 'day', day, 'name', name, 'body', body, 'at', created_at, 'owner', is_owner,
        'mine', case when v_owner then is_owner else friend = v_me and not is_owner end) order by id), '[]') from pushups.comments),
    'reactions', (select coalesce(json_agg(r), '[]') from (
        select day, emoji, count(*) as n, bool_or(friend = v_me) as mine
        from pushups.reactions group by day, emoji) r)
  );
end $$;

create or replace function public.pushups_log(p_key text, p_day date, p_reps int, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not pushups.check_key(p_key) then raise exception 'Only the owner can log push-ups'; end if;
  perform pushups.check_day(p_day);
  if p_reps = 0 and btrim(coalesce(p_note, '')) = '' then
    delete from pushups.days where day = p_day;
  else
    insert into pushups.days (day, reps, note) values (p_day, p_reps, btrim(coalesce(p_note, '')))
    on conflict (day) do update set reps = excluded.reps, note = excluded.note;
  end if;
end $$;

create or replace function public.pushups_comment(p_key text, p_friend text, p_name text, p_day date, p_body text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_owner boolean := pushups.check_key(p_key); v_me text := pushups.who(p_friend);
begin
  perform pushups.check_day(p_day);
  if (select count(*) from pushups.comments where created_at > now() - interval '1 minute' and friend = v_me) >= 8
     or (select count(*) from pushups.comments where created_at > now() - interval '1 minute') >= 60 then
    raise exception 'Slow down a bit, then try again in a minute';
  end if;
  insert into pushups.comments (day, friend, is_owner, name, body)
  values (p_day, v_me, v_owner, btrim(p_name), btrim(p_body));
end $$;

create or replace function public.pushups_delete_comment(p_key text, p_friend text, p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare v_owner boolean := pushups.check_key(p_key); v_me text := pushups.who(p_friend);
begin
  delete from pushups.comments where id = p_id and (v_owner or (friend = v_me and not is_owner));
end $$;

create or replace function public.pushups_react(p_key text, p_friend text, p_day date, p_emoji text, p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me text := pushups.who(p_friend);
begin
  perform pushups.check_key(p_key);
  perform pushups.check_day(p_day);
  if p_on then
    insert into pushups.reactions values (p_day, v_me, p_emoji) on conflict do nothing;
  else
    delete from pushups.reactions where day = p_day and friend = v_me and emoji = p_emoji;
  end if;
end $$;

-- Makes a new invite link and stops the old one working
create or replace function public.pushups_new_invite(p_key text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not pushups.check_key(p_key) then raise exception 'Only the owner can do that'; end if;
  update pushups.settings set invite_code = left(replace(gen_random_uuid()::text, '-', ''), 12) where only_row;
end $$;

revoke all on schema pushups from public, anon, authenticated;
revoke all on all tables in schema pushups from public, anon, authenticated;
revoke all on all functions in schema pushups from public, anon, authenticated;
grant execute on function
  public.pushups_feed(text, text),
  public.pushups_log(text, date, int, text),
  public.pushups_comment(text, text, text, date, text),
  public.pushups_delete_comment(text, text, bigint),
  public.pushups_react(text, text, date, text, boolean),
  public.pushups_new_invite(text)
to anon;

notify pgrst, 'reload schema';

select owner_key as "OWNER KEY (keep private)", invite_code as "INVITE CODE" from pushups.settings;
