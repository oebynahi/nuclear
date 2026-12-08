"use server";

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { admin, unwrap } from "../../lib/database";
import { authenticated } from "../../lib/session";
import { aiConfigured, extractResume } from "../../lib/ai";
import { isClosed, profileSchema, resumeSchema } from "../../lib/domain";
import { editResume } from "../../lib/resume";
import { prepareResumeTemplate } from "../../lib/resume-template";

const idSchema = z.uuid();
const statuses = z.enum(["review", "saved", "dismissed", "applied"]);
const refresh = () => revalidatePath("/workspace");

export async function signOut() {
  const { db } = await authenticated();
  await db.auth.signOut();
  redirect("/sign-in");
}

export async function saveProfile(input: unknown, templateSelection?: string | null) {
  const { user } = await authenticated();
  const profile = profileSchema.safeParse(input);
  if (!profile.success) return { error: profile.error.issues[0]?.message ?? "Check your profile fields." };
  const { identity, preferences, entries } = profile.data;
  const template = idSchema.nullable().optional().safeParse(templateSelection);
  if (!template.success) return { error: "Could not select this resume template." };
  const database = admin();
  const profileData = { identity_data: { ...identity, user_id: user.id }, preference_data: preferences, entries };
  const result = template.data === undefined ? await database.rpc("store_profile", profileData) :
    await database.rpc("store_profile_with_template", { ...profileData, template_id: template.data });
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
  const bytes = new Uint8Array(await file.arrayBuffer());
  let parsed: Awaited<ReturnType<typeof prepareResumeTemplate>>;
  try {
    parsed = await prepareResumeTemplate(bytes);
  } catch {
    return { error: "Choose a text-based PDF resume with up to 10 pages." };
  }
  const filename = file.name.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 200) || "Resume.pdf";
  const database = admin();
  const { data: id, error } = await database.rpc("stage_resume_template", {
    owner_id: user.id, template_name: filename, template_hash: createHash("sha256").update(bytes).digest("hex"),
    pdf_data: Buffer.from(parsed.bytes).toString("base64"), extracted_text: parsed.text, blank_ratio: parsed.blankRatio, left_ratio: parsed.leftMargin,
  });
  if (error || !id) {
    if (error?.message === "resume_template_limit") return { error: "You can upload up to five different templates per day." };
    if (error?.code === "PGRST202") return { error: "The resume template database update has not been applied yet." };
    return { error: "Could not store this PDF as a template." };
  }

  const template = { id: String(id), filename };
  if (!aiConfigured()) return { template };
  try {
    return { template, draft: await extractResume(database, user.id, parsed.text) };
  } catch {
    return { template, notice: "The PDF is ready to use. Automatic profile extraction was unavailable." };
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
  if (!aiConfigured()) {
    const { data: source } = await db.from("profiles").select("resume_template_id").eq("user_id", user.id).maybeSingle();
    if (!source?.resume_template_id) return { error: "Upload a resume template or configure an AI provider to generate resumes." };
  }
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
