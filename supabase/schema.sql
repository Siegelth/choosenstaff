create table if not exists public.shared_app_state (
  id text primary key check (id = 'active'),
  data jsonb not null,
  revision bigint not null check (revision > 0),
  updated_at timestamptz not null default now()
);

alter table public.shared_app_state enable row level security;

drop policy if exists "Anyone can read shared state" on public.shared_app_state;
drop policy if exists "Authenticated users can read shared state" on public.shared_app_state;
create policy "Authenticated users can read shared state"
  on public.shared_app_state for select
  to authenticated
  using (true);

revoke all on public.shared_app_state from public, anon, authenticated;
grant select on public.shared_app_state to authenticated;

drop function if exists public.claim_display_id(text);

create table if not exists public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique check (username ~ '^[a-z0-9][a-z0-9_-]{1,22}[a-z0-9]$'),
  display_name text not null check (char_length(btrim(display_name)) between 1 and 32),
  role text not null default 'member' check (role in ('admin', 'member')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

drop policy if exists "Authenticated users can read profiles" on public.profiles;
drop policy if exists "Authenticated users can read visible profiles" on public.profiles;
-- The hidden administrator account is never exposed through profile listings.
create policy "Authenticated users can read visible profiles"
  on public.profiles for select
  to authenticated
  using (role = 'member' or user_id = auth.uid());

revoke all on public.profiles from public, anon, authenticated;
grant select on public.profiles to authenticated;

create table if not exists public.member_account_links (
  member_id text primary key check (char_length(btrim(member_id)) > 0),
  user_id uuid not null unique references public.profiles(user_id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.member_account_links enable row level security;

drop policy if exists "Authenticated users can read member account links" on public.member_account_links;
create policy "Authenticated users can read member account links"
  on public.member_account_links for select
  to authenticated
  using (true);

revoke all on public.member_account_links from public, anon, authenticated;
grant select on public.member_account_links to authenticated;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles
    where user_id = auth.uid()
      and role = 'admin'
  );
$$;

create or replace function public.is_current_staff_holder()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (
    select count(*)
    from public.shared_app_state s
    join public.profiles account_profile
      on account_profile.user_id = auth.uid()
      and account_profile.role = 'member'
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(s.data -> 'members') = 'array'
        then s.data -> 'members' else '[]'::jsonb end
    ) as member_rows(member_data)
    where s.id = 'active'
      and s.data #>> '{group,currentHolderId}' is not null
      and member_rows.member_data ->> 'id' = s.data #>> '{group,currentHolderId}'
      and lower(btrim(account_profile.username)) = lower(btrim(coalesce(member_rows.member_data ->> 'name', '')))
  ) = 1;
$$;

create or replace function public.normalize_profile_username(
  p_raw text,
  p_user_id uuid
)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_clean text;
begin
  v_clean := lower(btrim(coalesce(p_raw, '')));
  v_clean := regexp_replace(v_clean, '[^a-z0-9_-]', '', 'g');
  v_clean := regexp_replace(v_clean, '^[_-]+|[_-]+$', '', 'g');
  v_clean := left(v_clean, 24);
  v_clean := regexp_replace(v_clean, '[_-]+$', '', 'g');

  if v_clean ~ '^[a-z0-9][a-z0-9_-]{1,22}[a-z0-9]$' then
    return v_clean;
  end if;

  return 'u_' || substr(replace(p_user_id::text, '-', ''), 1, 10);
end;
$$;

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_username text;
  v_fallback text;
  v_display_name text;
begin
  v_fallback := 'u_' || substr(replace(new.id::text, '-', ''), 1, 10);
  v_username := public.normalize_profile_username(
    coalesce(
      nullif(btrim(new.raw_user_meta_data ->> 'username'), ''),
      split_part(coalesce(new.email, ''), '@', 1)
    ),
    new.id
  );
  -- The reserved username belongs exclusively to the hidden administrator.
  if v_username = 'admin' and lower(btrim(coalesce(new.email, ''))) <> 'admin@chosenstaff.example.com' then
    v_username := v_fallback;
  end if;
  v_display_name := nullif(btrim(new.raw_user_meta_data ->> 'display_name'), '');
  if v_display_name is null or char_length(v_display_name) > 32 then
    raise exception 'invalid_display_name';
  end if;

  begin
    insert into public.profiles (user_id, username, display_name, role)
    values (new.id, v_username, v_display_name, 'member')
    on conflict (user_id) do nothing;
  exception
    when unique_violation then
      insert into public.profiles (user_id, username, display_name, role)
      values (new.id, v_fallback, v_display_name, 'member')
      on conflict (user_id) do nothing;
  end;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_auth_user();

-- Only the seeded hidden ADMIN account may hold the admin role.
update public.profiles
set role = 'member',
    updated_at = now()
where role = 'admin';

-- Bootstrap the hidden ADMIN account. The default password is intentionally only
-- written while the account is first created (or first adopted), so re-running
-- this script never resets a password the administrator has already changed.
do $$
declare
  v_admin_id uuid := '00000000-0000-4000-8000-000000000001';
  v_email text := 'admin@chosenstaff.example.com';
  v_existing_id uuid;
  v_flagged boolean := false;
  v_identity_data jsonb;
begin
  select id,
         coalesce((raw_app_meta_data ->> 'chosenstaff_hidden_admin')::boolean, false)
  into v_existing_id, v_flagged
  from auth.users
  where lower(email) = v_email
  limit 1;

  if not found then
    insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
      confirmation_token, email_change, email_change_token_new, recovery_token
    )
    values (
      '00000000-0000-0000-0000-000000000000',
      v_admin_id,
      'authenticated',
      'authenticated',
      v_email,
      '$2a$10$xc4e2DxNeSSP9Mo/I127Z.St6lfj18zyQgjw6AMDuv.ZuoGfqRxd6',
      now(),
      '{"provider":"email","providers":["email"],"chosenstaff_hidden_admin":true}'::jsonb,
      '{"username":"admin","display_name":"ADMIN"}'::jsonb,
      now(),
      now(),
      '', '', '', ''
    );
  elsif v_flagged then
    -- Already bootstrapped: never reset a password the administrator changed.
    v_admin_id := v_existing_id;
  else
    -- An older deployment allowed someone to register the username "admin".
    -- Adopt that reserved account as the hidden ADMIN once and reset it to the
    -- documented initial password; later runs preserve the changed password.
    v_admin_id := v_existing_id;
    update auth.users
    set encrypted_password = '$2a$10$xc4e2DxNeSSP9Mo/I127Z.St6lfj18zyQgjw6AMDuv.ZuoGfqRxd6',
        email_confirmed_at = coalesce(email_confirmed_at, now()),
        raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)
          || '{"provider":"email","providers":["email"],"chosenstaff_hidden_admin":true}'::jsonb,
        raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb)
          || '{"username":"admin","display_name":"ADMIN"}'::jsonb,
        updated_at = now()
    where id = v_admin_id;
  end if;

  v_identity_data := jsonb_build_object(
    'sub', v_admin_id::text,
    'email', v_email,
    'email_verified', true,
    'phone_verified', false
  );

  if to_regclass('auth.identities') is not null then
    if exists (
      select 1
      from information_schema.columns
      where table_schema = 'auth'
        and table_name = 'identities'
        and column_name = 'provider_id'
    ) then
      execute
        'insert into auth.identities (id, user_id, identity_data, provider, provider_id, last_sign_in_at, created_at, updated_at)
         select $1, $1, $2, ''email'', $3, now(), now(), now()
         where not exists (select 1 from auth.identities where user_id = $1 and provider = ''email'')'
        using v_admin_id, v_identity_data, v_admin_id::text;
    else
      execute
        'insert into auth.identities (id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
         select $1, $1, $2, ''email'', now(), now(), now()
         where not exists (select 1 from auth.identities where user_id = $1 and provider = ''email'')'
        using v_admin_id, v_identity_data;
    end if;
  end if;

  -- If a regular member had previously claimed the username "admin", release it
  -- for the hidden account without deleting that member's login.
  update public.profiles
  set username = 'moved_admin_' || substr(md5(user_id::text), 1, 12),
      updated_at = now()
  where lower(btrim(username)) = 'admin'
    and user_id <> v_admin_id;

  insert into public.profiles (user_id, username, display_name, role)
  values (v_admin_id, 'admin', 'ADMIN', 'member')
  on conflict (user_id) do nothing;

  update public.profiles
  set username = 'admin',
      display_name = 'ADMIN',
      role = 'admin',
      updated_at = now()
  where user_id = v_admin_id;
