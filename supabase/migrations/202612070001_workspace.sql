create table public.profiles (
  user_id uuid primary key references auth.users on delete cascade,
  full_name text not null default '',
  email text not null default '',
  phone text not null default '',
  location text not null default '',
  links text not null default '',
  updated_at timestamptz not null default now(),
  revision uuid not null default gen_random_uuid()
);

create table public.profile_entries (
  user_id uuid not null references public.profiles on delete cascade,
  kind text not null,
  position integer not null check (position >= 0),
  content text not null check (char_length(content) between 1 and 400),
  primary key (user_id, kind, position)
) partition by list (kind);

create table public.education partition of public.profile_entries for values in ('education');
create table public.experiences partition of public.profile_entries for values in ('experience');
create table public.projects partition of public.profile_entries for values in ('projects');
create table public.skills partition of public.profile_entries for values in ('skills');
create table public.certifications partition of public.profile_entries for values in ('certifications');
create table public.achievements partition of public.profile_entries for values in ('achievements');

create table public.job_preferences (
  user_id uuid primary key references public.profiles on delete cascade,
  roles text[] not null default '{}',
  industries text[] not null default '{}',
  locations text[] not null default '{}',
  arrangement text not null default 'any' check (arrangement in ('any','remote','hybrid','on-site')),
  availability date,
  authorized_countries text[] not null default '{}',
  enrollment text not null default 'unknown' check (enrollment in ('unknown','enrolled','not_enrolled')),
  needs_sponsorship text not null default 'unknown' check (needs_sponsorship in ('unknown','yes','no')),
  threshold integer not null default 70 check (threshold between 0 and 100),
  paused boolean not null default false,
  updated_at timestamptz not null default now()
);

create table public.job_postings (
  id uuid primary key default gen_random_uuid(),
  canonical_url text not null unique,
  company text not null,
  title text not null,
  description text not null,
  required text[] not null default '{}',
  preferred text[] not null default '{}',
  location text not null,
  arrangement text not null,
  posted_at timestamptz,
  deadline date,
  content_hash text not null,
  discovered_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.job_sources (
  source text not null,
  external_id text not null,
  job_id uuid not null references public.job_postings on delete cascade,
  last_seen timestamptz not null default now(),
  misses integer not null default 0,
  primary key (source, external_id)
);
create index job_sources_job on public.job_sources(job_id);

create table public.job_matches (
  user_id uuid not null references public.profiles on delete cascade,
  job_id uuid not null references public.job_postings on delete cascade,
  score integer not null check (score between 0 and 100),
  explanation text[] not null,
  conflicts text[] not null,
  gaps text[] not null,
  fingerprint text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, job_id)
);
create index job_matches_rank on public.job_matches(user_id, score desc);

create table public.application_statuses (
  user_id uuid not null,
  job_id uuid not null,
  status text not null check (status in ('review','saved','dismissed','applied')),
  updated_at timestamptz not null default now(),
  primary key (user_id,job_id),
  foreign key (user_id,job_id) references public.job_matches on delete cascade
);

create table public.generated_resumes (
  user_id uuid not null,
  job_id uuid not null,
  status text not null default 'queued' check (status in ('queued','generating','ready','failed')),
  fingerprint text,
  requested boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id,job_id),
  foreign key (user_id,job_id) references public.job_matches on delete cascade
);

create table public.resume_versions (
  id uuid primary key default gen_random_uuid(),
  version_number bigint generated always as identity unique,
  user_id uuid not null,
  job_id uuid not null,
  payload jsonb not null,
  origin text not null check (origin in ('ai','user')),
  created_at timestamptz not null default now(),
  foreign key (user_id,job_id) references public.generated_resumes on delete cascade
);
create index resume_versions_lookup on public.resume_versions(user_id,job_id,version_number desc);

create table public.discovery_runs (
  id uuid primary key default gen_random_uuid(),
  status text not null default 'running' check (status in ('running','completed','partial','failed')),
  sources_ok integer not null default 0,
  postings_seen integer not null default 0,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);

create table public.background_executions (
  id uuid primary key default gen_random_uuid(),
  run_id uuid references public.discovery_runs on delete cascade,
  user_id uuid references public.profiles on delete cascade,
  task text not null,
  target text,
  status text not null,
  detail text,
  created_at timestamptz not null default now()
);
create index execution_user_recent on public.background_executions(user_id,created_at desc);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles on delete cascade,
  job_id uuid not null references public.job_postings on delete cascade,
  message text not null,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  unique(user_id,job_id)
);
create index notifications_user_recent on public.notifications(user_id,created_at desc);

