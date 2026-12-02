-- Secret Santa: database setup for Supabase (Postgres).
-- Paste this whole file into the Supabase SQL editor and run it once.
-- It is safe to run again later: it upgrades an older copy in place.
--
-- How access works: the tables are locked (row level security on, no grants).
-- The browser can only call the ss_* functions below. The full list of who gives
-- to whom is never sent anywhere: a match is returned one person at a time.

create extension if not exists pgcrypto with schema extensions;

-- One row per Secret Santa. The id is the short name used in the web address,
-- for example "2026-doggos" for yoursite.com/2026-doggos.
create table if not exists public.ss_events (
  id text primary key check (id ~ '^[a-z0-9][a-z0-9-]{1,48}$'),
  title text not null check (char_length(title) between 1 and 80),
  budget text check (budget is null or char_length(budget) <= 40),
  exchange_date date,
  details text check (details is null or char_length(details) <= 300),
  admin_hash text not null,
  allow_join boolean not null default true,   -- may people add themselves?
  drawn_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.ss_people (
  id text primary key check (id ~ '^[a-z0-9-]{1,40}$'),
  event_id text references public.ss_events (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 40),
  gives_to text,                          -- the secret: who this person buys for
  exclude text[] not null default '{}',   -- people this person must not be matched with
  wish_note text check (wish_note is null or char_length(wish_note) <= 500),
  ready boolean not null default false,   -- "I've got my gift"
  sort int not null default 0
);

create table if not exists public.ss_wishes (
  id text primary key check (id ~ '^[a-z0-9-]{1,40}$'),
  person_id text not null references public.ss_people (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  url text check (url is null or (url ~ '^https://' and char_length(url) <= 2000)),
  note text check (note is null or char_length(note) <= 300),
  created_at timestamptz not null default now()
);

create table if not exists public.ss_attempts (key text not null, at timestamptz not null default now());

-- ---------- upgrade from the earlier single-exchange version ----------

alter table public.ss_people add column if not exists event_id text references public.ss_events (id) on delete cascade;
do $$
declare v_slug text;
begin
  if to_regclass('public.ss_settings') is not null then
    execute $m$
      select coalesce(nullif(left(btrim(lower(regexp_replace(title, '[^a-zA-Z0-9]+', '-', 'g')), '-'), 40), ''), 'secret-santa')
      from public.ss_settings where id = 1 and admin_hash is not null
        and exists (select 1 from public.ss_people where event_id is null)
    $m$ into v_slug;
    if v_slug is not null then
      if char_length(v_slug) < 2 then v_slug := 'secret-santa'; end if;
      execute $m$
        insert into public.ss_events (id, title, budget, exchange_date, details, admin_hash, drawn_at)
        select $1, title, budget, exchange_date, details, admin_hash, drawn_at from public.ss_settings where id = 1
        on conflict (id) do nothing
      $m$ using v_slug;
      update public.ss_people set event_id = v_slug where event_id is null;
    end if;
  end if;
end $$;
delete from public.ss_people where event_id is null;
alter table public.ss_people alter column event_id set not null;
create index if not exists ss_people_event on public.ss_people (event_id);

drop function if exists public.ss_get_state(), public.ss_open(text), public.ss_me_save(text, text, boolean),
  public.ss_wish_save(text, jsonb), public.ss_wish_delete(text, text), public.ss_admin_init(text),
  public.ss_admin_get(text), public.ss_admin_save(text, jsonb), public.ss_admin_draw(text),
  public.ss_admin_reset_draw(text), public.ss__admin(text),
  public.ss_login(text, text), public.ss_pin_set(text, text), public.ss_me_save(text, text, text, boolean),
  public.ss_wish_save(text, text, jsonb), public.ss_wish_delete(text, text, text),
  public.ss_admin_reset_pin(text, text), public.ss__person(text, text);
alter table public.ss_people drop column if exists pin_hash;
drop table if exists public.ss_settings;

alter table public.ss_events enable row level security;
alter table public.ss_people enable row level security;
alter table public.ss_wishes enable row level security;
alter table public.ss_attempts enable row level security;
revoke all on public.ss_events, public.ss_people, public.ss_wishes, public.ss_attempts from anon, authenticated;

-- ---------- private helpers (not callable from the browser) ----------

-- Checks a passcode. Returns 'ok', 'bad', 'unset', or 'locked'
-- (5 wrong tries locks it for 15 minutes).
create or replace function public.ss__check(p_key text, p_secret text, p_hash text)
returns text language plpgsql security definer set search_path = public, extensions as $$
begin
  if p_hash is null then return 'unset'; end if;
  delete from ss_attempts where at < now() - interval '1 day';
  if (select count(*) from ss_attempts where key = p_key and at > now() - interval '15 minutes') >= 5 then
    return 'locked';
  end if;
  if p_secret is not null and crypt(p_secret, p_hash) = p_hash then
    delete from ss_attempts where key = p_key;
    return 'ok';
  end if;
  insert into ss_attempts (key) values (p_key);
  return 'bad';
end $$;

-- Checks the organizer passcode of one Secret Santa.
create or replace function public.ss__admin(p_event text, p_pass text)
returns text language sql security definer set search_path = public, extensions as $$
  select coalesce((select ss__check('admin:' || id, p_pass, admin_hash) from ss_events where id = p_event), 'bad');
$$;

create or replace function public.ss__wishes(p_person text)
returns jsonb language sql security definer set search_path = public stable as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'title', title, 'url', url, 'note', note) order by created_at), '[]'::jsonb)
  from ss_wishes where person_id = p_person;
