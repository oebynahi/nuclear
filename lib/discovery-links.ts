import type { Board } from "./providers";
import { boardKey, type Discovered } from "./providers";

const ats = ["boards.greenhouse.io", "job-boards.greenhouse.io", "job-boards.eu.greenhouse.io", "epicgames.com", "www.epicgames.com", "jobs.lever.co", "jobs.ashbyhq.com", "jobs.smartrecruiters.com", "careers.smartrecruiters.com", "stripe.com", "apply.workable.com"];
function permitted(url: URL) {
  const custom = (process.env.EMPLOYER_APPLY_HOSTS ?? "").toLowerCase().split(",").map(host => host.trim()).filter(Boolean);
  return url.protocol === "https:" && !url.port && !url.username && !url.password &&
    ((url.hostname === "atoz.amazon" && /^\/en-us\/jobs\/job\/\d+\/?$/.test(url.pathname)) || (["amazon.jobs", "www.amazon.jobs"].includes(url.hostname) && /^\/en\/jobs\/\d+\//.test(url.pathname)) || (url.hostname === "app.careerpuck.com" && url.pathname.startsWith("/job-board/lyft/job/")) || ats.includes(url.hostname) || url.hostname.endsWith(".myworkdayjobs.com") || custom.includes(url.hostname));
}

export async function verifyApplication(job: Discovered, request = fetch) {
  let url = new URL(job.canonical_url);
  for (let hop = 0; hop < 4 && permitted(url); hop++) {
    const response = await request(url, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(10000),
      headers: { Accept: "text/html" } });

    if (response.status >= 300 && response.status < 400 && response.headers.has("location")) {
      await response.body?.cancel();
      url = new URL(response.headers.get("location")!, url);
      continue;
    }
    if (!response.ok || url.pathname.split("/").filter(Boolean).length < 2 ||
        /\/(?:jobs|careers|search)\/?$/i.test(url.pathname)) {
      await response.body?.cancel();
      if ([408,429].includes(response.status) || response.status >= 500) throw new Error("Apply link temporarily unavailable");
      return false;
    }
    const reader = response.body?.getReader();
    if (!reader) return false;
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      while (size < 96_000) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(Buffer.from(value.subarray(0, 96_000 - size)));
        size += value.length;
      }
    } finally { await reader.cancel(); }
    const html = Buffer.concat(chunks).toString("utf8").replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "").replace(/<[^>]+>/g," ");
    return !/this (?:job|position|posting) (?:has been (?:closed|filled)|is no longer (?:available|open))|job (?:posting )?not found/i.test(html);
  }
  return false;
}

// Directory links identify employers. Only their official APIs supply postings.
export function directoryBoards(markdown: string): Board[] {
  const boards = new Map<string, Board>();
  const rows = markdown.split(/<\/tr>|\n(?=\|)/i);
  rows.sort((a,b) => Number(/canada|toronto|calgary|ontario|alberta|waterloo/i.test(b)) -
    Number(/canada|toronto|calgary|ontario|alberta|waterloo/i.test(a)));
  for (const row of rows) {
    const label = row.match(/simplify\.jobs\/c\/[^"]+"[^>]*>([^<>]{1,150})<\/a>/i)?.[1]?.replaceAll("&amp;", "&");
    for (const link of row.matchAll(/https:\/\/([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?([\w-]+)\/job\//gi)) {
      const [, company, shard, site] = link;
      const board: Board = { provider: "workday", slug: `${company}.${shard}.${site}`, company: label ?? company };
      boards.set(boardKey(board), board);
    }
    for (const link of row.matchAll(/https:\/\/(jobs\.lever\.co|jobs\.ashbyhq\.com|(?:job-)?boards\.greenhouse\.io|jobs\.smartrecruiters\.com)\/([a-z0-9_.-]+)\//gi)) {
      const [, host, slug] = link;
      const provider = host.includes("lever") ? "lever" : host.includes("ashby") ? "ashby" : host.includes("smartrecruiters") ? "smartrecruiters" : "greenhouse";
      const board = { provider, slug, company: label ?? slug } as Board;
      boards.set(boardKey(board), board);
    }
  }
  return [...boards.values()];
}

export function canadianDirectoryBoards(data: unknown): Board[] {
  if (!Array.isArray(data)) throw new Error("Unexpected Canadian directory format");
  const boards = new Map<string, Board>();
  for (const row of data) {
    if (row?.status !== "open" || typeof row.link !== "string" || typeof row.company !== "string") continue;
    const board = directoryBoards(row.link)[0];
    if (board) boards.set(boardKey(board), { ...board, company: row.company.slice(0, 150), canadaOnly: true });
  }
  return [...boards.values()];
}

// Jobright publishes SWE job titles with Jobright links. Match employer names
// against known public ATS boards before fetching any listing details.
export function internListBoards(markdown: string, known: Board[], canadaOnly: boolean): Board[] {
  const normalize = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
  const employers = new Set<string>();
  let company = "";
  for (const line of markdown.split("\n")) {
    if (!line.startsWith("|")) { company = ""; continue; }
    const [, employer, job, location] = line.split("|");
    if (!location || !job?.includes("https://jobright.ai/jobs/info/")) continue;
    if (employer.trim() !== "↳") company = employer.match(/\[([^\]]+)\]\(/)?.[1] ?? "";
    if (company && (!canadaOnly || /\bcanada\b/i.test(location))) employers.add(normalize(company));
  }
  const catalog: Board[] = [...known, { provider: "amazon", slug: "canada-swe", company: "Amazon" }];
  const matches = catalog.filter(board => employers.has(normalize(board.company)));
  return [...new Map(matches.map(board => [boardKey(board), { ...board, canadaOnly }])).values()];
}
