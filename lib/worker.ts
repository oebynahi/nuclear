import { internListBoards, canadianDirectoryBoards, directoryBoards, verifyApplication } from "./discovery-links";
import { Queue, Worker } from "bullmq";
import { setTimeout as delay } from "node:timers/promises";
import { admin, env, intEnv, pages, unwrap } from "./database";
import { isClosed, profileSchema, type Posting } from "./domain";
import { type Board, BoardError, boardKey, boardsFromEnv, discover, hash } from "./providers";
import { preferredLocationScore, tailoringLocationPriority } from "./location";
import { matchPosting, qualifies } from "./matching";
import { aiConfigured, tailor, tailoringFailure } from "./ai";
import { profileWithResumeEvidence } from "./resume";
import { claimResume, generationInProgress, publishResume, resumeGenerationKey } from "./resume-generation";

const db = admin();
let boards = boardsFromEnv();
// A regional scan can only confirm closures within its own coverage.
const sourceKey = (board: Board) => board.canadaOnly ? `${boardKey(board)}:canada` : boardKey(board);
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
const generationsPerPass = intEnv("GENERATIONS_PER_USER_PER_PASS", 8, 1, 20);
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
    const preferences = await pages((from, to) => db.from("job_preferences").select("locations,user_id").eq("paused", false).order("user_id").range(from, to));
    const canada = preferences.some(row => row.locations.some((place: string) => preferredLocationScore(place, "", ["Canada"]) > 0));
    const configuredBoards = boardsFromEnv(process.env, canada);
    boards = configuredBoards;
    if (process.env.DISCOVER_EMPLOYERS !== "false") {
      const known = [...configuredBoards];
      if (canada || process.env.JOB_BOARD_PRESET === "canada") {
        try {
          const response = await fetch("https://raw.githubusercontent.com/seun-ipaye/frogg-canadian-internships/main/listings.json", { signal: AbortSignal.timeout(15000) });
          if (!response.ok) throw new Error("Canadian directory unavailable");
          const employers = canadianDirectoryBoards(await response.json()).filter(board => !configuredBoards.some(existing => boardKey(existing) === boardKey(board)));
          known.push(...employers);
          const client = await queue.client;
          const offset = Number(await client.get(queue.toKey("canada-board-offset")) ?? 0);
          const count = Math.min(6, employers.length);
          for (let i = 0; i < count; i++) configuredBoards.push(employers[(offset + i) % employers.length]);
          await client.set(queue.toKey("canada-board-offset"), offset + count);
          if (count) await client.hset(queue.toKey("recent-directory-boards"), Object.fromEntries(configuredBoards.slice(-count).map(board => [sourceKey(board), Date.now()])));
        } catch { report("canadian_employer_directory_unavailable"); }
      }
      try {
        const directory = await fetch("https://raw.githubusercontent.com/SimplifyJobs/Summer2027-Internships/dev/README.md",
          { signal: AbortSignal.timeout(15000) });
        if (!directory.ok) throw new Error("Directory unavailable");
        const candidates = directoryBoards(await directory.text());
        known.push(...candidates);
        const limit = intEnv("DISCOVERED_BOARD_LIMIT", 12, 1, 60);
        const pinned = candidates.slice(0, Math.floor(limit / 2));
        const pool = candidates.slice(pinned.length);
        const count = Math.min(pool.length, limit - pinned.length);
        const redisClient = await queue.client;
        const scan = Number(await redisClient.get(queue.toKey("directory-scan")) ?? 0) + 1;
        await redisClient.set(queue.toKey("directory-scan"), scan);
        const rotating = Array.from({ length: count }, (_, i) => pool[((scan - 1) * count + i) % pool.length]);
        const found = [...pinned, ...rotating];
        if (found.length) {
          const now = Date.now();
          const key = queue.toKey("recent-directory-boards");
          await redisClient.hset(key, Object.fromEntries(found.map(board => [boardKey(board), now])));
          const stale = Object.entries(await redisClient.hgetall(key)).filter(([, time]) => Number(time) < now - 48 * 3600_000);
          if (stale.length) await redisClient.hdel(key, ...stale.map(([source]) => source));
        }
        boards = [...new Map([...found, ...configuredBoards].map(board => [boardKey(board), board])).values()];
      } catch { report("employer_directory_unavailable"); }
      try {
        const response = await fetch("https://raw.githubusercontent.com/jobright-ai/2026-Software-Engineer-Internship/master/README.md",
          { signal: AbortSignal.timeout(15000) });
        if (!response.ok) throw new Error("Intern List SWE feed unavailable");
        const candidates = internListBoards(await response.text(), known, canada || process.env.JOB_BOARD_PRESET === "canada");
        const additional = candidates.filter(board => !boards.some(existing => boardKey(existing) === boardKey(board)));
        const client = await queue.client;
        const offset = Number(await client.get(queue.toKey("intern-list-offset")) ?? 0);
        const count = Math.min(6, additional.length);
        const selected = Array.from({ length: count }, (_, i) => additional[(offset + i) % additional.length]);
        if (count) {
          await client.hset(queue.toKey("recent-directory-boards"), Object.fromEntries(selected.map(board => [sourceKey(board), Date.now()])));
          await client.set(queue.toKey("intern-list-offset"), offset + count);
          boards.push(...selected);
        }
        report("intern_list_discovery", { resolvedBoards: candidates.length, additionalBoards: count });
      } catch { report("intern_list_unavailable"); }
    }
    for (const board of boards) {
      const source = sourceKey(board);
      try {
        const results = await fetchBoard(board);
        const jobs = [];
        const uncertain: string[] = [];
        for (const job of results) {
          if (board.canadaOnly && !preferredLocationScore(job.location, job.arrangement, ["Canada"])) continue;
          try {
            if (await verifyApplication(job)) jobs.push(job);
          } catch { uncertain.push(job.external_id); }
          await delay(250);
        }
        unwrap(await db.rpc("sync_verified_board", { board: source, postings: jobs, uncertain }));
        ok++;
        seen += jobs.length;
        unwrap(await db.from("background_executions").insert({ run_id: run.id, task: "discover", target: source, status: "completed", detail: `${jobs.length} verified internships; ${uncertain.length} temporarily unavailable` }));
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

type ActiveJob = Posting & { id: string; discovered_at: string; job_sources: { source: string; misses: number }[] };
async function processCandidates() {
  const users = await pages((from, to) => db.from("job_preferences").select("*").eq("paused", false).order("user_id").range(from, to));
  const recentDirectory = process.env.DISCOVER_EMPLOYERS === "false" ? [] : Object.keys(await (await queue.client).hgetall(queue.toKey("recent-directory-boards")));
  const sources = new Set([...boards.map(sourceKey), ...recentDirectory, ...(process.env.ENABLE_DEMO_SEED === "true" ? ["demo:seed"] : [])]);
  const jobs = (await pages<ActiveJob>((from, to) => db.from("job_postings").select("*,job_sources(source,misses,last_verified_at)").order("id").range(from, to)))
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
      const source = identity.resume_template_id ? unwrap(await db.from("resume_templates").select("id,source_text,pdf_base64,bottom_whitespace,left_margin")
        .eq("id", identity.resume_template_id).eq("user_id", user).single()) : null;
      const template = source ? { id: source.id as string, text: source.source_text as string, pdf: { bytes: Buffer.from(source.pdf_base64, "base64"), blankRatio: source.bottom_whitespace, leftMargin: source.left_margin } } : undefined;
      const matchingProfile = template ? profileWithResumeEvidence(profile, template) : profile;
      const previous = new Map(matches.map(match => [match.job_id, match]));
      const existing = new Map(resumes.map(resume => [resume.job_id, resume]));
      const skipped = new Set(applications.filter(application => ["applied", "dismissed"].includes(application.status)).map(application => application.job_id));
      const ranked = jobs.map(job => {
        const fingerprint = hash(["match-qualifications-v4", identity.revision, job.content_hash]);
        const cached = previous.get(job.id);
        const match = cached?.fingerprint === fingerprint ? {
          score: cached.score, explanation: cached.explanation, conflicts: cached.conflicts, gaps: cached.gaps,
        } : matchPosting(matchingProfile, job);
        const locationPriority = tailoringLocationPriority(job.location, job.arrangement, profile.identity.location, preferences.locations);
        return { job, fingerprint, match, locationPriority };
      }).sort((left, right) =>
        Number(Boolean(existing.get(right.job.id)?.requested)) - Number(Boolean(existing.get(left.job.id)?.requested)) ||
        Number(qualifies(right.match, preferences.threshold)) - Number(qualifies(left.match, preferences.threshold)) ||
        right.locationPriority - left.locationPriority ||
        right.match.score - left.match.score || right.job.discovered_at.localeCompare(left.job.discovered_at));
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

      let generated = 0;
      for (const { job, match } of ranked) {
        const current = existing.get(job.id);
        if (generated >= generationsPerPass) break;
        if (match.conflicts.length || (!current?.requested && (!qualifies(match, preferences.threshold) || skipped.has(job.id)))) continue;
        if (generationInProgress(current)) continue;
        const generationKey = resumeGenerationKey(profile, job, template);
        if (current?.fingerprint === generationKey) {
          if (current.status === "ready" && !current.requested) continue;
          if (["failed", "generating"].includes(current.status) && Date.now() - Date.parse(current.updated_at) < 30 * 60_000) continue;
        }
        const [freshIdentity, freshPreferences] = await Promise.all([
          db.from("profiles").select("revision").eq("user_id", user).maybeSingle(),
          db.from("job_preferences").select("paused").eq("user_id", user).maybeSingle(),
        ]);
        if (unwrap(freshIdentity)?.revision !== identity.revision || unwrap(freshPreferences)?.paused !== false) break;
        const claim = await claimResume(db, { user, job: job.id }, generationKey, current);
        if (!claim) continue;
        let status = "completed";
        let detail = `Resume prepared for ${job.title} at ${job.company}.`;
        try {
          const document = await tailor(db, user, profile, job, template);
          if (document.template?.changed === false) detail = `Reviewed the original PDF for ${job.title}. No supported layout edit was available.`;
          const saved = await publishResume(db, claim, identity.revision, document, job.company);
          if (!saved) throw new Error("Profile changed during generation");
        } catch (error) {
          status = "failed";
          detail = tailoringFailure(error);
          report("resume_tailoring_failed", { message: detail });
          unwrap(await db.from("generated_resumes").update({
            status: "failed",
            ...(current?.requested ? { requested: true } : {}),
            updated_at: new Date().toISOString(),
          }).eq("user_id", user).eq("job_id", job.id).eq("fingerprint", generationKey).eq("updated_at", claim.updatedAt));
        }
        unwrap(await db.from("background_executions").insert({ user_id: user, task: "resume", target: job.id, status, detail }));
        generated++;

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
