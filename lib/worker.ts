import { Queue, Worker } from "bullmq";
import { setTimeout as delay } from "node:timers/promises";
import { admin, env, intEnv, pages, unwrap } from "./database";
import { isClosed, profileSchema, type Posting } from "./domain";
import { BoardError, boardKey, boardsFromEnv, discover, hash } from "./providers";
import { matchPosting, qualifies } from "./matching";
import { aiConfigured, QuotaError, tailor } from "./ai";
import { profileWithResumeEvidence } from "./resume";

const db = admin();
const boards = boardsFromEnv();
const redis = new URL(env("REDIS_URL"));
if (!["redis:", "rediss:"].includes(redis.protocol)) throw new Error("REDIS_URL must use redis or rediss");
const connection = {
  host: redis.hostname, port: Number(redis.port || 6379), username: decodeURIComponent(redis.username) || undefined,
  password: decodeURIComponent(redis.password) || undefined, db: Number(redis.pathname.slice(1) || 0),
  tls: redis.protocol === "rediss:" ? {} : undefined, maxRetriesPerRequest: null,
};
const queue = new Queue("internship-studio", { connection });
const interval = intEnv("DISCOVERY_INTERVAL_MINUTES", 60, 5, 1440);
const processingInterval = intEnv("PROCESS_INTERVAL_MINUTES", 5, 1, 60);
const sourceDelay = intEnv("SOURCE_DELAY_MS", 1200, 250, 60_000);
const generationsPerPass = intEnv("GENERATIONS_PER_USER_PER_PASS", 2, 1, 20);
const options = { attempts: 3, backoff: { type: "exponential", delay: 30_000 }, removeOnComplete: 50, removeOnFail: 100 };

function report(event: string, fields: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ event, ...fields, time: new Date().toISOString() }));
}

async function fetchBoard(board: typeof boards[number]) {
  const key = `cooldown/${boardKey(board)}`;
  const client = await queue.client;
  if (await client.get(queue.toKey(key))) throw new Error("Board rate limit cooldown");
  try {
    return await discover(board);
  } catch (error) {
    if (error instanceof BoardError && error.status === 429) {
      const seconds = Math.min(86_400, Math.max(60, Math.ceil(error.retryAfter)));
      await client.set(queue.toKey(key), "1", { EX: seconds });
    }
    if (error instanceof BoardError && error.status !== 408 && error.status < 500) throw error;
    await delay(Math.max(sourceDelay, 3000));
    return discover(board);
  }
}

async function discovery() {
  const run = unwrap(await db.from("discovery_runs").insert({}).select("id").single());
  if (!run) throw new Error("Unable to record discovery run");
  let ok = 0;
  let seen = 0;
  try {
    for (const board of boards) {
      const source = boardKey(board);
      try {
        const jobs = await fetchBoard(board);
        unwrap(await db.rpc("sync_board", { board: source, postings: jobs }));
        ok++;
        seen += jobs.length;
        unwrap(await db.from("background_executions").insert({ run_id: run.id, task: "discover", target: source, status: "completed", detail: `${jobs.length} internships` }));
      } catch (error) {
        const detail = error instanceof BoardError ? error.message : "Board fetch, response validation, or persistence failed";
        report("source_failed", { source, detail });
        unwrap(await db.from("background_executions").insert({ run_id: run.id, task: "discover", target: source, status: "failed", detail }));
      }
      await delay(sourceDelay);
    }
    const status = !boards.length || ok === boards.length ? "completed" : ok ? "partial" : "failed";
    unwrap(await db.from("discovery_runs").update({ status, sources_ok: ok, postings_seen: seen, finished_at: new Date().toISOString() }).eq("id", run.id));
    report("discovery_finished", { status, sources: ok, postings: seen });
    if (boards.length && !ok) throw new Error("All boards failed");
  } catch (error) {
    unwrap(await db.from("discovery_runs").update({ status: "failed", finished_at: new Date().toISOString() }).eq("id", run.id));
    throw error;
  }
}

