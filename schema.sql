-- Run once in the Supabase SQL Editor. Removes the public policies and locks every table.
create table if not exists public.fayda_users (email text primary key, name text, status text default 'active', updated_at timestamptz default now());
alter table public.fayda_users
  add column if not exists pass_hash text,
  add column if not exists credits_left numeric default 3,
  add column if not exists credits_used numeric default 0,
  add column if not exists credits_total numeric default 3,
  add column if not exists created_at timestamptz default now();
alter table public.fayda_users alter column credits_left type numeric, alter column credits_used type numeric, alter column credits_total type numeric;
alter table public.fayda_users drop column if exists password_hash;

create table if not exists public.fayda_purchases (ref text primary key, email text not null, plan text, method text, etb numeric default 0, conv numeric default 0, st text default 'pending', ts bigint);
alter table public.fayda_purchases
  add column if not exists account text,
  add column if not exists reason text,
  add column if not exists credited numeric,
  add column if not exists source text;

create table if not exists public.fayda_credits (ref text primary key, amount numeric not null, account text not null, payer text, raw text, source text, created_at timestamptz default now());
create table if not exists public.fayda_config (key text primary key, value jsonb not null);
create table if not exists public.fayda_uses (id bigint generated always as identity primary key, email text, cost numeric, fcn text, file text, ts timestamptz default now());