create table public.ai_usage (
  id bigint generated always as identity primary key,
  user_id uuid references auth.users on delete cascade,
  purpose text not null,
  model text not null,
  input_tokens integer,
  output_tokens integer,
  estimated_usd numeric,
  created_at timestamptz not null default now()
);
create index ai_usage_user_recent on public.ai_usage(user_id,created_at desc);

do $$
declare table_name text;
begin
  foreach table_name in array array['profiles','profile_entries','education','experiences','projects','skills','certifications','achievements','job_preferences','job_postings','job_sources','job_matches','application_statuses','generated_resumes','resume_versions','discovery_runs','background_executions','notifications','ai_usage']
  loop
    execute format('alter table public.%I enable row level security',table_name);
    execute format('revoke all on public.%I from anon, authenticated', table_name);
    execute format('grant all on public.%I to service_role',table_name);
  end loop;
  foreach table_name in array array['profiles','profile_entries','job_preferences','job_matches','application_statuses','generated_resumes','resume_versions','background_executions','notifications','ai_usage']
  loop
    execute format('grant select on public.%I to authenticated',table_name);
    execute format('create policy own_rows on public.%I for select to authenticated using ((select auth.uid()) = user_id)',table_name);
  end loop;
end $$;
grant select on public.job_postings to authenticated;
create policy matched_postings on public.job_postings for select to authenticated using (
  exists(select 1 from public.job_matches m where m.job_id = id and m.user_id = (select auth.uid()))
);

grant select on public.job_sources to authenticated;
create policy matched_sources on public.job_sources for select to authenticated using (
  exists(select 1 from public.job_matches m where m.job_id = job_sources.job_id and m.user_id = (select auth.uid()))
);
grant insert,update on public.application_statuses to authenticated;
create policy application_insert on public.application_statuses for insert to authenticated with check ((select auth.uid()) = user_id);
create policy application_update on public.application_statuses for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
grant update(read_at) on public.notifications to authenticated;
create policy notification_update on public.notifications for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create function public.store_profile(identity_data jsonb, preference_data jsonb, entries jsonb) returns void
language plpgsql security invoker set search_path = '' as $$
declare owner_id uuid := (identity_data->>'user_id')::uuid;
begin
  insert into public.profiles(user_id,full_name,email,phone,location,links)
  values(owner_id,identity_data->>'full_name',identity_data->>'email',identity_data->>'phone',identity_data->>'location',identity_data->>'links')
  on conflict(user_id) do update set full_name=excluded.full_name,email=excluded.email,phone=excluded.phone,
    location=excluded.location,links=excluded.links,updated_at=now(),revision=gen_random_uuid();

  insert into public.job_preferences
  select jsonb_populate_record.user_id,roles,industries,locations,arrangement,availability,authorized_countries,enrollment,needs_sponsorship,threshold,paused,now()
  from jsonb_populate_record(null::public.job_preferences,preference_data || jsonb_build_object('user_id',owner_id))
  on conflict(user_id) do update set roles=excluded.roles,industries=excluded.industries,locations=excluded.locations,
    arrangement=excluded.arrangement,availability=excluded.availability,authorized_countries=excluded.authorized_countries,
    enrollment=excluded.enrollment,needs_sponsorship=excluded.needs_sponsorship,threshold=excluded.threshold,
    paused=excluded.paused,updated_at=now();

  delete from public.profile_entries where user_id=owner_id;
  insert into public.profile_entries(user_id,kind,position,content)
  select owner_id,kind,position,content from jsonb_to_recordset(entries) as x(kind text,position integer,content text);
end $$;

create function public.sync_board(board text, postings jsonb) returns void
language plpgsql security invoker set search_path = '' as $$
declare posting record;
declare target_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(board,0));
  update public.job_sources set misses=least(misses+1,2) where source=board;
  for posting in select * from jsonb_to_recordset(postings) as x(
    external_id text, canonical_url text, company text, title text, description text, required text[], preferred text[],
    location text, arrangement text, posted_at timestamptz, deadline date, content_hash text
  ) loop
    select job_id into target_id from public.job_sources where source=board and external_id=posting.external_id;
    if target_id is not null and not exists (
      select 1 from public.job_postings where canonical_url=posting.canonical_url and id<>target_id
    ) then
      update public.job_postings set canonical_url=posting.canonical_url,company=posting.company,title=posting.title,
        description=posting.description,required=posting.required,preferred=posting.preferred,location=posting.location,
        arrangement=posting.arrangement,posted_at=posting.posted_at,deadline=posting.deadline,
        content_hash=posting.content_hash,updated_at=now() where id=target_id and content_hash<>posting.content_hash;
    else
      insert into public.job_postings(canonical_url,company,title,description,required,preferred,location,arrangement,posted_at,deadline,content_hash)
      values(posting.canonical_url,posting.company,posting.title,posting.description,posting.required,posting.preferred,
        posting.location,posting.arrangement,posting.posted_at,posting.deadline,posting.content_hash)
      on conflict(canonical_url) do update set company=excluded.company,title=excluded.title,description=excluded.description,
        required=excluded.required,preferred=excluded.preferred,location=excluded.location,arrangement=excluded.arrangement,
        posted_at=excluded.posted_at,deadline=excluded.deadline,content_hash=excluded.content_hash,updated_at=now()
      where job_postings.content_hash<>excluded.content_hash
      returning id into target_id;
      if target_id is null then select id into target_id from public.job_postings where canonical_url=posting.canonical_url; end if;
    end if;
    insert into public.job_sources(source,external_id,job_id) values(board,posting.external_id,target_id)
    on conflict(source,external_id) do update set job_id=excluded.job_id,last_seen=now(),misses=0;
  end loop;
