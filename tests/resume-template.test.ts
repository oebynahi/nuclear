import assert from "node:assert/strict";
import test from "node:test";
import { PDFArray, PDFDocument, PDFName, PDFString, StandardFonts, rgb } from "pdf-lib";
import { PDFParse } from "pdf-parse";
import { demoJobs, demoProfile } from "../lib/demo";
import { tailor } from "../lib/ai";
import type { Database } from "../lib/database";
import { editResume, materializeTemplateResume, profileWithResumeEvidence, templateFacts } from "../lib/resume";
import { prepareResumeTemplate, renderTemplateResume, ResumeTemplateInputError } from "../lib/resume-template";

const sourceId = "10000000-0000-4000-8000-000000000020";
const profile = { ...demoProfile, entries: [
  ...demoProfile.entries,
  { kind: "experience" as const, position: 1, content: "Built three deployment checks for a student team." },
  { kind: "skills" as const, position: 3, content: "Terraform" },
] };
const originalText = "Education\nBSc in Computer Science\nExperience\nBuilt accessible React components with TypeScript for the student developer club website.\nSkills\nTypeScript, React.";
const source = { id: sourceId, text: originalText };

async function fixture(hasFooter = false) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.TimesRoman);
  page.drawText("Jamie Parker", { x: 63, y: 724, font, size: 28, color: rgb(0.08, 0.24, 0.40) });
  page.drawLine({ start: { x: 60, y: 709 }, end: { x: 550, y: 709 }, color: rgb(0.08, 0.24, 0.40) });
  page.drawText(originalText, { x: 63, y: 680, font, size: 11, lineHeight: 17 });
  if (hasFooter) page.drawText("Page footer", { x: 63, y: 38, font, size: 11 });
  const link = doc.context.obj({ Type: "Annot", Subtype: "Link", Rect: [63, 718, 190, 752],
    Border: [0, 0, 0], A: { S: "URI", URI: PDFString.of("file:///sample") } });
  page.node.addAnnot(doc.context.register(link));
  doc.addJavaScript("sample", "/* disabled test action */");
  return doc.save();
}

async function extracted(bytes: Uint8Array) {
  const parser = new PDFParse({ data: bytes });
  try { return await parser.getText(); }
  finally { await parser.destroy(); }
}

test("template uses profile facts only if they are supplemental skills or experience, with no fabricated text", () => {
  const factIds = templateFacts(profile, source).map(fact => fact.id);
  assert.ok(factIds.includes("experience-1"));
  assert.ok(!factIds.includes("experience-0"));
  assert.ok(!factIds.includes("skills-0"));
  assert.ok(!factIds.includes("education-0"));
  assert.throws(() => materializeTemplateResume(profile, source, { additions: ["skills-999"] }));
  assert.throws(() => materializeTemplateResume(profile, source, { additions: ["experience-0"] }));
  assert.throws(() => materializeTemplateResume(profile, source, { additions: ["projects-0"] }));
  assert.throws(() => materializeTemplateResume(profile, source, { additions: ["skills-3", "skills-3"] }));
  const resume = materializeTemplateResume(profile, source, { additions: ["experience-1", "skills-3"] });
  assert.equal(resume.template?.id, sourceId);
  assert.equal(resume.sections[0].items[0].text, profile.entries.at(-2)?.content);
  assert.deepEqual(editResume(resume, []), materializeTemplateResume(profile, source, { additions: [] }));
});

test("uploaded resume evidence can support matching without becoming a supplemental profile fact", () => {
  const empty = { ...demoProfile, entries: [] };
  const populated = profileWithResumeEvidence(empty, source);
  assert.ok(populated.entries.some(entry => entry.kind === "education" && entry.content === "BSc in Computer Science"));
  assert.ok(populated.entries.some(entry => entry.kind === "skills" && entry.content === "TypeScript"));
  assert.deepEqual(templateFacts(empty, source), []);
});

test("a template with no missing facts can generate even without a model call", async () => {
  const db = {} as Database;
  const empty = { ...demoProfile, entries: [] };
  const resume = await tailor(db, "test-user", empty, demoJobs[0], source);
  assert.equal(resume.template?.id, sourceId);
  assert.deepEqual(resume.sections, []);
});

