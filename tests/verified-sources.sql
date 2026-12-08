\set ON_ERROR_STOP on
begin;
set local role service_role;
do $$
declare first_job jsonb := '[{"external_id":"A","canonical_url":"https://example.org/a","company":"ExampleFixture","title":"Intern","description":"Unique fixture","required":[],"preferred":[],"location":"Toronto","arrangement":"hybrid","content_hash":"v1"}]';
declare other jsonb;
begin
  other := jsonb_set(jsonb_set(first_job,'{0,canonical_url}','"https://example.org/b"'),'{0,content_hash}','"v2"');
  perform public.sync_verified_board('test:A',first_job);
  perform public.sync_verified_board('test:B',other);
  if (select count(*) from public.job_postings where company='ExampleFixture') <> 1 then raise exception 'Duplicate posting'; end if;
  if (select count(*) from public.job_sources where source in ('test:A','test:B') and last_verified_at is not null) <> 2 then raise exception 'Missing verification'; end if;
  perform public.sync_verified_board('test:A','[]');
  if exists(select 1 from public.job_sources where source='test:A' and misses<2) then raise exception 'Closed source stayed active'; end if;
end $$;
rollback;
