import { z } from "zod";
import { admin, configured } from "../../../lib/database";
import { session } from "../../../lib/session";
import { resumeSchema } from "../../../lib/domain";
import { renderPdf } from "../../../lib/pdf";
import { editResume } from "../../../lib/resume";
import { demoJobs } from "../../../lib/demo";
import { renderTemplateResume } from "../../../lib/resume-template";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  let raw: unknown;
  let owner: string | undefined;
  if (!configured()) {
    const sample = demoJobs.find(job => job.version?.id === params.get("version"))?.version?.payload;
    const selection = params.get("selection");
    try {
      raw = sample && selection ? editResume(sample, JSON.parse(selection)) : sample;
    } catch {
      return new Response("Invalid resume selection.", { status: 400 });
    }
  } else {
    const db = await session();
    const { data: { user } } = await db.auth.getUser();
    if (!user) return new Response("Sign in to access this resume.", { status: 401 });
    owner = user.id;
    const id = z.uuid().safeParse(params.get("version"));
    if (!id.success) return new Response("Resume not found.", { status: 404 });
    const { data } = await db.from("resume_versions").select("payload").eq("id", id.data).eq("user_id", user.id).maybeSingle();
    raw = data?.payload;
  }
  const document = resumeSchema.safeParse(raw);
  if (!document.success) return new Response("Resume not found.", { status: 404 });
  const templateId = document.data.template?.id;
  let bytes: Uint8Array;
  if (templateId) {
    if (!owner) return new Response("Resume not found.", { status: 404 });
    const { data: source } = await admin().from("resume_templates").select("pdf_base64,bottom_whitespace,left_margin")
      .eq("id", templateId).eq("user_id", owner).maybeSingle();
    if (!source) return new Response("Resume template not available.", { status: 404 });
    bytes = await renderTemplateResume(document.data, {
      bytes: Buffer.from(source.pdf_base64, "base64"), blankRatio: source.bottom_whitespace, leftMargin: source.left_margin,
    });
  } else {
    bytes = await renderPdf(document.data);
  }
  const name = document.data.identity.full_name.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "Applicant";
  return new Response(Uint8Array.from(bytes), { headers: {
    "Content-Type": "application/pdf", "Content-Disposition": `${params.get("inline") === "1" ? "inline" : "attachment"}; filename="${name}-resume.pdf"`,
    "Content-Security-Policy": "frame-ancestors 'self'", "X-Frame-Options": "SAMEORIGIN",
    "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
  } });
}
