import assert from "node:assert/strict";
import test from "node:test";
import { PDFParse } from "pdf-parse";
import { editResume, materializeResume } from "../lib/resume";
import { renderPdf } from "../lib/pdf";
import { boardsFromEnv, canonicalUrl, discover, BoardError } from "../lib/providers";
import { tailoringLocationPriority } from "../lib/location";
import { matchPosting, qualifies } from "../lib/matching";
import { demoJobs, demoProfile } from "../lib/demo";
import { isClosed, type Posting } from "../lib/domain";
import { extractResume, QuotaError, tailor } from "../lib/ai";
import type { Database } from "../lib/database";

const plan = {
  sections: [{ kind: "experience", items: [{ id: "experience-0", style: "omit_first_person" }] }],
};

test("tailoring can select, order, and lightly edit existing facts", () => {
  const profile = { ...demoProfile, entries: [{ kind: "experience" as const, position: 0, content: "I built 3 React components." }] };
  const resume = materializeResume(profile, plan);
  assert.equal(resume.sections[0].items[0].text, "Built 3 React components.");
  assert.equal(profile.entries[0].content, "I built 3 React components.");
});

test("AI and editor reject invented claims, cross-section references, and duplicate facts", () => {
  assert.throws(() => materializeResume(demoProfile, { sections: [{ kind: "experience", items: [{ id: "skills-0", style: "original" }] }] }));
  assert.throws(() => materializeResume(demoProfile, { sections: [{ kind: "experience", items: [{ id: "experience-9", style: "original" }] }] }));
  assert.throws(() => materializeResume(demoProfile, { sections: [{ ...plan.sections[0], items: [...plan.sections[0].items, ...plan.sections[0].items] }] }));
  assert.throws(() => materializeResume(demoProfile, { sections: [{ kind: "experience", items: [{ id: "experience-0", style: "original", text: "Increased sales by 60%" }] }] }));
  const resume = materializeResume(demoProfile, plan);
  assert.throws(() => editResume(resume, [{ kind: "experience", ids: ["experience-3"] }]));
});

test("resume editor creates a grounded new ordering without mutating the previous version", () => {
  const resume = demoJobs[0].version!.payload;
  const edited = editResume(resume, [{ kind: "skills", ids: ["skills-2", "skills-0"] }]);
  assert.deepEqual(edited.sections[0].items.map(item => item.text), ["PostgreSQL", "TypeScript"]);
  assert.equal(resume.sections.length, 4);
});

test("matching ranks evidence, reports gaps, and blocks explicit eligibility conflicts", () => {
  const job: Posting = {
    ...demoJobs[0], title: "Software Engineering Intern",
    description: "Work with TypeScript and React on accessible website components, PostgreSQL and REST applications. Applicants must be currently enrolled. Applicants must be authorized to work in the United States. No sponsorship.",
    required: ["Applicants must be currently enrolled.", "No sponsorship.", "Applicants must be authorized to work in the United States."],
    preferred: ["Kubernetes cluster management"], location: "Toronto, ON",
  };
  const match = matchPosting({
    ...demoProfile, preferences: { ...demoProfile.preferences, enrollment: "not_enrolled", needs_sponsorship: "yes" },
  }, job);
  assert.ok(match.score < 70);
  assert.equal(match.conflicts.length, 3);
  assert.ok(match.gaps.some(gap => gap.includes("Kubernetes")));
  assert.equal(qualifies(match, 1), false);
  const unknown = matchPosting({
    ...demoProfile, preferences: { ...demoProfile.preferences, enrollment: "unknown", needs_sponsorship: "unknown", authorized_countries: [] },
  }, job);
  assert.deepEqual(unknown.conflicts, []);
  assert.ok(unknown.gaps.some(gap => gap.includes("sponsorship")));
  assert.equal(qualifies(unknown, 70), true);
});

