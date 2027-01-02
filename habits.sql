-- Daily goals for several people. Run in Supabase > SQL Editor, after setup.sql.
-- It builds a separate area called "habits" and COPIES the push-ups data into it.
-- It never changes the live push-ups tables, so the current app carries on as normal.
-- Safe to run again. Until go-live, each run refreshes the copy.

create schema if not exists habits;

create or replace function habits.new_key() returns text
language sql volatile as $$ select replace(gen_random_uuid()::text, '-', '') $$;

create table if not exists habits.settings (
  only_row    boolean primary key default true check (only_row),
  invite_code text not null,
  live        boolean not null default false        -- true once the new app has replaced the old one
);

create table if not exists habits.people (
  id    int generated always as identity primary key,
  name  text not null check (char_length(name) between 1 and 24),
  key   text not null unique default habits.new_key(),
  admin boolean not null default false
);

-- options: [] means a simple daily tick. Otherwise any mix that adds up to one full day counts,
-- e.g. [{"unit":"pull-ups","target":50},{"unit":"push-ups","target":100}]
create table if not exists habits.goals (
  id        int generated always as identity primary key,
  person_id int  not null references habits.people on delete cascade,
  title     text not null check (char_length(title) between 1 and 40),
  options   jsonb not null default '[]',
  start_day date not null check (start_day between '2027-01-01' and '2027-12-31'),
  end_day   date                                     -- first day it no longer counts
);

create table if not exists habits.logs (
  goal_id int  not null references habits.goals on delete cascade,
  day     date not null,
  amounts jsonb not null,                            -- {"push-ups": 60} or {"done": 1}
  share   numeric not null,                          -- 1 = the whole goal, judged by the target on that day
  primary key (goal_id, day)
);

create table if not exists habits.notes (
  person_id int  not null references habits.people on delete cascade,
  day       date not null,
  note      text not null check (char_length(note) between 1 and 280),
  primary key (person_id, day)
);

create table if not exists habits.comments (
  id         bigint generated always as identity primary key,
  person_id  int  not null references habits.people on delete cascade,   -- whose day it is
  day        date not null,
  author_id  int  references habits.people on delete cascade,            -- set when written by someone with goals
  friend     text not null,
  name       text not null check (char_length(name) between 1 and 24),
  body       text not null check (char_length(body) between 1 and 280),
  created_at timestamptz not null default now(),
  old_id     bigint
);

create table if not exists habits.reactions (
  person_id int  not null references habits.people on delete cascade,
  day       date not null,
  friend    text not null,
  emoji     text not null check (emoji in ('💪', '🔥', '🐔')),
  copied    boolean not null default false,
  primary key (person_id, day, friend, emoji)
);

alter table habits.settings  enable row level security;
alter table habits.people    enable row level security;
alter table habits.goals     enable row level security;
alter table habits.logs      enable row level security;
alter table habits.notes     enable row level security;
alter table habits.comments  enable row level security;
alter table habits.reactions enable row level security;

create or replace function habits.today() returns date
language sql stable as $$ select (now() at time zone 'Europe/London')::date $$;

-- Person id for a personal key, null for the invite code, error for anything else
create or replace function habits.who(p_key text) returns int
language plpgsql stable set search_path = '' as $$
declare v int;
begin
  select id into v from habits.people where key = p_key;
  if found then return v; end if;
  if exists (select 1 from habits.settings where invite_code = p_key) then return null; end if;
  raise exception 'bad_key';
end $$;

create or replace function habits.need_person(p_key text) returns int
language plpgsql stable set search_path = '' as $$
declare v int := habits.who(p_key);
begin
  if v is null then raise exception 'You need your own sign-in link to do that'; end if;
  return v;
end $$;

create or replace function habits.need_admin(p_key text) returns void
language plpgsql stable set search_path = '' as $$
begin
  if not exists (select 1 from habits.people where key = p_key and admin) then raise exception 'Only the group owner can do that'; end if;
end $$;

create or replace function habits.device(p_friend text) returns text
language plpgsql immutable set search_path = '' as $$
begin
  if p_friend is null or char_length(p_friend) not between 16 and 100 then raise exception 'Missing device id'; end if;
  return encode(sha256(convert_to(p_friend, 'UTF8')), 'hex');
end $$;