$$;

-- ---------- functions the app calls ----------

-- Starts a new Secret Santa. Returns 'ok', 'taken' (that address is in use),
-- 'invalid' or 'full'.
create or replace function public.ss_event_create(p_event text, p_title text, p_pass text)
returns text language plpgsql security definer set search_path = public, extensions as $$
begin
  if p_event is null or p_event !~ '^[a-z0-9][a-z0-9-]{1,48}$' or p_event in ('api', 'docs', 'new', 'admin')
     or btrim(coalesce(p_title, '')) = '' or char_length(btrim(p_title)) > 80
     or p_pass is null or char_length(p_pass) < 4 or char_length(p_pass) > 72 then
    return 'invalid';
  end if;
  if (select count(*) from ss_events) >= 500 then return 'full'; end if;
  insert into ss_events (id, title, admin_hash) values (p_event, btrim(p_title), crypt(p_pass, gen_salt('bf')))
  on conflict (id) do nothing;
  if found then return 'ok'; end if;
  return 'taken';
end $$;

-- What everyone may see: the event details and who is taking part. No matches, no wishes.
-- Returns null when there is no Secret Santa at that address.
create or replace function public.ss_get_state(p_event text)
returns jsonb language sql security definer set search_path = public stable as $$
  select jsonb_build_object(
    'settings', jsonb_build_object('title', e.title, 'budget', e.budget, 'exchange_date', e.exchange_date,
                  'details', e.details, 'drawn', e.drawn_at is not null, 'allow_join', e.allow_join),
    'people', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'ready', ready) order by sort, name)
                from ss_people where event_id = e.id), '[]'::jsonb))
  from ss_events e where e.id = p_event;
$$;

-- A person adds themselves, as long as names haven't been drawn and the organizer allows it.
-- Returns 'ok', 'closed', 'drawn', 'taken' (that name is already on the list), 'full' or 'invalid'.
create or replace function public.ss_join(p_event text, p_id text, p_name text)
returns text language plpgsql security definer set search_path = public as $$
declare v_event ss_events; v_name text := left(btrim(coalesce(p_name, '')), 40);
begin
  select * into v_event from ss_events where id = p_event;
  if v_event.id is null or v_name = '' then return 'invalid'; end if;
  if v_event.drawn_at is not null then return 'drawn'; end if;
  if not v_event.allow_join then return 'closed'; end if;
  if (select count(*) from ss_people where event_id = p_event) >= 30 then return 'full'; end if;
  if exists (select 1 from ss_people where event_id = p_event and lower(name) = lower(v_name)) then return 'taken'; end if;
  insert into ss_people (id, event_id, name, sort)
  values (p_id, p_event, v_name, coalesce((select max(sort) + 1 from ss_people where event_id = p_event), 0));
  return 'ok';
exception when others then return 'invalid';
end $$;