type ActiveJob = Posting & { id: string; job_sources: { source: string; misses: number }[] };
async function processCandidates() {
  const users = await pages((from, to) => db.from("job_preferences").select("*").eq("paused", false).order("user_id").range(from, to));
  const sources = new Set([...boards.map(boardKey), ...(process.env.ENABLE_DEMO_SEED === "true" ? ["demo:seed"] : [])]);
  const jobs = (await pages<ActiveJob>((from, to) => db.from("job_postings").select("*,job_sources(source,misses)").order("id").range(from, to)))
    .filter(job => {
      const activeSources = job.job_sources.filter(source => sources.has(source.source));
      return activeSources.length && !isClosed(job.deadline, activeSources);
    });

  for (const preferences of users) {
    const user = preferences.user_id as string;
    try {
      const [identityResult, entriesResult, matches, resumes, applications] = await Promise.all([
        db.from("profiles").select("*").eq("user_id", user).single(),
        db.from("profile_entries").select("kind,position,content").eq("user_id", user).order("position"),
        pages((from, to) => db.from("job_matches").select("job_id,fingerprint,score,explanation,conflicts,gaps").eq("user_id", user).order("job_id").range(from, to)),
        pages((from, to) => db.from("generated_resumes").select("*").eq("user_id", user).order("job_id").range(from, to)),
        pages((from, to) => db.from("application_statuses").select("job_id,status").eq("user_id", user).order("job_id").range(from, to)),
      ]);
      const identity = unwrap(identityResult);
      if (!identity) continue;
      const profile = profileSchema.parse({ identity, entries: unwrap(entriesResult), preferences });
      const source = identity.resume_template_id ? unwrap(await db.from("resume_templates").select("id,source_text")
        .eq("id", identity.resume_template_id).eq("user_id", user).single()) : null;
      const template = source ? { id: source.id as string, text: source.source_text as string } : undefined;
      const matchingProfile = template ? profileWithResumeEvidence(profile, template) : profile;
      const previous = new Map(matches.map(match => [match.job_id, match]));
      const existing = new Map(resumes.map(resume => [resume.job_id, resume]));
      const skipped = new Set(applications.filter(application => ["applied", "dismissed"].includes(application.status)).map(application => application.job_id));
      const ranked = jobs.map(job => {
        const fingerprint = hash([template ? "match-template-v1" : "match-v2", identity.revision, job.content_hash]);
        const cached = previous.get(job.id);
        const match = cached?.fingerprint === fingerprint ? {
          score: cached.score, explanation: cached.explanation, conflicts: cached.conflicts, gaps: cached.gaps,
        } : matchPosting(matchingProfile, job);
        return { job, fingerprint, match };
      }).sort((left, right) =>
        Number(Boolean(existing.get(right.job.id)?.requested)) - Number(Boolean(existing.get(left.job.id)?.requested)) ||
        right.match.score - left.match.score);
      const changed = ranked.filter(({ job, fingerprint }) => previous.get(job.id)?.fingerprint !== fingerprint);
      for (let index = 0; index < changed.length; index += 100) {
        const batch = changed.slice(index, index + 100).map(({ job, fingerprint, match }) => ({
          user_id: user, job_id: job.id, fingerprint, ...match,
        }));
        unwrap(await db.from("job_matches").upsert(batch));
      }
      const newMatches = changed.filter(({ job }) => !previous.has(job.id)).length;
      if (newMatches) {
        unwrap(await db.from("background_executions").insert({
          user_id: user, task: "match", status: "completed",
          detail: `${newMatches} new internship ${newMatches === 1 ? "match" : "matches"} added.`,
        }));
      }
      if (!template && (!aiConfigured() || !profile.entries.length)) continue;
      const client = await queue.client;
      const quotaKey = queue.toKey(`quota/${user}`);
      if (!template && await client.get(quotaKey)) continue;
      const profileContent = hash([profile.identity, [...profile.entries].sort((a, b) => a.kind.localeCompare(b.kind) || a.position - b.position)]);

      let generated = 0;
      for (const { job, match } of ranked) {
        const current = existing.get(job.id);
        if (generated >= generationsPerPass) break;
        if (match.conflicts.length || (!current?.requested && (!qualifies(match, preferences.threshold) || skipped.has(job.id)))) continue;
        const generationKey = hash([template ? ["resume-template-v1", template.id] : "resume-v1",
          profileContent, job.content_hash, process.env.AI_PROVIDER, process.env.AI_TAILOR_MODEL]);
        if (current?.fingerprint === generationKey) {
          if (current.status === "ready" && !current.requested) continue;
          if (["failed", "generating"].includes(current.status) && Date.now() - Date.parse(current.updated_at) < 30 * 60_000) continue;
        }
        const [freshIdentity, freshPreferences] = await Promise.all([
          db.from("profiles").select("revision").eq("user_id", user).maybeSingle(),
          db.from("job_preferences").select("paused").eq("user_id", user).maybeSingle(),
        ]);
        if (unwrap(freshIdentity)?.revision !== identity.revision || unwrap(freshPreferences)?.paused !== false) break;
        const started = new Date().toISOString();
        if (current) {
          const claimed = unwrap(await db.from("generated_resumes").update({
            status: "generating", fingerprint: generationKey, requested: false, updated_at: started,
          }).eq("user_id", user).eq("job_id", job.id).eq("updated_at", current.updated_at).select("job_id"));
          if (!claimed?.length) continue;
        } else {
          const claimed = unwrap(await db.from("generated_resumes").upsert({
            user_id: user, job_id: job.id, status: "generating", fingerprint: generationKey, updated_at: started,
          }, { onConflict: "user_id,job_id", ignoreDuplicates: true }).select("job_id"));
          if (!claimed?.length) continue;
        }
        let status = "completed";
        let detail = `Resume prepared for ${job.title} at ${job.company}.`;
        try {
          const document = await tailor(db, user, profile, job, template);
          const saved = unwrap(await db.rpc("finish_resume", {
            owner_id: user, posting_id: job.id, generation_key: generationKey, expected_revision: identity.revision,
            document, notice: `Your ${job.company} resume is ready to review.`,
          }));
          if (!saved) throw new Error("Profile changed during generation");
        } catch (error) {
          const quota = error instanceof QuotaError;
          status = quota ? "deferred" : "failed";
          detail = quota ? "The daily generation limit was reached." : "Resume generation or validation failed. The worker will retry.";
          unwrap(await db.from("generated_resumes").update({
            status: quota ? "queued" : "failed",
            ...(current?.requested ? { requested: true } : {}),
            updated_at: new Date().toISOString(),
          }).eq("user_id", user).eq("job_id", job.id).eq("fingerprint", generationKey));
        }
        unwrap(await db.from("background_executions").insert({ user_id: user, task: "resume", target: job.id, status, detail }));
        generated++;
        if (status === "deferred") {
          const now = new Date();
          const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
          await client.set(quotaKey, "1", { PX: midnight - now.getTime() });
          break;
        }
      }
    } catch {
      report("profile_processing_failed");
      unwrap(await db.from("background_executions").insert({ user_id: user, task: "match", status: "failed", detail: "Profile processing failed. The worker will retry." }));
    }
  }
  report("processing_finished", { profiles: users.length, activePostings: jobs.length });
}

await queue.setGlobalConcurrency(1);
await queue.upsertJobScheduler("discovery", { every: interval * 60_000 }, { name: "discovery", opts: options });
await queue.upsertJobScheduler("processing", { every: processingInterval * 60_000 }, { name: "processing", opts: options });
const worker = new Worker(queue.name, async job => {
  if (job.name === "discovery") await discovery();
  await processCandidates();
}, { connection, concurrency: 1 });
worker.on("failed", (job, error) => report("job_failed", { task: job?.name, error: error.name }));
worker.on("error", error => report("worker_error", { error: error.name }));
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    await worker.close();
    await queue.close();
    process.exit(0);
  });
}
report("worker_ready", { boards: boards.length, interval, processingInterval });