create or replace function habits.check_day(p_day date) returns void
language plpgsql stable set search_path = '' as $$
begin
  if p_day is null or p_day < '2027-01-01' or p_day > '2027-12-31' or p_day > habits.today() then
    raise exception 'That day is not open yet';
  end if;
end $$;

create or replace function habits.share_of(p_options jsonb, p_amounts jsonb) returns numeric
language sql immutable set search_path = '' as $$
  select case when jsonb_array_length(p_options) = 0 then coalesce((p_amounts->>'done')::numeric, 0)
    else coalesce((select round(sum(coalesce((p_amounts->>(o->>'unit'))::numeric, 0) / (o->>'target')::numeric), 4)
                   from jsonb_array_elements(p_options) o), 0) end $$;

create or replace function public.habits_feed(p_key text, p_friend text) returns json
language plpgsql stable security definer set search_path = '' as $$
declare v_me int := habits.who(p_key); v_dev text := habits.device(p_friend);
        v_admin boolean := coalesce((select admin from habits.people where id = v_me), false);
begin
  return json_build_object(
    'me', v_me, 'admin', v_admin,
    'invite', (select invite_code from habits.settings),
    'people', (select coalesce(json_agg(json_build_object('id', id, 'name', name) order by id), '[]') from habits.people),
    'goals', (select coalesce(json_agg(json_build_object('id', id, 'p', person_id, 'title', title, 'options', options, 'start', start_day, 'end', end_day) order by id), '[]') from habits.goals),
    'logs', (select coalesce(json_agg(json_build_object('g', goal_id, 'd', day, 'a', amounts, 's', share) order by day), '[]') from habits.logs),
    'notes', (select coalesce(json_agg(json_build_object('p', person_id, 'd', day, 'n', note)), '[]') from habits.notes),
    'comments', (select coalesce(json_agg(json_build_object('id', id, 'p', person_id, 'd', day, 'by', author_id, 'name', name, 'body', body, 'at', created_at,
        'mine', case when v_me is not null then coalesce(author_id = v_me, false) else author_id is null and friend = v_dev end) order by created_at, id), '[]') from habits.comments),
    'reactions', (select coalesce(json_agg(r), '[]') from (
        select person_id as p, day as d, emoji as e, count(*) as n, bool_or(friend = v_dev) as mine
        from habits.reactions group by 1, 2, 3) r)
  );
end $$;

