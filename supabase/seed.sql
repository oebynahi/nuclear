-- Fictional development board. The worker only uses it when ENABLE_DEMO_SEED=true.
select public.sync_board('demo:seed', '[{
  "external_id": "cedar-web",
  "canonical_url": "https://example.com/careers/cedar-web-intern",
  "company": "Cedar Studio (sample)",
  "title": "Frontend Software Engineering Intern",
  "description": "Build accessible React and TypeScript components, REST APIs and PostgreSQL features for our course planner. Contribute to testing, developer tooling and student projects.\n\nRequirements\nReact and TypeScript\n\nPreferred qualifications\nPostgreSQL or REST API experience",
  "required": ["React and TypeScript"],
  "preferred": ["PostgreSQL or REST API experience"],
  "location": "Toronto, ON",
  "arrangement": "hybrid",
  "content_hash": "cedar-web-v1"
},{
  "external_id": "spruce-data",
  "canonical_url": "https://example.com/careers/spruce-data-intern",
  "company": "Spruce Analytics (sample)",
  "title": "Data Analytics Intern",
  "description": "Explore survey data using Python and SQL. Share findings through charts and written summaries. Applicants must be currently enrolled.",
  "required": ["Applicants must be currently enrolled", "Python and SQL"],
  "preferred": ["Data visualization"],
  "location": "Remote",
  "arrangement": "remote",
  "content_hash": "spruce-data-v1"
}]'::jsonb);
