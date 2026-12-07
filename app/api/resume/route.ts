import { z } from "zod";
import { configured } from "../../../lib/database";
import { session } from "../../../lib/session";
import { resumeSchema } from "../../../lib/domain";
import { renderPdf } from "../../../lib/pdf";
import { editResume } from "../../../lib/resume";
import { demoJobs } from "../../../lib/demo";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  let raw: unknown;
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
    const id = z.uuid().safeParse(params.get("version"));
    if (!id.success) return new Response("Resume not found.", { status: 404 });
    const { data } = await db.from("resume_versions").select("payload").eq("id", id.data).eq("user_id", user.id).maybeSingle();
    raw = data?.payload;
  }
  const document = resumeSchema.safeParse(raw);
  if (!document.success) return new Response("Resume not found.", { status: 404 });
  const bytes = await renderPdf(document.data);
  const name = document.data.identity.full_name.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "Applicant";
  return new Response(Uint8Array.from(bytes), { headers: {
    "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${name}-resume.pdf"`,
    "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
  } });
}
