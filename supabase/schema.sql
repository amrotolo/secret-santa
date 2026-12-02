-- Secret Santa: database setup for Supabase (Postgres).
-- Paste this whole file into the Supabase SQL editor and run it once.
--
-- How access works: the tables are locked (row level security on, no grants).
-- The browser can only call the ss_* functions below. Who gives to whom is
-- never sent to anyone except the giver, and only after their PIN checks out.

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.ss_settings (
  id int primary key default 1 check (id = 1),
  title text not null default 'Secret Santa',
  budget text check (budget is null or char_length(budget) <= 40),
  exchange_date date,
  details text check (details is null or char_length(details) <= 300),
  admin_hash text,
  drawn_at timestamptz
);
insert into public.ss_settings (id) values (1) on conflict do nothing;

create table if not exists public.ss_people (
  id text primary key check (id ~ '^[a-z0-9-]{1,40}$'),
  name text not null check (char_length(name) between 1 and 40),
  pin_hash text,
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

alter table public.ss_settings enable row level security;
alter table public.ss_people enable row level security;
alter table public.ss_wishes enable row level security;
alter table public.ss_attempts enable row level security;
revoke all on public.ss_settings, public.ss_people, public.ss_wishes, public.ss_attempts from anon, authenticated;

-- ---------- private helpers (not callable from the browser) ----------

-- Checks a passcode or PIN. Returns 'ok', 'bad', 'unset', or 'locked'
-- (5 wrong tries locks that passcode or PIN for 15 minutes).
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

create or replace function public.ss__admin(p_pass text)
returns text language sql security definer set search_path = public, extensions as $$
  select ss__check('admin', p_pass, (select admin_hash from ss_settings where id = 1));
$$;

create or replace function public.ss__person(p_person text, p_pin text)
returns text language sql security definer set search_path = public, extensions as $$
  select ss__check('pin:' || p_person, p_pin, (select pin_hash from ss_people where id = p_person));
$$;

create or replace function public.ss__wishes(p_person text)
returns jsonb language sql security definer set search_path = public stable as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'title', title, 'url', url, 'note', note) order by created_at), '[]'::jsonb)
  from ss_wishes where person_id = p_person;
$$;

-- ---------- functions the app calls ----------

-- What everyone may see: the event details and who is taking part. No matches, no wishes.
create or replace function public.ss_get_state()
returns jsonb language sql security definer set search_path = public stable as $$
  select jsonb_build_object(
    'settings', (select jsonb_build_object('title', title, 'budget', budget, 'exchange_date', exchange_date,
                   'details', details, 'has_admin', admin_hash is not null, 'drawn', drawn_at is not null)
                 from ss_settings where id = 1),
    'people', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'has_pin', pin_hash is not null,
                 'ready', ready) order by sort, name) from ss_people), '[]'::jsonb));
$$;

-- A person creates their PIN (4 to 8 digits). Only works while they have none.
create or replace function public.ss_pin_set(p_person text, p_pin text)
returns text language plpgsql security definer set search_path = public, extensions as $$
begin
  if p_pin is null or p_pin !~ '^[0-9]{4,8}$' then return 'invalid'; end if;
  update ss_people set pin_hash = crypt(p_pin, gen_salt('bf')) where id = p_person and pin_hash is null;
  if found then return 'ok'; end if;
  return 'bad';
end $$;