end;
$$;

-- Enforce the administrator role invariant after the hidden account exists.
alter table public.profiles drop constraint if exists profiles_hidden_admin_only;
alter table public.profiles
  add constraint profiles_hidden_admin_only
  check (role <> 'admin' or username = 'admin');

create unique index if not exists profiles_single_hidden_admin_idx
  on public.profiles ((role))
  where role = 'admin';

create or replace function public.ensure_my_profile(
  p_username text default null,
  p_display_name text default null
)
returns public.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_email text;
  v_meta jsonb;
  v_username text;
  v_fallback text;
  v_display_name text;
begin
  if v_user_id is null then
    raise exception 'auth_required';
  end if;

  select * into v_profile
  from public.profiles
  where user_id = v_user_id;

  if found then
    return v_profile;
  end if;

  select email, raw_user_meta_data
  into v_email, v_meta
  from auth.users
  where id = v_user_id;

  v_fallback := 'u_' || substr(replace(v_user_id::text, '-', ''), 1, 10);
  v_username := public.normalize_profile_username(
    coalesce(
      nullif(btrim(p_username), ''),
      v_meta ->> 'username',
      split_part(coalesce(v_email, ''), '@', 1)
    ),
    v_user_id
  );
  -- Keep the reserved administrator name exclusive even if a profile was
  -- created through a stale client during an upgrade.
  if v_username = 'admin' then
    v_username := v_fallback;
  end if;
  v_display_name := coalesce(
    nullif(btrim(p_display_name), ''),
    nullif(btrim(v_meta ->> 'display_name'), '')
  );
  if v_display_name is null or char_length(v_display_name) > 32 then
    raise exception 'invalid_display_name';
  end if;

  begin
    insert into public.profiles (user_id, username, display_name, role)
    values (v_user_id, v_username, v_display_name, 'member')
    on conflict (user_id) do nothing;
  exception
    when unique_violation then
      insert into public.profiles (user_id, username, display_name, role)
      values (v_user_id, v_fallback, v_display_name, 'member')
      on conflict (user_id) do nothing;
  end;

  select * into v_profile
  from public.profiles
  where user_id = v_user_id;

  return v_profile;
end;
$$;

create or replace function public.update_my_display_name(
  p_display_name text
)
returns public.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_name text := btrim(coalesce(p_display_name, ''));
  v_profile public.profiles%rowtype;
begin
  if v_user_id is null then
    raise exception 'auth_required';
  end if;

  if char_length(v_name) < 1 or char_length(v_name) > 32 then
    raise exception 'invalid_display_name';
  end if;

  update public.profiles
  set display_name = v_name,
      updated_at = now()
  where user_id = v_user_id
  returning * into v_profile;

  if not found then
    raise exception 'profile_not_found';
  end if;

  return v_profile;
end;
$$;

-- Administrator rights belong exclusively to the reserved hidden ADMIN account.
-- Role grants and revocations through the API are intentionally disabled.
create or replace function public.set_user_role(
  p_target_user_id uuid,
  p_role text
)
returns public.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_caller_id uuid := auth.uid();
  v_target public.profiles%rowtype;
  v_caller public.profiles%rowtype;
begin
  if v_caller_id is null then
    raise exception 'auth_required';
  end if;

  select * into v_target
  from public.profiles
  where user_id = p_target_user_id
  for update;

  if not found then
    raise exception 'profile_not_found';
  end if;

  -- Allow only legacy admin callers to demote themselves or other legacy admins.
  -- No caller can ever grant admin to a normal account.
  if v_target.role = 'admin' and p_role = 'member' then
    select * into v_caller
    from public.profiles
    where user_id = v_caller_id;

    if not found or v_caller.role <> 'admin' or v_target.username = 'admin' then
      raise exception 'admin_role_locked';
    end if;

    update public.profiles
    set role = 'member',
        updated_at = now()
    where user_id = p_target_user_id
    returning * into v_target;

    return v_target;
  end if;

  raise exception 'admin_role_locked';
end;
$$;

