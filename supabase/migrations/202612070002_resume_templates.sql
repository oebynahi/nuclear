create table public.resume_templates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  filename text not null check (char_length(filename) between 1 and 200),
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  pdf_base64 text not null check (char_length(pdf_base64) between 1 and 5600000),
  source_text text not null check (char_length(source_text) between 25 and 30000),
  bottom_whitespace double precision not null check (bottom_whitespace between 0 and 1),
  left_margin double precision not null check (left_margin between 0 and 0.25),
  created_at timestamptz not null default now(),
  unique (user_id, id),
  unique (user_id, fingerprint)
);
create index resume_templates_recent on public.resume_templates(user_id, created_at desc);
alter table public.resume_templates enable row level security;
revoke all on public.resume_templates from public, anon, authenticated;
grant all on public.resume_templates to service_role;

alter table public.profiles add column resume_template_id uuid,
  add foreign key (user_id, resume_template_id) references public.resume_templates(user_id, id);

alter table public.resume_versions
  add column resume_template_id uuid generated always as ((payload #>> '{template,id}')::uuid) stored,
  add foreign key (user_id, resume_template_id) references public.resume_templates(user_id, id);

create function public.stage_resume_template(
  owner_id uuid, template_name text, template_hash text, pdf_data text, extracted_text text, blank_ratio double precision, left_ratio double precision
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare template_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(owner_id::text || '/resume-template', 0));
  select id into template_id from public.resume_templates where user_id=owner_id and fingerprint=template_hash;
  if found then return template_id; end if;
  if (select count(*) from public.resume_templates where user_id=owner_id
    and created_at >= now() - interval '1 day') >= 5 then
    raise exception 'resume_template_limit';
  end if;
  insert into public.resume_templates(user_id, filename, fingerprint, pdf_base64, source_text, bottom_whitespace, left_margin)
    values(owner_id, template_name, template_hash, pdf_data, extracted_text, blank_ratio, left_ratio) returning id into template_id;
  return template_id;
end $$;

create function public.store_profile_with_template(identity_data jsonb, preference_data jsonb, entries jsonb, template_id uuid) returns void
language plpgsql security invoker set search_path = '' as $$
declare owner_id uuid := (identity_data->>'user_id')::uuid;
begin
  perform public.store_profile(identity_data, preference_data, entries);
  update public.profiles set resume_template_id=template_id where user_id=owner_id;
end $$;

create function public.profile_resume_template() returns table(id uuid, filename text)
language sql stable security definer set search_path = '' as $$
  select t.id, t.filename from public.profiles p
  join public.resume_templates t on t.user_id=p.user_id and t.id=p.resume_template_id
  where p.user_id=(select auth.uid())
$$;

revoke all on function public.stage_resume_template(uuid,text,text,text,text,double precision,double precision),
  public.store_profile_with_template(jsonb,jsonb,jsonb,uuid) from public, anon, authenticated;
grant execute on function public.stage_resume_template(uuid,text,text,text,text,double precision,double precision),
  public.store_profile_with_template(jsonb,jsonb,jsonb,uuid) to service_role;
revoke all on function public.profile_resume_template() from public, anon, authenticated;
grant execute on function public.profile_resume_template() to authenticated;
