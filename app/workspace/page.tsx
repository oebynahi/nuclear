import { authenticated } from "../../lib/session";
import { pages, unwrap } from "../../lib/database";
import { defaultPreferences, emptyIdentity, isClosed, resumeSchema, type Opportunity, type Posting, type Profile, type ResumeTemplateSummary } from "../../lib/domain";
import { Workspace } from "./workspace";

export const dynamic = "force-dynamic";

export default async function Dashboard() {
  const { db, user } = await authenticated();
  const [identity, preferences, entries, matches, statuses, resumes, versions, activity, notices, template] = await Promise.all([
    db.from("profiles").select("full_name,email,phone,location,links").eq("user_id", user.id).maybeSingle(),
    db.from("job_preferences").select("*").eq("user_id", user.id).maybeSingle(),
    db.from("profile_entries").select("kind,position,content").eq("user_id", user.id).order("position"),
    pages((from, to) => db.from("job_matches").select("*,job_postings(*,job_sources(misses))").eq("user_id", user.id).order("job_id").range(from, to)),
    pages((from, to) => db.from("application_statuses").select("*").eq("user_id", user.id).order("job_id").range(from, to)),
    pages((from, to) => db.from("generated_resumes").select("job_id,status").eq("user_id", user.id).order("job_id").range(from, to)),
    pages((from, to) => db.from("latest_resume_versions").select("job_id,id,payload").eq("user_id", user.id).order("job_id").range(from, to)),
    db.from("background_executions").select("id,task,status,detail,created_at").eq("user_id", user.id).order("created_at", { ascending: false }).limit(8),
    db.from("notifications").select("id,job_id,message,read_at,created_at").eq("user_id", user.id).order("created_at", { ascending: false }).limit(15),
    db.rpc("profile_resume_template").maybeSingle(),
  ]);
  const saved = unwrap(identity);
  const profile: Profile = {
    identity: saved ?? { ...emptyIdentity, email: user.email ?? "" },
    preferences: unwrap(preferences) ?? defaultPreferences,
    entries: unwrap(entries) ?? [],
  };
  const templateError = template.error?.code === "PGRST202"
    ? "Resume template storage needs the Supabase resume template migration."
    : template.error ? "Scout couldn’t check your active resume template. Refresh and try again." : undefined;
  const statusIndex = new Map(statuses.map(row => [row.job_id, row]));
  const resumeIndex = new Map(resumes.map(row => [row.job_id, row.status]));
  const versionIndex = new Map(versions.map(row => [row.job_id, row]));
  const jobs: Opportunity[] = matches.flatMap(match => {
    const job = match.job_postings as Posting & { id: string; job_sources: { misses: number }[]; discovered_at: string };
    if (!job) return [];
    const version = versionIndex.get(job.id);
    const status = statusIndex.get(job.id);
    const payload = resumeSchema.safeParse(version?.payload);
    return [{
      ...job, score: match.score, explanation: match.explanation, conflicts: match.conflicts, gaps: match.gaps,
      closed: isClosed(job.deadline, job.job_sources),
      status: status?.status ?? "review", statusUpdatedAt: status?.updated_at, resumeStatus: resumeIndex.get(job.id) ?? null,
      version: version && payload.success ? { id: version.id, payload: payload.data } : undefined,
    }];
  });
  // The dynamic server page supplies one clock snapshot for a stable client render.
  // eslint-disable-next-line react-hooks/purity
  const clock = Date.now();
  return <Workspace clock={clock} initialJobs={jobs} activity={unwrap(activity) ?? []} notices={unwrap(notices) ?? []} profile={profile} template={template.data as ResumeTemplateSummary | null} templateError={templateError} onboarding={!saved} />;
}
