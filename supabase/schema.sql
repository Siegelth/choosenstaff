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
create policy "Authenticated users can read profiles"
  on public.profiles for select
  to authenticated
  using (true);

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
  select exists (
    select 1
    from public.shared_app_state s
    join public.member_account_links l
      on l.member_id = s.data #>> '{group,currentHolderId}'
    cross join lateral jsonb_array_elements(s.data -> 'members') as member_rows(member_data)
    where s.id = 'active'
      and l.user_id = auth.uid()
      and member_data ->> 'id' = l.member_id
  );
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
      new.raw_user_meta_data ->> 'username',
      split_part(coalesce(new.email, ''), '@', 1)
    ),
    new.id
  );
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
  v_target public.profiles%rowtype;
  v_other_admins integer;
  v_updated public.profiles%rowtype;
begin
  if auth.uid() is null then
    raise exception 'auth_required';
  end if;

  if not public.is_admin() then
    raise exception 'admin_required';
  end if;

  if p_role not in ('admin', 'member') then
    raise exception 'invalid_role';
  end if;

  perform 1
  from public.profiles
  where role = 'admin'
  for update;

  select * into v_target
  from public.profiles
  where user_id = p_target_user_id
  for update;

  if not found then
    raise exception 'profile_not_found';
  end if;

  if v_target.role = 'admin' and p_role = 'member' then
    select count(*) into v_other_admins
    from public.profiles
    where role = 'admin'
      and user_id <> p_target_user_id;

    if v_other_admins < 1 then
      raise exception 'cannot_demote_last_admin';
    end if;
  end if;

  update public.profiles
  set role = p_role,
      updated_at = now()
  where user_id = p_target_user_id
  returning * into v_updated;

  return v_updated;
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

  if not public.is_admin() then
    raise exception 'admin_required';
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

  if not public.is_admin() then
    raise exception 'admin_required';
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
    and not exists (
      select 1
      from jsonb_array_elements(current_state.data -> 'members') as holder_rows(member)
      join public.profiles profile
        on profile.user_id = auth.uid()
        and profile.username = holder_rows.member ->> 'name'
      where holder_rows.member ->> 'id' = current_state.data #>> '{group,currentHolderId}'
    ) then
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
  using (status in ('open', 'closed') or public.is_current_staff_holder());

drop policy if exists "Authenticated users can read visible poll options" on public.activity_poll_options;
create policy "Authenticated users can read visible poll options"
  on public.activity_poll_options for select
  to authenticated
  using (
    exists (
      select 1
      from public.activity_polls p
      where p.id = poll_id
        and (p.status in ('open', 'closed') or public.is_current_staff_holder())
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
        and (p.status in ('open', 'closed') or public.is_current_staff_holder())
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

  if not public.is_current_staff_holder() then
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

  if not public.is_current_staff_holder() then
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

  if not public.is_current_staff_holder() then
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

  if not public.is_current_staff_holder() then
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

  if not public.is_current_staff_holder() then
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

  if not public.is_current_staff_holder() then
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

  if not public.is_current_staff_holder() then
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

  if not public.is_current_staff_holder() then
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