create or replace function public.habits_log(p_key text, p_goal int, p_day date, p_amounts jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me int := habits.need_person(p_key); g habits.goals; v_clean jsonb;
begin
  select * into g from habits.goals where id = p_goal and person_id = v_me;
  if not found then raise exception 'That goal isn''t yours'; end if;
  perform habits.check_day(p_day);
  if p_day < g.start_day or (g.end_day is not null and p_day >= g.end_day) then raise exception 'That goal wasn''t running that day'; end if;
  if jsonb_typeof(p_amounts) is distinct from 'object' or (select count(*) from jsonb_object_keys(p_amounts)) > 8 then raise exception 'That amount isn''t valid'; end if;
  if exists (select 1 from jsonb_each(p_amounts) e where jsonb_typeof(e.value) <> 'number' or char_length(e.key) > 24
             or (e.value::text)::numeric not between 0 and 1000000) then raise exception 'That amount isn''t valid'; end if;
  select coalesce(jsonb_object_agg(e.key, e.value), '{}') into v_clean from jsonb_each(p_amounts) e where (e.value::text)::numeric > 0;
  if v_clean = '{}' then
    delete from habits.logs where goal_id = p_goal and day = p_day;
  else
    insert into habits.logs values (p_goal, p_day, v_clean, habits.share_of(g.options, v_clean))
    on conflict (goal_id, day) do update set amounts = excluded.amounts, share = excluded.share;
  end if;
end $$;

create or replace function public.habits_note(p_key text, p_day date, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me int := habits.need_person(p_key); v text := btrim(coalesce(p_note, ''));
begin
  perform habits.check_day(p_day);
  if v = '' then delete from habits.notes where person_id = v_me and day = p_day;
  else insert into habits.notes values (v_me, p_day, v) on conflict (person_id, day) do update set note = excluded.note; end if;
end $$;

-- New goal when p_goal is null. Changing a target affects today onwards; past days keep their result.
create or replace function public.habits_goal_save(p_key text, p_goal int, p_title text, p_options jsonb, p_start date) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me int := habits.need_person(p_key); o jsonb; v_opts jsonb := '[]'; v_unit text; v_target numeric;
begin
  perform habits.check_day(p_start);
  if jsonb_typeof(p_options) is distinct from 'array' or jsonb_array_length(p_options) > 4 then raise exception 'Use up to 4 ways to hit a goal'; end if;
  for o in select * from jsonb_array_elements(p_options) loop
    v_unit := btrim(coalesce(o->>'unit', ''));
    if char_length(v_unit) not between 1 and 24 then raise exception 'Say what you''re counting, like push-ups or pages'; end if;
    if jsonb_typeof(o->'target') is distinct from 'number' then raise exception 'Each number must be 1 or more'; end if;
    v_target := (o->>'target')::numeric;
    if v_target <> trunc(v_target) or v_target not between 1 and 100000 then raise exception 'Each number must be a whole number, 1 or more'; end if;
    if exists (select 1 from jsonb_array_elements(v_opts) x where x->>'unit' = v_unit) then raise exception 'Each choice needs a different name'; end if;
    v_opts := v_opts || jsonb_build_object('unit', v_unit, 'target', v_target);
  end loop;
  if p_goal is null then
    if (select count(*) from habits.goals where person_id = v_me and end_day is null) >= 8 then raise exception 'Eight goals is plenty. Stop one first'; end if;
    insert into habits.goals (person_id, title, options, start_day) values (v_me, btrim(p_title), v_opts, p_start);
  else
    update habits.goals set title = btrim(p_title), options = v_opts, start_day = p_start
      where id = p_goal and person_id = v_me and end_day is null
        and (jsonb_array_length(options) = 0) = (jsonb_array_length(v_opts) = 0);
    if not found then raise exception 'That goal can''t be changed. Stop it and add a new one'; end if;
    update habits.logs set share = habits.share_of(v_opts, amounts) where goal_id = p_goal and day = habits.today();
  end if;
end $$;

-- Stops from today and keeps the history. A goal with nothing logged is simply removed.
create or replace function public.habits_goal_stop(p_key text, p_goal int) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me int := habits.need_person(p_key);
begin
  if not exists (select 1 from habits.goals where id = p_goal and person_id = v_me) then raise exception 'That goal isn''t yours'; end if;
  if exists (select 1 from habits.logs where goal_id = p_goal and day < habits.today()) then
    delete from habits.logs where goal_id = p_goal and day >= habits.today();
    update habits.goals set end_day = habits.today() where id = p_goal;
  else
    delete from habits.goals where id = p_goal;
  end if;
end $$;

-- Returns the personal key that goes in the sign-in link
create or replace function public.habits_person_add(p_key text, p_name text) returns text
language plpgsql security definer set search_path = '' as $$
declare v text;
begin
  perform habits.need_admin(p_key);
  if (select count(*) from habits.people) >= 20 then raise exception 'That''s the most people a group can have'; end if;
  if exists (select 1 from habits.people where lower(name) = lower(btrim(p_name))) then raise exception 'There''s already someone with that name'; end if;
  insert into habits.people (name) values (btrim(p_name)) returning key into v;
  return v;
end $$;

-- A fresh sign-in link. Any earlier link for that person stops working.
create or replace function public.habits_person_link(p_key text, p_person int) returns text
language plpgsql security definer set search_path = '' as $$
declare v text;
begin
  perform habits.need_admin(p_key);
  update habits.people set key = habits.new_key() where id = p_person and not admin returning key into v;
  if v is null then raise exception 'Can''t make a link for that person'; end if;
  return v;
end $$;

create or replace function public.habits_person_remove(p_key text, p_person int) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform habits.need_admin(p_key);
  delete from habits.people where id = p_person and not admin;
end $$;

create or replace function public.habits_comment(p_key text, p_friend text, p_name text, p_person int, p_day date, p_body text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me int := habits.who(p_key); v_dev text := habits.device(p_friend);
begin
  perform habits.check_day(p_day);
  if not exists (select 1 from habits.people where id = p_person) then raise exception 'That person has left'; end if;
  if (select count(*) from habits.comments where created_at > now() - interval '1 minute' and friend = v_dev) >= 8
     or (select count(*) from habits.comments where created_at > now() - interval '1 minute') >= 60 then
    raise exception 'Slow down a bit, then try again in a minute';
  end if;
  insert into habits.comments (person_id, day, author_id, friend, name, body)
  values (p_person, p_day, v_me, v_dev, coalesce((select name from habits.people where id = v_me), btrim(p_name)), btrim(p_body));
end $$;

-- You can delete your own comments, and anything on your own days. The owner can delete any.
create or replace function public.habits_delete_comment(p_key text, p_friend text, p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me int := habits.who(p_key); v_dev text := habits.device(p_friend);
begin
  delete from habits.comments c where c.id = p_id and (
    c.author_id = v_me or c.person_id = v_me
    or (v_me is null and c.author_id is null and c.friend = v_dev)
    or exists (select 1 from habits.people where id = v_me and admin));
end $$;

-- True when every goal running that day was finished
create or replace function habits.day_done(p_person int, p_day date) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(bool_and(coalesce(l.share, 0) >= 0.9999), false)
  from habits.goals g left join habits.logs l on l.goal_id = g.id and l.day = p_day
  where g.person_id = p_person and g.start_day <= p_day and (g.end_day is null or p_day < g.end_day) $$;

create or replace function public.habits_react(p_key text, p_friend text, p_person int, p_day date, p_emoji text, p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare v_dev text := habits.device(p_friend);
begin
  perform habits.who(p_key);
  perform habits.check_day(p_day);
  if p_on and p_emoji = '🐔' and habits.day_done(p_person, p_day) then raise exception 'They finished that day. No chickens allowed'; end if;
  if p_on then insert into habits.reactions values (p_person, p_day, v_dev, p_emoji) on conflict do nothing;
  else delete from habits.reactions where person_id = p_person and day = p_day and friend = v_dev and emoji = p_emoji; end if;
end $$;

create or replace function public.habits_new_invite(p_key text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform habits.need_admin(p_key);
  update habits.settings set invite_code = left(habits.new_key(), 12) where only_row;
end $$;

-- Copies the live push-ups app: same owner key, same invite link, every day, note, comment and reaction.
create or replace function habits.copy_from_pushups() returns void
language plpgsql set search_path = '' as $$
declare v_p int; v_g int;
begin
  if exists (select 1 from habits.settings where live) then return; end if;
  insert into habits.settings (invite_code) select invite_code from pushups.settings
    on conflict (only_row) do update set invite_code = excluded.invite_code;
  select id into v_p from habits.people where admin;
  if v_p is null then
    insert into habits.people (name, key, admin) select 'Stefan', owner_key, true from pushups.settings returning id into v_p;
    insert into habits.goals (person_id, title, options, start_day)
      values (v_p, 'Push-ups', '[{"unit":"push-ups","target":100}]', '2027-01-01');
  end if;
  select min(id) into v_g from habits.goals where person_id = v_p;
  delete from habits.logs where goal_id = v_g;
  insert into habits.logs select v_g, day, jsonb_build_object('push-ups', reps), round(reps / 100.0, 4) from pushups.days where reps > 0;
  delete from habits.notes where person_id = v_p;
  insert into habits.notes select v_p, day, note from pushups.days where note <> '';
  delete from habits.comments where old_id is not null;
  insert into habits.comments (person_id, day, author_id, friend, name, body, created_at, old_id)
    select v_p, day, case when is_owner then v_p end, friend, name, body, created_at, id from pushups.comments order by id;
  delete from habits.reactions where copied;
  insert into habits.reactions select v_p, day, friend, emoji, true from pushups.reactions on conflict do nothing;
end $$;
select habits.copy_from_pushups();

revoke all on schema habits from public, anon, authenticated;
revoke all on all tables in schema habits from public, anon, authenticated;
revoke all on all functions in schema habits from public, anon, authenticated;
grant execute on function
  public.habits_feed(text, text), public.habits_log(text, int, date, jsonb), public.habits_note(text, date, text),
  public.habits_goal_save(text, int, text, jsonb, date), public.habits_goal_stop(text, int),
  public.habits_person_add(text, text), public.habits_person_link(text, int), public.habits_person_remove(text, int),
  public.habits_comment(text, text, text, int, date, text), public.habits_delete_comment(text, text, bigint),
  public.habits_react(text, text, int, date, text, boolean), public.habits_new_invite(text)
to anon;
notify pgrst, 'reload schema';

select (select count(*) from habits.logs) as days_copied, (select count(*) from pushups.days where reps > 0) as days_live,
       (select count(*) from habits.comments where old_id is not null) as comments_copied, (select count(*) from pushups.comments) as comments_live;