-- Opens one person's page: their own wish list and, once names are drawn, the person they
-- are buying for along with that person's wish list. There is no PIN: the app asks people
-- to open only their own name, and matches are only ever sent one person at a time.
create or replace function public.ss_open(p_event text, p_person text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_me ss_people; v_to ss_people;
begin
  select * into v_me from ss_people where id = p_person and event_id = p_event;
  if v_me.id is null then return jsonb_build_object('status', 'bad'); end if;
  select * into v_to from ss_people where id = v_me.gives_to and event_id = p_event;
  return jsonb_build_object('status', 'ok',
    'me', jsonb_build_object('wish_note', v_me.wish_note, 'ready', v_me.ready, 'wishes', ss__wishes(p_person)),
    'match', case when v_to.id is null then null else
      jsonb_build_object('id', v_to.id, 'name', v_to.name, 'wish_note', v_to.wish_note, 'wishes', ss__wishes(v_to.id)) end);
end $$;

create or replace function public.ss_me_save(p_event text, p_person text, p_note text, p_ready boolean)
returns text language plpgsql security definer set search_path = public as $$
begin
  update ss_people set wish_note = nullif(left(btrim(coalesce(p_note, '')), 500), ''), ready = coalesce(p_ready, ready)
  where id = p_person and event_id = p_event;
  if found then return 'ok'; end if;
  return 'bad';
end $$;

create or replace function public.ss_wish_save(p_event text, p_person text, p_wish jsonb)
returns text language plpgsql security definer set search_path = public as $$
declare v_id text := p_wish->>'id'; v_owner text;
begin
  if not exists (select 1 from ss_people where id = p_person and event_id = p_event) then return 'bad'; end if;
  select person_id into v_owner from ss_wishes where id = v_id;
  if v_owner is not null and v_owner <> p_person then return 'bad'; end if;
  if v_owner is null and (select count(*) from ss_wishes where person_id = p_person) >= 20 then return 'full'; end if;
  insert into ss_wishes (id, person_id, title, url, note)
  values (v_id, p_person, btrim(p_wish->>'title'), nullif(btrim(p_wish->>'url'), ''), nullif(btrim(p_wish->>'note'), ''))
  on conflict (id) do update set title = excluded.title, url = excluded.url, note = excluded.note;
  return 'ok';
exception when others then return 'invalid';
end $$;

create or replace function public.ss_wish_delete(p_event text, p_person text, p_id text)
returns text language plpgsql security definer set search_path = public as $$
begin
  delete from ss_wishes w using ss_people p
  where w.id = p_id and w.person_id = p_person and p.id = w.person_id and p.event_id = p_event;
  return 'ok';
end $$;

-- Checks the passcode and returns what only the organizer needs: the "can't be matched" rules.
create or replace function public.ss_admin_get(p_event text, p_pass text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v text := ss__admin(p_event, p_pass);
begin
  if v <> 'ok' then return jsonb_build_object('status', v); end if;
  return jsonb_build_object('status', 'ok', 'people',
    coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'exclude', to_jsonb(exclude)) order by sort, name)
              from ss_people where event_id = p_event), '[]'::jsonb));
end $$;

-- Saves the event details and the people. Once names are drawn, people can be renamed
-- but not added, removed or given new rules: reset the draw first.
create or replace function public.ss_admin_save(p_event text, p_pass text, p_cfg jsonb)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare
  v text := ss__admin(p_event, p_pass);
  v_new text := p_cfg->>'new_pass';
  v_people jsonb := coalesce(p_cfg->'people', '[]');
  v_drawn boolean;
