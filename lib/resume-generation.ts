import { unwrap, type Database } from "./database";
import type { Posting, Profile, Resume, ResumeTemplateSource } from "./domain";
import { hash } from "./providers";

type Target = { user: string; job: string };
type CurrentGeneration = { status: string; updated_at: string };

export function resumeGenerationKey(profile: Profile, job: Posting, template?: ResumeTemplateSource) {
  const content = hash([profile.identity, [...profile.entries].sort((a, b) => a.kind.localeCompare(b.kind) || a.position - b.position)]);
  return hash([template ? ["resume-template-inline-v2", template.id] : "resume-v1",
    content, job.content_hash, process.env.AI_PROVIDER, process.env.AI_TAILOR_MODEL]);
}

export function generationInProgress(current: CurrentGeneration | null | undefined, now = Date.now()) {
  return current?.status === "generating" && now - Date.parse(current.updated_at) < 2 * 60_000;
}

export async function claimResume(db: Database, target: Target, fingerprint: string, current: CurrentGeneration | null | undefined) {
  if (generationInProgress(current)) return null;
  const updatedAt = new Date().toISOString();
  const claim = { status: "generating", fingerprint, requested: false, updated_at: updatedAt };
  const rows = current
    ? unwrap(await db.from("generated_resumes").update(claim)
      .eq("user_id", target.user).eq("job_id", target.job).eq("updated_at", current.updated_at).select("job_id"))
    : unwrap(await db.from("generated_resumes").upsert({
      ...claim, user_id: target.user, job_id: target.job,
    }, { onConflict: "user_id,job_id", ignoreDuplicates: true }).select("job_id"));
  return rows?.length ? { ...target, fingerprint, updatedAt } : null;
}

export async function publishResume(db: Database, claim: NonNullable<Awaited<ReturnType<typeof claimResume>>>,
  revision: string, document: Resume, company: string) {
  return unwrap(await db.rpc("finish_resume", {
    owner_id: claim.user, posting_id: claim.job, generation_key: claim.fingerprint,
    expected_revision: revision, document, notice: document.template?.changed === false ? `Scout reviewed your resume for ${company}. The original PDF is available.` : `Your ${company} resume is ready to review.`,
  }));
}
