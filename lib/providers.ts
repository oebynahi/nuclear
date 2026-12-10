import { workdayRows } from "./workday";
import { createHash } from "node:crypto";
import { convert } from "html-to-text";
import { z } from "zod";
import type { Posting } from "./domain";

const boardSchema = z.object({
  canadaOnly: z.boolean().optional(),
  provider: z.enum(["greenhouse", "lever", "ashby", "smartrecruiters", "workday", "amazon"]),
  slug: z.string().regex(/^[a-z0-9][a-z0-9_.-]*$/i), company: z.string().trim().min(1).max(150),
});
export type Board = z.infer<typeof boardSchema>;
type Candidate = {
  external_id: unknown; title: unknown; html: unknown; plain?: unknown; location: unknown;
  url: unknown; arrangement?: unknown; posted?: unknown; deadline?: unknown; workplace?: unknown;
};
export type Discovered = Posting & { external_id: string };
const record = z.record(z.string(), z.unknown());
const records = z.array(record);
const get = (value: unknown, key: string) => record.safeParse(value).data?.[key];
const str = (value: unknown) => typeof value === "string" ? value.trim() : "";
const items = (value: unknown) => Array.isArray(value) ? value : [];
const locations = (values: unknown[]) => [...new Set(values.map(str).filter(Boolean))].join("; ");
export const hash = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const plainText = (html: string) => {
  let source = html;
  if (/&lt;\/?[a-z]/i.test(source)) source = convert(source, { wordwrap: false });
  return convert(source, { wordwrap: false, selectors: [{ selector: "a", options: { ignoreHref: true } }] });
};
const dateValue = (value: unknown) => {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

export function canonicalUrl(raw: string) {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|gh_src$|lever-source$|source$)/i.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    url.pathname = url.pathname.replace(/\/$/, "") || "/";
    return url.toString();
  } catch {
    return null;
  }
}

function qualifications(description: string) {
  const required: string[] = [];
  const preferred: string[] = [];
  let section: string[] | undefined;
  for (const line of description.split("\n").map(value => value.replace(/^\s*[*•-]\s*/, "").trim()).filter(Boolean)) {
    if (/^(?:minimum |basic |required )?(?:requirements|qualifications)(?:\s*:?$)|^(?:what (?:you.ll|you will) (?:need|bring)|who you are)\s*:?$/i.test(line)) {
      section = required;
    } else if (/^(?:preferred (?:qualifications|skills|requirements)|nice to have|bonus(?: points)?)\s*:?$/i.test(line)) {
      section = preferred;
    } else if (/^(?:responsibilities|what you.ll do|benefits|about (?:us|the role)|compensation|how to apply|equal opportunity)\s*:?$/i.test(line)) {
      section = undefined;
    } else if (section && section.length < 15) {
      section.push(line.slice(0, 380));
    }
  }
  return { required, preferred };
}

function normalize(row: Candidate, company: string): Discovered | null {
  const external_id = typeof row.external_id === "number" ? String(row.external_id) : str(row.external_id);
  const title = str(row.title).slice(0, 250);
  const canonical_url = canonicalUrl(str(row.url));
  if (!external_id || !canonical_url || !/\b(?:interns?|internships?|co[ -]?op|(?:summer|co-op|placement) students?|stagiaires?)\b/i.test(`${title} ${str(row.workplace)}`)) return null;
  const description = (str(row.plain) || plainText(str(row.html).slice(0, 120_000))).replace(/\r/g, "").trim().slice(0, 26_000);
  if (!description) return null;
  const location = str(row.location).slice(0, 300) || "Location unspecified";
  const workplace = `${str(row.arrangement)} ${location}`;
  const arrangement = /\bhybrid\b/i.test(workplace) ? "hybrid" : /\bremote\b/i.test(workplace) ? "remote" :
    /\bon[ -]?site\b|\bin[ -]person\b/i.test(workplace) ? "on-site" : "unknown";
  const deadlineText = description.match(/(?:application deadline|applications close|apply by)\s*[:–-]?\s*(\d{4}-\d{2}-\d{2}|[A-Z][a-z]{2,8} \d{1,2},? \d{4})/i)?.[1];
  const data = {
    canonical_url, company, title, description, ...qualifications(description), location, arrangement,
    posted_at: dateValue(row.posted), deadline: dateValue(row.deadline ?? deadlineText)?.slice(0, 10) ?? null,
  };
  return { external_id, ...data, content_hash: hash(data) };
}

