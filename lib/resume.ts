import { z } from "zod";
import { kindSchema, resumeSchema, type Profile, type Resume } from "./domain";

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
})).min(1).max(6);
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
  return resumeSchema.parse({ identity: base.identity, sections });
}
