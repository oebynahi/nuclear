"use client";

import { ActivityLogIcon as Activity, ArrowDownIcon as ArrowDown, ArrowLeftIcon as ArrowLeft, ArrowRightIcon as ArrowRight, ArrowUpIcon as ArrowUp, ArrowTopRightIcon as ArrowUpRight, BellIcon as Bell, BookmarkIcon as Bookmark, BackpackIcon as BriefcaseBusiness, CheckIcon as Check, Crosshair2Icon as Compass, DownloadIcon as Download, FileTextIcon as FileText, BarChartIcon as Gauge, DashboardIcon as LayoutGrid, ExitIcon as LogOut, GlobeIcon as MapPin, HamburgerMenuIcon as Menu, MoonIcon as Moon, TargetIcon as Radar, MagnifyingGlassIcon as Search, MixerHorizontalIcon as SlidersHorizontal, MagicWandIcon as Sparkles, SunIcon as Sun, PersonIcon as UserRound, Cross2Icon as X } from "@radix-ui/react-icons";
import { Theme, Button, IconButton, Dialog, DropdownMenu, Popover, TabNav, Select, TextField, Avatar, Badge as StatusBadge, Card } from "@radix-ui/themes";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { sections, type Opportunity, type Profile, type Resume, type ResumeTemplateSummary } from "../../lib/domain";
import { editResume, resumeUsesTemplate } from "../../lib/resume";
import { preferredLocationScore } from "../../lib/location";
import { clearNotifications, requestResume, saveResume, setStatus, signOut } from "./actions";
import { ProfileForm } from "./profile";