const providers: Record<Exclude<Board["provider"], "workday">, { url: (slug: string) => string; parse: (value: unknown) => Candidate[] }> = {
  amazon: {
    url: () => "https://www.amazon.jobs/en/search.json?base_query=software+intern&normalized_country_code%5B%5D=CAN&result_limit=100",
    parse: raw => records.parse(get(raw, "jobs")).filter(row => row.country_code === "CAN" && /^\/en\/jobs\/\d+\//.test(str(row.job_path))).map(row => ({
      external_id: row.id_icims ?? row.id, title: row.title, html: [row.description, row.basic_qualifications, row.preferred_qualifications].map(str).join("<br>"),
      location: str(row.location) + ", Canada", url: "https://www.amazon.jobs" + str(row.job_path), posted: row.posted_date,
    })),
  },
  smartrecruiters: {
    url: slug => `https://api.smartrecruiters.com/v1/companies/${slug}/postings`,
    parse: raw => records.parse(get(raw, "content")).map(row => ({
      external_id: row.id, title: row.name, html: Object.values(record.parse(get(row.jobAd, "sections") ?? {}))
        .map(section => str(get(section, "text"))).join("<br>"),
      location: locations(["city", "region", "country"].map(key => get(row.location, key))),
      url: row.applyUrl ?? row.postingUrl, posted: row.releasedDate, workplace: get(row.typeOfEmployment, "label"),
    })),
  },
  greenhouse: {
    url: slug => `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`,
    parse: raw => records.parse(get(raw, "jobs")).map(row => ({
      external_id: row.id, title: row.title, html: row.content, location: get(row.location, "name"),
      url: row.absolute_url, posted: row.first_published,
    })),
  },
  lever: {
    url: slug => `https://api.lever.co/v0/postings/${slug}?mode=json`,
    parse: raw => records.parse(raw).map(row => ({
      external_id: row.id, title: row.text, html: row.description,
      plain: [row.descriptionPlain, ...(records.safeParse(row.lists).data ?? []).map(item => `${str(item.text)}\n${plainText(str(item.content))}`), row.additionalPlain].map(str).filter(Boolean).join("\n\n"),
      location: locations([get(row.categories, "location"), ...items(get(row.categories, "allLocations"))]), workplace: get(row.categories, "commitment"),
      url: row.applyUrl ?? row.hostedUrl, arrangement: row.workplaceType, posted: row.createdAt,
    })),
  },
  ashby: {
    url: slug => `https://api.ashbyhq.com/posting-api/job-board/${slug}`,
    parse: raw => records.parse(get(raw, "jobs")).filter(row => row.isListed !== false).map(row => ({
      external_id: row.id ?? row.jobUrl, title: row.title, html: row.descriptionHtml, plain: row.descriptionPlain,
      location: locations([row.location, ...items(row.secondaryLocations).map(value => get(value, "location"))]), workplace: row.employmentType, url: row.applyUrl ?? row.jobUrl,
      arrangement: row.workplaceType ?? (row.isRemote ? "remote" : undefined), posted: row.publishedAt,
    })),
  },
};

const canadaBoards: Board[] = [
  { provider: "greenhouse", slug: "asteraearlycareer2027", company: "Astera Labs", canadaOnly: true },
  { provider: "lever", slug: "waabi", company: "Waabi", canadaOnly: true },
  { provider: "lever", slug: "eqbank", company: "EQ Bank", canadaOnly: true },
  { provider: "lever", slug: "magnetforensics", company: "Magnet Forensics", canadaOnly: true },
  { provider: "lever", slug: "kepler", company: "Kepler Communications", canadaOnly: true },
  { provider: "lever", slug: "evr", company: "Elk Valley Resources", canadaOnly: true },
  { provider: "greenhouse", slug: "michelscorporation", company: "Michels Canada", canadaOnly: true },
  { provider: "greenhouse", slug: "pcm", company: "Connor, Clark & Lunn Private Capital", canadaOnly: true },
  { provider: "greenhouse", slug: "lyft", company: "Lyft", canadaOnly: true },
  { provider: "greenhouse", slug: "epicgames", company: "Epic Games", canadaOnly: true },
  { provider: "smartrecruiters", slug: "Ubisoft2", company: "Ubisoft" },
  { provider: "greenhouse", slug: "orennia", company: "Orennia" },
  { provider: "greenhouse", slug: "englishcanada", company: "LAPORTE" },
  { provider: "lever", slug: "ethree", company: "Energy and Environmental Economics" },
  { provider: "greenhouse", slug: "doordashcanada", company: "DoorDash Canada" },
  { provider: "greenhouse", slug: "tenstorrentuniversity", company: "Tenstorrent" },
  { provider: "lever", slug: "shyftlabs", company: "ShyftLabs" },
  { provider: "ashby", slug: "steel", company: "Steel" },
  { provider: "ashby", slug: "rivianvw.tech", company: "Rivian and Volkswagen Group Technologies" },
  { provider: "ashby", slug: "wealthsimple", company: "Wealthsimple" },
  { provider: "ashby", slug: "1password", company: "1Password" },
];