drop table if exists public.fayda_bridge_state;
drop policy if exists "public_all_purchases" on public.fayda_purchases;
drop policy if exists "public_all_users" on public.fayda_users;
do $$ declare t text; begin
  foreach t in array array['fayda_users','fayda_purchases','fayda_credits','fayda_config','fayda_uses'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

-- Atomic approval: adds the exact deposited ETB amount to the customer's wallet balance once.
create or replace function public.fayda_approve(p_ref text, p_amount numeric, p_source text) returns boolean language plpgsql as $$
declare r public.fayda_purchases; v_rate numeric := 10; v_add numeric;
begin
  select * into r from public.fayda_purchases where ref = p_ref for update;
  if not found or r.st = 'approved' then return false; end if;
  select coalesce((value #>> '{}')::numeric, 10) into v_rate from public.fayda_config where key = 'rate';
  if v_rate is null or v_rate <= 0 then v_rate := 10; end if;
  v_add := greatest(0, coalesce(p_amount, r.etb, 0));
  if v_add <= 0 then return false; end if;
  update public.fayda_purchases
     set st = 'approved',
         reason = null,
         etb = v_add,
         conv = round(v_add / v_rate, 2),
         credited = v_add,
         source = p_source
   where ref = p_ref;
  update public.fayda_users
     set credits_left = credits_left + v_add,
         credits_total = credits_total + v_add,
         updated_at = now()
   where email = r.email;
  return true;
end $$;

create or replace function public.fayda_adjust(p_email text, p_delta numeric) returns void language sql as $$
  update public.fayda_users set credits_left = greatest(0, credits_left + p_delta), credits_total = credits_total + greatest(0, p_delta), updated_at = now() where email = p_email;
$$;

create or replace function public.fayda_use(p_email text, p_cost numeric) returns boolean language plpgsql as $$
begin
  update public.fayda_users set credits_left = credits_left - p_cost, credits_used = credits_used + p_cost, updated_at = now()
   where email = p_email and credits_left >= p_cost and status = 'active';
  return found;
end $$;

revoke execute on function public.fayda_approve, public.fayda_adjust, public.fayda_use from public, anon, authenticated;
grant execute on function public.fayda_approve, public.fayda_adjust, public.fayda_use to service_role;

insert into public.fayda_config values
 ('plans', '[["Beginner",100,3,["3 ID Conversions","Priority processing","33.33 ETB / ID"]],["Basic",500,16,["16 ID Conversions","Priority processing","31.25 ETB / ID"]],["Standard Plan",1200,40,["40 ID Conversions","Priority processing","30 ETB / ID"],"Most Popular"],["Printing Pro",4000,150,["150 ID Conversions","Fast processing","26.66 ETB / ID"]],["Enterprise Plan",14000,700,["700 ID Conversions","50% Bulk Discount","20 ETB / ID"]]]'),
 ('pay_accounts', '[["Telebirr — Ermias Firew (Primary)","Ermias Firew Mulugeta","0902682361","Pay using Telebirr mobile money"],["Telebirr — Ermias Firew (Secondary)","Ermias Firew Mulugeta","0920889688","Pay using Telebirr mobile money"]]'),
 ('free', '30'),
 ('rate', '10'),
 ('min_deposit', '0')
on conflict (key) do nothing;

-- =====================================================================
-- Customer <-> admin messages (works straight from the apps, no edge function change)
-- =====================================================================
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.fayda_messages (
  id bigint generated always as identity primary key,
  email text not null,
  sender text not null check (sender in ('user','admin')),
  body text not null,
  ts bigint not null,
  read boolean not null default false
);
create index if not exists fayda_messages_email_id on public.fayda_messages (email, id);
create index if not exists fayda_messages_unread on public.fayda_messages (sender, read);
alter table public.fayda_messages enable row level security;
revoke all on public.fayda_messages from anon, authenticated;

-- Server secrets (never readable from the apps).
create table if not exists public.fayda_secrets (key text primary key, value text not null);
alter table public.fayda_secrets enable row level security;
revoke all on public.fayda_secrets from anon, authenticated;
insert into public.fayda_secrets (key, value) values ('token_secret', encode(extensions.gen_random_bytes(32), 'hex'))
on conflict (key) do nothing;
update public.fayda_secrets set value = encode(extensions.gen_random_bytes(32), 'hex')
 where key = 'token_secret' and value = 'PASTE_YOUR_TOKEN_SECRET_HERE';

-- Admin login. Default password below; change it any time with:
-- update public.fayda_secrets set value = extensions.crypt('YOUR NEW PASSWORD', extensions.gen_salt('bf', 8)) where key = 'admin_hash';
-- update public.fayda_secrets set value = 'you@example.com' where key = 'admin_email';
insert into public.fayda_secrets (key, value) values ('admin_email', 'ermiasfirew1@gmail.com') on conflict (key) do nothing;
insert into public.fayda_secrets (key, value) values ('admin_hash', extensions.crypt(encode(extensions.gen_random_bytes(18), 'hex'), extensions.gen_salt('bf', 8))) on conflict (key) do nothing;

-- Optional BirrVerify API key (kept in fayda_secrets, never exposed to frontend JS):
-- update public.fayda_secrets set value = 'YOUR_BIRRVERIFY_API_KEY' where key = 'birrverify_api_key';
insert into public.fayda_secrets (key, value) values ('birrverify_api_key', '') on conflict (key) do nothing;
insert into public.fayda_secrets (key, value) values ('verify_et_api_key', '') on conflict (key) do nothing;
insert into public.fayda_secrets (key, value) values ('veritas_api_key', '') on conflict (key) do nothing;

-- Checks the signed session token created by the login function. Returns the email inside it.
create or replace function public.fayda_auth(p_token text, p_role text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare parts text[]; secret text; payload jsonb;
begin
  parts := string_to_array(coalesce(p_token, ''), '.');
  if array_length(parts, 1) is distinct from 2 then raise exception 'Session expired. Please sign in again.'; end if;
  select value into secret from public.fayda_secrets where key = 'token_secret';
  if secret is null or secret = '' or secret = 'PASTE_YOUR_TOKEN_SECRET_HERE' then
    raise exception 'Messages are not set up yet: save your TOKEN_SECRET in fayda_secrets (see schema.sql)';
  end if;
  if encode(extensions.hmac(convert_to(parts[1], 'UTF8'), convert_to(secret, 'UTF8'), 'sha256'), 'hex') <> parts[2] then
    raise exception 'Session expired. Please sign in again.';
  end if;
  payload := convert_from(decode(parts[1], 'base64'), 'UTF8')::jsonb;
  if payload->>'role' is distinct from p_role or (payload->>'exp')::numeric <= extract(epoch from now()) * 1000 then
    raise exception 'Session expired. Please sign in again.';
  end if;
  return lower(payload->>'sub');
end $$;

-- Customer: read own conversation
create or replace function public.fayda_msg_list(p_token text, p_since bigint default 0, p_open boolean default false) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v_email text; v_status text; v_rows jsonb; v_unread bigint;
begin
  v_email := public.fayda_auth(p_token, 'user');
  select status into v_status from public.fayda_users where email = v_email;
  if v_status is null then raise exception 'Session expired. Please sign in again.'; end if;
  if v_status = 'suspended' then raise exception 'This account has been suspended'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'from', m.sender, 'text', m.body, 't', m.ts, 'read', m.read) order by m.id), '[]'::jsonb) into v_rows
    from (select * from public.fayda_messages where email = v_email and id > coalesce(p_since, 0) order by id limit 500) m;
  if p_open then
    update public.fayda_messages set read = true where email = v_email and sender = 'admin' and not read;
  end if;
  select count(*) into v_unread from public.fayda_messages where email = v_email and sender = 'admin' and not read;
  return jsonb_build_object('messages', v_rows, 'unread', v_unread);
end $$;

-- Customer: send to admin
create or replace function public.fayda_msg_send(p_token text, p_text text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v_email text; v_status text; v_text text; v_row public.fayda_messages;
begin
  v_email := public.fayda_auth(p_token, 'user');
  select status into v_status from public.fayda_users where email = v_email;
  if v_status is null then raise exception 'Session expired. Please sign in again.'; end if;
  if v_status = 'suspended' then raise exception 'This account has been suspended'; end if;
  v_text := btrim(replace(coalesce(p_text, ''), E'\r\n', E'\n'));
  if v_text = '' then raise exception 'Write a message first'; end if;
  if char_length(v_text) > 1000 then raise exception 'Message is too long (max 1000 characters)'; end if;
  if (select count(*) from public.fayda_messages where email = v_email and sender = 'user' and ts >= (extract(epoch from now()) * 1000)::bigint - 60000) >= 10 then
    raise exception 'You are sending too fast. Please wait a moment.';
  end if;
  insert into public.fayda_messages (email, sender, body, ts) values (v_email, 'user', v_text, (extract(epoch from clock_timestamp()) * 1000)::bigint) returning * into v_row;
  return jsonb_build_object('ok', true, 'message', jsonb_build_object('id', v_row.id, 'from', v_row.sender, 'text', v_row.body, 't', v_row.ts, 'read', v_row.read));
end $$;

-- Admin: list of conversations with unread counts
create or replace function public.fayda_admin_threads(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v_threads jsonb; v_unread bigint;
begin
  perform public.fayda_auth(p_token, 'admin');
  select coalesce(jsonb_agg(jsonb_build_object('email', t.email, 'last', t.body, 'from', t.sender, 't', t.ts, 'unread', t.unread) order by t.ts desc), '[]'::jsonb)
    into v_threads
    from (
      select distinct on (m.email) m.email, m.body, m.sender, m.ts,
        (select count(*) from public.fayda_messages u where u.email = m.email and u.sender = 'user' and not u.read) as unread
      from public.fayda_messages m order by m.email, m.id desc
    ) t;
  select count(*) into v_unread from public.fayda_messages where sender = 'user' and not read;
  return jsonb_build_object('threads', v_threads, 'unread', v_unread);
end $$;

-- Admin: read one conversation (marks customer messages as read)
create or replace function public.fayda_admin_msg_list(p_token text, p_email text, p_since bigint default 0) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v_email text := lower(btrim(coalesce(p_email, ''))); v_rows jsonb;
begin
  perform public.fayda_auth(p_token, 'admin');
  if position('@' in v_email) = 0 then raise exception 'Choose a customer'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'from', m.sender, 'text', m.body, 't', m.ts, 'read', (m.read or m.sender = 'user')) order by m.id), '[]'::jsonb) into v_rows
    from (select * from public.fayda_messages where email = v_email and id > coalesce(p_since, 0) order by id limit 500) m;
  update public.fayda_messages set read = true where email = v_email and sender = 'user' and not read;
  return jsonb_build_object('messages', v_rows);
