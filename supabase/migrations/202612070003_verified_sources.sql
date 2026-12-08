alter table public.job_sources add column last_verified_at timestamptz, add column verified_url text;
create index job_postings_duplicate_lookup on public.job_postings(lower(company),lower(title),lower(location));

create function public.sync_verified_board(board text, postings jsonb, uncertain text[] default '{}') returns void
language plpgsql security invoker set search_path = '' as $$
declare item jsonb;
declare existing_id uuid;
declare retain text[];
begin
  -- Link identical cross-posts before the existing synchronization updates the
  -- canonical URL. Distinct requisitions on the same board remain separate.
  perform pg_advisory_xact_lock(hashtextextended('verified-board-sync',0));
  for item in select value from jsonb_array_elements(postings) loop
    select p.id into existing_id from public.job_postings p
    where lower(p.company)=lower(item->>'company') and lower(p.title)=lower(item->>'title')
      and lower(p.location)=lower(item->>'location') and p.description=item->>'description'
      and not exists(select 1 from public.job_sources s where s.job_id=p.id and s.source=board)
      and not exists(select 1 from public.job_postings j where j.canonical_url=item->>'canonical_url' and j.id<>p.id)
    order by p.discovered_at desc limit 1;
    if existing_id is not null then
      insert into public.job_sources(source,external_id,job_id) values(board,item->>'external_id',existing_id)
      on conflict(source,external_id) do nothing;
    end if;
  end loop;
  select array_agg(external_id) into retain from public.job_sources where source=board and misses=0 and external_id=any(uncertain);
  perform public.sync_board(board,postings);
  update public.job_sources s set last_verified_at=now(),verified_url=p.canonical_url
  from jsonb_to_recordset(postings) p(external_id text,canonical_url text)
  where s.source=board and s.external_id=p.external_id;
  update public.job_sources set misses=0 where source=board and external_id=any(retain);
  update public.job_sources set misses=2 where source=board and misses=1;
end $$;
revoke all on function public.sync_verified_board(text,jsonb,text[]) from public,anon,authenticated;
grant execute on function public.sync_verified_board(text,jsonb,text[]) to service_role;

alter table public.job_preferences add column term text not null default '';
create or replace function public.store_profile(identity_data jsonb, preference_data jsonb, entries jsonb) returns void
language plpgsql security invoker set search_path = '' as $$
declare owner_id uuid := (identity_data->>'user_id')::uuid;
begin
  insert into public.profiles(user_id,full_name,email,phone,location,links)
  values(owner_id,identity_data->>'full_name',identity_data->>'email',identity_data->>'phone',identity_data->>'location',identity_data->>'links')
  on conflict(user_id) do update set full_name=excluded.full_name,email=excluded.email,phone=excluded.phone,
    location=excluded.location,links=excluded.links,updated_at=now(),revision=gen_random_uuid();

  insert into public.job_preferences
  select jsonb_populate_record.user_id,roles,industries,locations,arrangement,availability,authorized_countries,enrollment,needs_sponsorship,threshold,paused,now(),coalesce(preference_data->>'term','')
  from jsonb_populate_record(null::public.job_preferences,preference_data || jsonb_build_object('user_id',owner_id))
  on conflict(user_id) do update set roles=excluded.roles,industries=excluded.industries,locations=excluded.locations,
    arrangement=excluded.arrangement,availability=excluded.availability,authorized_countries=excluded.authorized_countries,
    enrollment=excluded.enrollment,needs_sponsorship=excluded.needs_sponsorship,threshold=excluded.threshold,
    paused=excluded.paused,updated_at=now(),term=excluded.term;

  delete from public.profile_entries where user_id=owner_id;
  insert into public.profile_entries(user_id,kind,position,content)
  select owner_id,kind,position,content from jsonb_to_recordset(entries) as x(kind text,position integer,content text);
end $$;