-- Hidden ADMIN may set the password of any account, including itself. For
-- other accounts the target's existing sessions are revoked so a leaked old
-- password/session cannot keep access; when ADMIN resets its own password the
-- current session is kept so the administrator is not signed out. Password
-- hashing uses Supabase's pgcrypto functions in the extensions schema, and
-- passwords longer than bcrypt's 72-byte limit are rejected to avoid silent
-- truncation.
create or replace function public.admin_set_user_password(
  p_target_user_id uuid,
  p_new_password text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target public.profiles%rowtype;
  v_hash text;
begin
  if auth.uid() is null then
    raise exception 'auth_required';
  end if;

  if not public.is_admin() then
    raise exception 'admin_required';
  end if;

  if p_target_user_id is null then
    raise exception 'password_target_not_found';
  end if;

  if p_new_password is null
    or char_length(p_new_password) < 8
    or char_length(p_new_password) > 128 then
    raise exception 'invalid_new_password';
  end if;

  if octet_length(convert_to(p_new_password, 'UTF8')) > 72 then
    raise exception 'password_too_long';
  end if;

  select * into v_target
  from public.profiles
  where user_id = p_target_user_id
  for update;

  if not found then
    raise exception 'password_target_not_found';
  end if;

  v_hash := extensions.crypt(p_new_password, extensions.gen_salt('bf', 10));

  update auth.users
  set encrypted_password = v_hash,
      updated_at = now()
  where id = p_target_user_id;

  if not found then
    raise exception 'password_target_not_found';
  end if;

  -- Revoke refresh tokens/sessions for another target account when the
  -- Supabase auth schema includes those tables. Access tokens expire naturally.
  -- Resetting ADMIN's own password keeps the current session signed in.
  if p_target_user_id <> auth.uid() then
    if to_regclass('auth.refresh_tokens') is not null then
      execute 'delete from auth.refresh_tokens where user_id::text = $1' using p_target_user_id::text;
    end if;

    if to_regclass('auth.sessions') is not null then
      execute 'delete from auth.sessions where user_id::text = $1' using p_target_user_id::text;
    end if;
  end if;
end;
$$;

-- Authenticated accounts change their own password after providing the
-- current password. This alternative avoids revoking any session; the
-- administrator password panel can also reset any account directly.
create or replace function public.change_my_password(
  p_current_password text,
  p_new_password text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_email text;
  v_current_hash text;
begin
  if v_user_id is null then
    raise exception 'auth_required';
  end if;

  if p_current_password is null or p_current_password = '' then
    raise exception 'current_password_required';
  end if;

  if p_new_password is null
    or char_length(p_new_password) < 8
    or char_length(p_new_password) > 128 then
    raise exception 'invalid_new_password';
  end if;

  if octet_length(convert_to(p_new_password, 'UTF8')) > 72 then
    raise exception 'password_too_long';
  end if;

  if p_new_password = p_current_password then
    raise exception 'same_password';
  end if;

  select email, encrypted_password
  into v_email, v_current_hash
  from auth.users
  where id = v_user_id
  for update;

  if not found or v_email is null then
    raise exception 'profile_not_found';
  end if;

  if v_current_hash is null
    or extensions.crypt(p_current_password, v_current_hash) is distinct from v_current_hash then
    raise exception 'current_password_incorrect';
  end if;

  update auth.users
  set encrypted_password = extensions.crypt(p_new_password, extensions.gen_salt('bf', 10)),
      updated_at = now()
  where id = v_user_id;
end;
$$;

create or replace function public.set_member_account_link(
  p_member_id text,
  p_user_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'auth_required';
  end if;

  if not (public.is_current_staff_holder() or public.is_admin()) then
    raise exception 'current_holder_required';
  end if;

  if p_member_id is null or btrim(p_member_id) = '' then
    raise exception 'invalid_member_id';
  end if;

  if not exists (
    select 1
    from public.shared_app_state s
    cross join lateral jsonb_array_elements(s.data -> 'members') as member_rows(member_data)
    where s.id = 'active'
      and member_data ->> 'id' = p_member_id
  ) then
    raise exception 'member_not_found';
  end if;

  if p_user_id is null then
    delete from public.member_account_links
    where member_id = p_member_id;
    return;
  end if;

  if not exists (
    select 1 from public.profiles where user_id = p_user_id
  ) then
    raise exception 'profile_not_found';
  end if;

  delete from public.member_account_links
  where user_id = p_user_id
    and member_id <> p_member_id;

  insert into public.member_account_links (member_id, user_id)
  values (p_member_id, p_user_id)
  on conflict (member_id) do update
  set user_id = excluded.user_id;
end;
$$;

create or replace function public.auto_link_members_to_accounts()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_linked_count integer;
begin
  if auth.uid() is null then
    raise exception 'auth_required';
  end if;

  if not (public.is_current_staff_holder() or public.is_admin()) then
    raise exception 'current_holder_required';
  end if;

  insert into public.member_account_links (member_id, user_id)
  with matches as (
    select member_rows.member_data ->> 'id' as member_id,
           profiles.user_id,
           count(*) over (partition by profiles.user_id) as account_match_count
    from public.shared_app_state s
    cross join lateral jsonb_array_elements(s.data -> 'members') as member_rows(member_data)
    join public.profiles
      on lower(btrim(profiles.username)) = lower(btrim(member_rows.member_data ->> 'name'))
    where s.id = 'active'
      and nullif(btrim(member_rows.member_data ->> 'id'), '') is not null
  )
  select matches.member_id, matches.user_id
  from matches
  where matches.account_match_count = 1
    and not exists (
      select 1
      from public.member_account_links existing
      where existing.member_id = matches.member_id
         or existing.user_id = matches.user_id
    )
  on conflict do nothing;

  get diagnostics v_linked_count = row_count;
  return v_linked_count;
end;
$$;

create or replace function public.initialize_shared_app_state(p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_state public.shared_app_state%rowtype;
begin
  if auth.uid() is null then
    raise exception 'auth_required';
  end if;

  if p_data is null
    or jsonb_typeof(p_data) <> 'object'
    or jsonb_typeof(p_data -> 'group') <> 'object'
    or jsonb_typeof(p_data -> 'members') <> 'array'
    or jsonb_typeof(p_data -> 'handovers') <> 'array'
    or jsonb_typeof(p_data -> 'parties') <> 'array' then
    raise exception 'invalid_app_data';
  end if;

  insert into public.shared_app_state (id, data, revision)
  values ('active', p_data, 1)
  on conflict (id) do nothing;

  select * into current_state
  from public.shared_app_state
  where id = 'active';

  return jsonb_build_object('data', current_state.data, 'revision', current_state.revision);
end;
$$;

create or replace function public.normalize_legacy_party_polls(p_party jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_polls jsonb;
  v_options jsonb;
  v_ballots jsonb;
  v_party_id text;
begin
  if jsonb_typeof(p_party -> 'polls') = 'array' then
    return p_party;
  end if;

  v_party_id := p_party ->> 'id';
  if jsonb_typeof(p_party -> 'menu') = 'array'
    and jsonb_array_length(p_party -> 'menu') > 0 then
    select coalesce(jsonb_agg(
      jsonb_build_object('id', option_row.option_data ->> 'id', 'text', option_row.option_data ->> 'name')
      order by option_row.ordinality
    ), '[]'::jsonb)
    into v_options
    from jsonb_array_elements(p_party -> 'menu') with ordinality as option_row(option_data, ordinality);

    select coalesce(jsonb_agg(
      jsonb_build_object('memberId', vote_row.vote_data ->> 'memberId',
        'optionIds', jsonb_build_array(vote_row.vote_data -> 'optionId'))
      order by vote_row.ordinality
    ), '[]'::jsonb)
    into v_ballots
    from jsonb_array_elements(
      case when jsonb_typeof(p_party -> 'foodVotes') = 'array'
        then p_party -> 'foodVotes' else '[]'::jsonb end
    )
      with ordinality as vote_row(vote_data, ordinality);

    v_polls := jsonb_build_array(jsonb_build_object(
      'id', 'legacy-menu-' || v_party_id,
      'title', '餐饮投票',
      'description', '',
      'options', v_options,
      'allowMultiple', false,
      'ballots', v_ballots
    ));
  else
    v_polls := '[]'::jsonb;
  end if;

  return jsonb_set(p_party, '{polls}', v_polls, true);
end;
$$;

create or replace function public.only_self_ballot_changes(
  p_old jsonb,
  p_new jsonb,
  p_member_id text
)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_old_self_count integer;
  v_new_self_count integer;
  v_old_nonself_count integer;
  v_old_nonself_distinct integer;
  v_new_nonself_count integer;
  v_new_nonself_distinct integer;
  v_ballot jsonb;
  v_choices jsonb;
begin
  if jsonb_typeof(p_old) <> 'array' or jsonb_typeof(p_new) <> 'array' then
    return false;
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_old) as rows(item)
    where jsonb_typeof(item -> 'memberId') is distinct from 'string'
      or btrim(item ->> 'memberId') = ''
  ) or exists (
    select 1 from jsonb_array_elements(p_new) as rows(item)
    where jsonb_typeof(item -> 'memberId') is distinct from 'string'
      or btrim(item ->> 'memberId') = ''
  ) then
    return false;
  end if;

  select count(*) into v_old_self_count
  from jsonb_array_elements(p_old) as rows(item)
  where rows.item ->> 'memberId' = p_member_id;
  select count(*) into v_new_self_count
  from jsonb_array_elements(p_new) as rows(item)
  where rows.item ->> 'memberId' = p_member_id;
  select count(*), count(distinct item ->> 'memberId')
  into v_old_nonself_count, v_old_nonself_distinct
  from jsonb_array_elements(p_old) as rows(item)
  where item ->> 'memberId' <> p_member_id;
  if v_old_nonself_count <> v_old_nonself_distinct then
    return false;
  end if;
  select count(*), count(distinct item ->> 'memberId')
  into v_new_nonself_count, v_new_nonself_distinct
  from jsonb_array_elements(p_new) as rows(item)
  where item ->> 'memberId' <> p_member_id;
  if v_new_nonself_count <> v_new_nonself_distinct
    or v_old_self_count > 1
    or v_new_self_count > 1 then
    return false;
  end if;

  for v_ballot in
    select item from jsonb_array_elements(p_new) as rows(item)
    where item ->> 'memberId' = p_member_id
  loop
    if v_ballot ? 'rankings'
      and (v_ballot - 'memberId' - 'rankings') = '{}'::jsonb
      and jsonb_typeof(v_ballot -> 'rankings') = 'array' then
      v_choices := v_ballot -> 'rankings';
    elsif v_ballot ? 'optionIds'
      and (v_ballot - 'memberId' - 'optionIds') = '{}'::jsonb
      and jsonb_typeof(v_ballot -> 'optionIds') = 'array' then
      v_choices := v_ballot -> 'optionIds';
    else
      return false;
    end if;
    if exists (
      select 1 from jsonb_array_elements(v_choices) as choice_rows(choice)
      where jsonb_typeof(choice_rows.choice) is distinct from 'string'
        or btrim(choice_rows.choice #>> '{}') = ''
    ) or jsonb_array_length(v_choices) = 0
      or (select count(*) from jsonb_array_elements(v_choices))
      <> (select count(distinct choice #>> '{}') from jsonb_array_elements(v_choices) as choices(choice)) then
      return false;
    end if;
  end loop;

  return not exists (
    select 1
    from jsonb_array_elements(p_old) as old_rows(item)
    full join jsonb_array_elements(p_new) as new_rows(item)
      on new_rows.item ->> 'memberId' = old_rows.item ->> 'memberId'
    where coalesce(old_rows.item ->> 'memberId', new_rows.item ->> 'memberId') <> p_member_id
      and old_rows.item is distinct from new_rows.item
  );
end;
$$;

create or replace function public.only_self_attendance_changes(
  p_old jsonb,
  p_new jsonb,
  p_member_id text
)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_old_self jsonb;
  v_new_self jsonb;
  v_old_count integer;
  v_new_count integer;
begin
  if jsonb_typeof(p_old) <> 'array' or jsonb_typeof(p_new) <> 'array'
    or jsonb_array_length(p_old) <> jsonb_array_length(p_new) then
    return false;
  end if;
  select count(*), count(distinct item ->> 'memberId')
  into v_old_count, v_new_count
  from jsonb_array_elements(p_old) as rows(item);
  if v_old_count <> v_new_count then return false; end if;
  select count(*), count(distinct item ->> 'memberId')
  into v_old_count, v_new_count
  from jsonb_array_elements(p_new) as rows(item);
  if v_old_count <> v_new_count then return false; end if;

  select item into v_old_self from jsonb_array_elements(p_old) as rows(item)
  where item ->> 'memberId' = p_member_id;
  select item into v_new_self from jsonb_array_elements(p_new) as rows(item)
  where item ->> 'memberId' = p_member_id;
  if (v_old_self is null) <> (v_new_self is null) then
    return false;
  end if;
  if v_new_self is not null and (
    (v_old_self - 'status') is distinct from (v_new_self - 'status')
    or coalesce(v_new_self ->> 'status', '') not in ('registered', 'absent', 'tentative', 'attended')
  ) then
    return false;
  end if;

  return not exists (
    select 1
    from jsonb_array_elements(p_old) as old_rows(item)
    full join jsonb_array_elements(p_new) as new_rows(item)
      on new_rows.item ->> 'memberId' = old_rows.item ->> 'memberId'
    where coalesce(old_rows.item ->> 'memberId', new_rows.item ->> 'memberId') <> p_member_id
      and old_rows.item is distinct from new_rows.item
  );
end;
$$;

create or replace function public.only_self_poll_changes(
  p_old jsonb,
  p_new jsonb,
  p_member_id text
)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_old_poll jsonb;
  v_new_poll jsonb;
  v_old_count integer;
  v_new_count integer;
  v_ballot jsonb;
begin
  if jsonb_typeof(p_old) <> 'array' or jsonb_typeof(p_new) <> 'array'
    or jsonb_array_length(p_old) <> jsonb_array_length(p_new) then
    return false;
  end if;
  select count(*), count(distinct item ->> 'id')
  into v_old_count, v_new_count
  from jsonb_array_elements(p_old) as rows(item);
  if v_old_count <> v_new_count then return false; end if;
  select count(*), count(distinct item ->> 'id')
  into v_old_count, v_new_count
  from jsonb_array_elements(p_new) as rows(item);
  if v_old_count <> v_new_count then return false; end if;

  for v_old_poll in select item from jsonb_array_elements(p_old) as rows(item)
  loop
    select item into v_new_poll
    from jsonb_array_elements(p_new) as rows(item)
    where item ->> 'id' = v_old_poll ->> 'id';
    if v_new_poll is null
      or (v_old_poll - 'ballots') is distinct from (v_new_poll - 'ballots')
      or not public.only_self_ballot_changes(
        coalesce(v_old_poll -> 'ballots', '[]'::jsonb),
        coalesce(v_new_poll -> 'ballots', '[]'::jsonb),
        p_member_id
      ) then
      return false;
    end if;
    for v_ballot in
      select item from jsonb_array_elements(coalesce(v_new_poll -> 'ballots', '[]'::jsonb)) as rows(item)
      where item ->> 'memberId' = p_member_id
    loop
      if jsonb_typeof(v_ballot -> 'optionIds') <> 'array'
        or (v_new_poll -> 'allowMultiple' is distinct from 'true'::jsonb
          and jsonb_array_length(v_ballot -> 'optionIds') > 1)
        or exists (
          select 1
          from jsonb_array_elements_text(v_ballot -> 'optionIds') as choices(option_id)
          where not exists (
            select 1
            from jsonb_array_elements(coalesce(v_new_poll -> 'options', '[]'::jsonb)) as options(option)
            where options.option ->> 'id' = choices.option_id
          )
        ) then
        return false;
      end if;
    end loop;
  end loop;
  return true;
end;
$$;

create or replace function public.can_update_own_party(
  p_old jsonb,
  p_new jsonb,
  p_member_id text
)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_old_party jsonb := public.normalize_legacy_party_polls(p_old);
  v_new_party jsonb := public.normalize_legacy_party_polls(p_new);
  v_self jsonb;
  v_old_ballot jsonb;
  v_new_ballot jsonb;
  v_old_poll jsonb;
  v_new_poll jsonb;
begin
  if (v_old_party - 'attendees' - 'locationBallots' - 'polls')
      is distinct from (v_new_party - 'attendees' - 'locationBallots' - 'polls') then
    return false;
  end if;

  if not public.only_self_attendance_changes(
    coalesce(v_old_party -> 'attendees', '[]'::jsonb),
    coalesce(v_new_party -> 'attendees', '[]'::jsonb),
    p_member_id
  ) or not public.only_self_ballot_changes(
    coalesce(v_old_party -> 'locationBallots', '[]'::jsonb),
    coalesce(v_new_party -> 'locationBallots', '[]'::jsonb),
    p_member_id
  ) or not public.only_self_poll_changes(
    coalesce(v_old_party -> 'polls', '[]'::jsonb),
    coalesce(v_new_party -> 'polls', '[]'::jsonb),
    p_member_id
  ) then
    return false;
  end if;

  select item into v_self
  from jsonb_array_elements(v_new_party -> 'attendees') as rows(item)
  where item ->> 'memberId' = p_member_id;
  if v_self is null then
    return false;
  end if;

  select item into v_old_ballot
  from jsonb_array_elements(v_old_party -> 'locationBallots') as rows(item)
  where item ->> 'memberId' = p_member_id;
  select item into v_new_ballot
  from jsonb_array_elements(v_new_party -> 'locationBallots') as rows(item)
  where item ->> 'memberId' = p_member_id;

  if v_new_ballot is not null then
    if exists (
      select 1
      from jsonb_array_elements_text(v_new_ballot -> 'rankings') as chosen(location_name)
      where not exists (
        select 1
        from jsonb_array_elements_text(v_new_party -> 'locations') as candidates(location_name)
        where candidates.location_name = chosen.location_name
      )
    ) then
      return false;
    end if;
    if v_self ->> 'status' = 'absent'
      and v_new_ballot is distinct from v_old_ballot then
      return false;
    end if;
  end if;

  for v_new_poll in select item from jsonb_array_elements(v_new_party -> 'polls') as rows(item)
  loop
    select item into v_new_ballot
    from jsonb_array_elements(coalesce(v_new_poll -> 'ballots', '[]'::jsonb)) as rows(item)
    where item ->> 'memberId' = p_member_id;
    if v_new_ballot is null then
      continue;
    end if;

    select item into v_old_poll
    from jsonb_array_elements(v_old_party -> 'polls') as rows(item)
    where item ->> 'id' = v_new_poll ->> 'id';
    select item into v_old_ballot
    from jsonb_array_elements(coalesce(v_old_poll -> 'ballots', '[]'::jsonb)) as rows(item)
    where item ->> 'memberId' = p_member_id;
    if v_self ->> 'status' = 'absent'
      and v_new_ballot is distinct from v_old_ballot then
      return false;
    end if;
  end loop;

  return true;
end;
$$;

create or replace function public.save_shared_app_state(
  p_expected_revision bigint,
  p_data jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_state public.shared_app_state%rowtype;
  saved_state public.shared_app_state%rowtype;
  v_is_admin boolean;
  v_is_holder boolean;
  v_can_manage boolean;
  v_member_id text;
  v_member_match_count integer;
  v_old_party jsonb;
  v_new_party jsonb;
begin
  if auth.uid() is null then
    raise exception 'auth_required';
  end if;

  if p_data is null
    or jsonb_typeof(p_data) <> 'object'
    or jsonb_typeof(p_data -> 'group') <> 'object'
    or jsonb_typeof(p_data -> 'members') <> 'array'
    or jsonb_typeof(p_data -> 'handovers') <> 'array'
    or jsonb_typeof(p_data -> 'parties') <> 'array' then
    raise exception 'invalid_app_data';
  end if;

  select * into current_state
  from public.shared_app_state
  where id = 'active'
  for update;

  if not found or current_state.revision <> p_expected_revision then
    raise exception 'sync_conflict';
  end if;

  select exists (
    select 1 from public.profiles
    where user_id = auth.uid() and role = 'admin'
  ) into v_is_admin;

  select count(*), min(member_rows.member ->> 'id')
  into v_member_match_count, v_member_id
  from jsonb_array_elements(current_state.data -> 'members') as member_rows(member)
  join public.profiles account_profile
    on account_profile.user_id = auth.uid()
    and account_profile.role = 'member'
    and lower(btrim(account_profile.username)) = lower(btrim(member_rows.member ->> 'name'));
  if v_member_match_count <> 1 then
    v_member_id := null;
  end if;

  v_is_holder := v_member_id is not null
    and v_member_id = current_state.data #>> '{group,currentHolderId}';
  v_can_manage := v_is_admin or v_is_holder;

  if current_state.data #>> '{group,currentHolderId}' is not null
    and (
      p_data #>> '{group,currentHolderId}' is distinct from current_state.data #>> '{group,currentHolderId}'
      or not exists (
        select 1
        from jsonb_array_elements(current_state.data -> 'members') as old_rows(member)
        join jsonb_array_elements(p_data -> 'members') as new_rows(member)
          on new_rows.member ->> 'id' = old_rows.member ->> 'id'
        where old_rows.member ->> 'id' = current_state.data #>> '{group,currentHolderId}'
          and new_rows.member ->> 'name' = old_rows.member ->> 'name'
      )
    )
    and not (v_is_holder or v_is_admin) then
    raise exception 'current_holder_required';
  end if;

  if p_data #>> '{group,currentHolderId}' is not null
    and not exists (
      select 1
      from jsonb_array_elements(p_data -> 'members') as member_rows(member)
      where member ->> 'id' = p_data #>> '{group,currentHolderId}'
    ) then
    raise exception 'invalid_app_data';
  end if;

  if not v_can_manage then
    if v_member_id is null
      or (p_data -> 'group') is distinct from (current_state.data -> 'group')
      or (p_data -> 'members') is distinct from (current_state.data -> 'members')
      or (p_data -> 'handovers') is distinct from (current_state.data -> 'handovers')
      or jsonb_array_length(p_data -> 'parties') <> jsonb_array_length(current_state.data -> 'parties')
      or (
        select array_agg(item ->> 'id' order by item ->> 'id')
        from jsonb_array_elements(p_data -> 'parties') as rows(item)
      ) is distinct from (
        select array_agg(item ->> 'id' order by item ->> 'id')
        from jsonb_array_elements(current_state.data -> 'parties') as rows(item)
      ) then
      raise exception 'insufficient_permissions';
    end if;

    for v_old_party in
      select item from jsonb_array_elements(current_state.data -> 'parties') as rows(item)
    loop
      select item into v_new_party
      from jsonb_array_elements(p_data -> 'parties') as rows(item)
      where item ->> 'id' = v_old_party ->> 'id';
      if v_new_party is null
        or not public.can_update_own_party(v_old_party, v_new_party, v_member_id) then
        raise exception 'insufficient_permissions';
      end if;
    end loop;
  end if;

  update public.shared_app_state
  set data = p_data,
      revision = revision + 1,
      updated_at = now()
  where id = 'active'
    and revision = p_expected_revision
  returning * into saved_state;

  if not found then
    raise exception 'sync_conflict';
  end if;

  return jsonb_build_object('data', saved_state.data, 'revision', saved_state.revision);
end;
$$;

create table if not exists public.activity_polls (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 1 and 80),
  description text not null default '' check (char_length(description) <= 400),
  status text not null default 'draft' check (status in ('draft', 'open', 'closed')),
  allow_multiple boolean not null default false,
  max_choices integer not null default 1,
  created_by uuid not null references public.profiles(user_id) on delete restrict,
  opened_at timestamptz,
  closed_at timestamptz,
  linked_party_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint activity_polls_max_choices_check
    check (max_choices between 1 and 20 and (allow_multiple or max_choices = 1))
);

create table if not exists public.activity_poll_options (
  id uuid primary key default gen_random_uuid(),
  poll_id uuid not null references public.activity_polls(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 80),
  description text not null default '' check (char_length(description) <= 240),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  unique (poll_id, id)
);

create table if not exists public.activity_poll_votes (
  poll_id uuid not null references public.activity_polls(id) on delete cascade,
  option_id uuid not null,
  user_id uuid not null references public.profiles(user_id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (poll_id, user_id, option_id),
  foreign key (poll_id, option_id) references public.activity_poll_options(poll_id, id) on delete cascade
);

create index if not exists activity_poll_options_poll_sort_idx
  on public.activity_poll_options (poll_id, sort_order, created_at);

create index if not exists activity_poll_votes_poll_option_idx
  on public.activity_poll_votes (poll_id, option_id);

alter table public.activity_polls enable row level security;
alter table public.activity_poll_options enable row level security;
alter table public.activity_poll_votes enable row level security;

drop policy if exists "Authenticated users can read visible polls" on public.activity_polls;
create policy "Authenticated users can read visible polls"
  on public.activity_polls for select
  to authenticated
  using (status in ('open', 'closed') or public.is_current_staff_holder() or public.is_admin());

drop policy if exists "Authenticated users can read visible poll options" on public.activity_poll_options;
create policy "Authenticated users can read visible poll options"
  on public.activity_poll_options for select
  to authenticated
  using (
    exists (
      select 1
      from public.activity_polls p
      where p.id = poll_id
        and (p.status in ('open', 'closed') or public.is_current_staff_holder() or public.is_admin())
    )
  );

drop policy if exists "Authenticated users can read visible poll votes" on public.activity_poll_votes;
create policy "Authenticated users can read visible poll votes"
  on public.activity_poll_votes for select
  to authenticated
  using (
    exists (
      select 1
      from public.activity_polls p
      where p.id = poll_id
        and (p.status in ('open', 'closed') or public.is_current_staff_holder() or public.is_admin())
    )
  );

revoke all on public.activity_polls from public, anon, authenticated;
revoke all on public.activity_poll_options from public, anon, authenticated;
revoke all on public.activity_poll_votes from public, anon, authenticated;
grant select on public.activity_polls to authenticated;
grant select on public.activity_poll_options to authenticated;
grant select on public.activity_poll_votes to authenticated;

alter table public.activity_polls replica identity full;
alter table public.activity_poll_options replica identity full;
alter table public.activity_poll_votes replica identity full;

create or replace function public.create_activity_poll(
  p_title text,
  p_description text default '',
  p_allow_multiple boolean default false,
  p_max_choices integer default 1
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_title text := btrim(coalesce(p_title, ''));
  v_description text := btrim(coalesce(p_description, ''));
  v_allow_multiple boolean := coalesce(p_allow_multiple, false);
  v_max_choices integer := case when coalesce(p_allow_multiple, false) then coalesce(p_max_choices, 2) else 1 end;
  v_poll_id uuid;
begin
  if v_user_id is null then
    raise exception 'auth_required';
  end if;

  if not (public.is_current_staff_holder() or public.is_admin()) then
    raise exception 'holder_required';
  end if;

  if char_length(v_title) < 1 or char_length(v_title) > 80 then
    raise exception 'invalid_poll_title';
  end if;

  if char_length(v_description) > 400 then
    raise exception 'invalid_poll_description';
  end if;

  if v_max_choices < 1 or v_max_choices > 20 then
    raise exception 'invalid_max_choices';
  end if;

  insert into public.activity_polls (
    title,
    description,
    status,
    allow_multiple,
    max_choices,
    created_by
  )
  values (
    v_title,
    v_description,
    'draft',
    v_allow_multiple,
    v_max_choices,
    v_user_id
  )
  returning id into v_poll_id;

  return v_poll_id;
end;
$$;

create or replace function public.update_activity_poll(
  p_poll_id uuid,
  p_title text,
  p_description text default '',
  p_allow_multiple boolean default false,
  p_max_choices integer default 1
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_poll public.activity_polls%rowtype;
  v_title text := btrim(coalesce(p_title, ''));
  v_description text := btrim(coalesce(p_description, ''));
  v_allow_multiple boolean := coalesce(p_allow_multiple, false);
  v_max_choices integer := case when coalesce(p_allow_multiple, false) then coalesce(p_max_choices, 2) else 1 end;
begin
  if auth.uid() is null then
    raise exception 'auth_required';
  end if;

  if not (public.is_current_staff_holder() or public.is_admin()) then
    raise exception 'holder_required';
  end if;

  select * into v_poll
  from public.activity_polls
  where id = p_poll_id
  for update;

  if not found then
    raise exception 'poll_not_found';
  end if;

  if v_poll.status <> 'draft' then
    raise exception 'poll_not_draft';
  end if;

  if char_length(v_title) < 1 or char_length(v_title) > 80 then
    raise exception 'invalid_poll_title';
  end if;

  if char_length(v_description) > 400 then
    raise exception 'invalid_poll_description';
  end if;

  if v_max_choices < 1 or v_max_choices > 20 then
    raise exception 'invalid_max_choices';
  end if;

  update public.activity_polls
  set title = v_title,
      description = v_description,
      allow_multiple = v_allow_multiple,
      max_choices = v_max_choices,
      updated_at = now()
  where id = p_poll_id;
end;
$$;

create or replace function public.add_activity_poll_option(
  p_poll_id uuid,
  p_title text,
  p_description text default ''
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_poll public.activity_polls%rowtype;
  v_title text := btrim(coalesce(p_title, ''));
  v_description text := btrim(coalesce(p_description, ''));
  v_sort_order integer;
  v_option_id uuid;
begin
  if auth.uid() is null then
    raise exception 'auth_required';
  end if;

  if not (public.is_current_staff_holder() or public.is_admin()) then
    raise exception 'holder_required';
  end if;

  select * into v_poll
  from public.activity_polls
  where id = p_poll_id
  for update;

  if not found then
    raise exception 'poll_not_found';
  end if;

  if v_poll.status <> 'draft' then
    raise exception 'poll_not_draft';
  end if;

  if char_length(v_title) < 1 or char_length(v_title) > 80 then
    raise exception 'invalid_option_title';
  end if;

  if char_length(v_description) > 240 then
    raise exception 'invalid_option_description';
  end if;

  select coalesce(max(sort_order), -1) + 1 into v_sort_order
  from public.activity_poll_options
  where poll_id = p_poll_id;

  insert into public.activity_poll_options (poll_id, title, description, sort_order)
  values (p_poll_id, v_title, v_description, v_sort_order)
  returning id into v_option_id;

  update public.activity_polls
  set updated_at = now()
  where id = p_poll_id;

  return v_option_id;
end;
$$;

create or replace function public.update_activity_poll_option(
  p_option_id uuid,
  p_title text,
  p_description text default ''
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_poll_id uuid;
  v_status text;
  v_title text := btrim(coalesce(p_title, ''));
  v_description text := btrim(coalesce(p_description, ''));
begin
  if auth.uid() is null then
    raise exception 'auth_required';
  end if;

  if not (public.is_current_staff_holder() or public.is_admin()) then
    raise exception 'holder_required';
  end if;

  select o.poll_id, p.status
  into v_poll_id, v_status
  from public.activity_poll_options o
  join public.activity_polls p on p.id = o.poll_id
  where o.id = p_option_id
  for update of p;

  if not found then
    raise exception 'option_not_found';
  end if;

  if v_status <> 'draft' then
    raise exception 'poll_not_draft';
  end if;

  if char_length(v_title) < 1 or char_length(v_title) > 80 then
    raise exception 'invalid_option_title';
  end if;

  if char_length(v_description) > 240 then
    raise exception 'invalid_option_description';
  end if;

  update public.activity_poll_options
  set title = v_title,
      description = v_description
  where id = p_option_id;

  update public.activity_polls
  set updated_at = now()
  where id = v_poll_id;
end;
$$;

create or replace function public.delete_activity_poll_option(
  p_option_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_poll_id uuid;
  v_status text;
begin
  if auth.uid() is null then
    raise exception 'auth_required';
  end if;

  if not (public.is_current_staff_holder() or public.is_admin()) then
    raise exception 'holder_required';
  end if;

  select o.poll_id, p.status
  into v_poll_id, v_status
  from public.activity_poll_options o
  join public.activity_polls p on p.id = o.poll_id
  where o.id = p_option_id
  for update of p;

  if not found then
    raise exception 'option_not_found';
  end if;

  if v_status <> 'draft' then
    raise exception 'poll_not_draft';
  end if;

  delete from public.activity_poll_options
  where id = p_option_id;

  update public.activity_polls
  set updated_at = now()
  where id = v_poll_id;
end;
$$;

create or replace function public.set_activity_poll_status(
  p_poll_id uuid,
  p_status text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_poll public.activity_polls%rowtype;
  v_option_count integer;
begin
  if auth.uid() is null then
    raise exception 'auth_required';
  end if;

  if not (public.is_current_staff_holder() or public.is_admin()) then
    raise exception 'holder_required';
  end if;

  if p_status not in ('draft', 'open', 'closed') then
    raise exception 'invalid_status_transition';
  end if;

  select * into v_poll
  from public.activity_polls
  where id = p_poll_id
  for update;

  if not found then
    raise exception 'poll_not_found';
  end if;

  if v_poll.status = p_status then
    return;
  end if;

  if v_poll.status = 'draft' and p_status = 'open' then
    select count(*) into v_option_count
    from public.activity_poll_options
    where poll_id = p_poll_id;

    if v_option_count < 2 then
      raise exception 'need_at_least_two_options';
    end if;

    update public.activity_polls
    set status = 'open',
        opened_at = now(),
        closed_at = null,
        updated_at = now()
    where id = p_poll_id;
    return;
  end if;

  if v_poll.status = 'open' and p_status = 'closed' then
    update public.activity_polls
    set status = 'closed',
        closed_at = now(),
        updated_at = now()
    where id = p_poll_id;
    return;
  end if;

  if v_poll.status = 'closed' and p_status = 'open' then
    select count(*) into v_option_count
    from public.activity_poll_options
    where poll_id = p_poll_id;

    if v_option_count < 2 then
      raise exception 'need_at_least_two_options';
    end if;

    update public.activity_polls
    set status = 'open',
        opened_at = coalesce(opened_at, now()),
        closed_at = null,
        updated_at = now()
    where id = p_poll_id;
    return;
  end if;

  raise exception 'invalid_status_transition';
end;
$$;

create or replace function public.link_activity_poll_party(
  p_poll_id uuid,
  p_party_id text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_poll public.activity_polls%rowtype;
  v_party_id text := btrim(coalesce(p_party_id, ''));
begin
  if auth.uid() is null then
    raise exception 'auth_required';
  end if;

  if not (public.is_current_staff_holder() or public.is_admin()) then
    raise exception 'holder_required';
  end if;

  if v_party_id = '' then
    raise exception 'invalid_party_id';
  end if;

  select * into v_poll
  from public.activity_polls
  where id = p_poll_id
  for update;

  if not found then
    raise exception 'poll_not_found';
  end if;

  if v_poll.status <> 'closed' then
    raise exception 'poll_not_closed';
  end if;

  update public.activity_polls
  set linked_party_id = v_party_id,
      updated_at = now()
  where id = p_poll_id;
end;
$$;

create or replace function public.delete_activity_poll(
  p_poll_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'auth_required';
  end if;

  if not (public.is_current_staff_holder() or public.is_admin()) then
    raise exception 'holder_required';
  end if;

  delete from public.activity_polls
  where id = p_poll_id;

  if not found then
    raise exception 'poll_not_found';
  end if;
end;
$$;

create or replace function public.cast_activity_vote(
  p_poll_id uuid,
  p_option_ids uuid[]
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_poll public.activity_polls%rowtype;
  v_option_ids uuid[];
  v_count integer;
  v_max integer;
  v_valid_count integer;
begin
  if v_user_id is null then
    raise exception 'auth_required';
  end if;

  select * into v_poll
  from public.activity_polls
  where id = p_poll_id
  for share;

  if not found then
    raise exception 'poll_not_found';
  end if;

  if v_poll.status <> 'open' then
    raise exception 'poll_not_open';
  end if;

  select coalesce(array_agg(distinct x), '{}'::uuid[])
  into v_option_ids
  from unnest(coalesce(p_option_ids, '{}'::uuid[])) as x
  where x is not null;

  v_count := coalesce(array_length(v_option_ids, 1), 0);
  v_max := case when v_poll.allow_multiple then v_poll.max_choices else 1 end;

  if v_count > v_max then
    raise exception 'too_many_choices';
  end if;

  if v_count > 0 then
    select count(*) into v_valid_count
    from public.activity_poll_options
    where poll_id = p_poll_id
      and id = any(v_option_ids);

    if v_valid_count <> v_count then
      raise exception 'invalid_option';
    end if;
  end if;

  delete from public.activity_poll_votes
  where poll_id = p_poll_id
    and user_id = v_user_id;

  if v_count > 0 then
    insert into public.activity_poll_votes (poll_id, option_id, user_id)
    select p_poll_id, opt_id, v_user_id
    from unnest(v_option_ids) as opt_id;
  end if;
end;
$$;

revoke all on function public.normalize_profile_username(text, uuid) from public, anon, authenticated;
revoke all on function public.handle_new_auth_user() from public, anon, authenticated;

revoke all on function public.is_admin() from public, anon, authenticated;
revoke all on function public.is_current_staff_holder() from public, anon, authenticated;
revoke all on function public.ensure_my_profile(text, text) from public, anon, authenticated;
revoke all on function public.update_my_display_name(text) from public, anon, authenticated;
revoke all on function public.set_user_role(uuid, text) from public, anon, authenticated;
revoke all on function public.admin_set_user_password(uuid, text) from public, anon, authenticated;
revoke all on function public.change_my_password(text, text) from public, anon, authenticated;
revoke all on function public.set_member_account_link(text, uuid) from public, anon, authenticated;
revoke all on function public.auto_link_members_to_accounts() from public, anon, authenticated;
revoke all on function public.initialize_shared_app_state(jsonb) from public, anon, authenticated;
revoke all on function public.save_shared_app_state(bigint, jsonb) from public, anon, authenticated;
revoke all on function public.create_activity_poll(text, text, boolean, integer) from public, anon, authenticated;
revoke all on function public.update_activity_poll(uuid, text, text, boolean, integer) from public, anon, authenticated;
revoke all on function public.add_activity_poll_option(uuid, text, text) from public, anon, authenticated;
revoke all on function public.update_activity_poll_option(uuid, text, text) from public, anon, authenticated;
revoke all on function public.delete_activity_poll_option(uuid) from public, anon, authenticated;
revoke all on function public.set_activity_poll_status(uuid, text) from public, anon, authenticated;
revoke all on function public.link_activity_poll_party(uuid, text) from public, anon, authenticated;
revoke all on function public.delete_activity_poll(uuid) from public, anon, authenticated;
revoke all on function public.cast_activity_vote(uuid, uuid[]) from public, anon, authenticated;

grant execute on function public.is_admin() to authenticated;
grant execute on function public.is_current_staff_holder() to authenticated;
grant execute on function public.ensure_my_profile(text, text) to authenticated;
grant execute on function public.update_my_display_name(text) to authenticated;
grant execute on function public.set_user_role(uuid, text) to authenticated;
grant execute on function public.admin_set_user_password(uuid, text) to authenticated;
grant execute on function public.change_my_password(text, text) to authenticated;
grant execute on function public.set_member_account_link(text, uuid) to authenticated;
grant execute on function public.auto_link_members_to_accounts() to authenticated;
grant execute on function public.initialize_shared_app_state(jsonb) to authenticated;
grant execute on function public.save_shared_app_state(bigint, jsonb) to authenticated;
grant execute on function public.create_activity_poll(text, text, boolean, integer) to authenticated;
grant execute on function public.update_activity_poll(uuid, text, text, boolean, integer) to authenticated;
grant execute on function public.add_activity_poll_option(uuid, text, text) to authenticated;
grant execute on function public.update_activity_poll_option(uuid, text, text) to authenticated;
grant execute on function public.delete_activity_poll_option(uuid) to authenticated;
grant execute on function public.set_activity_poll_status(uuid, text) to authenticated;
grant execute on function public.link_activity_poll_party(uuid, text) to authenticated;
grant execute on function public.delete_activity_poll(uuid) to authenticated;
grant execute on function public.cast_activity_vote(uuid, uuid[]) to authenticated;

do $$
begin
  alter publication supabase_realtime add table public.shared_app_state;
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  alter publication supabase_realtime add table public.activity_polls;
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  alter publication supabase_realtime add table public.activity_poll_options;
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  alter publication supabase_realtime add table public.activity_poll_votes;
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  alter publication supabase_realtime add table public.member_account_links;
exception
  when duplicate_object then null;
end;
$$;