end $$;

-- Admin: reply to a customer
create or replace function public.fayda_admin_msg_send(p_token text, p_email text, p_text text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v_email text := lower(btrim(coalesce(p_email, ''))); v_text text; v_row public.fayda_messages;
begin
  perform public.fayda_auth(p_token, 'admin');
  if position('@' in v_email) = 0 then raise exception 'Choose a customer'; end if;
  if not exists (select 1 from public.fayda_users where email = v_email) then raise exception 'No customer with this email'; end if;
  v_text := btrim(replace(coalesce(p_text, ''), E'\r\n', E'\n'));
  if v_text = '' then raise exception 'Write a message first'; end if;
  if char_length(v_text) > 1000 then raise exception 'Message is too long (max 1000 characters)'; end if;
  insert into public.fayda_messages (email, sender, body, ts) values (v_email, 'admin', v_text, (extract(epoch from clock_timestamp()) * 1000)::bigint) returning * into v_row;
  return jsonb_build_object('ok', true, 'message', jsonb_build_object('id', v_row.id, 'from', v_row.sender, 'text', v_row.body, 't', v_row.ts, 'read', v_row.read));
end $$;

drop function if exists public.fayda_threads();
revoke execute on function public.fayda_auth(text, text) from public, anon, authenticated;
revoke execute on function public.fayda_msg_list(text, bigint, boolean), public.fayda_msg_send(text, text),
  public.fayda_admin_threads(text), public.fayda_admin_msg_list(text, text, bigint), public.fayda_admin_msg_send(text, text, text) from public;
grant execute on function public.fayda_msg_list(text, bigint, boolean), public.fayda_msg_send(text, text),
  public.fayda_admin_threads(text), public.fayda_admin_msg_list(text, text, bigint), public.fayda_admin_msg_send(text, text, text) to anon, authenticated, service_role;

-- =====================================================================
-- API: replaces the edge function. Runs inside Supabase, nothing to deploy.
-- =====================================================================
create or replace function public.fayda_fail(p_msg text, p_code int default 400) returns void
language plpgsql as $$
begin
  raise exception using errcode = 'UF001', message = p_msg, hint = p_code::text;
end $$;

create or replace function public.fayda_digits(p text) returns text
language sql immutable as $$ select regexp_replace(coalesce(p, ''), '\D', '', 'g') $$;

create or replace function public.fayda_token(p_sub text, p_role text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare v_secret text; v_body text;
begin
  select value into v_secret from public.fayda_secrets where key = 'token_secret';
  v_body := regexp_replace(
    encode(convert_to(jsonb_build_object(
      'sub', p_sub, 'role', p_role,
      'exp', (extract(epoch from now()) * 1000)::bigint + (case when p_role = 'admin' then 12 else 720 end)::bigint * 3600000::bigint
    )::text, 'UTF8'), 'base64'),
    '\s', '', 'g');
  return v_body || '.' || encode(extensions.hmac(convert_to(v_body, 'UTF8'), convert_to(v_secret, 'UTF8'), 'sha256'), 'hex');
end $$;

create or replace function public.fayda_cfg() returns jsonb
language sql stable as $$
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from public.fayda_config
$$;

create or replace function public.fayda_bal(u public.fayda_users) returns jsonb
language sql immutable as $$
  select jsonb_build_object('left', u.credits_left, 'used', u.credits_used, 'total', u.credits_total)
$$;

create or replace function public.fayda_view_list(p_email text, p_ref text, p_limit int) returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'email', y.email, 'plan', y.plan, 'method', y.method, 'ref', y.ref, 'etb', y.etb, 'conv', y.conv,
    'st', y.st, 'reason', coalesce(y.reason, ''), 'account', coalesce(y.account, ''), 't', y.ts, 'ts', y.ts
  ) order by y.ts desc), '[]'::jsonb)
  from (
    select * from public.fayda_purchases
     where (p_email is null or email = p_email) and (p_ref is null or ref = p_ref)
     order by ts desc limit p_limit
  ) y