test("original pages, text and typography are retained, with additions below the content", async () => {
  const original = await fixture();
  const prepared = await prepareResumeTemplate(original);
  assert.ok(prepared.blankRatio > 0.5);
  const unchanged = await renderTemplateResume(materializeTemplateResume(profile, source, { additions: [] }), prepared);
  assert.deepEqual(unchanged, prepared.bytes);
  const originalDocument = await PDFDocument.load(original);
  const cleaned = await PDFDocument.load(unchanged);
  assert.equal(originalDocument.catalog.has(PDFName.of("Names")), true);
  assert.equal(cleaned.catalog.has(PDFName.of("Names")), false);
  const tailored = await renderTemplateResume(materializeTemplateResume(profile, source, { additions: ["experience-1", "skills-3"] }), prepared);
  const result = await extracted(tailored);
  assert.equal(result.total, 1);
  assert.ok(result.text.indexOf("BSc in Computer Science") < result.text.indexOf("Built accessible React components"));
  assert.match(result.text, /Built three deployment checks for a student team\./);
  assert.match(result.text, /Terraform/);
});

test("a full source page stays intact and supplementary content goes on a final page", async () => {
  const prepared = await prepareResumeTemplate(await fixture(true));
  const result = await extracted(await renderTemplateResume(
    materializeTemplateResume(profile, source, { additions: ["skills-3"] }), prepared,
  ));
  assert.equal(result.total, 2);
  assert.match(result.pages[0].text, /Page footer/);
  assert.doesNotMatch(result.pages[0].text, /Terraform/);
  assert.match(result.pages[1].text, /Terraform/);
});

test("only safe external links are rebuilt in a copied document", async () => {
  const doc = await PDFDocument.load(await fixture());
  const page = doc.getPage(0);
  const safe = doc.context.obj({ Type: "Annot", Subtype: "Link", Rect: [63, 720, 190, 752],
    A: { S: "URI", URI: PDFString.of("https://example.org") } });
  page.node.addAnnot(doc.context.register(safe));
  const prepared = await prepareResumeTemplate(await doc.save());
  const clean = await PDFDocument.load(prepared.bytes);
  const annotations = clean.getPage(0).node.lookup(PDFName.of("Annots"), PDFArray);
  assert.equal(annotations.size(), 1);
});

test("the active uploaded template makes earlier profile-only and replaced-template versions ineligible for preview", async () => {
  const { resumeUsesTemplate } = await import("../lib/resume");
  const old = demoJobs[0].version!.payload;
  const replacement = materializeTemplateResume(profile, source, { additions: [] });
  assert.equal(resumeUsesTemplate(old, source.id), false);
  assert.equal(resumeUsesTemplate(replacement, "10000000-0000-4000-8000-000000000099"), false);
  assert.equal(resumeUsesTemplate(replacement, source.id), true);
  assert.equal(resumeUsesTemplate(old, undefined), true);
});

test("an on-demand request can take a queued generation and both generation paths use an exclusive claim", async () => {
  const { claimResume, generationInProgress, publishResume } = await import("../lib/resume-generation");
  const target = { user: "test-user", job: "test-job" };
  const current = { status: "queued", updated_at: "2026-12-01T00:00:00.000Z" };
  const recent = { status: "generating", updated_at: new Date().toISOString() };
  const conditions: unknown[] = [];
  let update: unknown;
  let publish: unknown;
  const db = {
    from: () => ({
      update: (value: unknown) => {
        update = value;
        const query = {
          eq: (field: string, data: unknown) => {
            conditions.push([field, data]);
            return query;
          },
          select: async () => ({ data: [{ job_id: target.job }], error: null }),
        };
        return query;
      },
    }),
    rpc: async (_name: string, value: unknown) => {
      publish = value;
      return { data: true, error: null };
    },
  } as unknown as Database;

  assert.equal(generationInProgress(recent), true);
  assert.equal(await claimResume(db, target, "key", recent), null);
  const claim = await claimResume(db, target, "key", current);
  assert.ok(claim);
  assert.deepEqual(update, { status: "generating", fingerprint: "key", requested: false, updated_at: claim.updatedAt });
  assert.deepEqual(conditions, [["user_id", target.user], ["job_id", target.job], ["updated_at", current.updated_at]]);
  const document = materializeTemplateResume(profile, source, { additions: [] });
  assert.equal(await publishResume(db, claim, "current-revision", document, "Example"), true);
  assert.deepEqual(publish, {
    owner_id: target.user, posting_id: target.job, generation_key: "key", expected_revision: "current-revision",
    document, notice: "Your Example resume is ready to review.",
  });
});

test("unsupported page counts and image-only PDFs get distinct import errors", async () => {
  const long = await PDFDocument.create();
  for (let page = 0; page < 11; page++) long.addPage();
  await assert.rejects(prepareResumeTemplate(await long.save()), (error: unknown) =>
    error instanceof ResumeTemplateInputError && /between 1 and 10 pages/.test(error.message));

  const blank = await PDFDocument.create();
  blank.addPage().drawRectangle({ x: 20, y: 20, width: 50, height: 30 });
  await assert.rejects(prepareResumeTemplate(await blank.save()), (error: unknown) =>
    error instanceof ResumeTemplateInputError && /too little selectable text/.test(error.message));
});
