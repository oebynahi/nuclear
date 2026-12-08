import { z } from "zod";
import { kindSchema, resumeSchema, type Kind, type Profile, type Resume, type ResumeTemplateSource } from "./domain";

export const resumePlanSchema = z.object({
  sections: z.array(z.object({
    kind: kindSchema,
    items: z.array(z.object({
      id: z.string().min(1).max(30),
      style: z.enum(["original", "omit_first_person"]),
    }).strict()).min(1).max(10),
  }).strict()).min(1).max(6),
}).strict();
export type Plan = z.infer<typeof resumePlanSchema>;

export function materializeResume(profile: Profile, input: unknown): Resume {
  const plan = resumePlanSchema.parse(input);
  const seen = new Set<string>();
  const usedSections = new Set<string>();
  const sections = plan.sections.map(section => {
    if (usedSections.has(section.kind)) throw new Error("Duplicate resume section");
    usedSections.add(section.kind);
    return {
      kind: section.kind,
      items: section.items.map(({ id, style }) => {
        if (seen.has(id)) throw new Error("Duplicate profile reference");
        const fact = profile.entries.find(entry => id === `${entry.kind}-${entry.position}`);
        if (!fact || fact.kind !== section.kind) throw new Error("Unsupported profile reference");
        seen.add(id);
        const original = fact.content;
        const line = style === "omit_first_person" ? original.replace(/^I (?=[a-z])/i, "") : original;
        return { id, text: line === original ? original : line[0].toUpperCase() + line.slice(1) };
      }),
    };
  });
  if (seen.size > 16 || sections.flatMap(section => section.items).reduce((total, item) => total + item.text.length, 0) > 3400) {
    throw new Error("Resume plan exceeds the available space");
  }
  return resumeSchema.parse({ identity: profile.identity, sections });
}

export const editSchema = z.array(z.object({
  kind: kindSchema, ids: z.array(z.string().max(30)).min(1).max(16),
})).max(6);
export function editResume(base: Resume, input: unknown): Resume {
  const edit = editSchema.parse(input);
  const usedSections = new Set<string>();
  const used = new Set<string>();
  const sections = edit.map(({ kind, ids }) => {
    const original = base.sections.find(section => section.kind === kind);
    if (!original || usedSections.has(kind)) throw new Error("Invalid resume section");
    usedSections.add(kind);
    const items = ids.map(id => {
      const fact = original.items.find(item => item.id === id);
      if (!fact || used.has(id)) throw new Error("Invalid resume item");
      used.add(id);
      return fact;
    });
    return { kind, items };
  });
  return resumeSchema.parse({ ...base, sections });
}

export const templatePlanSchema = z.object({
  additions: z.array(z.string().min(1).max(30)).max(3),
}).strict();

const normalizeText = (text: string) => text.normalize("NFKD").replace(/\p{Mark}/gu, "").toLowerCase()
  .replace(/\.(?=\s|$)/g, " ").replace(/[^\p{Letter}\p{Number}+#.]+/gu, " ").trim();

export function templateFacts(profile: Profile, source: ResumeTemplateSource) {
  const original = ` ${normalizeText(source.text)} `;
  const seen = new Set<string>();
  return profile.entries.flatMap(entry => {
    if (entry.kind !== "experience" && entry.kind !== "skills") return [];
    const value = normalizeText(entry.content);
    if (!value || original.includes(` ${value} `) || seen.has(value)) return [];
    seen.add(value);
    return [{ kind: entry.kind, id: `${entry.kind}-${entry.position}`, text: entry.content }];
  });
}

export function materializeTemplateResume(profile: Profile, source: ResumeTemplateSource, input: unknown): Resume {
  const { additions } = templatePlanSchema.parse(input);
  const candidates = new Map(templateFacts(profile, source).map(fact => [fact.id, fact]));
  const sections: Resume["sections"] = [];
  if (new Set(additions).size !== additions.length) throw new Error("Duplicate supplemental profile reference");
  for (const id of additions) {
    const fact = candidates.get(id);
    if (!fact) throw new Error("Unsupported supplemental profile reference");
    let section = sections.find(value => value.kind === fact.kind);
    if (!section) {
      section = { kind: fact.kind, items: [] };
      sections.push(section);
    }
    section.items.push({ id: fact.id, text: fact.text });
  }
  return resumeSchema.parse({ identity: profile.identity, template: { id: source.id }, sections });
}

const sourceSections: [Kind, RegExp][] = [
  ["experience", /^(?:(?:work|professional|relevant|technical|volunteer) )?experience$/i],
  ["education", /^(?:education|academic background)$/i],
  ["projects", /^(?:(?:personal|academic|selected|technical) )?projects$/i],
  ["skills", /^(?:(?:technical|core|additional) )?(?:skills|technologies|competencies)$/i],
  ["certifications", /^(?:certifications|licenses and certifications)$/i],
  ["achievements", /^(?:achievements|awards|honou?rs)$/i],
];

export function profileWithResumeEvidence(profile: Profile, source: ResumeTemplateSource): Profile {
  const entries = [...profile.entries];
  const seen = new Set(entries.map(entry => `${entry.kind}/${normalizeText(entry.content)}`));
  let kind: Kind | undefined;
  for (const row of source.text.split("\n")) {
    const line = row.trim().replace(/^[•*–-]\s*/, "");
    if (!line) continue;
    const [heading, sameLine] = line.split(/:\s*/, 2);
    const section = sourceSections.find(([, label]) => label.test(heading));
    if (section) kind = section[0];
    if (!kind || (section && !sameLine)) continue;
    const content = section ? sameLine : line;
    const facts = kind === "skills" ? content.replace(/^[a-z ]{1,25}:\s*/i, "").split(/[,;|•]/) : [content];
    for (const fact of facts) {
      const value = fact.trim().slice(0, 400);
      const normalized = normalizeText(value);
      const key = `${kind}/${normalized}`;
      if (!normalized || seen.has(key)) continue;
      seen.add(key);
      entries.push({ kind, position: entries.length, content: value });
    }
  }
  return { ...profile, entries };
}

export function resumeUsesTemplate(resume: Resume | undefined, templateId: string | undefined) {
  return Boolean(resume && (!templateId || resume.template?.id === templateId));
}