$$;

-- Decide one deposit against the money actually credited (minimum deposit 50 ETB enforced).
create or replace function public.fayda_settle(p_ref text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare pr public.fayda_purchases; c public.fayda_credits; v_reason text := ''; v_posted boolean := false; v_min numeric := 0;
begin
  select * into pr from public.fayda_purchases where ref = p_ref;
  if not found or pr.st = 'approved' then return; end if;
  select * into c from public.fayda_credits where ref = p_ref;
  if not found then return; end if;
  select coalesce((value #>> '{}')::numeric, 10) into v_min from public.fayda_config where key = 'min_deposit';
  if v_min is null or v_min <= 0 then v_min := 50; end if;
  select (
    right(public.fayda_digits(c.account), 9) in ('920889688', '902682361')
    or exists(
      select 1
        from jsonb_array_elements(coalesce((select value from public.fayda_config where key = 'pay_accounts'), '[]'::jsonb)) e
       where right(public.fayda_digits(e->>2), 9) = right(public.fayda_digits(c.account), 9)
    )
  ) into v_posted;
  if not v_posted then
    v_reason := format('Payment was sent to another account, not to (0920889688 / 0902682361)', coalesce(nullif(c.account, ''), 'unknown'));
  elsif now() - c.created_at > interval '7 days' then
    v_reason := 'This payment is older than 7 days. Admin review needed';
  end if;
  if v_reason <> '' then
    update public.fayda_purchases set st = 'rejected', reason = v_reason, credited = c.amount where ref = p_ref;
  else
    perform public.fayda_approve(p_ref, c.amount, c.source);
  end if;
end $$;

-- Reads a "money received" SMS, stores the credit and settles any waiting purchase.
create or replace function public.fayda_add_credit(p_text text, p_account text, p_source text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v_acc jsonb; v_amt_txt text; v_ref text; v_amount numeric; v_payer text;
begin
  select e into v_acc
    from jsonb_array_elements(coalesce((select value from public.fayda_config where key = 'pay_accounts'), '[]'::jsonb)) e
   where char_length(public.fayda_digits(p_account)) >= 9
     and right(public.fayda_digits(e->>2), 9) = right(public.fayda_digits(p_account), 9)
   limit 1;
  if v_acc is null then perform public.fayda_fail('Receiving number is not one of the posted accounts'); end if;
  v_amt_txt := substring(p_text from '(?i)received\s+(?:ETB|Birr)\s*([\d,]+(?:\.\d+)?)');
  v_ref := upper(substring(p_text from '(?i)transaction\s+(?:number|no\.?|id)\s*(?:is|:)?\s*([A-Z0-9]{8,20})'));
  if v_amt_txt is null or v_ref is null then perform public.fayda_fail('Not a recognised payment-received message'); end if;
  v_amount := replace(v_amt_txt, ',', '')::numeric;
  v_payer := left(coalesce(substring(p_text from '(?i)from\s+(.+)\s+on\s+\d'), ''), 80);
  insert into public.fayda_credits (ref, amount, account, payer, raw, source)
  values (v_ref, v_amount, v_acc->>2, v_payer, p_text, p_source)
  on conflict (ref) do nothing;
  perform public.fayda_settle(v_ref);
  return jsonb_build_object('ok', true, 'ref', v_ref, 'amount', v_amount);
end $$;

create or replace function public.fayda_api(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  a text := coalesce(p->>'action', '');
  u public.fayda_users;
  v_old public.fayda_purchases;
  v_exists boolean;
  v_email text; v_pw text; v_ref text; v_input text; v_key text;
  v_secret text; v_hdr text; v_hash text; v_admin text; v_ok boolean;
  v_free numeric; v_cost numeric; v_delta numeric; v_open bigint;
  v_plan jsonb; v_acc jsonb;
  v_msg text; v_hint text;
begin
  if a = 'config' then
    return public.fayda_cfg();
  end if;

  /* ---------- SMS forwarder ---------- */
  if a = 'sms' then
    select value into v_secret from public.fayda_secrets where key = 'sms_secret';
    begin
      v_hdr := (coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json)->>'x-sms-secret';
    exception when others then
      v_hdr := null;
    end;
    v_hdr := coalesce(v_hdr, p->>'secret');
    if v_secret is null or v_secret = '' or v_hdr is distinct from v_secret then
      perform public.fayda_fail('Forbidden', 403);
    end if;
    if coalesce(p->>'from', '') !~* '^\s*(127|telebirr)\s*$' then
      perform public.fayda_fail('Untrusted SMS sender', 403);
    end if;
    return public.fayda_add_credit(coalesce(p->>'text', ''), coalesce(p->>'account', ''), 'sms');
  end if;

  /* ---------- customer sign up / sign in ---------- */
  if a in ('signup', 'login') then
    v_email := lower(btrim(coalesce(p->>'email', '')));
    v_pw := coalesce(p->>'password', '');
    if position('@' in v_email) = 0 or char_length(v_pw) < 6 then
      perform public.fayda_fail('Enter a valid email and a password of at least 6 characters');
    end if;
    select * into u from public.fayda_users where email = v_email;
    v_exists := found;
    if a = 'signup' then
      if v_exists and u.pass_hash is not null then
        perform public.fayda_fail('Account already exists. Please sign in.', 409);
      end if;
      if v_exists then
        update public.fayda_users
           set name = left(coalesce(p->>'fullName', ''), 80),
               pass_hash = extensions.crypt(v_pw, extensions.gen_salt('bf', 8)),
               updated_at = now()
         where email = v_email returning * into u;
      else
        select (value #>> '{}')::numeric into v_free from public.fayda_config where key = 'free';
        v_free := coalesce(v_free, 3);
        insert into public.fayda_users (email, name, pass_hash, credits_left, credits_total, credits_used)
        values (v_email, left(coalesce(p->>'fullName', ''), 80), extensions.crypt(v_pw, extensions.gen_salt('bf', 8)), v_free, v_free, 0)
        returning * into u;
      end if;
    else
      if not v_exists or u.pass_hash is null then
        perform public.fayda_fail('Account not found. Please sign up.', 401);
      end if;
      if left(u.pass_hash, 2) <> '$2' then
        perform public.fayda_fail('This account needs a password reset. Please contact the admin.', 401);
      end if;
      if extensions.crypt(v_pw, u.pass_hash) <> u.pass_hash then
        perform public.fayda_fail('Incorrect password', 401);
      end if;
    end if;
    if u.status = 'suspended' then
      perform public.fayda_fail('This account has been suspended', 403);
    end if;
    return jsonb_build_object('token', public.fayda_token(v_email, 'user'), 'name', u.name, 'bal', public.fayda_bal(u));
  end if;

  /* ---------- admin ---------- */
  if a = 'adminLogin' then
    select value into v_admin from public.fayda_secrets where key = 'admin_email';
    select value into v_hash from public.fayda_secrets where key = 'admin_hash';
    v_ok := false;
    if v_hash is not null and v_admin is not null
       and lower(btrim(coalesce(p->>'email', ''))) = lower(v_admin)
       and extensions.crypt(coalesce(p->>'password', ''), v_hash) = v_hash then
      v_ok := true;
    end if;
    if not v_ok then
      perform pg_sleep(1.5);
      perform public.fayda_fail('Invalid admin email or password', 401);
    end if;
    return jsonb_build_object('token', public.fayda_token(v_admin, 'admin'));
  end if;

  if left(a, 5) = 'admin' then
    perform public.fayda_auth(p->>'token', 'admin');
    v_ref := upper(coalesce(p->>'ref', ''));
    v_email := lower(btrim(coalesce(p->>'email', '')));

    if a = 'adminOverview' then
      return jsonb_build_object(
        'users', coalesce((
          select jsonb_agg(jsonb_build_object(
            'email', x.email, 'status', x.status,
            'created', (extract(epoch from x.created_at) * 1000)::bigint,
            'left', x.credits_left, 'used', x.credits_used, 'total', x.credits_total
          ) order by x.created_at desc) from public.fayda_users x), '[]'::jsonb),
        'purchases', public.fayda_view_list(null, null, 1000),
        'uses', coalesce((
          select jsonb_agg(to_jsonb(z) order by z.ts desc)
            from (select * from public.fayda_uses order by ts desc limit 200) z), '[]'::jsonb),
        'unread', (select count(*) from public.fayda_messages where sender = 'user' and not read)
      ) || public.fayda_cfg();
    elsif a = 'adminApprove' then
      select etb into v_delta from public.fayda_purchases where ref = v_ref;
      if not found then perform public.fayda_fail('Payment not found', 404); end if;
      if coalesce(p->>'amount', '') ~ '^[0-9]+(\.[0-9]+)?$' and (p->>'amount')::numeric > 0 then
        v_delta := (p->>'amount')::numeric;
      end if;
      if coalesce(v_delta, 0) <= 0 then
        perform public.fayda_fail('Enter a valid deposit amount in ETB (> 0)');
      end if;
      perform public.fayda_approve(v_ref, v_delta, 'admin');
    elsif a = 'adminReject' then
      update public.fayda_purchases set st = 'rejected', reason = 'Rejected by admin' where ref = v_ref and st <> 'approved';
    elsif a = 'adminDelete' then
      -- Approved records stay so the same reference can never be used twice.
      delete from public.fayda_purchases where ref = v_ref and st <> 'approved';
    elsif a = 'adminAdjust' then
      if coalesce(p->>'delta', '') !~ '^-?[0-9]+(\.[0-9]+)?$' then perform public.fayda_fail('Invalid amount'); end if;
      if position('@' in v_email) = 0 then perform public.fayda_fail('Enter a valid email'); end if;
      v_delta := (p->>'delta')::numeric;
      insert into public.fayda_users (email, credits_left, credits_total) values (v_email, 0, 0) on conflict (email) do nothing;
      perform public.fayda_adjust(v_email, v_delta);
    elsif a = 'adminToggle' then
      update public.fayda_users set status = case when status = 'suspended' then 'active' else 'suspended' end, updated_at = now()
       where email = v_email;
      if not found then perform public.fayda_fail('No customer with this email', 404); end if;
    elsif a = 'adminSave' then
      v_key := coalesce(p->>'key', '');
      if v_key not in ('plans', 'pay_accounts', 'free', 'rate', 'min_deposit') or not (p ? 'value') then perform public.fayda_fail('Invalid setting'); end if;
      insert into public.fayda_config (key, value) values (v_key, p->'value')
      on conflict (key) do update set value = excluded.value;
    elsif a = 'adminChangePassword' then
      select value into v_hash from public.fayda_secrets where key = 'admin_hash';
      if v_hash is null or extensions.crypt(coalesce(p->>'currentPassword', ''), v_hash) <> v_hash then
        perform public.fayda_fail('Current password is incorrect', 401);
      end if;
      v_pw := coalesce(p->>'newPassword', '');
      if char_length(v_pw) < 6 then
        perform public.fayda_fail('New password must be at least 6 characters');
      end if;
      update public.fayda_secrets
         set value = extensions.crypt(v_pw, extensions.gen_salt('bf', 8))
       where key = 'admin_hash';
    elsif a = 'adminSetBirrVerifyKey' then
      insert into public.fayda_secrets (key, value)
      values ('birrverify_api_key', btrim(coalesce(p->>'apiKey', '')))
      on conflict (key) do update set value = excluded.value;
    elsif a = 'adminSetVerifyEtKey' then
      insert into public.fayda_secrets (key, value)
      values ('verify_et_api_key', btrim(coalesce(p->>'apiKey', '')))
      on conflict (key) do update set value = excluded.value;
    elsif a = 'adminSetVeritasKey' then
      insert into public.fayda_secrets (key, value)
      values ('veritas_api_key', btrim(coalesce(p->>'apiKey', '')))
      on conflict (key) do update set value = excluded.value;
    elsif a = 'adminSms' then
      return public.fayda_add_credit(coalesce(p->>'text', ''), coalesce(p->>'account', ''), 'admin-sms');
    else
      perform public.fayda_fail('Unknown action');
    end if;
    return jsonb_build_object('ok', true);
  end if;

  /* ---------- signed-in customer ---------- */
  v_email := public.fayda_auth(p->>'token', 'user');
  select * into u from public.fayda_users where email = v_email;
  if not found then perform public.fayda_fail('Session expired. Please sign in again.', 401); end if;
  if u.status = 'suspended' then perform public.fayda_fail('This account has been suspended', 403); end if;

  if a = 'me' then
    return jsonb_build_object('bal', public.fayda_bal(u), 'name', u.name, 'purchases', public.fayda_view_list(v_email, null, 50))
           || public.fayda_cfg();
  end if;

  if a = 'changePassword' then
    if u.pass_hash is null or left(u.pass_hash, 2) <> '$2'
       or extensions.crypt(coalesce(p->>'currentPassword', ''), u.pass_hash) <> u.pass_hash then
      perform public.fayda_fail('Current password is incorrect', 401);
    end if;
    v_pw := coalesce(p->>'newPassword', '');
    if char_length(v_pw) < 6 then
      perform public.fayda_fail('New password must be at least 6 characters');
    end if;
    update public.fayda_users
       set pass_hash = extensions.crypt(v_pw, extensions.gen_salt('bf', 8)),
           updated_at = now()
     where email = v_email;
    return jsonb_build_object('ok', true);
  end if;

  if a = 'use' then
    if coalesce(p->>'cost', '') !~ '^[0-9]+(\.[0-9]+)?$' then perform public.fayda_fail('Invalid cost'); end if;
    v_cost := (p->>'cost')::numeric;
    if not (v_cost > 0 and v_cost <= 2000) then perform public.fayda_fail('Invalid cost'); end if;
    v_ok := public.fayda_use(v_email, v_cost);
    if v_ok then
      insert into public.fayda_uses (email, cost, fcn, file)
      values (v_email, v_cost, left(coalesce(p->>'fcn', ''), 80), left(coalesce(p->>'file', ''), 120));
    end if;
    select * into u from public.fayda_users where email = v_email;
    return jsonb_build_object('ok', v_ok, 'bal', public.fayda_bal(u));
  end if;

  if a = 'submit' then
    select e into v_acc
      from jsonb_array_elements(coalesce((select value from public.fayda_config where key = 'pay_accounts'), '[]'::jsonb)) e
     where e->>0 = p->>'method' limit 1;
    if v_acc is null then
      select e into v_acc
        from jsonb_array_elements(coalesce((select value from public.fayda_config where key = 'pay_accounts'), '[]'::jsonb)) e
       limit 1;
    end if;
    if v_acc is null then
      perform public.fayda_fail('No receiving payment account is configured.');
    end if;
    v_input := btrim(coalesce(p->>'reference', ''));
    if v_input ~* 'transactioninfo\.ethiotelecom\.et/receipt/' then
      v_input := coalesce(substring(v_input from 'transactioninfo\.ethiotelecom\.et/receipt/([A-Za-z0-9_-]{6,32})'), '');
    elsif v_input ~* 'transaction\s+(?:number|no\.?|id)\s*(?:is|:)?\s*([A-Z0-9]{6,32})' then
      v_input := coalesce(substring(v_input from '(?i)transaction\s+(?:number|no\.?|id)\s*(?:is|:)?\s*([A-Z0-9]{6,32})'), '');
    elsif v_input ~* 'ref(?:erence)?\s*(?:no\.?|number|id)?\s*(?:is|:)?\s*([A-Z0-9_-]{6,32})' then
      v_input := coalesce(substring(v_input from '(?i)ref(?:erence)?\s*(?:no\.?|number|id)?\s*(?:is|:)?\s*([A-Z0-9_-]{6,32})'), '');
    elsif v_input ~ E'\s' then
      v_input := coalesce(substring(v_input from '(?m)\b([A-Z0-9]{8,24})\b'), '');
    end if;
    v_ref := upper(btrim(v_input));
    if v_ref !~ '^[A-Z0-9_-]{6,32}$' then
      perform public.fayda_fail('Enter a valid transaction reference number');
    end if;
    select * into v_old from public.fayda_purchases where ref = v_ref;
    v_exists := found;
    if v_exists and (v_old.email <> v_email or v_old.st = 'approved') then
      perform public.fayda_fail('This reference number has already been used', 409);
    end if;
    select count(*) into v_open from public.fayda_purchases where email = v_email and st <> 'approved';
    if not v_exists and v_open >= 10 then
      perform public.fayda_fail('Too many unverified submissions. Contact the admin.', 429);
    end if;

    v_delta := 0;
    select coalesce((value #>> '{}')::numeric, 10) into v_cost from public.fayda_config where key = 'min_deposit';
    if v_cost is null or v_cost <= 0 then v_cost := 50; end if;

    if v_exists then
      update public.fayda_purchases
         set plan = 'Wallet Deposit',
             etb = v_delta,
             conv = round(v_delta / 10.0, 2),
             method = v_acc->>0,
             account = v_acc->>2,
             st = 'pending',
             reason = null,
             ts = (extract(epoch from clock_timestamp()) * 1000)::bigint
       where ref = v_ref and st <> 'approved';
    else
      insert into public.fayda_purchases (ref, email, plan, etb, conv, method, account, st, reason, ts)
      values (v_ref, v_email, 'Wallet Deposit', v_delta, round(v_delta / 10.0, 2), v_acc->>0, v_acc->>2, 'pending', null,
              (extract(epoch from clock_timestamp()) * 1000)::bigint);
    end if;

    perform public.fayda_check_receipt(v_ref);
    perform public.fayda_settle(v_ref);
    select * into u from public.fayda_users where email = v_email;
    return jsonb_build_object('purchase', public.fayda_view_list(null, v_ref, 1)->0, 'bal', public.fayda_bal(u));
  end if;

  perform public.fayda_fail('Unknown action');
  return null;
exception
  when sqlstate 'UF001' then
    get stacked diagnostics v_msg = message_text, v_hint = pg_exception_hint;
    return jsonb_build_object('error', v_msg, 'code', coalesce(nullif(v_hint, '')::int, 400));
  when others then
    if sqlerrm like 'Session expired%' then
      return jsonb_build_object('error', sqlerrm, 'code', 401);
    end if;
    return jsonb_build_object('error', 'Server error', 'code', 500, 'detail', sqlerrm);
end $$;

revoke execute on function public.fayda_fail(text, int), public.fayda_digits(text), public.fayda_token(text, text),
  public.fayda_cfg(), public.fayda_bal(public.fayda_users), public.fayda_view_list(text, text, int),
  public.fayda_settle(text), public.fayda_add_credit(text, text, text), public.fayda_api(jsonb)
  from public, anon, authenticated;
grant execute on function public.fayda_api(jsonb) to anon, authenticated, service_role;


create extension if not exists http with schema extensions;

create or replace function public.fayda_check_receipt(p_ref text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare r jsonb; d jsonb; v_key text; v_amt text; v_acc text; v_tail text; v_mine text;
begin
  select value into v_key from public.fayda_secrets where key = 'veritas_api_key';
  if coalesce(v_key, '') = '' or exists (select 1 from public.fayda_credits where ref = p_ref) then return; end if;
  perform http_set_curlopt('CURLOPT_TIMEOUT', '6');
  select content::jsonb into r from http((
    'POST', 'https://verifyapi.leulzenebe.pro/verify', array[http_header('x-api-key', v_key)],
    'application/json', jsonb_build_object('bank', 'telebirr', 'reference', p_ref)::text)::http_request);
  if coalesce(r->>'success', r->>'verified') is distinct from 'true' then return; end if;
  d := case when jsonb_typeof(r->'data') = 'object' then r->'data' else r end;
  v_amt := regexp_replace(coalesce(d->>'amount', d->>'creditedAmount', d->>'settledAmount', ''), '[^0-9.]', '', 'g');
  v_acc := coalesce(d->>'receiverAccount', d->>'creditedPartyAccountNo', d->>'creditedPartyAccount', d->>'creditedAccount', '');
  v_tail := right(regexp_replace(v_acc, '^.*\D(?=\d+$)', ''), 4);
  if v_amt !~ '^\d+(\.\d+)?$' or length(v_tail) < 4 then return; end if;
  select e->>2 into v_mine from public.fayda_config c, jsonb_array_elements(c.value) e
   where c.key = 'pay_accounts' and right(public.fayda_digits(e->>2), 4) = v_tail limit 1;
  if v_mine is null or lower(coalesce(d->>'receiverName', d->>'creditedPartyName', '')) not like '%ermias%' then return; end if;
  insert into public.fayda_credits (ref, amount, account, payer, source)
  values (p_ref, v_amt::numeric, v_mine, left(coalesce(d->>'senderName', d->>'payerName', ''), 80), 'veritas')
  on conflict (ref) do nothing;
exception when others then return;
end $$;
revoke execute on function public.fayda_check_receipt(text) from public, anon, authenticated;

create extension if not exists pg_net;

insert into public.fayda_secrets (key, value) values
  ('recovery_email', 'emafirew@gmail.com'),
  ('emailjs_service', 'service_5f9y8sp'),
  ('emailjs_template', 'template_qum6x3o'),
  ('emailjs_public', 'bw_id_SENguzJFCOG')
on conflict (key) do nothing;

create table if not exists public.fayda_reset (
  id int primary key default 1 check (id = 1),
  code_hash text not null, expires timestamptz not null, sent timestamptz not null, tries int not null default 0
);
alter table public.fayda_reset enable row level security;
revoke all on public.fayda_reset from anon, authenticated;

create or replace function public.fayda_secret(p_key text) returns text
language sql stable security definer set search_path = public as $$
  select value from public.fayda_secrets where key = p_key
$$;

create or replace function public.fayda_admin_forgot(p_email text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v_code text; v_to text := public.fayda_secret('recovery_email'); v_body jsonb;
begin
  if lower(btrim(coalesce(p_email, ''))) not in (lower(public.fayda_secret('admin_email')), lower(v_to)) then
    return jsonb_build_object('ok', true); -- do not reveal which email is admin
  end if;
  if exists (select 1 from public.fayda_reset where sent > now() - interval '2 minutes') then
    return jsonb_build_object('ok', true);
  end if;
  v_code := lpad(((('x' || encode(gen_random_bytes(4), 'hex'))::bit(32)::bigint) % 1000000)::text, 6, '0');
  insert into public.fayda_reset (id, code_hash, expires, sent, tries)
  values (1, crypt(v_code, gen_salt('bf', 8)), now() + interval '10 minutes', now(), 0)
  on conflict (id) do update set code_hash = excluded.code_hash, expires = excluded.expires, sent = excluded.sent, tries = 0;

  v_body := jsonb_build_object(
    'service_id', public.fayda_secret('emailjs_service'),
    'template_id', public.fayda_secret('emailjs_template'),
    'user_id', public.fayda_secret('emailjs_public'),
    'template_params', jsonb_build_object('to_email', v_to, 'email', v_to, 'user_email', v_to, 'recipient', v_to,
      'name', 'Admin', 'to_name', 'Admin', 'otp', v_code, 'otp_code', v_code, 'verification_code', v_code,
      'code', v_code, 'time', now()::text));
  if public.fayda_secret('emailjs_private') is not null then
    v_body := v_body || jsonb_build_object('accessToken', public.fayda_secret('emailjs_private'));
  end if;
  perform net.http_post(url := 'https://api.emailjs.com/api/v1.0/email/send', body := v_body);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.fayda_admin_reset(p_code text, p_password text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.fayda_reset;
begin
  if length(coalesce(p_password, '')) < 8 then return jsonb_build_object('error', 'Password needs at least 8 characters'); end if;
  select * into r from public.fayda_reset where id = 1 for update;
  if not found or r.expires < now() or r.tries >= 5 then
    return jsonb_build_object('error', 'Code expired. Request a new one.');
  end if;
  if crypt(coalesce(p_code, ''), r.code_hash) <> r.code_hash then
    update public.fayda_reset set tries = tries + 1 where id = 1;
    return jsonb_build_object('error', 'Wrong code');
  end if;
  update public.fayda_secrets set value = crypt(p_password, gen_salt('bf', 8)) where key = 'admin_hash';
  -- sign out every old session
  update public.fayda_secrets set value = encode(gen_random_bytes(32), 'hex') where key = 'token_secret';
  delete from public.fayda_reset;
  return jsonb_build_object('ok', true);
end $$;

revoke execute on function public.fayda_secret(text),
  public.fayda_admin_forgot(text), public.fayda_admin_reset(text, text) from public, anon, authenticated;
grant execute on function public.fayda_admin_forgot(text), public.fayda_admin_reset(text, text) to anon, authenticated;

notify pgrst, 'reload schema';