test("expiration requires a past deadline or all tracked sources to miss twice", () => {
  assert.equal(isClosed("2026-12-06", [{ misses: 0 }], "2026-12-07"), true);
  assert.equal(isClosed(null, [{ misses: 2 }, { misses: 1 }]), false);
  assert.equal(isClosed(null, [{ misses: 2 }, { misses: 2 }]), true);
  assert.equal(isClosed("2026-12-07", [{ misses: 0 }], "2026-12-07"), false);
});

test("Greenhouse normalizes encoded content, requirements, and canonical URLs", async () => {
  const body = { jobs: [
    { id: 3, title: "Platform Intern", content: "&lt;h2&gt;Requirements&lt;/h2&gt;&lt;p&gt;TypeScript&lt;/p&gt;&lt;h2&gt;Preferred qualifications&lt;/h2&gt;&lt;p&gt;AWS&lt;/p&gt;&lt;p&gt;Apply by 2027-03-01&lt;/p&gt;",
      location: { name: "Toronto, hybrid" }, absolute_url: "https://example.org/jobs/3/?utm_source=test#description" },
    { id: 4, title: "Senior Engineer", content: "full-time", absolute_url: "https://example.org/jobs/4" },
  ] };
  const data = await discover({ provider: "greenhouse", slug: "sample", company: "Sample" }, async address => {
    assert.match(String(address), /content=true/);
    return Response.json(body);
  });
  assert.equal(data.length, 1);
  assert.equal(data[0].canonical_url, "https://example.org/jobs/3");
  assert.equal(data[0].arrangement, "hybrid");
  assert.equal(data[0].deadline, "2027-03-01");
  assert.ok(data[0].required.includes("TypeScript"));
  assert.ok(data[0].preferred.includes("AWS"));
  assert.equal(canonicalUrl("javascript:alert(1)"), null);
});

test("Lever and Ashby respect listing metadata and report rate limiting", async () => {
  const lever = await discover({ provider: "lever", slug: "example", company: "Example" }, async () => Response.json([
    { id: "abc", text: "Data Analyst", descriptionPlain: "Analyze datasets.", categories: { commitment: "Intern", location: "Edmonton" },
      applyUrl: "https://jobs.lever.co/example/abc/apply", workplaceType: "remote" },
  ]));
  assert.equal(lever[0].arrangement, "remote");
  const ashby = await discover({ provider: "ashby", slug: "example", company: "Example" }, async () => Response.json({ jobs: [
    { title: "Software Engineering Intern", descriptionPlain: "Sample", jobUrl: "https://jobs.ashbyhq.com/example/1", isListed: false },
    { title: "Software Engineering Intern", descriptionPlain: "Sample", jobUrl: "https://jobs.ashbyhq.com/example/2", isListed: true, publishedAt: "2026-12-07" },
  ] }));
  assert.equal(ashby.length, 1);
  assert.equal(ashby[0].posted_at, "2026-12-07T00:00:00.000Z");
  await assert.rejects(discover({ provider: "ashby", slug: "example", company: "Example" },
    async () => new Response(null, { status: 429, headers: { "Retry-After": "30" } })),
  error => error instanceof BoardError && error.retryAfter === 30);
});

test("rendered resume is a text-selectable, one-page PDF for representative content", async () => {
  const pdf = await renderPdf(demoJobs[0].version!.payload);
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  const parser = new PDFParse({ data: new Uint8Array(pdf) });
  try {
    const result = await parser.getText();
    assert.equal(result.total, 1);
    assert.match(result.text, /Jamie Parker/);
    assert.match(result.text, /PostgreSQL/);
  } finally { await parser.destroy(); }
});

