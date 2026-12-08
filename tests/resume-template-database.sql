\set ON_ERROR_STOP on
begin;

insert into auth.users(id) values
  ('20000000-0000-4000-8000-000000000001'),
  ('20000000-0000-4000-8000-000000000002');

set local role service_role;
do $$
declare
  owner_id uuid := '20000000-0000-4000-8000-000000000001';
  other_id uuid := '20000000-0000-4000-8000-000000000002';
  own_template uuid;
  foreign_template uuid;
  identity_data jsonb := jsonb_build_object('user_id',owner_id, 'full_name','Example User', 'email','','phone','','links','','location','');
  prefs jsonb := '{"roles":[],"industries":[],"locations":[],"arrangement":"any","availability":null,"authorized_countries":[],"enrollment":"unknown","needs_sponsorship":"unknown","threshold":70,"paused":false}';
  posting_id uuid;
begin
  own_template := public.stage_resume_template(owner_id,'Resume.pdf',repeat('a',64),'encoded','Original text for the example resume',0.25,0.08);
  if own_template is distinct from public.stage_resume_template(owner_id,'Resume (copy).pdf',repeat('a',64),'encoded','Original text for the example resume',0.25,0.08)
    then raise exception 'Identical uploads produced multiple records'; end if;
  foreign_template := public.stage_resume_template(other_id,'Other.pdf',repeat('b',64),'encoded','Another user has private resume text',0.25,0.08);
  perform public.store_profile_with_template(identity_data,prefs,'[]',own_template);
  begin
    perform public.store_profile_with_template(identity_data,prefs,'[]',foreign_template);
    raise exception 'Another user’s template was attached';
  exception when foreign_key_violation then
    null;
  end;
  if (select resume_template_id from public.profiles where user_id=owner_id) is distinct from own_template
    then raise exception 'Rejected change overwrote an existing template'; end if;
  insert into public.job_postings(canonical_url,company,title,description,location,arrangement,content_hash)
    values('https://example.org/role','Example','Intern','Description','Toronto','hybrid','new-entry') returning id into posting_id;
  insert into public.job_matches(user_id,job_id,score,explanation,conflicts,gaps,fingerprint)
    values(owner_id,posting_id,90,'{}','{}','{}','match');
  insert into public.generated_resumes(user_id,job_id,status) values(owner_id,posting_id,'ready');
  insert into public.resume_versions(user_id,job_id,payload,origin)
    values(owner_id,posting_id,jsonb_build_object('template',jsonb_build_object('id',own_template)),'ai');
  perform public.store_profile_with_template(identity_data,prefs,'[]',null);
  if not exists(select 1 from public.resume_versions where resume_template_id=own_template)
    then raise exception 'Historical template link was lost'; end if;
  perform public.store_profile_with_template(identity_data,prefs,'[]',own_template);
end $$;

reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"20000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
do $$ begin
  if (select filename from public.profile_resume_template()) is distinct from 'Resume.pdf' then
    raise exception 'Owner cannot see the active template name';
  end if;
  if has_table_privilege(current_user,'public.resume_templates','select') then
    raise exception 'Template bytes are directly readable';
  end if;
end $$;

select set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"20000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
do $$ begin
  if exists(select 1 from public.profile_resume_template()) then
    raise exception 'Template metadata leaked to another user';
  end if;
end $$;

rollback;