end $$;

create function public.finish_resume(owner_id uuid, posting_id uuid, generation_key text, expected_revision uuid, document jsonb, notice text) returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.profiles where user_id=owner_id and revision=expected_revision for share;
  if not found then return false; end if;
  update public.generated_resumes set status='ready',updated_at=now()
  where user_id=owner_id and job_id=posting_id and fingerprint=generation_key and status='generating';
  if not found then return false; end if;
  insert into public.resume_versions(user_id,job_id,payload,origin) values(owner_id,posting_id,document,'ai');
  insert into public.notifications(user_id,job_id,message) values(owner_id,posting_id,notice)
  on conflict(user_id,job_id) do nothing;
  return true;
end $$;

create function public.edit_resume(owner_id uuid, posting_id uuid, base_version uuid, document jsonb) returns boolean
language plpgsql security invoker set search_path = '' as $$
declare latest_id uuid;
begin
  perform 1 from public.generated_resumes where user_id=owner_id and job_id=posting_id for update;
  if not found then return false; end if;
  select id into latest_id from public.resume_versions where user_id=owner_id and job_id=posting_id
    order by version_number desc limit 1;
  if latest_id is distinct from base_version then return false; end if;
  insert into public.resume_versions(user_id,job_id,payload,origin) values(owner_id,posting_id,document,'user');
  return true;
end $$;

revoke all on function public.store_profile(jsonb,jsonb,jsonb), public.sync_board(text,jsonb),
  public.finish_resume(uuid,uuid,text,uuid,jsonb,text), public.edit_resume(uuid,uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.store_profile(jsonb,jsonb,jsonb), public.sync_board(text,jsonb),
  public.finish_resume(uuid,uuid,text,uuid,jsonb,text), public.edit_resume(uuid,uuid,uuid,jsonb) to service_role;

create function public.reserve_ai(owner_id uuid, action text, model_name text, daily_limit integer) returns bigint
language plpgsql security invoker set search_path = '' as $$
declare usage_id bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended(owner_id::text || '/' || action, 0));
  if (select count(*) from public.ai_usage where user_id=owner_id and purpose=action
      and created_at >= date_trunc('day',now(),'UTC')) >= daily_limit then return null; end if;
  insert into public.ai_usage(user_id,purpose,model) values(owner_id,action,model_name) returning id into usage_id;
  return usage_id;
end $$;

create function public.request_resume(owner_id uuid, posting_id uuid) returns void
language plpgsql security invoker set search_path = '' as $$
begin
  insert into public.generated_resumes(user_id,job_id,status,requested) values(owner_id,posting_id,'queued',true)
  on conflict(user_id,job_id) do update set requested=true,
    status=case when generated_resumes.status='generating' then 'generating' else 'queued' end,updated_at=now();
end $$;

revoke all on function public.reserve_ai(uuid,text,text,integer), public.request_resume(uuid,uuid) from public,anon,authenticated;
grant execute on function public.reserve_ai(uuid,text,text,integer), public.request_resume(uuid,uuid) to service_role;

create function public.active_posting_ids(enabled_boards text[]) returns setof uuid
language sql stable security invoker set search_path = '' as $$
  select j.id from public.job_postings j
  where (j.deadline is null or j.deadline >= (now() at time zone 'UTC')::date)
    and exists(select 1 from public.job_sources s where s.job_id=j.id and s.misses<2 and s.source=any(enabled_boards))
$$;
revoke all on function public.active_posting_ids(text[]) from public,anon,authenticated;
grant execute on function public.active_posting_ids(text[]) to service_role;

create view public.latest_resume_versions with (security_invoker=true) as
select distinct on (user_id,job_id) id,user_id,job_id,payload,created_at
from public.resume_versions order by user_id,job_id,version_number desc;
revoke all on public.latest_resume_versions from anon;
grant select on public.latest_resume_versions to authenticated, service_role;