export function boardsFromEnv(config: Readonly<Record<string, string | undefined>> = process.env, prefersCanada = false) {
  const preset = z.literal("canada").optional().parse(config.JOB_BOARD_PRESET?.trim() || undefined);
  const customBoards = z.array(boardSchema).max(100).parse(JSON.parse(config.JOB_BOARDS?.trim() || "[]"));
  const boards = preset === "canada" || prefersCanada ? [...canadaBoards, ...customBoards] : customBoards;
  return [...new Map(boards.map(board => [boardKey(board), board])).values()];
}
export const boardKey = (board: Board) => `${board.provider}:${board.slug.toLowerCase()}`;
export class BoardError extends Error {
  constructor(public status: number, public retryAfter: number) { super(`Board returned HTTP ${status}`); }
}

export async function discover(board: Board, request = fetch) {
  if (board.provider === "workday") return (await workdayRows(board.slug, request, board.canadaOnly)).map(row => normalize(row, board.company)).filter((job): job is Discovered => job !== null);
  const provider = providers[board.provider];
  const response = await request(provider.url(board.slug), {
    headers: { Accept: "application/json", "User-Agent": "InternshipStudio/1.0 (public job discovery)" },
    signal: AbortSignal.timeout(20_000), redirect: "error",
  });
  if (!response.ok) {
    const retry = response.headers.get("retry-after");
    const seconds = retry && /^\d+$/.test(retry) ? Number(retry) : (Date.parse(retry ?? "") - Date.now()) / 1000;
    throw new BoardError(response.status, Number.isFinite(seconds) ? Math.max(0, seconds) : 0);
  }
  let payload = await response.json();
  if (board.provider === "amazon") {
    const total = z.number().int().min(0).max(2000).parse(get(payload, "hits"));
    const rows = records.parse(get(payload, "jobs"));
    while (rows.length < total) {
      const page = await request(provider.url(board.slug) + "&offset=" + rows.length, { redirect: "error", signal: AbortSignal.timeout(15000) });
      if (!page.ok) throw new BoardError(page.status, 60);
      const next = records.parse(get(await page.json(), "jobs"));
      if (!next.length || next[0].id === rows[0]?.id) throw new Error("Incomplete Amazon search results");
      rows.push(...next);
    }
    payload = { jobs: rows };
  }
  if (board.provider === "smartrecruiters") {
    const details = [];
    for (let offset = 0; ; ) {
      const rows = records.parse(get(payload, "content"));
      for (const row of rows.filter(row => /intern|co[ -]?op|(?:summer|placement) student|stagiaire/i.test(str(row.name)))) {
        await new Promise(resolve => setTimeout(resolve, 250));
        const target = await request(`${provider.url(board.slug)}/${encodeURIComponent(str(row.id))}`,
          { redirect: "error", signal: AbortSignal.timeout(10000) });
        if (target.status === 404 || target.status === 410) continue;
        if (!target.ok) throw new BoardError(target.status, 60);
        details.push(await target.json());
      }
      offset += rows.length;
      if (!rows.length || offset >= z.number().nonnegative().parse(get(payload, "totalFound"))) break;
      if (offset >= 10000) throw new Error("Board exceeds pagination limit");
      const next = await request(`${provider.url(board.slug)}?offset=${offset}`, { redirect: "error", signal: AbortSignal.timeout(10000) });
      if (!next.ok) throw new BoardError(next.status, 60);
      payload = await next.json();
    }
    payload = { content: details };
  }
  const candidates = provider.parse(payload);
  if (candidates.length && !candidates.some(candidate => str(candidate.title) && candidate.external_id)) {
    throw new Error("Board response contains no recognizable postings.");
  }
  return candidates.map(row => normalize(row, board.company)).filter((job): job is Discovered => job !== null);
}