-- With the right PIN, returns this person's own wish list and, once names are drawn,
-- the person they are buying for along with that person's wish list.
create or replace function public.ss_login(p_person text, p_pin text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v text := ss__person(p_person, p_pin); v_me ss_people; v_to ss_people;
begin
  if v <> 'ok' then return jsonb_build_object('status', v); end if;
  select * into v_me from ss_people where id = p_person;
  select * into v_to from ss_people where id = v_me.gives_to;
  return jsonb_build_object('status', 'ok',
    'me', jsonb_build_object('wish_note', v_me.wish_note, 'ready', v_me.ready, 'wishes', ss__wishes(p_person)),
    'match', case when v_to.id is null then null else
      jsonb_build_object('id', v_to.id, 'name', v_to.name, 'wish_note', v_to.wish_note, 'wishes', ss__wishes(v_to.id)) end);
end $$;

create or replace function public.ss_me_save(p_person text, p_pin text, p_note text, p_ready boolean)
returns text language plpgsql security definer set search_path = public as $$
declare v text := ss__person(p_person, p_pin);
begin
  if v <> 'ok' then return v; end if;
  update ss_people set wish_note = nullif(left(btrim(coalesce(p_note, '')), 500), ''), ready = coalesce(p_ready, ready)
  where id = p_person;
  return 'ok';
end $$;

create or replace function public.ss_wish_save(p_person text, p_pin text, p_wish jsonb)
returns text language plpgsql security definer set search_path = public as $$
declare v text := ss__person(p_person, p_pin); v_id text := p_wish->>'id'; v_owner text;
begin
  if v <> 'ok' then return v; end if;
  select person_id into v_owner from ss_wishes where id = v_id;
  if v_owner is not null and v_owner <> p_person then return 'bad'; end if;
  if v_owner is null and (select count(*) from ss_wishes where person_id = p_person) >= 20 then return 'full'; end if;
  insert into ss_wishes (id, person_id, title, url, note)
  values (v_id, p_person, btrim(p_wish->>'title'), nullif(btrim(p_wish->>'url'), ''), nullif(btrim(p_wish->>'note'), ''))
  on conflict (id) do update set title = excluded.title, url = excluded.url, note = excluded.note;
  return 'ok';
exception when others then return 'invalid';
end $$;

create or replace function public.ss_wish_delete(p_person text, p_pin text, p_id text)
returns text language plpgsql security definer set search_path = public as $$
declare v text := ss__person(p_person, p_pin);
begin
  if v <> 'ok' then return v; end if;
  delete from ss_wishes where id = p_id and person_id = p_person;
  return 'ok';
end $$;

-- First-time setup: sets the admin passcode if there isn't one yet.
create or replace function public.ss_admin_init(p_pass text)
returns text language plpgsql security definer set search_path = public, extensions as $$
begin
  if p_pass is null or char_length(p_pass) < 4 or char_length(p_pass) > 72 then return 'invalid'; end if;
  update ss_settings set admin_hash = crypt(p_pass, gen_salt('bf')) where id = 1 and admin_hash is null;
  if found then return 'ok'; end if;
  return 'bad';
end $$;

-- Checks the passcode and returns what only the organizer needs: the "can't be matched" rules.
create or replace function public.ss_admin_get(p_pass text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v text := ss__admin(p_pass);
begin
  if v <> 'ok' then return jsonb_build_object('status', v); end if;
  return jsonb_build_object('status', 'ok', 'people',
    coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'exclude', to_jsonb(exclude)) order by sort, name)
              from ss_people), '[]'::jsonb));
end $$;

-- Saves the event details and the people. Once names are drawn, people can be renamed
-- but not added, removed or given new rules: reset the draw first.
create or replace function public.ss_admin_save(p_pass text, p_cfg jsonb)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare
  v text := ss__admin(p_pass);
  v_new text := p_cfg->>'new_pass';
  v_people jsonb := coalesce(p_cfg->'people', '[]');
  v_drawn boolean;
