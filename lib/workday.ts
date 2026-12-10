import { z } from "zod";
import { BoardError } from "./providers";

// A Workday board ID consists of tenant, data center, and case-sensitive career site.
export async function workdayRows(slug: string, request: typeof fetch, canadian = false) {
  const match = /^([a-z0-9-]+)\.(wd\d+)\.([\w-]+)$/i.exec(slug);
  if (!match) throw new Error("Expected tenant.wdN.CareerSite");
  const [, tenant, shard, site] = match;
  const origin = `https://${tenant}.${shard}.myworkdayjobs.com`;
  const base = `${origin}/wday/cxs/${tenant}/${site}`;
  const rows = new Map<string, { external_id: string; title: string; html: string; location: string; url: string; posted?: string }>();
  const list = z.object({ total: z.number(), jobPostings: z.array(z.object({ title: z.string(), externalPath: z.string() })) });
  for (const searchText of canadian ? ["intern", "co-op", "stagiaire", "summer student"] : ["intern", "co-op"]) {
    for (let offset = 0; ; offset += 20) {
      const result = await request(base + "/jobs", { method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ appliedFacets: {}, limit: 20, offset, searchText }) });
      if (!result.ok) throw new BoardError(result.status, 60);
      const page = list.parse(await result.json());
      for (const job of page.jobPostings) {
        if (!/^\/job\/[\w%./-]+$/.test(job.externalPath) || rows.has(job.externalPath) || !/intern|co[ -]?op|stagiaire|summer student/i.test(job.title)) continue;
        await new Promise(resolve => setTimeout(resolve, 250));
        const detail = await request(base + job.externalPath, { redirect: "error", signal: AbortSignal.timeout(15000) });
        if (detail.status === 404 || detail.status === 410) continue;
        if (!detail.ok) throw new BoardError(detail.status, 60);
        const info = z.object({ jobPostingInfo: z.object({ title: z.string(), jobDescription: z.string(),
          location: z.string().optional(), additionalLocations: z.array(z.string()).optional(), startDate: z.string().optional() }) }).parse(await detail.json()).jobPostingInfo;
        rows.set(job.externalPath, { external_id: job.externalPath, title: info.title, html: info.jobDescription,
          location: [info.location, ...(info.additionalLocations ?? [])].filter(Boolean).join("; "),
          url: origin + "/" + site + job.externalPath, posted: info.startDate });
      }
      if (offset + 20 >= page.total || page.jobPostings.length < 20) break;
      if (offset >= 1980) throw new Error("Workday result exceeds pagination limit");
    }
  }
  return [...rows.values()];
}