type View = "overview" | "opportunities" | "resumes" | "saved" | "applied" | "profile";
type Event = { id: string; task: string; status: string; detail: string | null; created_at: string };
type Notice = { id: string; job_id: string; message: string; read_at: string | null; created_at: string };
const mainNav = [
  { id: "overview", label: "Overview", Icon: LayoutGrid },
  { id: "opportunities", label: "Opportunities", Icon: Compass },
  { id: "resumes", label: "Tailored resumes", Icon: FileText },
  { id: "saved", label: "Saved", Icon: Bookmark },
  { id: "applied", label: "Applications", Icon: BriefcaseBusiness },
] as const;
const names: Record<View, string> = {
  overview: "Overview", opportunities: "Opportunities", resumes: "Tailored resumes",
  saved: "Saved opportunities", applied: "Application history", profile: "Your profile",
};
const letters = (value: string) => value.split(/\s+/).map(word => word[0]).slice(0, 2).join("").toUpperCase();
const date = (value: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(value));
const age = (value: string, clock: number) => {
  const minutes = Math.max(0, Math.floor((clock - new Date(value).valueOf()) / 60_000));
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} hr ago`;
  return date(value);
};
const arrangementName = (value: string) => ({ remote: "Remote", hybrid: "Hybrid", "on-site": "On-site" })[value] ?? "";
const statusLabel = (job: Opportunity) => {
  if (job.closed) return "Closed";
  if (job.resumeStatus === "ready") return job.version?.payload.template?.changed === false ? "Original PDF" : "Resume ready";
  if (job.resumeStatus === "generating") return "In progress";
  if (job.resumeStatus === "queued") return "Queued";
  if (job.resumeStatus === "failed") return "Retry pending";
  return "Awaiting review";
};

function CompanyMark({ company }: { company: string }) {
  return <Avatar size="3" radius="medium" color="gray" fallback={letters(company)} aria-hidden="true" />;
}
function Badge({ job, template }: { job: Opportunity; template?: ResumeTemplateSummary | null }) {
  const outdated = template && job.version && !resumeUsesTemplate(job.version.payload, template.id);
  const showOutdated = outdated && !job.closed && job.resumeStatus !== "generating" && job.resumeStatus !== "queued";
  return <StatusBadge color={job.resumeStatus === "ready" ? "green" : "gray"} className={`resume-badge ${job.closed ? "closed" : showOutdated ? "waiting" : job.resumeStatus ?? "waiting"}`}><i />
    {showOutdated ? "Needs update" : statusLabel(job)}</StatusBadge>;
}

export function Workspace({ initialJobs, activity, profile, template, templateError, notices, clock, onboarding = false, demo = false }: {
  initialJobs: Opportunity[]; activity: Event[]; profile: Profile; template?: ResumeTemplateSummary | null; templateError?: string; notices: Notice[]; clock: number; onboarding?: boolean; demo?: boolean;
}) {
  const router = useRouter();
  const [view, setView] = useState<View>(onboarding ? "profile" : "overview");
  const [selectedTab, setTab] = useState<string>();
  const [sort, setSort] = useState("posted");
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState(false);
  const [showNotices, setShowNotices] = useState(false);
  const [dark, setDark] = useState(false);
  const [selection, setSelection] = useState<string>();
  const [demoJobs, setDemoJobs] = useState(initialJobs);
  const [demoProfile, setDemoProfile] = useState(profile);
  const [demoRead, setDemoRead] = useState(false);
  const [message, setMessage] = useState("");
  const [pending, transition] = useTransition();
  const jobs = demo ? demoJobs : initialJobs;
  const currentProfile = demo ? demoProfile : profile;
  const locations = currentProfile.preferences.locations;
  const locationTab = "Preferred locations";
  const matchView = view === "overview" || view === "opportunities";
  const availableTabs = matchView ? [
    ...(locations.length ? [locationTab] : []), "All matches", "High match", "Resume ready",
    ...(view === "opportunities" ? ["New this week", "Dismissed"] : []),
  ] : [names[view]];
  const defaultTab = matchView ? (locations.length && !demo ? locationTab : "All matches") : names[view];
  const tab = selectedTab && availableTabs.includes(selectedTab) ? selectedTab : defaultTab;
  const activeJob = jobs.find(job => job.id === selection);
  const unread = demo && demoRead ? 0 : notices.filter(notice => !notice.read_at).length;
  const firstName = currentProfile.identity.full_name.split(/\s+/)[0];

  useEffect(() => {
    const theme = localStorage.getItem("scout-theme");
    const initial = theme === "dark";
    document.documentElement.dataset.theme = initial ? "dark" : "light";
    if (initial) queueMicrotask(() => setDark(true));
  }, []);
  useEffect(() => {
    if (demo) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, 45_000);
    return () => window.clearInterval(timer);
  }, [demo, router]);

  function navigate(next: View) {
    setView(next); setTab(undefined); setQuery(""); setSearch(false); setMessage("");
  }
  function theme() {
    const next = !dark;
    setDark(next);
    document.documentElement.dataset.theme = next ? "dark" : "light";
    localStorage.setItem("scout-theme", next ? "dark" : "light");
  }
  function updateStatus(jobId: string, status: Opportunity["status"]) {
    if (demo) {
      setDemoJobs(items => items.map(item => item.id === jobId ? { ...item, status, statusUpdatedAt: new Date().toISOString() } : item));
      if (status === "dismissed") setSelection(undefined);
      return;
    }
    transition(async () => {
      try {
        const result = await setStatus(jobId, status);
        if (result.error) setMessage(result.error);
        else { if (status === "dismissed") setSelection(undefined); router.refresh(); }
      } catch { setMessage("The opportunity could not be updated."); }
    });
  }

  const openJobs = jobs.filter(job => !job.closed && job.status !== "dismissed" && job.status !== "applied");
  const ready = openJobs.filter(job => resumeUsesTemplate(job.version?.payload, template?.id));
  const high = openJobs.filter(job => job.score >= 85 && !job.conflicts.length);
  const saved = jobs.filter(job => job.status === "saved");
  const stats = [
    { label: "Open matches", value: openJobs.length, note: "In your review queue", Icon: Compass, color: "mint", action: () => { navigate("opportunities"); setTab("All matches"); } },
    { label: "Resumes ready", value: ready.length, note: "Ready for your review", Icon: FileText, color: "lilac", action: () => navigate("resumes") },
    { label: "High matches", value: high.length, note: "Match scores of 85% and up", Icon: Gauge, color: "peach", action: () => { navigate("opportunities"); setTab("High match"); } },
    { label: "Saved", value: saved.length, note: "Set aside for later", Icon: Bookmark, color: "sky", action: () => navigate("saved") },
  ];
  const candidates = view === "saved" ? saved : view === "applied" ? jobs.filter(job => job.status === "applied")
    : view === "resumes" ? jobs.filter(job => job.version && job.status !== "dismissed")
    : view === "opportunities" && tab === "Dismissed" ? jobs.filter(job => job.status === "dismissed") : openJobs;
  const recentCutoff = clock - 7 * 86_400_000;
  const filtered = candidates.filter(job => (!query || `${job.title} ${job.company} ${job.location}`.toLowerCase().includes(query.toLowerCase())) &&
    (tab !== "High match" || job.score >= 85 && !job.conflicts.length) && (tab !== "Resume ready" || resumeUsesTemplate(job.version?.payload, template?.id)) &&
    (tab !== "New this week" || Date.parse(job.discovered_at) >= recentCutoff) &&
    (tab !== locationTab || preferredLocationScore(job.location, job.arrangement, locations) > 0))
    .sort((left, right) => view === "applied" ? (right.statusUpdatedAt ?? "").localeCompare(left.statusUpdatedAt ?? "") :
      sort === "score" ? right.score - left.score :
      (sort === "posted" ? (Date.parse(right.posted_at ?? "") || -Infinity) - (Date.parse(left.posted_at ?? "") || -Infinity) : 0) ||
      right.discovered_at.localeCompare(left.discovered_at));
  const displayJobs = view === "overview" ? filtered.slice(0, 6) : filtered;

  return <Theme accentColor="jade" grayColor="slate" radius="medium" appearance={dark ? "dark" : "light"}>
    <div className="workspace">
      <header className="topbar">
        <Button variant="ghost" className="brand" aria-label="Scout overview" onClick={() => navigate("overview")}><span className="brand-mark"><Compass width="24" height="24" /></span>Scout</Button>
        <nav className="desktop-nav" aria-label="Workspace">{mainNav.map(({id,label}) =>
          <Button key={id} variant="ghost" aria-current={view === id ? "page" : undefined} onClick={() => navigate(id)}>{label}</Button>)}</nav>
        <DropdownMenu.Root><DropdownMenu.Trigger><IconButton className="mobile-menu" variant="ghost" aria-label="Open navigation"><Menu /></IconButton></DropdownMenu.Trigger>
          <DropdownMenu.Content>{mainNav.map(({id,label}) => <DropdownMenu.Item key={id} onSelect={() => navigate(id)}>{label}</DropdownMenu.Item>)}</DropdownMenu.Content></DropdownMenu.Root>
        <div className="top-actions">
          <IconButton variant="ghost" className="icon-button" aria-label={dark ? "Use light mode" : "Use dark mode"} onClick={theme}>{dark ? <Sun width={19} height={19} /> : <Moon width={18} height={18} />}</IconButton>
          <Popover.Root open={showNotices} onOpenChange={setShowNotices}><Popover.Trigger>
            <IconButton variant="ghost" className="icon-button notification-button" aria-label={`Notifications, ${unread} unread`} aria-expanded={showNotices}><Bell width={19} height={19} />{unread > 0 && <i />}</IconButton>
            </Popover.Trigger><Popover.Content className="notification-pop" align="end" width="320px">
              <div className="notification-heading"><h2>Notifications</h2>{unread > 0 && <Button variant="ghost" className="text-button" onClick={() => {
                if (demo) setDemoRead(true);
                else transition(async () => { const result = await clearNotifications(); if (result.error) setMessage(result.error); else router.refresh(); });
              }}>Mark all read</Button>}</div>
              {notices.length ? notices.map(notice => <Button variant="ghost" key={notice.id} className="notice" onClick={() => { setSelection(notice.job_id); setShowNotices(false); }}>
                <b>{notice.message}</b><small>{age(notice.created_at, clock)}</small>
              </Button>) : <p>No notifications yet.</p>}
            </Popover.Content></Popover.Root>
          <IconButton variant="ghost" aria-label="Profile and settings" onClick={() => navigate("profile")}><UserRound /></IconButton>
          {!demo && <form action={signOut}><IconButton type="submit" variant="ghost" className="icon-button" aria-label="Sign out"><LogOut width={18} height={18} /></IconButton></form>}
        </div>
      </header>
      <main className="content">
        {message && <div className="feedback" role="status">{message}<IconButton variant="ghost" className="icon-button" onClick={() => setMessage("")} aria-label="Dismiss message"><X width={16} height={16} /></IconButton></div>}
        {view === "profile" ? <ProfileForm profile={currentProfile} template={template} templateError={templateError} demo={demo} onboarding={onboarding} onSaved={updated => {
          if (demo) setDemoProfile(updated); else router.refresh();
        }} /> : <>
          <div className="page-heading overview-heading">
            <div>
              <h1>{view === "overview" ? (firstName ? `Welcome back, ${firstName}.` : "Your internship workspace") : names[view]}</h1>
              <p>{view === "overview" ? "Review the internships and resumes Scout has prepared for you." :
                view === "resumes" ? "Review, edit, and download your tailored resumes." :
                view === "applied" ? "Keep track of the opportunities you’ve applied to." : "Review matches and manage the opportunities you want to pursue."}</p></div>
            <Button className="secondary settings-button" onClick={() => navigate("profile")}><SlidersHorizontal width={16} height={16} /> Search preferences</Button>
          </div>
          {view === "overview" && <section aria-label="Workspace summary" className="metrics">
            {stats.map(({ label, value, note, Icon, color, action }) => <Card asChild key={label}><button type="button" className="metric" onClick={action}>
              <div className="metric-top"><span className={`stat-icon ${color}`}><Icon width={19} height={19} /></span><ArrowUpRight width={17} height={17} className="metric-arrow" /></div>
              <div className="metric-value">{value}</div><b>{label}</b><small>{note}</small>
            </button></Card>)}
          </section>}
          <div className={`main-grid ${view === "overview" ? "" : "full-grid"}`}>
            <section className="opportunities">
              {view === "overview" && <div className="section-heading"><div><h2>Matched opportunities</h2>
                <p>Internships ranked against your profile.</p></div>
                <Button variant="ghost" className="text-button view-all" onClick={() => { navigate("opportunities"); setTab("All matches"); }}>View all <ArrowRight width={15} height={15} /></Button>
              </div>}
              <Card className="jobs-panel">
                <div className="job-toolbar">
                  <TabNav.Root className="filter-tabs" aria-label="Opportunity filters">{availableTabs.map(item =>
                    <TabNav.Link asChild active={tab === item} key={item}><button type="button" onClick={() => setTab(item)}>{item}</button></TabNav.Link>)}</TabNav.Root>
                  <div className="job-tools">
                    <IconButton variant="ghost" className="icon-button search-button" aria-label="Search opportunities" aria-expanded={search} onClick={() => { setSearch(!search); if (search) setQuery(""); }}><Search width={17} height={17} /></IconButton>
                    {view !== "applied" && <Select.Root value={sort} onValueChange={setSort}><Select.Trigger aria-label="Sort opportunities" /><Select.Content><Select.Item value="score">Best match</Select.Item><Select.Item value="posted">Recently posted</Select.Item><Select.Item value="recent">Recently discovered</Select.Item></Select.Content></Select.Root>}
                  </div>
                </div>
                {search && <div className="inline-search"><Search width={17} height={17} /><TextField.Root aria-label="Search opportunities" autoFocus placeholder="Search role, company, or location" value={query} onChange={event => setQuery(event.target.value)} /></div>}
                {displayJobs.length ? <div className="job-list">
                  {displayJobs.map(job => <article key={job.id} className="job-row">
                    <CompanyMark company={job.company} />
                    <Button variant="ghost" className="job-name" onClick={() => { setMessage(""); setSelection(job.id); }}>
                      <b>{job.title}</b><span>{job.company}<i />{job.location}</span>
                      <small>{view === "applied" && job.statusUpdatedAt ? `Applied ${date(job.statusUpdatedAt)}` : [arrangementName(job.arrangement), (sort === "posted" ? (job.posted_at ? `Posted ${date(job.posted_at)}` : "Posting date unavailable") : `Discovered ${date(job.discovered_at)}`)].filter(Boolean).join(" · ")}</small>
                    </Button>
                    <StatusBadge color="gray" className={`score ${job.score >= 85 ? "high" : ""}`}>{job.score}%</StatusBadge>
                    <Badge job={job} template={template} />
                    <IconButton variant="ghost" className={`icon-button row-save ${job.status === "saved" ? "is-saved" : ""}`} aria-label={job.status === "saved" ? "Remove saved opportunity" : "Save opportunity"}
                      disabled={pending || job.status === "applied" || job.status === "dismissed"} onClick={() => updateStatus(job.id, job.status === "saved" ? "review" : "saved")}><Bookmark width={17} height={17} /></IconButton>
                  </article>)}
                </div> : <div className="empty"><Compass width={26} height={26} />
                  <h3>{query ? "No matching results" : tab === locationTab ? "No listings in your preferred locations yet" : "No opportunities here yet"}</h3>
                  <p>{query ? "Try another role, company, or location." : tab === locationTab ? "Scout will show listings here when a configured career board posts a matching location." : "Opportunities will appear here as soon as they meet this filter."}</p>
                  {tab === locationTab && <Button variant="ghost" className="text-button" onClick={() => { setQuery(""); setTab("All matches"); }}>Browse all matches</Button>}
                </div>}
              </Card>
            </section>
            {view === "overview" && <aside className="feed">
              <div className="agent-card">
                <div className="orbit" aria-hidden="true"><i /><i /><i /></div>
                <div className="agent-icon"><Radar width={23} height={23} /></div>
                <div className="agent-status"><i />{currentProfile.preferences.paused ? "PAUSED" : demo ? "DEMO" : "ENABLED"}</div>
                <h2>Background search</h2>
                <p>{currentProfile.preferences.paused ? "Resume matching and tailoring from your profile settings." : "Scout checks career boards and prepares resumes while you’re away."}</p>
                <Button onClick={() => navigate("profile")}>Manage automation <ArrowRight width={15} height={15} /></Button>
              </div>
              <Card className="activity-panel">
                <div className="activity-heading"><h2>Recent activity</h2><Activity width={18} height={18} /></div>
                {activity.length ? activity.slice(0, 5).map(item => {
                  const Icon = item.task === "resume" ? FileText : item.task === "discover" ? Radar : Sparkles;
                  return <div className="activity-row" key={item.id}><span><Icon width={16} height={16} /></span><div><b>{item.detail ?? item.task}</b><small>{age(item.created_at, clock)}</small></div></div>;
                }) : <p className="activity-empty">Background updates will appear here.</p>}
              </Card>
            </aside>}
          </div>
        </>}
      </main>
    </div>
    {activeJob && <JobDialog key={activeJob.id} job={activeJob} template={template} templateError={templateError} demo={demo} pending={pending} onClose={() => setSelection(undefined)}
      onProfile={() => { setSelection(undefined); navigate("profile"); }}
      statusFeedback={message} onStatus={status => updateStatus(activeJob.id, status)} onRefresh={() => router.refresh()}
      onDemoEdit={resume => setDemoJobs(items => items.map(item => item.id === activeJob.id && item.version
        ? { ...item, version: { ...item.version, payload: resume } } : item))} />}
  </Theme>;
}

function JobDialog({ job, template, templateError, demo, pending, statusFeedback, onClose, onProfile, onStatus, onRefresh, onDemoEdit }: {
  job: Opportunity; template?: ResumeTemplateSummary | null; templateError?: string;
  demo: boolean; pending: boolean; statusFeedback: string; onClose: () => void; onProfile: () => void; onStatus: (status: Opportunity["status"]) => void;
  onRefresh: () => void; onDemoEdit: (resume: Resume) => void;
}) {
  const [mode, setMode] = useState<"job" | "resume" | "edit">("job");
  const [feedback, setFeedback] = useState("");
  const [working, run] = useTransition();
  const version = !templateError && resumeUsesTemplate(job.version?.payload, template?.id) ? job.version : undefined;
  const usesTemplate = Boolean(version?.payload.template);
  const [draft, setDraft] = useState<Resume["sections"]>(version?.payload.sections ?? []);
  const move = <T,>(items: T[], from: number, to: number) => {
    const copy = [...items];
    const [value] = copy.splice(from, 1);
    copy.splice(to, 0, value);
    return copy;
  };
  const demoParams = demo && version ? `&selection=${encodeURIComponent(JSON.stringify(version.payload.sections.map(section => ({ kind: section.kind, ids: section.items.map(item => item.id) }))))}` : "";
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose(); }}><Dialog.Content className="job-dialog" maxWidth="760px" aria-describedby={undefined}>
    <div className="dialog-head">
      <div className="dialog-company"><CompanyMark company={job.company} /><div><b>{job.company}</b><small><MapPin width={13} height={13} /> {job.location}</small></div></div>
      <IconButton variant="ghost" className="icon-button" aria-label="Close job details" onClick={onClose}><X width={22} height={22} /></IconButton>
    </div>
    <div className="dialog-body">
      <Dialog.Title>{job.title}</Dialog.Title>
      <div className="dialog-meta"><span className="score high">{job.score}% match</span><Badge job={job} template={template} /><span>Discovered {date(job.discovered_at)}</span>
        {job.posted_at && <span>Posted {date(job.posted_at)}</span>}{job.deadline && <span>Apply by {date(job.deadline)}</span>}
        {arrangementName(job.arrangement) && <span>{arrangementName(job.arrangement)}</span>}</div>
      <TabNav.Root className="dialog-tabs" aria-label="Opportunity details">
        <TabNav.Link asChild active={mode === "job"}><button onClick={() => setMode("job")}>Job details</button></TabNav.Link>
        <TabNav.Link asChild active={mode !== "job"}><button onClick={() => setMode("resume")}>Tailored resume</button></TabNav.Link>
      </TabNav.Root>
      {(feedback || statusFeedback) && <p role="status" className="feedback">{feedback || statusFeedback}</p>}
      {mode === "job" ? <>
        {job.verifiedAt && <p>Employer board · {job.sourceLabel} · Last checked {new Date(job.verifiedAt).toLocaleString()}</p>}
        <section className="match-detail"><h3><Sparkles width={17} height={17} /> Why you matched</h3><ul>{job.explanation.map(text => <li key={text}>{text}</li>)}</ul></section>
        {job.conflicts.length > 0 && <section><h3>Eligibility conflicts</h3><ul>{job.conflicts.map(text => <li key={text}>{text}</li>)}</ul></section>}
        {job.gaps.length > 0 && <section><h3>Score deductions and qualifications to verify</h3><ul>{job.gaps.map(text => <li key={text}>{text}</li>)}</ul></section>}
        {job.required.length > 0 && <section><h3>Required qualifications</h3><ul>{job.required.map((text, index) => <li key={index}>{text}</li>)}</ul></section>}
        {job.preferred.length > 0 && <section><h3>Preferred qualifications</h3><ul>{job.preferred.map((text, index) => <li key={index}>{text}</li>)}</ul></section>}
        <section><h3>Job description</h3><p className="description">{job.description}</p></section>
      </> : mode === "edit" && version ? <section>
        <Button variant="ghost" className="text-button" onClick={() => setMode("resume")}><ArrowLeft width={15} height={15} /> Back to preview</Button>
        <p>{usesTemplate ? "Reorder or remove profile additions. Your uploaded resume stays intact." :
          "Reorder or remove items. To change a claim, update your profile and generate a new version."}</p>
        {draft.map((section, sectionIndex) => <div className="edit-section" key={section.kind}>
          <div className="edit-heading"><h3>{sections[section.kind]}</h3>
            <IconButton variant="ghost" className="icon-button" aria-label="Move section up" disabled={!sectionIndex} onClick={() => setDraft(move(draft, sectionIndex, sectionIndex - 1))}><ArrowUp width={16} height={16} /></IconButton>
            <IconButton variant="ghost" className="icon-button" aria-label="Move section down" disabled={sectionIndex === draft.length - 1} onClick={() => setDraft(move(draft, sectionIndex, sectionIndex + 1))}><ArrowDown width={16} height={16} /></IconButton>
          </div>
          {section.items.map((item, index) => <div className="edit-item" key={item.id}><span>{item.text}</span>
            <IconButton variant="ghost" className="icon-button" aria-label="Move item up" disabled={!index} onClick={() => setDraft(draft.map(value => value.kind === section.kind ? { ...value, items: move(value.items, index, index - 1) } : value))}><ArrowUp width={15} height={15} /></IconButton>
            <IconButton variant="ghost" className="icon-button" aria-label="Move item down" disabled={index === section.items.length - 1} onClick={() => setDraft(draft.map(value => value.kind === section.kind ? { ...value, items: move(value.items, index, index + 1) } : value))}><ArrowDown width={15} height={15} /></IconButton>
            <IconButton variant="ghost" className="icon-button" aria-label="Remove item" onClick={() => setDraft(draft.map(value => value.kind === section.kind ? { ...value, items: value.items.filter(line => line.id !== item.id) } : value).filter(value => value.items.length))}><X width={15} height={15} /></IconButton>
          </div>)}
        </div>)}
        <Button className="primary" disabled={working || (!usesTemplate && !draft.length)} onClick={() => run(async () => {
          const selection = draft.map(section => ({ kind: section.kind, ids: section.items.map(item => item.id) }));
          try {
            if (demo) onDemoEdit(editResume(version.payload, selection));
            else {
              const result = await saveResume(job.id, version.id, selection);
              if (result.error) { setFeedback(result.error); return; }
              onRefresh();
            }
            setFeedback("Resume changes saved."); setMode("resume");
          } catch { setFeedback("Could not save your changes."); }
        })}><Check width={16} height={16} /> Save version</Button>
      </section> : <>
        {templateError && <p className="feedback" role="status">{templateError}</p>}
        {!demo && !template && !templateError && !usesTemplate && <div className="resume-source-notice">
          <p>{version ? "This older version was built from profile entries." : "Add your original resume to preserve its layout."}</p>
          <Button variant="ghost" className="text-button" onClick={onProfile}>Upload original PDF</Button>
        </div>}
        {template && <p className="resume-source-notice">Active template <b>{template.filename}</b></p>}
        {version ? <>
          <div className="button-row resume-actions">
            <Button asChild className="primary"><a href={`/api/resume?version=${version.id}${demoParams}`}><Download width={16} height={16} /> Download PDF</a></Button>
            {(!usesTemplate || version.payload.sections.length > 0) && <Button variant="surface" className="secondary" onClick={() => {
              setDraft(version.payload.sections);
              setMode("edit");
            }}>{usesTemplate ? "Edit additions" : "Edit resume"}</Button>}
          </div>
          {usesTemplate ? <div className="resume-template-preview">
            <p>{version.payload.template?.changed === false ? "Original PDF · No supported layout edit was found for this role" : version.payload.template?.changed ? "Tailored in your original typeface" : version.payload.sections.length ? "Uploaded resume with profile additions" : "Original uploaded PDF"}</p>
            <iframe title="Tailored resume PDF preview" src={`/api/resume?version=${version.id}&inline=1`} />
          </div> : <div className="resume-paper"><h3>{version.payload.identity.full_name}</h3>
            <p>{Object.entries(version.payload.identity).filter(([key, value]) => key !== "full_name" && value).map(([, value]) => value).join(" · ")}</p>
            {version.payload.sections.map(section => <section key={section.kind}><h4>{sections[section.kind]}</h4><ul>{section.items.map(item => <li key={item.id}>{item.text}</li>)}</ul></section>)}
          </div>}
        </> : <div className="empty"><FileText width={26} height={26} />
          <h3>{template ? "Create a version from your uploaded PDF" : "Resume awaiting generation"}</h3>
          <p>{job.conflicts.length ? "Review the eligibility conflicts in the job details." :
            template ? "You’ll be able to preview and download the new version here." : "A tailored resume will appear here when processing finishes."}</p>
        </div>}
        {!demo && !templateError && <Button className={version ? "secondary" : "primary"}
          disabled={working || job.closed || job.conflicts.length > 0 || (!template && ["generating", "queued"].includes(job.resumeStatus ?? ""))}
          onClick={() => run(async () => {
            try {
              const result = await requestResume(job.id);
              setFeedback(result.error ?? result.message ?? "Resume updated.");
              onRefresh();
            } catch { setFeedback("The resume could not be generated."); }
          })}>{working ? "Preparing resume…" : template ? (version ? "Regenerate from uploaded PDF" : "Create from uploaded PDF") :
            version ? "Regenerate from profile" : "Queue resume from profile"}</Button>}
      </>}
    </div>
    <div className="dialog-footer">
      {job.status === "dismissed"
        ? <Button variant="surface" className="secondary" disabled={pending} onClick={() => onStatus("review")}>Restore to review</Button>
        : job.status === "applied"
          ? <Button variant="surface" className="secondary" disabled={pending} onClick={() => onStatus("review")}>Move to review</Button>
          : <><Button variant="surface" className="secondary" disabled={pending} onClick={() => onStatus(job.status === "saved" ? "review" : "saved")}><Bookmark width={15} height={15} />{job.status === "saved" ? "Unsave" : "Save"}</Button>
            <Button variant="ghost" className="text-button" disabled={pending} onClick={() => onStatus("dismissed")}>Dismiss</Button>
            <Button variant="surface" className="secondary" disabled={pending} onClick={() => onStatus("applied")}><Check width={15} height={15} /> Mark applied</Button></>}
      {!demo && !job.closed && <Button asChild className="primary"><a href={job.canonical_url} target="_blank" rel="noopener noreferrer">Original listing <ArrowUpRight width={16} height={16} /></a></Button>}
    </div>
  </Dialog.Content></Dialog.Root>;
}
