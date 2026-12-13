"use client";

import { Button, TextField, TextArea, Select, Switch, Card } from "@radix-ui/themes";
import { useState } from "react";
import { UploadIcon as FileUp, CheckIcon as Save } from "@radix-ui/react-icons";
import { kinds, sections, type Profile, type ResumeTemplateSummary } from "../../lib/domain";
import { importPdf, saveProfile } from "./actions";

const contact = [
  ["full_name", "Full name"], ["email", "Email"], ["phone", "Phone"], ["location", "Home location"], ["links", "Portfolio or LinkedIn"],
] as const;
const lists = [
  ["roles", "Target roles"], ["industries", "Industries"], ["locations", "Preferred locations"], ["authorized_countries", "Countries where you can work"],
] as const;

export function ProfileForm({ profile, template, templateError, onboarding, demo, onSaved }: {
  profile: Profile; template?: ResumeTemplateSummary | null; templateError?: string; onboarding: boolean; demo?: boolean; onSaved: (profile: Profile) => void;
}) {
  const [draft, setDraft] = useState(profile);
  const [feedback, setFeedback] = useState("");
  const [uploadFeedback, setUploadFeedback] = useState("");
  const [pendingTemplate, setPendingTemplate] = useState<ResumeTemplateSummary | null>();
  const currentTemplate = pendingTemplate === undefined ? template : pendingTemplate;
  const [busy, setBusy] = useState(false);
  const [listDraft, setListDraft] = useState(() => Object.fromEntries(lists.map(([key]) => [key, profile.preferences[key].join(", ")])));
  const [factDraft, setFactDraft] = useState(() => Object.fromEntries(kinds.map(kind => [kind,
    profile.entries.filter(entry => entry.kind === kind).map(entry => entry.content).join("\n")])));
  const update = <K extends keyof Profile["preferences"]>(key: K, value: Profile["preferences"][K]) =>
    setDraft(current => ({ ...current, preferences: { ...current.preferences, [key]: value } }));

  return <div className="profile-wrap">
    <div className="page-heading"><h1>{onboarding ? "Set up your profile" : "Your profile"}</h1>
      <p>Scout uses these details to match internships and build your resumes.</p></div>
    <form className="panel import-panel" onSubmit={async event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      setBusy(true);
      setUploadFeedback("");
      try {
        const result = await importPdf(form);
        if (!result.template) {
          setUploadFeedback(result.error ?? "Upload failed.");
          return;
        }
        setPendingTemplate(result.active ? undefined : result.template);
        if (result.draft) {
          const imported = result.draft;
          setDraft(previous => ({
            ...previous, identity: { ...previous.identity, ...Object.fromEntries(Object.entries(imported.identity).filter(([, value]) => value)) },
          }));
          setFactDraft(previous => Object.fromEntries(kinds.map(kind => [kind,
            [...new Set([...previous[kind].split("\n"), ...imported.entries.filter(entry => entry.kind === kind).map(entry => entry.content)])].filter(Boolean).join("\n")])));
        }
        const nextStep = result.active
          ? "This PDF is now your active template. Open a listing and choose Create from uploaded PDF."
          : "Save your profile to activate this PDF.";
        setUploadFeedback(`${nextStep}${result.notice ? " " + result.notice : ""}`);
      } catch { setUploadFeedback("The import could not be completed."); }
      finally { setBusy(false); }
    }}>
      <div className="tool-icon"><FileUp width={20} height={20} /></div>
      <div><h2>Resume template</h2><p>Scout preserves the pages you upload and adds relevant profile details only when needed.</p>
        {currentTemplate && <p className="template-file"><b>{currentTemplate.filename}</b>{pendingTemplate === undefined ? " · Active template" : " · Save to activate"}</p>}
        {!currentTemplate && !demo && !templateError && <p>No active PDF. Upload your original resume here.</p>}
        {currentTemplate && <Button type="button" className="text-button" disabled={busy} onClick={() => {
          setPendingTemplate(null);
          setUploadFeedback("Save your profile to remove the template from future resumes.");
        }}>Remove template</Button>}
      </div>
      <input aria-label="PDF resume" type="file" name="resume" accept=".pdf,application/pdf" required disabled={demo || busy || Boolean(templateError)} />
      <Button type="submit" variant="surface" className="secondary" disabled={demo || busy || Boolean(templateError)}>{currentTemplate ? "Replace PDF" : "Upload PDF"}</Button>
      {(templateError || uploadFeedback) && <p role="status" className="feedback upload-feedback">{templateError ?? uploadFeedback}</p>}
    </form>
    <form onSubmit={async event => {
      event.preventDefault();
      setBusy(true);
      setFeedback("");
      const next: Profile = {
        identity: draft.identity,
        preferences: {
          ...draft.preferences, ...Object.fromEntries(lists.map(([key]) => [key, listDraft[key].split(",").map(item => item.trim()).filter(Boolean)])),
        },
        entries: kinds.flatMap(kind => factDraft[kind].split("\n").map(line => line.trim()).filter(Boolean)
          .map((content, position) => ({ kind, position, content }))),
      };
      try {
        const templateId = pendingTemplate === undefined ? undefined : pendingTemplate?.id ?? null;
        const result = demo ? { ok: true } : await saveProfile(next, templateId);
        if ("error" in result && result.error) setFeedback(result.error);
        else {
          onSaved(next);
          if (templateId !== undefined) setPendingTemplate(undefined);
          setFeedback(demo ? "Profile updated for this demo session." : "Profile saved. Scout will check for matches in the background.");
        }
      } catch { setFeedback("The profile could not be saved."); }
      finally { setBusy(false); }
    }}>
      <Card className="form-panel"><h2>Contact information</h2>
        <div className="form-grid">{contact.map(([key, label]) => <label key={key}>{label}
          <TextField.Root value={draft.identity[key]} required={key === "full_name"} type={key === "email" ? "email" : "text"}
            onChange={event => setDraft(previous => ({ ...previous, identity: { ...previous.identity, [key]: event.target.value } }))} />
        </label>)}</div>
      </Card>
      <Card className="form-panel"><h2>Qualifications</h2><p>Enter one item per line. Include the organization, dates, and outcomes where they help explain your work.</p>
        <div className="form-grid">{kinds.map(kind => <label key={kind}>{sections[kind]}
          <TextArea rows={3} value={factDraft[kind]} onChange={event => setFactDraft(previous => ({ ...previous, [kind]: event.target.value }))} />
        </label>)}</div>
      </Card>
      <Card className="form-panel"><h2>Internship preferences</h2><p>Separate multiple roles, industries, locations, or countries with commas.</p>
        <div className="form-grid">{lists.map(([key, label]) => <label key={key}>{label}
          <TextField.Root value={listDraft[key]} onChange={event => setListDraft(previous => ({ ...previous, [key]: event.target.value }))} />
        </label>)}
          <label>Work arrangement<Select.Root value={draft.preferences.arrangement} onValueChange={value => update("arrangement", value as Profile["preferences"]["arrangement"])}><Select.Trigger aria-label="Work arrangement" /><Select.Content>
            <Select.Item value="any">Any arrangement</Select.Item><Select.Item value="remote">Remote</Select.Item><Select.Item value="hybrid">Hybrid</Select.Item><Select.Item value="on-site">On-site</Select.Item>
          </Select.Content></Select.Root></label>
          <label>Preferred internship term<TextField.Root placeholder="Summer 2027" maxLength={60} value={draft.preferences.term ?? ""} onChange={event => update("term", event.target.value)} /></label>
          <label>Available from<TextField.Root type="date" value={draft.preferences.availability ?? ""} onChange={event => update("availability", event.target.value || null)} /></label>
          <label>Student enrollment<Select.Root value={draft.preferences.enrollment} onValueChange={value => update("enrollment", value as Profile["preferences"]["enrollment"])}><Select.Trigger aria-label="Student enrollment" /><Select.Content>
            <Select.Item value="unknown">Unspecified</Select.Item><Select.Item value="enrolled">Currently enrolled</Select.Item><Select.Item value="not_enrolled">Not currently enrolled</Select.Item>
          </Select.Content></Select.Root></label>
          <label>Need employer sponsorship?<Select.Root value={draft.preferences.needs_sponsorship} onValueChange={value => update("needs_sponsorship", value as Profile["preferences"]["needs_sponsorship"])}><Select.Trigger aria-label="Need employer sponsorship?" /><Select.Content>
            <Select.Item value="unknown">Unspecified</Select.Item><Select.Item value="yes">Yes</Select.Item><Select.Item value="no">No</Select.Item>
          </Select.Content></Select.Root></label>
        </div>
      </Card>
      <Card className="form-panel"><h2>Automation</h2>
        <div className="form-grid">
          <label>Minimum score for automatic resumes<TextField.Root type="number" min={0} max={100} required value={draft.preferences.threshold} onChange={event => update("threshold", Number(event.target.value))} /></label>
          <label className="check"><Switch checked={draft.preferences.paused} onCheckedChange={value => update("paused", value)} /> Pause matching and resume generation</label>
        </div>
      </Card>
      <div className="form-footer"><Button type="submit" className="primary" disabled={busy}><Save width={16} height={16} /> Save profile</Button>{feedback && <p role="status">{feedback}</p>}</div>
    </form>
  </div>;
}
