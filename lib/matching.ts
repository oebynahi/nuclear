import type { Match, Posting, Profile } from "./domain";
import { preferredLocationScore } from "./location";

const words = (value: string) => value.toLowerCase().match(/[a-z][a-z0-9+#.]*/g)?.map(word => word.replace(/\.$/, "")) ?? [];
const common = new Set(["and","for","the","are","with","from","using","have","will","you","our","intern","internship","internships","work","team","working","role","year","years","skills","strong","including","experience","knowledge","ability","preferred","required","degree","bachelor","masters","student","currently","enrolled","must","related","field","understanding","excellent","familiarity"]);
const meaningful = (value: string) => [...new Set(words(value).filter(word => word.length > 1 && !common.has(word)))];
const intersect = (left: string[], right: Set<string>) => left.filter(word => right.has(word));
const ratio = (got: number, expected: number) => expected ? Math.min(got / expected, 1) : 0.5;
const contains = (haystack: string, needle: string) => {
  const normalized = ` ${words(haystack).join(" ")} `;
  const term = words(needle).join(" ");
  return Boolean(term && normalized.includes(` ${term} `));
};

export function matchPosting(profile: Profile, job: Posting): Match {
  const { preferences: prefs, entries } = profile;
  const evidence = (kind: string) => entries.filter(entry => entry.kind === kind).map(entry => entry.content);
  const context = [job.title, ...job.required, ...job.preferred, job.description].join("\n");
  const vocabulary = new Set(meaningful(context));
  const skills = evidence("skills").filter(skill => contains(context, skill));
  const experience = intersect(meaningful(evidence("experience").join(" ")), vocabulary);
  const projects = intersect(meaningful(evidence("projects").join(" ")), vocabulary);
  const education = intersect(meaningful(evidence("education").join(" ")), vocabulary);
  const profileTerms = new Set(meaningful(entries.map(entry => entry.content).join(" ")));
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
  const attendance = job.description.match(/[^.!?\n]{0,45}\b(?:[1-5]|one|two|three|four|five) days? (?:per |a |each )?week[^.!?\n]{0,60}/i)?.[0];
  if (attendance && /office|on[ -]?site|in[ -]person/i.test(attendance)) {
    gaps.push(`Office attendance: ${attendance.trim()}.`);
    if (prefs.arrangement === "remote" && /must|required|minimum|at least/i.test(attendance))
      conflicts.push("The stated office attendance requirement conflicts with your remote preference.");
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

  const unsupported = (line: string) => {
    const terms = meaningful(line);
    return terms.length > 0 && intersect(terms, profileTerms).length / terms.length < 0.4;
  };
  gaps.push(...job.required.filter(unsupported).slice(0, 3).map(line => `Verify requirement: ${line}`));
  gaps.push(...job.preferred.filter(unsupported).slice(0, 2).map(line => `Preferred qualification to review: ${line}`));

  const termPattern = /\b(spring|summer|fall|autumn|winter)\s+(20\d{2})\b/gi;
  const termKey = (term: string) => term.toLowerCase().replace("autumn", "fall").replace(/\s+/g, " ");
  const offeredTerms = [...job.title.matchAll(termPattern)].map(m => termKey(m[0]));
  const requestedTerms = [...(prefs.term ?? "").matchAll(termPattern)].map(m => termKey(m[0]));
  const useTerm = requestedTerms.length > 0;
  const termMatch = offeredTerms.some(term => requestedTerms.includes(term));
  if (useTerm && !termMatch) gaps.push(offeredTerms.length ?
    `Listed internship term: ${offeredTerms.join(" / ")}. Your preference: ${prefs.term}.` : "The posting title does not specify an internship term.");
  const components: [string, number, number][] = [
    [`Documented skills (${skills.length} matching)`, prefs.locations.length ? 25 : 30, ratio(skills.length, 3)],
    [`Experience (${experience.length} shared terms)`, 15, ratio(experience.length, 4)],
    [`Projects (${projects.length} shared terms)`, 15, ratio(projects.length, 4)],
    [`Education (${education.length} shared terms)`, 10, ratio(education.length, 2)],
    ["Internship term", useTerm ? 5 : 0, useTerm && !offeredTerms.length ? 0.5 : Number(termMatch)],
    ["Preferred role", useTerm ? 10 : 15, prefs.roles.length ? Number(Boolean(roles.length)) : 0.5],
    ["Preferred industry", 5, prefs.industries.length ? Number(Boolean(industries.length)) : 0.5],
    ["Location preference", prefs.locations.length ? 10 : 5, prefs.locations.length ? location : 0.5],
    ["Work arrangement", 5, Number(arrangement)],
  ];
  const score = Math.round(components.reduce((sum, [, weight, fraction]) => sum + weight * fraction, 0));
  for (const [label, weight, fraction] of components) {
    if (weight && fraction < 1) gaps.push(`${label} earned ${Number((weight * fraction).toFixed(2))} of ${weight} points.`);
  }
  return { score, explanation: explanation.length ? explanation : ["The profile has limited documented overlap with this posting."], conflicts, gaps };
}

export function qualifies(match: Match, threshold: number) {
  return match.score >= threshold && match.conflicts.length === 0;
}