begin
  if v <> 'ok' then return v; end if;
  if jsonb_array_length(v_people) > 30 then return 'full'; end if;
  if v_new is not null and (char_length(v_new) < 4 or char_length(v_new) > 72) then return 'invalid'; end if;
  select drawn_at is not null into v_drawn from ss_events where id = p_event;

  if v_drawn and (
       exists (select 1 from ss_people where event_id = p_event and id not in (select x->>'id' from jsonb_array_elements(v_people) x))
    or exists (select 1 from jsonb_array_elements(v_people) x where x->>'id' not in (select id from ss_people where event_id = p_event))) then
    return 'drawn';
  end if;

  update ss_events set
    title = left(coalesce(nullif(btrim(p_cfg->>'title'), ''), title), 80),
    budget = nullif(left(btrim(coalesce(p_cfg->>'budget', '')), 40), ''),
    exchange_date = nullif(p_cfg->>'exchange_date', '')::date,
    details = nullif(left(btrim(coalesce(p_cfg->>'details', '')), 300), ''),
    allow_join = coalesce((p_cfg->>'allow_join')::boolean, allow_join),
    admin_hash = case when v_new is null then admin_hash else crypt(v_new, gen_salt('bf')) end
  where id = p_event;

  if v_drawn then
    update ss_people p set name = left(btrim(x->>'name'), 40)
    from jsonb_array_elements(v_people) x where p.id = x->>'id' and p.event_id = p_event;
    return 'ok';
  end if;

  delete from ss_people where event_id = p_event and id not in (select x->>'id' from jsonb_array_elements(v_people) x);
  insert into ss_people (id, event_id, name, sort, exclude)
    select x->>'id', p_event, left(btrim(x->>'name'), 40), (ord - 1)::int,
           coalesce((select array_agg(e) from jsonb_array_elements_text(coalesce(x->'exclude', '[]')) e
                     where e <> x->>'id' and e in (select y->>'id' from jsonb_array_elements(v_people) y)), '{}')
    from jsonb_array_elements(v_people) with ordinality as t(x, ord)
  on conflict (id) do update set name = excluded.name, sort = excluded.sort, exclude = excluded.exclude
    where ss_people.event_id = p_event;
  return 'ok';
exception when check_violation or not_null_violation or invalid_datetime_format or datetime_field_overflow then return 'invalid';
end $$;

-- Draws names: everyone gives to exactly one other person, never themselves and never
-- someone on their "can't be matched" list. Returns 'impossible' if the rules allow no draw.
create or replace function public.ss_admin_draw(p_event text, p_pass text)
returns text language plpgsql security definer set search_path = public as $$
declare
  v text := ss__admin(p_event, p_pass);
  v_from text[]; v_to text[]; v_n int; v_ok boolean;
begin
  if v <> 'ok' then return v; end if;
  if (select drawn_at is not null from ss_events where id = p_event) then return 'drawn'; end if;
  select array_agg(id order by id), count(*) into v_from, v_n from ss_people where event_id = p_event;
  if v_n < 3 then return 'invalid'; end if;
  for attempt in 1..2000 loop
    select array_agg(id order by random()) into v_to from ss_people where event_id = p_event;
    v_ok := true;
    for i in 1..v_n loop
      if v_from[i] = v_to[i]
         or v_to[i] = any ((select exclude from ss_people where id = v_from[i])::text[]) then
        v_ok := false; exit;
      end if;
    end loop;
    if v_ok then
      update ss_people p set gives_to = t.b, ready = false
      from unnest(v_from, v_to) as t(a, b) where p.id = t.a;
      update ss_events set drawn_at = now() where id = p_event;
      return 'ok';
    end if;
  end loop;
  return 'impossible';
end $$;

create or replace function public.ss_admin_reset_draw(p_event text, p_pass text)
returns text language plpgsql security definer set search_path = public as $$
declare v text := ss__admin(p_event, p_pass);
begin
  if v <> 'ok' then return v; end if;
  update ss_people set gives_to = null, ready = false where event_id = p_event;
  update ss_events set drawn_at = null where id = p_event;
  return 'ok';
end $$;

revoke all on function
  public.ss__check(text, text, text), public.ss__admin(text, text), public.ss__wishes(text),
  public.ss_event_create(text, text, text), public.ss_get_state(text), public.ss_join(text, text, text),
  public.ss_open(text, text), public.ss_me_save(text, text, text, boolean), public.ss_wish_save(text, text, jsonb),
  public.ss_wish_delete(text, text, text), public.ss_admin_get(text, text), public.ss_admin_save(text, text, jsonb),
  public.ss_admin_draw(text, text), public.ss_admin_reset_draw(text, text)
from public, anon, authenticated;

grant execute on function
  public.ss_event_create(text, text, text), public.ss_get_state(text), public.ss_join(text, text, text),
  public.ss_open(text, text), public.ss_me_save(text, text, text, boolean), public.ss_wish_save(text, text, jsonb),
  public.ss_wish_delete(text, text, text), public.ss_admin_get(text, text), public.ss_admin_save(text, text, jsonb),
  public.ss_admin_draw(text, text), public.ss_admin_reset_draw(text, text)
to anon, authenticated;
