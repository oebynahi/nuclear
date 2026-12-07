import { defaultPreferences, type Opportunity, type Profile, type Resume } from "./domain";

export const demoProfile: Profile = {
  identity: { full_name: "Jamie Parker", email: "jamie@example.com", phone: "", location: "Toronto, ON", links: "" },
  preferences: {
    ...defaultPreferences, roles: ["Software Engineering", "Product Design"], locations: ["Toronto", "Remote"],
    industries: ["Technology"], enrollment: "enrolled", authorized_countries: ["Canada"],
  },
  entries: [
    { kind: "experience", position: 0, content: "Built accessible React components with TypeScript for the student developer club website." },
    { kind: "projects", position: 0, content: "Created a campus course planner with React, PostgreSQL, and a REST API." },
    { kind: "education", position: 0, content: "BSc in Computer Science, University of Toronto" },
    { kind: "skills", position: 0, content: "TypeScript" },
    { kind: "skills", position: 1, content: "React" },
    { kind: "skills", position: 2, content: "PostgreSQL" },
  ],
};
const resume: Resume = {
  identity: demoProfile.identity,
  sections: [
    { kind: "experience", items: [{ id: "experience-0", text: demoProfile.entries[0].content }] },
    { kind: "projects", items: [{ id: "projects-0", text: demoProfile.entries[1].content }] },
    { kind: "education", items: [{ id: "education-0", text: demoProfile.entries[2].content }] },
    { kind: "skills", items: demoProfile.entries.slice(3).map(entry => ({ id: `skills-${entry.position}`, text: entry.content })) },
  ],
};
const base = {
  canonical_url: "https://example.com", description: "Work with a cross-functional team to build and improve products. Contribute to implementation and testing while learning from experienced mentors. This listing is sample data.",
  required: ["Current undergraduate enrollment", "Experience building software in a team"],
  preferred: ["Familiarity with accessible design"], posted_at: null, deadline: null, content_hash: "demo",
  explanation: ["Your React and TypeScript experience aligns with the role.", "Your course planner project demonstrates relevant hands-on experience."],
  conflicts: [], gaps: ["Confirm internship dates with the employer."], closed: false,
};
const samples = [
  ["Linear", "Software Engineering Intern", "San Francisco, CA", "remote", 96, "ready", "review", 0],
  ["Figma", "Product Design Intern", "New York, NY", "hybrid", 92, "ready", "review", 0],
  ["Vercel", "Frontend Engineering Intern", "Remote", "remote", 89, "ready", "saved", 1],
  ["Shopify", "Developer Intern", "Toronto, ON", "remote", 85, "generating", "review", 1],
  ["Notion", "Software Engineering Intern", "San Francisco, CA", "hybrid", 78, "ready", "review", 2],
  ["Ramp", "Data Science Intern", "New York, NY", "on-site", 72, null, "review", 3],
  ["Webflow", "Software Engineering Intern", "Remote", "remote", 81, "ready", "applied", 4],
] as const;
export const demoJobs: Opportunity[] = samples.map(([company, title, location, arrangement, score, resumeStatus, status, days], index) => ({
  ...base, id: `demo-${index}`, company, title, location, arrangement, score, resumeStatus, status,
  discovered_at: new Date(Date.now() - days * 86_400_000).toISOString(),
  statusUpdatedAt: status === "applied" ? new Date(Date.now() - 2 * 86_400_000).toISOString() : undefined,
  version: resumeStatus === "ready" ? { id: `demo-resume-${index}`, payload: resume } : undefined,
}));
export const demoActivity = [
  { id: "a", task: "resume", status: "completed", detail: "Resume prepared for Linear", created_at: new Date(Date.now() - 18 * 60_000).toISOString() },
  { id: "b", task: "match", status: "completed", detail: "4 new internships matched", created_at: new Date(Date.now() - 55 * 60_000).toISOString() },
  { id: "c", task: "discover", status: "completed", detail: "Career boards scanned", created_at: new Date(Date.now() - 125 * 60_000).toISOString() },
];
