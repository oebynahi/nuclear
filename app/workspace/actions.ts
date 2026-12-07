"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { admin, unwrap } from "../../lib/database";
import { authenticated } from "../../lib/session";
import { aiConfigured, extractResume, QuotaError } from "../../lib/ai";
import { isClosed, profileSchema, resumeSchema } from "../../lib/domain";
import { editResume } from "../../lib/resume";

const idSchema = z.uuid();
const statuses = z.enum(["review", "saved", "dismissed", "applied"]);
const refresh = () => revalidatePath("/workspace");

export async function signOut() {
  const { db } = await authenticated();
  await db.auth.signOut();
  redirect("/sign-in");
}

export async function saveProfile(input: unknown) {
  const { user } = await authenticated();
  const profile = profileSchema.safeParse(input);
  if (!profile.success) return { error: profile.error.issues[0]?.message ?? "Check your profile fields." };
  const { identity, preferences, entries } = profile.data;
  const result = await admin().rpc("store_profile", {
    identity_data: { ...identity, user_id: user.id }, preference_data: preferences, entries,
  });
  if (result.error) return { error: "Could not save the profile. Check for duplicate or oversized entries." };
  refresh();
  return { ok: true };
}

export async function importPdf(form: FormData) {
  const { user } = await authenticated();
  const file = form.get("resume");
  if (!(file instanceof File) || file.size < 5 || file.size > 4 * 1024 * 1024) return { error: "Choose a PDF under 4 MB." };
  const header = await file.slice(0, 5).text();
  if (header !== "%PDF-") return { error: "Choose a valid PDF file." };
  if (!aiConfigured()) return { error: "Configure an AI provider to import a resume." };
  try {
    const { PDFParse } = await import("pdf-parse");
    const parser = new PDFParse({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false });
    try {
      const { text } = await parser.getText({ first: 10 });
      if (text.trim().length < 25) return { error: "This PDF has too little selectable text. Add your experience manually." };
      return { draft: await extractResume(admin(), user.id, text) };
    } finally {
      await parser.destroy();
    }
  } catch (error) {
    return { error: error instanceof QuotaError ? "Your daily import limit has been reached." : "Could not extract this PDF. Try a text-based resume." };
  }
}

export async function setStatus(jobId: string, statusInput: string) {
  const { db, user } = await authenticated();
  const status = statuses.parse(statusInput);
  const result = await db.from("application_statuses").upsert({
    user_id: user.id, job_id: idSchema.parse(jobId), status, updated_at: new Date().toISOString(),
  });
  if (result.error) return { error: "Could not update this opportunity." };
  refresh();
  return { ok: true };
}

export async function requestResume(jobId: string) {
  const { db, user } = await authenticated();
  const job = idSchema.parse(jobId);
  const [match, preferences] = await Promise.all([
    db.from("job_matches").select("conflicts,job_postings(deadline,job_sources(misses))").eq("user_id", user.id).eq("job_id", job).maybeSingle(),
    db.from("job_preferences").select("paused").eq("user_id", user.id).maybeSingle(),
  ]);
  const row = unwrap(match) as { conflicts: string[]; job_postings: { deadline: string | null; job_sources: { misses: number }[] } | null } | null;
  if (!row?.job_postings || row.conflicts.length || isClosed(row.job_postings.deadline, row.job_postings.job_sources)) {
    return { error: "A resume cannot be queued for this opportunity." };
  }
  if (unwrap(preferences)?.paused) return { error: "Resume automation is paused in your profile." };
  if (!aiConfigured()) return { error: "Configure an AI provider to generate resumes." };
  const result = await admin().rpc("request_resume", { owner_id: user.id, posting_id: job });
  if (result.error) return { error: "Could not queue this resume." };
  refresh();
  return { ok: true };
}

export async function saveResume(jobId: string, versionId: string, selection: unknown) {
  const { db, user } = await authenticated();
  const job = idSchema.parse(jobId);
  const version = idSchema.parse(versionId);
  try {
    const result = unwrap(await db.from("resume_versions").select("payload")
      .eq("id", version).eq("job_id", job).eq("user_id", user.id).single());
    const document = editResume(resumeSchema.parse(result?.payload), selection);
    const saved = unwrap(await admin().rpc("edit_resume", {
      owner_id: user.id, posting_id: job, base_version: version, document,
    }));
    if (!saved) return { error: "A newer version is available. Reopen the resume before editing." };
    refresh();
    return { ok: true };
  } catch {
    return { error: "Could not save your changes. Keep at least one resume item." };
  }
}

export async function clearNotifications() {
  const { db, user } = await authenticated();
  const result = await db.from("notifications").update({ read_at: new Date().toISOString() }).eq("user_id", user.id).is("read_at", null);
  if (result.error) return { error: "Could not mark notifications as read." };
  refresh();
  return { ok: true };
}