test("AI adapters validate structured outputs and enforce quota before provider calls", async context => {
  const previous = { ...process.env };
  context.after(() => {
    for (const key of ["AI_PROVIDER", "AI_TAILOR_MODEL", "AI_EXTRACT_MODEL", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"]) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  process.env.AI_PROVIDER = "openai";
  process.env.AI_TAILOR_MODEL = "test-model";
  process.env.AI_EXTRACT_MODEL = "test-model";
  process.env.OPENAI_API_KEY = "test-key";
  process.env.ANTHROPIC_API_KEY = "test-key";
  const fake = (data: number | null) => ({
    rpc: async (_name: string, params: { action: string; daily_limit: number | null }) => {
      if (params.action === "tailor") assert.equal(params.daily_limit, null);
      else assert.equal(typeof params.daily_limit, "number");
      return { data, error: null };
    },
    from: () => ({ update: () => ({ eq: async () => ({ data: null, error: null }) }) }),
  }) as unknown as Database;
  const requests = context.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    if (url.includes("openai")) {
      assert.equal(body.tool_choice.function.name, "submit_result");
      return Response.json({ choices: [{ message: { tool_calls: [{ function: { arguments: JSON.stringify(plan) } }] } }] });
    }
    assert.equal(body.tool_choice.name, "submit_result");
    return Response.json({ content: [{ type: "tool_use", input: {
      identity: { full_name: "Jamie Parker", email: "invented@example.com", phone: "", location: "", links: "" },
      entries: [{ kind: "skills", quote: "TypeScript" }, { kind: "certifications", quote: "Invented qualification" }],
    } }] });
  });
  await assert.rejects(extractResume(fake(null), "user", "Skills: TypeScript"), QuotaError);
  assert.equal(requests.mock.callCount(), 0);
  assert.match((await tailor(fake(1), "user", demoProfile, demoJobs[0])).sections[0].items[0].text, /accessible React/);
  requests.mock.mockImplementationOnce(async (_url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    assert.equal(body.tools[0].function.strict, true);
    assert.equal(body.parallel_tool_calls, false);
    return Response.json({ choices: [{ message: { tool_calls: [{ function: { arguments: "incomplete" } }] } }] });
  });
  const recovered = await tailor(fake(1), "user", demoProfile, { ...demoJobs[0], description: "Build with React" },
    { id: "10000000-0000-4000-8000-000000000003", text: "Skills\nReact" });
  assert.deepEqual(recovered.template?.priority, ["React"]);
  assert.deepEqual(recovered.sections, []);
  process.env.AI_PROVIDER = "anthropic";
  const imported = await extractResume(fake(2), "user", "Jamie Parker\nSkills: TypeScript");
  assert.equal(imported.identity.email, "");
  assert.deepEqual(imported.entries, [{ kind: "skills", content: "TypeScript" }]);
});

test("Canadian location preferences favor local postings and account for city and province variants", () => {
  const profile = {
    ...demoProfile, preferences: { ...demoProfile.preferences, locations: ["Canada", "Alberta", "Ontario"] },
  };
  const job = { ...demoJobs[0] };
  const ontario = matchPosting(profile, { ...job, location: "Toronto, ON" });
  const alberta = matchPosting(profile, { ...job, location: "Edmonton" });
  const widerCanada = matchPosting(profile, { ...job, location: "Montréal, QC" });
  const mixed = matchPosting(profile, { ...job, location: "Austin, TX; Calgary, AB" });
  const foreignRemote = matchPosting(profile, { ...job, arrangement: "remote", location: "Remote (United States)" });
  const ambiguousRemote = matchPosting(profile, { ...job, arrangement: "remote", location: "Remote" });
  const restrictedRemote = matchPosting(profile, { ...job, arrangement: "remote", location: "Remote, anywhere in the United States" });
  const canadaRemote = matchPosting(profile, { ...job, arrangement: "remote", location: "Remote (Canada)" });
  const california = matchPosting(profile, { ...job, location: "Ontario, CA" });
  assert.equal(ontario.score, alberta.score);
  assert.equal(mixed.score, alberta.score);
  assert.ok(ontario.score > widerCanada.score);
  assert.ok(widerCanada.score > foreignRemote.score);
  assert.equal(foreignRemote.score, ambiguousRemote.score);
  assert.equal(foreignRemote.score, restrictedRemote.score);
  assert.equal(widerCanada.score, canadaRemote.score);
  assert.equal(foreignRemote.score, california.score);
  assert.equal(foreignRemote.score, matchPosting(profile, { ...job, location: "Vancouver, WA" }).score);
  assert.ok(ontario.explanation.includes("The listed location matches your preferences."));
});

test("multi-location employer boards retain Canadian secondary locations", async () => {
  const board = await discover({ provider: "ashby", slug: "sample", company: "Sample" }, async () => Response.json({
    jobs: [{ title: "Engineering Intern", descriptionPlain: "Build products.", jobUrl: "https://jobs.ashbyhq.com/sample/intern",
      location: "United States", secondaryLocations: [{ location: "Toronto, Ontario" }] }],
  }));
  assert.equal(board[0].location, "United States; Toronto, Ontario");
});

test("Canada preset adds regional boards once and preserves custom board configuration", () => {
  assert.deepEqual(boardsFromEnv({ JOB_BOARDS: "" }), []);
  const configured = boardsFromEnv({
    JOB_BOARD_PRESET: "canada",
    JOB_BOARDS: JSON.stringify([{ provider: "greenhouse", slug: "orennia", company: "Custom label" },
      { provider: "greenhouse", slug: "stripe", company: "Stripe" }]),
  });
  assert.ok(configured.some(board => board.slug === "englishcanada"));
  assert.ok(configured.some(board => board.slug === "rivianvw.tech"));
  assert.ok(configured.some(board => board.slug === "stripe"));
  assert.deepEqual(configured.filter(board => board.slug === "orennia").map(board => board.company), ["Custom label"]);
});


test("tailoring prioritizes the home province ahead of out-of-region jobs", () => {
  const priority = (location: string, arrangement = "on-site") =>
    tailoringLocationPriority(location, arrangement, "Edmonton, AB", ["Canada", "Alberta", "Ontario", "Remote"]);
  assert.ok(priority("Edmonton, AB") > priority("Calgary, AB"));
  assert.ok(priority("Calgary, AB") > priority("Toronto, ON"));
  assert.ok(priority("Calgary, AB") > priority("Arlington, TX"));
  assert.equal(priority("Remote (United States)", "remote"), 0);
});


test("two documented requirements and three missing tools score around 80 without filler credit", () => {
  const profile = { ...demoProfile, preferences: { ...demoProfile.preferences, roles: [], industries: [] },
    entries: [{ kind: "experience" as const, position: 0, content: "Built React apps in TypeScript." },
      { kind: "projects" as const, position: 0, content: "May take time to work on that part of an app with Python." }] };
  const job = { ...demoJobs[0], location: "Toronto, ON", required: ["React and TypeScript"],
    preferred: ["Webpack, Babel and Sass"], description: "Our team may take time to work on that part of an app with Python." };
  const result = matchPosting(profile, job);
  assert.equal(result.score, 85);
  assert.deepEqual(result.gaps.filter(line => line.startsWith("Missing")), ["Missing preferred skill: Webpack", "Missing preferred skill: Babel", "Missing preferred skill: Sass"]);
  assert.ok(result.explanation.includes("Experience overlaps on React, TypeScript."));
  assert.ok(!result.explanation.some(line => line.startsWith("Projects overlap")));
  const mandatory = matchPosting(profile, { ...job, required: [...job.required, ...job.preferred], preferred: [] });
  assert.equal(mandatory.score, 79);
  const remote = { ...profile, preferences: { ...profile.preferences, arrangement: "remote" as const } };
  assert.ok(matchPosting(remote, { ...job, description: "Employees must attend the office three days a week." }).score <
    matchPosting(remote, job).score);
});
