import test from "node:test";
import assert from "node:assert/strict";
import { internListBoards, canadianDirectoryBoards, directoryBoards, verifyApplication } from "../lib/discovery-links";
import { discover, type Discovered } from "../lib/providers";
import { demoJobs, demoProfile } from "../lib/demo";
import { isClosed } from "../lib/domain";
import { matchPosting } from "../lib/matching";
import { rankSkillRows } from "../lib/inline-skills";

test("directory links discover only supported employer boards, preserving Workday site case", () => {
  const rows = directoryBoards("https://jobs.lever.co/company/job1 https://jobs.lever.co/company/job2 https://evil.example/job https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/X/Y");
  assert.deepEqual(rows.map(row => row.slug).sort(), ["acme.wd5.Careers","company"]);
});
test("verification rejects redirect to another host or a careers index", async () => {
  const job = { canonical_url: "https://jobs.lever.co/company/job1" } as Discovered;
  for (const target of ["https://example.org/account", "https://jobs.lever.co/company"]) {
    assert.equal(await verifyApplication(job, async url => String(url) === job.canonical_url ?
      Response.redirect(target) : new Response("Career page")), false);
  }
  assert.equal(await verifyApplication(job, async () => new Response("Open")), true);
  assert.ok(isClosed(null, [{ misses: 0, last_verified_at: null }]));
});
test("Workday uses the employer detail endpoint and deduplicates overlapping queries", async () => {
  const rows = await discover({ provider: "workday", slug: "acme.wd5.Careers", company: "Acme" }, async url =>
    Response.json(String(url).endsWith("/jobs") ? { total: 1, jobPostings: [{title:"Co-op Intern", externalPath:"/job/Toronto/J1"}] } :
      {jobPostingInfo:{title:"Co-op Intern",jobDescription:"Build software", location:"Toronto"}}));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].canonical_url, "https://acme.wd5.myworkdayjobs.com/Careers/job/Toronto/J1");
});
test("match breakdown distinguishes term mismatch from mandatory office attendance", () => {
  const match = matchPosting({...demoProfile, preferences:{...demoProfile.preferences,term:"Fall 2027",arrangement:"remote"}}, {
    ...demoJobs[0],title:"Summer 2027 Intern",description:"You must attend the office three days a week."});
  assert.ok(match.gaps.some(line => line.includes("Internship term earned 0 of 5")));
  assert.ok(match.conflicts.some(line => line.includes("office attendance")));
});
test("skill reordering retains typography, kerning and continuation punctuation", () => {
  const before = "[(Technical)-378(Skills)]TJ [(:)-444(A)111(WS S3,)-334(Do)-28(c)28(k)28(er,)-333(Linux,)]TJ";
  assert.equal(rankSkillRows(before,["Docker"]), "[(Technical)-378(Skills)]TJ [(:)-444(Do)-28(c)28(k)28(er,)-334(A)111(WS S3,)-333(Linux,)]TJ");
});


test("Canadian discovery rotates official employer boards with open directory entries", () => {
  const live = { company: "Example", status: "open", link: "https://jobs.lever.co/example/123" };
  const boards = canadianDirectoryBoards([live, live, { ...live, status: "closed", link: "https://jobs.lever.co/other/123" }]);
  assert.deepEqual(boards, [{ company: "Example", provider: "lever", slug: "example", canadaOnly: true }]);
});


test("Intern List picks Canadian SWE employers including repeated company rows", () => {
  const rows = "| **[Amazon](https://amazon.com)** | [Intern](https://jobright.ai/jobs/info/1) | Seattle, USA |\n" +
    "| ↳ | [Intern](https://jobright.ai/jobs/info/2) | Vancouver, Canada |";
  assert.deepEqual(internListBoards(rows, [], true), [{ provider: "amazon", slug: "canada-swe", company: "Amazon", canadaOnly: true }]);
  assert.deepEqual(internListBoards(rows.split("\n")[0], [], true), []);
});
