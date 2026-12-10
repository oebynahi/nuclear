# Scout · Internship Workspace

Scout checks company career boards on a schedule, compares internships with a saved profile, and prepares tailored resumes for review. Users apply on the employer’s site and record the outcome in Scout.

## Run locally

Prerequisites are Node.js 22.13 or later, npm, Redis 7, and a Supabase project. For a local Supabase project, install the Supabase CLI and start Docker.

```sh
npm ci
cp .env.example .env.local
supabase start
supabase db reset
docker compose up -d redis
npm run dev
```

Run `supabase db reset` only against a fresh local instance or one whose data you are comfortable replacing. It applies the migration and fictional seed listings. For hosted Supabase, apply [the migrations](supabase/migrations) with `supabase db push` against your linked project. If the workspace schema is already present, apply [the resume template migration](supabase/migrations/202612070002_resume_templates.sql) on its own. Leave the fictional seed disabled in production. [Supabase CLI documentation](https://supabase.com/docs/guides/local-development/cli/getting-started)

Copy the Supabase URL and publishable key into `.env.local`. Use the privileged server key for `SUPABASE_SERVICE_ROLE_KEY`. Local CLI versions may label these keys `anon` and `service_role`. Set `APP_URL` to the web app’s origin. Hosted Supabase projects with email confirmation enabled should allow `APP_URL/auth/confirm` in their redirect settings. Use the Supabase PKCE confirmation link, or configure the email template to point to `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email`. Set the project’s Site URL to the app origin. [Supabase server-side auth](https://supabase.com/docs/guides/auth/server-side/creating-a-client)

Supabase’s built-in email sender only sends confirmation emails to addresses on the project’s team. For an initial hosted test, sign up with your Supabase team email. Set up custom SMTP before opening email-confirmed registration to other users. If registration fails, check the Supabase Auth logs for the error code. [Supabase email delivery](https://supabase.com/docs/guides/auth/auth-smtp)

Set `AI_PROVIDER` to `openai` or `anthropic`, enter the corresponding server key, and set `AI_EXTRACT_MODEL` and `AI_TAILOR_MODEL` to tool-calling models available to your account. A smaller model can handle PDF extraction. Set the optional per-model token rates if you want estimated USD costs recorded alongside usage. You can run discovery and matching without an AI key.

In a second terminal, run the independent worker.

```sh
npm run worker
```

Open [Scout locally](http://localhost:3000). Create an account, add profile facts and preferences, and save. The worker checks saved profiles on the processing cadence and visits job boards on the discovery cadence. Keep the worker and Redis running when the browser is closed. Set a short processing interval to test onboarding and regeneration locally. To use the fictional database fixtures, set `ENABLE_DEMO_SEED=true`. The unconfigured app also has a labeled, in-memory sample workspace for trying the interface and PDF downloads.

For a containerized web and worker deployment, run `docker compose up --build`. If Supabase runs on the Docker host, use `http://host.docker.internal:54321` for the server’s Supabase URL. A hosted Supabase URL also works. The Compose file binds web and Redis to loopback for local development, and Redis stores its queue in a named volume. Set production origins and credentials through your deployment environment.

## Pipeline

- **Discovery** polls a configured allowlist of documented public Greenhouse, Lever, and Ashby endpoints. Set `JOB_BOARDS` to a JSON array with `provider`, `slug`, and `company` fields. Active Canadian location preferences automatically enable Canadian employer boards and rotate through supported employers from the Frogg Canadian internships directory. Set `JOB_BOARD_PRESET=canada` to always enable Canadian hiring boards, including Orennia, LAPORTE, DoorDash Canada, and Tenstorrent. Custom `JOB_BOARDS` remain available. The adapters share a normalized posting contract. Use boards whose published access terms permit this use. Requests are paced, rate-limit responses trigger cooldowns, and a failed scan does not mark listings as closed. A past deadline or two successful scans in which all observed sources miss a listing closes it. Deduplication uses source IDs and normalized application URLs. [Greenhouse Job Board API](https://developers.greenhouse.io/job-board.html) · [Lever Postings API](https://github.com/Lever/postings-api) · [Ashby Job Postings API](https://developers.ashbyhq.com/docs/public-job-posting-api)
- **Matching** uses a weighted evidence score for skills, experience, projects, education, career interests, and geography. Explicit enrollment, sponsorship, supported work-authorization clauses, and supported date clauses can block automatic generation. Uncertain and unmatched qualifications are surfaced for review. The threshold is configurable per profile. Matching caches results by profile revision and posting content. The dashboard opens to Preferred locations when you set them, and All matches shows the full list. Canadian province names, abbreviations, and common city names are linked for scoring.
- **Tailoring** uses the PDF selected under Profile → Resume template as the starting document. Original pages keep their text, graphics, section order, and safe external hyperlinks. If the job calls for evidence missing from those pages, the model may select up to three verified skill or experience entries from the profile. Scout adds them below the original content if there is space, or puts them on a final page. The editor can reorder or remove the additions. A profile without a template uses the single-column profile-based generator. Upload the original PDF again if you imported it before template support. The upload activates it on a saved profile, and the preview identifies the active file. Select Create from uploaded PDF on a listing to generate immediately. Older versions using a different source are kept in history and the listing shows the current template.
- **Automation** uses separate BullMQ schedules for discovery and processing. The worker serializes cycles, logs run and task outcomes, and retries transient failures. Resume keys avoid repeat generation for identical inputs unless a user asks for a new version. PostgreSQL publishes the version and in-app notification atomically. Profiles can pause matching and generation. Public board scans are shared by active accounts.
- **Privacy and limits** use authenticated reads, row-level security, privileged server-only writes, and a per-user UTC daily AI import quota. The import action limits file size and reads up to ten PDF pages. Scout stores a private, sanitized copy of the uploaded PDF and its extracted text. It removes active PDF content and retains safe external links. PDF imports and template-based tailoring may send extracted resume text to the configured AI provider. Resume snapshots retain the template version used to generate them. Resume tailoring has no Scout daily quota. The worker prepares up to eight resumes per user per pass by default, prioritizing the profile’s city, home province when recognized, and preferred locations among qualifying matches. AI reservations and token counts are recorded in `ai_usage`. Provider prices are deployment configuration.

The MVP matches configured boards and offers in-app notifications. It has no email or push notification delivery, OCR for scanned PDFs, or automatic submission. Sources may omit dates and work arrangements. Employer-specific eligibility wording can require user verification. Cross-provider copies with different application URLs can still appear separately.

## Verify

```sh
npm test
npm run lint
npm run typecheck
npm run build
```

If a local sandbox blocks Turbopack’s subprocess sockets, use `npm run build -- --webpack`. Run the transactional PostgreSQL checks against an isolated migrated database with `psql "$DATABASE_URL" -f tests/database.sql`. These tests cover deduplication, expiry, data isolation, quota reservations, duplicate publish protection, and stale resume edits. The Node.js tests cover provider normalization, matching and eligibility, structured AI responses with mocked transport, grounding, and PDF generation.

### Verified employer discovery and PDF tailoring

Apply `supabase/migrations/202612070003_verified_sources.sql` before deploying the web and worker updates. The first successful worker scan fills the verification timestamps. Old unverified leads stay out of the open queue until checked. Discovery uses the existing interval, with a default of 60 minutes. Set `DISCOVERY_INTERVAL_MINUTES=180` for three hours. A scan can finish without finding new internships.

The worker also reads the public Simplify Summer 2027 directory to identify employer boards. It imports details directly from Greenhouse, Lever, Ashby, SmartRecruiters and Workday. Set `DISCOVER_EMPLOYERS=false` to use only configured boards. SmartRecruiters uses the company identifier. Workday uses `tenant.wdN.CareerSite` with the site's original capitalization. Add trusted employer-owned custom apply domains to `EMPLOYER_APPLY_HOSTS` as a comma-separated list. Review worker source failures for inaccessible boards or rate limits.

Template tailoring ranks documented skills and evidence for the posting. Supported TeX layouts can reorder skill rows and equal-height bullets within their original roles and fit short profile additions below the contact header using the embedded body font. Other layouts may produce an original-only review. The review identifies that outcome. Existing versions remain downloadable. Manual regeneration uses Vercel's model configuration and background generation uses Railway's. Keep AI_TAILOR_MODEL consistent on both hosts. Profile match scores measure evidence and preferences independently of PDF wording.
