"use server";

import { createHash, randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { admin, unwrap } from "../../lib/database";
import { authenticated } from "../../lib/session";
import { aiConfigured, extractResume, tailor, tailoringFailure } from "../../lib/ai";
import { isClosed, profileSchema, resumeSchema, type Posting } from "../../lib/domain";
import { editResume } from "../../lib/resume";
import { prepareResumeTemplate, ResumeTemplateInputError } from "../../lib/resume-template";
import { claimResume, publishResume, resumeGenerationKey } from "../../lib/resume-generation";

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
  } catch (error) {
    if (error instanceof ResumeTemplateInputError) return { error: error.message };
    console.error("resume_template_processing_failed", {
      reason: error instanceof Error && /fake worker|DOMMatrix/i.test(error.message) ? "pdf_runtime_unavailable" : "unexpected_pdf_error",
    });
    return { error: "Scout hit an error while reading your PDF. Try again shortly." };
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
  const activation = await database.from("profiles").update({
    resume_template_id: template.id, updated_at: new Date().toISOString(), revision: randomUUID(),
  }).eq("user_id", user.id).select("user_id").maybeSingle();
  if (activation.error) return { error: "The PDF uploaded, but Scout could not activate it. Try uploading again." };
  const active = Boolean(activation.data);
  refresh();
  if (!aiConfigured()) return { template, active };
  try {
    return { template, active, draft: await extractResume(database, user.id, parsed.text) };
  } catch {
    return { template, active, notice: "Automatic profile extraction was unavailable." };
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
  const [match, preferences, identity] = await Promise.all([
    db.from("job_matches").select("conflicts,job_postings(*,job_sources(source,misses,last_verified_at))").eq("user_id", user.id).eq("job_id", job).maybeSingle(),
    db.from("job_preferences").select("*").eq("user_id", user.id).maybeSingle(),
    db.from("profiles").select("*").eq("user_id", user.id).maybeSingle(),
  ]);
  const row = unwrap(match) as { conflicts: string[]; job_postings: (Posting & { job_sources: { misses: number }[] }) | null } | null;
  const posting = row?.job_postings;
  if (!posting || row.conflicts.length || isClosed(posting.deadline, posting.job_sources)) {
    return { error: "A resume cannot be generated for this opportunity." };
  }
  const prefs = unwrap(preferences);
  const profileRow = unwrap(identity);
  const database = admin();

  if (profileRow?.resume_template_id) {
    const [entries, template, existing] = await Promise.all([
      db.from("profile_entries").select("kind,position,content").eq("user_id", user.id).order("position"),
      database.from("resume_templates").select("id,source_text,pdf_base64,bottom_whitespace,left_margin").eq("user_id", user.id).eq("id", profileRow.resume_template_id).maybeSingle(),
      db.from("generated_resumes").select("status,updated_at").eq("user_id", user.id).eq("job_id", job).maybeSingle(),
    ]);
    const source = unwrap(template);
    if (!source) return { error: "The active PDF is unavailable. Upload your original resume again." };
    const profile = profileSchema.parse({ identity: profileRow, preferences: prefs, entries: unwrap(entries) });
    const original = { id: source.id as string, text: source.source_text as string, pdf: { bytes: Buffer.from(source.pdf_base64, "base64"), blankRatio: source.bottom_whitespace, leftMargin: source.left_margin } };
    const key = resumeGenerationKey(profile, posting, original);
    const claim = await claimResume(database, { user: user.id, job }, key, unwrap(existing));
    if (!claim) return { error: "A resume is already being generated. Check this opportunity again in a moment." };
    let stage = "prepare";
    try {
      const document = await tailor(database, user.id, profile, posting, original);
      stage = "publish";
      if (!await publishResume(database, claim, profileRow.revision, document, posting.company)) {
        throw new Error("Could not publish this resume");
      }
      refresh();
      return { ok: true, message: "Your resume review is ready." };
    } catch (error) {
      const message = tailoringFailure(error);
      console.error("resume_tailoring_failed", { stage, message });
      await database.from("generated_resumes").update({ status: "failed", updated_at: new Date().toISOString() })
        .eq("user_id", user.id).eq("job_id", job).eq("fingerprint", key).eq("updated_at", claim.updatedAt);
      refresh();
      return { error: message };
    }
  }

  if (prefs?.paused) return { error: "Resume automation is paused in your profile." };
  if (!aiConfigured()) return { error: "Upload a resume template or configure an AI provider to generate resumes." };
  const result = await database.rpc("request_resume", { owner_id: user.id, posting_id: job });
  if (result.error) return { error: "Could not queue this resume." };
  refresh();
  return { ok: true, message: "Resume queued for background processing." };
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
