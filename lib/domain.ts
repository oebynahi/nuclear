import { z } from "zod";

export const sections = {
  experience: "Experience", projects: "Projects", education: "Education",
  skills: "Skills", certifications: "Certifications", achievements: "Achievements",
} as const;
export const kinds = ["experience", "projects", "education", "skills", "certifications", "achievements"] as const;
export const kindSchema = z.enum(kinds);
const date = z.iso.date().nullable();
const list = z.array(z.string().trim().min(1).max(100)).max(25);
const text = z.string().trim();
export const identitySchema = z.object({
  full_name: text.min(1).max(120), email: z.email().or(z.literal("")),
  phone: text.max(50), location: text.max(120), links: text.max(200),
});
export const preferencesSchema = z.object({
  roles: list, industries: list, locations: list, authorized_countries: list,
  arrangement: z.enum(["any", "remote", "hybrid", "on-site"]),
  term: z.string().trim().max(60).optional(), availability: date, enrollment: z.enum(["unknown", "enrolled", "not_enrolled"]),
  needs_sponsorship: z.enum(["unknown", "yes", "no"]),
  threshold: z.number().int().min(0).max(100), paused: z.boolean(),
});
export const entriesSchema = z.array(z.object({
  kind: kindSchema, position: z.number().int().nonnegative(), content: text.min(1).max(400),
})).max(150);
export const profileSchema = z.object({ identity: identitySchema, preferences: preferencesSchema, entries: entriesSchema });
export type Profile = z.infer<typeof profileSchema>;
export type Identity = Profile["identity"];
export type Kind = typeof kinds[number];
export const defaultPreferences: Profile["preferences"] = {
  roles: [], industries: [], locations: [], authorized_countries: [], arrangement: "any",
  availability: null, enrollment: "unknown", needs_sponsorship: "unknown", threshold: 70, paused: false,
};
export const emptyIdentity: Identity = { full_name: "", email: "", phone: "", location: "", links: "" };

export type Posting = {
  canonical_url: string; company: string; title: string; description: string;
  required: string[]; preferred: string[]; location: string; arrangement: string;
  posted_at: string | null; deadline: string | null; content_hash: string;
};
export type Match = {
  score: number; explanation: string[]; conflicts: string[]; gaps: string[];
};
export type Opportunity = Posting & Match & {
  sourceLabel?: string; verifiedAt?: string; id: string; discovered_at: string; closed: boolean; statusUpdatedAt?: string;
  status: "review" | "saved" | "dismissed" | "applied";
  resumeStatus: "queued" | "generating" | "ready" | "failed" | null;
  version?: { id: string; payload: Resume };
};
export type ResumeTemplateSummary = { id: string; filename: string };
export type ResumeTemplateSource = { id: string; text: string; pdf?: { bytes: Uint8Array; blankRatio: number; leftMargin: number } };

export const resumeSchema = z.object({
  identity: identitySchema,
  template: z.object({ id: z.uuid(), changed: z.boolean().optional(), priority: z.array(z.string().max(80)).max(16).optional() }).optional(),
  sections: z.array(z.object({
    kind: kindSchema,
    items: z.array(z.object({ id: z.string().max(30), text: text.min(1).max(400) })).min(1).max(16),
  })).max(6),
}).refine(document => document.template ? document.sections.every(section => section.kind === "experience" || section.kind === "skills") :
  document.sections.length > 0, "This resume must have a source PDF or at least one section");
export type Resume = z.infer<typeof resumeSchema>;

export function isClosed(deadline: string | null, sources: { misses: number; last_verified_at?: string | null; source?: string }[], now = new Date().toISOString()) {
  return Boolean(deadline && deadline < now.slice(0, 10)) || Boolean(sources.length && sources.every(source => source.misses >= 2 || (source.source !== "demo:seed" && "last_verified_at" in source && (!source.last_verified_at || Date.parse(source.last_verified_at) < Date.parse(now) - 24 * 3600_000))));
}