begin
  if v <> 'ok' then return v; end if;
  if jsonb_array_length(v_people) > 30 then return 'full'; end if;
  if v_new is not null and (char_length(v_new) < 4 or char_length(v_new) > 72) then return 'invalid'; end if;
  select drawn_at is not null into v_drawn from ss_settings where id = 1;

  if v_drawn and (
       exists (select 1 from ss_people where id not in (select x->>'id' from jsonb_array_elements(v_people) x))
    or exists (select 1 from jsonb_array_elements(v_people) x where x->>'id' not in (select id from ss_people))) then
    return 'drawn';
  end if;

  update ss_settings set
    title = left(coalesce(nullif(btrim(p_cfg->>'title'), ''), title), 80),
    budget = nullif(left(btrim(coalesce(p_cfg->>'budget', '')), 40), ''),
    exchange_date = nullif(p_cfg->>'exchange_date', '')::date,
    details = nullif(left(btrim(coalesce(p_cfg->>'details', '')), 300), ''),
    admin_hash = case when v_new is null then admin_hash else crypt(v_new, gen_salt('bf')) end
  where id = 1;

  if v_drawn then
    update ss_people p set name = left(btrim(x->>'name'), 40)
    from jsonb_array_elements(v_people) x where p.id = x->>'id';
    return 'ok';
  end if;

  delete from ss_people where id not in (select x->>'id' from jsonb_array_elements(v_people) x);
  insert into ss_people (id, name, sort, exclude)
    select x->>'id', left(btrim(x->>'name'), 40), (ord - 1)::int,
           coalesce((select array_agg(e) from jsonb_array_elements_text(coalesce(x->'exclude', '[]')) e
                     where e <> x->>'id' and e in (select y->>'id' from jsonb_array_elements(v_people) y)), '{}')
    from jsonb_array_elements(v_people) with ordinality as t(x, ord)
  on conflict (id) do update set name = excluded.name, sort = excluded.sort, exclude = excluded.exclude;
  return 'ok';
exception when check_violation or not_null_violation or invalid_datetime_format or datetime_field_overflow then return 'invalid';
end $$;

-- Draws names: everyone gives to exactly one other person, never themselves and never
-- someone on their "can't be matched" list. Returns 'impossible' if the rules allow no draw.
create or replace function public.ss_admin_draw(p_pass text)
returns text language plpgsql security definer set search_path = public as $$
declare
  v text := ss__admin(p_pass);
  v_from text[]; v_to text[]; v_n int; v_ok boolean;
begin
  if v <> 'ok' then return v; end if;
  if (select drawn_at is not null from ss_settings where id = 1) then return 'drawn'; end if;
  select array_agg(id order by id), count(*) into v_from, v_n from ss_people;
  if v_n < 3 then return 'invalid'; end if;
  for attempt in 1..2000 loop
    select array_agg(id order by random()) into v_to from ss_people;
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
      update ss_settings set drawn_at = now() where id = 1;
      return 'ok';
    end if;
  end loop;
  return 'impossible';
end $$;

create or replace function public.ss_admin_reset_draw(p_pass text)
returns text language plpgsql security definer set search_path = public as $$
declare v text := ss__admin(p_pass);
begin
  if v <> 'ok' then return v; end if;
  update ss_people set gives_to = null, ready = false where true;
  update ss_settings set drawn_at = null where id = 1;
  return 'ok';
end $$;

create or replace function public.ss_admin_reset_pin(p_pass text, p_person text)
returns text language plpgsql security definer set search_path = public as $$
declare v text := ss__admin(p_pass);
begin
  if v <> 'ok' then return v; end if;
  update ss_people set pin_hash = null where id = p_person;
  delete from ss_attempts where key = 'pin:' || p_person;
  return 'ok';
end $$;

revoke all on function
  public.ss__check(text, text, text), public.ss__admin(text), public.ss__person(text, text), public.ss__wishes(text),
  public.ss_get_state(), public.ss_pin_set(text, text), public.ss_login(text, text),
  public.ss_me_save(text, text, text, boolean), public.ss_wish_save(text, text, jsonb), public.ss_wish_delete(text, text, text),
  public.ss_admin_init(text), public.ss_admin_get(text), public.ss_admin_save(text, jsonb), public.ss_admin_draw(text),
  public.ss_admin_reset_draw(text), public.ss_admin_reset_pin(text, text)
from public, anon, authenticated;

grant execute on function
  public.ss_get_state(), public.ss_pin_set(text, text), public.ss_login(text, text),
  public.ss_me_save(text, text, text, boolean), public.ss_wish_save(text, text, jsonb), public.ss_wish_delete(text, text, text),
  public.ss_admin_init(text), public.ss_admin_get(text), public.ss_admin_save(text, jsonb), public.ss_admin_draw(text),
  public.ss_admin_reset_draw(text), public.ss_admin_reset_pin(text, text)
to anon, authenticated;
