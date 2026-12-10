import type { Match, Posting, Profile } from "./domain";
import { qualificationTerms } from "./qualification-terms";
import { preferredLocationScore } from "./location";

const words = (value: string) => value.toLowerCase().match(/[a-z][a-z0-9+#.]*/g)?.map(word => word.replace(/\.$/, "")) ?? [];
const common = new Set(["may","to","an","that","on","of","time","in","at","as","by","or","be","is","it","we","can","and","for","the","are","with","from","using","have","will","you","our","intern","internship","internships","work","team","working","role","year","years","skills","strong","including","experience","knowledge","ability","preferred","required","degree","bachelor","masters","student","currently","enrolled","must","related","field","understanding","excellent","familiarity"]);
const meaningful = (value: string) => [...new Set(words(value).filter(word => word.length > 1 && !common.has(word)))];
const intersect = (left: string[], right: Set<string>) => left.filter(word => right.has(word));
const contains = (haystack: string, needle: string) => {
  const normalized = ` ${words(haystack).join(" ")} `;
  const term = words(needle).join(" ");
  return Boolean(term && normalized.includes(` ${term} `));
};

// Keep unfamiliar product names from explicit qualification lists. Free-form
// prose still goes through the concrete-term vocabulary.
function listedTerms(text: string) {
  const terms = new Set(qualificationTerms(text));
  for (const line of text.split("\n")) {
    const list = line.replace(/^(?:experience with|knowledge of|proficiency in|required skills|preferred skills|tools)[:\s]+/i, "");
    for (const item of list.split(/,|;|\s+and\s+/i)) {
      const name = item.trim().replace(/[.!:]$/, "");
      if (/^[A-Z][A-Za-z0-9.+#-]{1,39}$/.test(name) && meaningful(name).length &&
          !qualificationTerms(name).length && !/^(?:None|Optional|Mandatory|Qualifications|Requirements|Tools)$/i.test(name))
        terms.add(name);
    }
  }
  return [...terms];
}

export function matchPosting(profile: Profile, job: Posting): Match {
  const { preferences: prefs, entries } = profile;
  const evidence = (kind: string) => entries.filter(entry => entry.kind === kind).map(entry => entry.content);
  const context = [job.title, ...job.required, ...job.preferred, job.description].join("\n");
  const sentences = job.description.split(/\n|(?<=[.!?])\s+/);
  const preferredCue = /\b(preferred|nice to have|bonus|a plus)\b/i;
  const requiredText = [...job.required, ...sentences.filter(line => !preferredCue.test(line) &&
    /\b(must|required|proficien(?:t|cy)|experience with|knowledge of)\b/i.test(line))].join("\n");
  const required = listedTerms(requiredText);
  const preferred = listedTerms([...job.preferred, ...sentences.filter(line => preferredCue.test(line))].join("\n"))
    .filter(term => !required.includes(term));
  const requested = new Set([...required, ...preferred]);
  const extraTerms = [...requested].filter(term => !qualificationTerms(term).length);
  const evidenceTerms = (text: string) => [...qualificationTerms(text), ...extraTerms.filter(term => contains(text, term))];
  const documented = new Set(evidenceTerms(entries.map(entry => entry.content).join("\n")));
  const overlap = (kind: string) => intersect(evidenceTerms(evidence(kind).join("\n")), requested);
  const skills = overlap("skills");
  const experience = overlap("experience");
  const projects = overlap("projects");
  const education = overlap("education");
  const titleTerms = new Set(meaningful(job.title));
  const roles = prefs.roles.filter(role => intersect(meaningful(role), titleTerms).length);
  const industries = prefs.industries.filter(industry => contains(context, industry));
  const location = preferredLocationScore(job.location, job.arrangement, prefs.locations);
  const arrangement = prefs.arrangement === "any" || job.arrangement === prefs.arrangement;
  const explanation: string[] = [];
  if (skills.length) explanation.push(`Relevant skills include ${skills.slice(0, 5).join(", ")}.`);
  if (experience.length) explanation.push(`Experience overlaps on ${experience.slice(0, 4).join(", ")}.`);
  if (projects.length) explanation.push(`Projects overlap on ${projects.slice(0, 4).join(", ")}.`);
  if (education.length) explanation.push(`Education overlaps on ${education.slice(0, 3).join(", ")}.`);
  if (roles.length) explanation.push(`The title aligns with ${roles.slice(0, 3).join(", ")}.`);
  if (industries.length) explanation.push(`The description mentions ${industries.slice(0, 3).join(", ")}.`);
  if (location) explanation.push("The listed location matches your preferences.");
  if (arrangement && prefs.arrangement !== "any") explanation.push("The work arrangement matches your preferences.");

  const conflicts: string[] = [];
  const gaps: string[] = [];
  const mandatory = [...job.required, ...job.description.split(/\n|(?<=[.!?])\s+/).filter(line =>
    /\b(must|required|only|cannot|unable|not (?:provide|offer))\b/i.test(line))];
  const requirements = [...mandatory, job.description].join("\n");
  const attendance = [...job.required, ...sentences].find(line =>
    /\b(?:office|on[ -]?site|in[ -]person)\b/i.test(line) &&
    /(?:\b(?:[1-5]|one|two|three|four|five) days? (?:per |a |each )?week|mandatory|required|must attend|must work)/i.test(line) &&
    !/optional|not required|no mandatory/i.test(line));
  if (attendance) {
    gaps.push(`Office attendance: ${attendance.trim()}`);
    if (prefs.arrangement === "remote") conflicts.push("The stated office attendance requirement conflicts with your remote preference.");
  }
  const enrollmentRequired = mandatory.some(line =>
    !/\b(?:not (?:currently )?enrolled|no enrollment required|enrollment (?:is )?not required)\b/i.test(line) &&
      /\b(?:currently enrolled|current students|must.{0,35}be enrolled)\b/i.test(line));
  if (enrollmentRequired) {
    if (prefs.enrollment === "not_enrolled") conflicts.push("The posting requires current enrollment.");
    if (prefs.enrollment === "unknown") gaps.push("Confirm that you meet the current enrollment requirement.");
  }
  if (/\b(?:no (?:visa )?sponsorship|(?:cannot|unable to|will not|do not) (?:offer|provide|sponsor)[^\n]{0,35}(?:visa|sponsor)|sponsorship (?:is )?not (?:available|provided))\b/i.test(requirements)) {
    if (prefs.needs_sponsorship === "yes") conflicts.push("The posting states that sponsorship is unavailable.");
    if (prefs.needs_sponsorship === "unknown") gaps.push("Confirm whether you need employer sponsorship.");
  }
  const country = requirements.match(/(?:authorized|authorised|eligible) to work in (?:the )?(United States|U\.?S\.?A?\.?|Canada|United Kingdom|U\.?K\.?|Australia|Germany|France)\b/i)?.[1];
  if (country) {
    const countryKey = (value: string) => {
      const normalized = value.toLowerCase().replace(/[^a-z]/g, "");
      return ({ us: "unitedstates", usa: "unitedstates", ca: "canada", uk: "unitedkingdom", gb: "unitedkingdom" } as Record<string, string>)[normalized] ?? normalized;
    };
    if (prefs.authorized_countries.length && !prefs.authorized_countries.some(value => countryKey(value) === countryKey(country))) {
      conflicts.push(`The posting requires work authorization in ${country}.`);
    } else if (!prefs.authorized_countries.length) gaps.push(`Confirm work authorization in ${country}.`);
  }
  const startDate = requirements.match(/\b(?:start|begin)(?:\s+(?:on|by|date))?\s*[:–-]?\s*(\d{4}-\d{2}-\d{2})\b/i)?.[1];
  if (startDate && prefs.availability && prefs.availability > startDate) conflicts.push(`The required start date is ${startDate}.`);

  const missingRequired = required.filter(term => !documented.has(term));
  const missingPreferred = preferred.filter(term => !documented.has(term));
  gaps.push(...missingRequired.map(term => `Missing required skill: ${term}`),
    ...missingPreferred.map(term => `Missing preferred skill: ${term}`));
  const profileText = entries.map(entry => entry.content).join(" ");
  for (const line of job.required) {
    if (!listedTerms(line).length && !/enroll|sponsor|authori[sz]|office|start date/i.test(line) && !contains(profileText, line))
      gaps.push(`Verify requirement: ${line}`);
  }
  for (const line of job.preferred) {
    if (!listedTerms(line).length && !contains(profileText, line)) gaps.push(`Verify preferred qualification: ${line}`);
  }
  const termPattern = /\b(spring|summer|fall|autumn|winter)\s+(20\d{2})\b/gi;
  const termKey = (term: string) => term.toLowerCase().replace("autumn", "fall").replace(/\s+/g, " ");
  const offeredTerms = [...job.title.matchAll(termPattern)].map(m => termKey(m[0]));
  const requestedTerms = [...(prefs.term ?? "").matchAll(termPattern)].map(m => termKey(m[0]));
  const useTerm = requestedTerms.length > 0;
  const termMatch = offeredTerms.some(term => requestedTerms.includes(term));
  if (useTerm && !termMatch) gaps.push(offeredTerms.length ?
    `Listed internship term: ${offeredTerms.join(" / ")}. Your preference: ${prefs.term}.` : "The posting title does not specify an internship term.");
  const components: [string, number, number][] = [
    ["Internship term", useTerm ? 5 : 0, useTerm && !offeredTerms.length ? 0.5 : Number(termMatch)],
    ["Preferred role", useTerm ? 10 : 15, prefs.roles.length ? Number(Boolean(roles.length)) : 1],
    ["Preferred industry", 5, prefs.industries.length ? Number(Boolean(industries.length)) : 1],
    ["Location preference", prefs.locations.length ? 10 : 5, prefs.locations.length ? location : 1],
    ["Work arrangement", 5, Number(arrangement)],
  ];
  // An unmet qualification costs points once, regardless of how many sections mention it.
  const preferenceLoss = components.reduce((sum, [, weight, fraction]) => sum + weight * (1 - fraction), 0);
  const knownEvidence = [...documented].some(term => requested.has(term));
  const contextEvidence = qualificationTerms(context).some(term => documented.has(term));
  const eligibilityEvidence = (enrollmentRequired && prefs.enrollment === "enrolled") ||
    (country && prefs.authorized_countries.length && !conflicts.some(line => line.includes("authorization")));
  const base = knownEvidence || eligibilityEvidence ? 100 : contextEvidence ? 90 : 60;
  const unconfirmed = gaps.filter(line => /^(Confirm |Verify requirement:|Verify preferred qualification:)/.test(line)).length;
  const score = Math.max(0, Math.round(base - preferenceLoss - 7 * missingRequired.length -
    5 * missingPreferred.length - 10 * conflicts.length - 2 * unconfirmed));
  for (const [label, weight, fraction] of components) {
    if (weight && fraction < 1) gaps.push(`${label} earned ${Number((weight * fraction).toFixed(2))} of ${weight} points.`);
  }
  return { score, explanation: explanation.length ? explanation : ["The profile has limited documented overlap with this posting."], conflicts, gaps };
}

export function qualifies(match: Match, threshold: number) {
  return match.score >= threshold && match.conflicts.length === 0;
}
