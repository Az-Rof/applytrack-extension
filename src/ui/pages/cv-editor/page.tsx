"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { request } from "@/ui/data";
import { ReviewPanel } from "./review-panel";
import {
  Plus, Printer, Save, Trash2, UserRound, BriefcaseBusiness, FileUp,
  GraduationCap, Sparkles, LoaderCircle, Check,
} from "lucide-react";

export type CvTemplate = "classic" | "compact";

export type CvExperience = {
  id: string;
  jobTitle: string;
  company: string;
  location: string;
  startDate: string;
  endDate: string;
  current: boolean;
  description: string;
};

export type CvEducation = {
  id: string;
  institution: string;
  degree: string;
  location: string;
  startDate: string;
  endDate: string;
  details: string;
};

/** Stored encrypted by the background vault. This component never writes CV data to browser storage. */
export type CvDraft = {
  template: CvTemplate;
  contact: {
    fullName: string;
    email: string;
    phone: string;
    location: string;
    linkedin: string;
    github: string;
    website: string;
  };
  summary: string;
  experience: CvExperience[];
  education: CvEducation[];
  skills: string;
  certifications: string;
  projects: string;
  languages: string;
  volunteer: string;
};

const blankDraft = (): CvDraft => ({
  template: "classic",
  contact: { fullName: "", email: "", phone: "", location: "", linkedin: "", github: "", website: "" },
  summary: "", experience: [], education: [], skills: "", certifications: "",
  projects: "", languages: "", volunteer: "",
});

const makeId = () => crypto.randomUUID();
const inputClass = "cv-input";
const labelClass = "cv-label";

function normalizeDraft(value: Partial<CvDraft> | null | undefined): CvDraft {
  const empty = blankDraft();
  return {
    ...empty,
    ...value,
    template: value?.template === "compact" ? "compact" : "classic",
    contact: { ...empty.contact, ...(value?.contact ?? {}) },
    experience: Array.isArray(value?.experience) ? value.experience : [],
    education: Array.isArray(value?.education) ? value.education : [],
  };
}

function lines(value: string) {
  return value.split(/\r?\n/).map((item) => item.trim().replace(/^[-•*]\s*/, "")).filter(Boolean);
}

function Field({ label, value, onChange, placeholder, type = "text", maxLength = 300 }: {
  label: string; value: string; onChange: (value: string) => void; placeholder?: string; type?: string; maxLength?: number;
}) {
  return <label className={labelClass}>{label}<input className={inputClass} type={type} maxLength={maxLength} value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} /></label>;
}

function TextField({ label, value, onChange, placeholder, rows = 4, maxLength = 5000 }: {
  label: string; value: string; onChange: (value: string) => void; placeholder?: string; rows?: number; maxLength?: number;
}) {
  return <label className={labelClass}>{label}<textarea className={`${inputClass} min-h-24 resize-y`} rows={rows} maxLength={maxLength} value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} /></label>;
}

export default function CvEditorPage() {
  const [draft, setDraft] = useState<CvDraft>(blankDraft);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [uploadMessage, setUploadMessage] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    request<{ draft: CvDraft | null; revision: number }>("read-cv-draft")
      .then((result) => {
        if (!active) return;
        if (result.draft) setDraft(normalizeDraft(result.draft));
        setRevision(result.revision ?? 0);
      })
      .catch((error: unknown) => { if (active) setLoadError(error instanceof Error ? error.message : "Could not load the saved CV draft."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const setContact = (key: keyof CvDraft["contact"], value: string) => {
    setDraft((current) => ({ ...current, contact: { ...current.contact, [key]: value } }));
    setSaved(false);
  };
  const updateExperience = (id: string, patch: Partial<CvExperience>) => {
    setDraft((current) => ({ ...current, experience: current.experience.map((item) => item.id === id ? { ...item, ...patch } : item) }));
    setSaved(false);
  };
  const updateEducation = (id: string, patch: Partial<CvEducation>) => {
    setDraft((current) => ({ ...current, education: current.education.map((item) => item.id === id ? { ...item, ...patch } : item) }));
    setSaved(false);
  };
  const change = (key: keyof CvDraft, value: string) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setSaved(false);
  };
  const addExperience = () => { setDraft((current) => ({ ...current, experience: [...current.experience, { id: makeId(), jobTitle: "", company: "", location: "", startDate: "", endDate: "", current: false, description: "" }] })); setSaved(false); };
  const addEducation = () => { setDraft((current) => ({ ...current, education: [...current.education, { id: makeId(), institution: "", degree: "", location: "", startDate: "", endDate: "", details: "" }] })); setSaved(false); };

  const saveDraft = async () => {
    setSaving(true); setSaveError("");
    try {
      const result = await request<{ revision: number }>("save-cv-draft", { draft, revision });
      setRevision(result.revision); setSaved(true);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Could not save the CV draft.");
    } finally { setSaving(false); }
  };

  const clearDraft = async () => {
    if (!window.confirm("Delete the saved CV draft from your encrypted local vault? This cannot be undone.")) return;
    setUploadMessage("");
    setSaving(true); setSaveError("");
    try {
      const result = await request<{ revision: number }>("save-cv-draft", { draft: null, revision });
      setRevision(result.revision); setDraft(blankDraft()); setSaved(false);
      setReviewOpen(false);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Could not clear the saved CV draft.");
    } finally { setSaving(false); }
  };

  const uploadCv = async (file: File) => {
    setUploading(true);
    setUploadMessage("");
    setSaveError("");
    try {
      const { importCv } = await import("./import-cv");
      const imported = await importCv(file, draft.template);
      if (renderCv(draft) && !window.confirm("Replace the current CV editor contents with the uploaded CV?")) return;
      setDraft(imported);
      setSaved(false);
      setReviewOpen(false);
      setUploadMessage("CV imported into the editor. Review it, then save your draft.");
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Could not import this CV.");
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  const documentContent = renderCv(draft);

  return (
    <main className="cv-editor mx-auto max-w-[1440px] space-y-5 pb-8">
      <style>{`
        .cv-input{display:block;width:100%;margin-top:.4rem;border:1px solid #dbe2ee;border-radius:.65rem;background:#fff;padding:.65rem .75rem;color:#182235;font-size:.82rem;line-height:1.45;outline:none;transition:border-color .15s,box-shadow .15s}
        .cv-input:focus{border-color:#625cf6;box-shadow:0 0 0 3px rgba(98,92,246,.12)}
        .cv-input::placeholder{color:#9aa7ba}
        .cv-label{display:block;color:#52627a;font-size:.72rem;font-weight:600}
        #cv-print-portal{display:none}
        .dark .cv-input{border-color:#394357;background:#171c26;color:#e6eaf1}
        .dark .cv-input::placeholder{color:#7d899c}
        @media print{
          @page{size:A4;margin:14mm}
          html,body{height:auto!important;overflow:visible!important;background:#fff!important}
          body:has(> #cv-print-portal) > *:not(#cv-print-portal){display:none!important}
          #cv-print-portal{display:block!important}
          #cv-print-portal *{color:#111!important}
          #cv-print-portal .cv-print-muted{color:#444!important}
          #cv-print-portal h2,#cv-print-portal h3{break-after:avoid}
          #cv-print-portal .cv-print-entry{break-inside:avoid}
        }
      `}</style>

      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-[#1C1C1C] dark:text-white">ATS CV editor</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-500 dark:text-zinc-400">Edit your CV and export it as a single-column PDF with selectable text.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input ref={fileInput} type="file" accept=".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain" className="hidden" disabled={loading || saving || uploading} onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            if (file) void uploadCv(file);
          }} />
          <button type="button" onClick={() => fileInput.current?.click()} disabled={loading || saving || uploading} className="inline-flex h-10 items-center gap-2 rounded-xl border border-indigo-200 bg-white px-3.5 text-sm font-semibold text-indigo-700 shadow-sm hover:bg-indigo-50 disabled:opacity-50 dark:border-indigo-400/20 dark:bg-white/[.04] dark:text-indigo-200"><FileUp className="h-4 w-4" />{uploading ? "Importing CV…" : "Upload CV"}</button>
          <button type="button" aria-expanded={reviewOpen} onClick={() => setReviewOpen((open) => !open)} disabled={loading || saving || uploading} className="inline-flex h-10 items-center gap-2 rounded-xl border border-indigo-200 bg-white px-3.5 text-sm font-semibold text-indigo-700 shadow-sm hover:bg-indigo-50 disabled:opacity-50 dark:border-indigo-400/20 dark:bg-white/[.04] dark:text-indigo-200"><Sparkles className="h-4 w-4" /> Review with AI</button>
          <button onClick={() => window.print()} disabled={!documentContent || loading || uploading} className="inline-flex h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-semibold text-slate-700 shadow-sm hover:bg-slate-50 disabled:opacity-50 dark:border-white/10 dark:bg-white/[.04] dark:text-zinc-200"><Printer className="h-4 w-4" /> Save as PDF</button>
          <button onClick={saveDraft} disabled={saving || loading || uploading} className="inline-flex h-10 items-center gap-2 rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60">{saving ? <LoaderCircle className="h-4 w-4 animate-spin" /> : saved ? <Check className="h-4 w-4" /> : <Save className="h-4 w-4" />}{saving ? "Saving…" : saved ? "Draft saved" : "Save draft"}</button>
          <button onClick={clearDraft} disabled={saving || loading || uploading} className="inline-flex h-10 items-center gap-2 rounded-xl border border-rose-200 bg-white px-3 text-sm font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-500/20 dark:bg-white/[.04] dark:text-rose-300"><Trash2 className="h-4 w-4" /> Clear draft</button>
        </div>
      </header>

      {loadError && <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-200">Saved draft could not be loaded: {loadError} You can still edit and save a new draft.</div>}
      {saveError && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-500/20 dark:bg-rose-500/10 dark:text-rose-200">{saveError}</div>}
      {uploadMessage && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-500/20 dark:bg-emerald-500/10 dark:text-emerald-200">{uploadMessage}</div>}
      {loading && <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-500 dark:border-white/10 dark:bg-white/[.03] dark:text-zinc-400"><LoaderCircle className="h-4 w-4 animate-spin" />Loading your encrypted CV draft…</div>}

      {reviewOpen && (
        <ReviewPanel draft={draft} editorBusy={saving || uploading} onClose={() => setReviewOpen(false)} onApply={(section, text, experienceId) => {
          if (section === "experience" && experienceId) updateExperience(experienceId, { description: text });
          else if (section === "summary" || section === "skills") change(section, text);
          setReviewOpen(false);
        }} />
      )}
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(380px,.9fr)_minmax(540px,1.1fr)]">
        <fieldset aria-label="CV sections" disabled={loading || saving || uploading} className="min-w-0 space-y-4">
          <section className="card p-4 sm:p-5">
            <div className="mb-4 flex items-center gap-2"><span className="cv-icon"><UserRound className="h-4 w-4" /></span><div><h2 className="text-sm font-bold text-slate-800 dark:text-zinc-100">Template and contact</h2><p className="text-xs text-slate-500 dark:text-zinc-400">Start with a layout and add your own information.</p></div></div>
            <div className="mb-4 grid grid-cols-2 gap-2">
              {(["classic", "compact"] as const).map((template) => <button key={template} onClick={() => { setDraft((current) => ({ ...current, template })); setSaved(false); }} aria-pressed={draft.template === template} className={`rounded-xl border p-3 text-left transition ${draft.template === template ? "border-indigo-400 bg-indigo-50/70 ring-1 ring-indigo-200 dark:border-indigo-400/60 dark:bg-indigo-500/10 dark:ring-indigo-500/20" : "border-slate-200 hover:border-slate-300 dark:border-white/10 dark:hover:border-white/20"}`}><span className="block text-xs font-bold capitalize text-slate-800 dark:text-zinc-100">{template}</span><span className="mt-1 block text-[11px] leading-relaxed text-slate-500 dark:text-zinc-400">{template === "classic" ? "Roomy headings and balanced spacing" : "Tighter spacing for a concise one-page CV"}</span></button>)}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Full name" value={draft.contact.fullName} onChange={(v) => setContact("fullName", v)} placeholder="Your name" />
              <Field label="Email" type="email" value={draft.contact.email} onChange={(v) => setContact("email", v)} placeholder="you@example.com" />
              <Field label="Phone" value={draft.contact.phone} onChange={(v) => setContact("phone", v)} placeholder="+62 …" />
              <Field label="Location" value={draft.contact.location} onChange={(v) => setContact("location", v)} placeholder="City, Country" />
              <Field label="LinkedIn" value={draft.contact.linkedin} onChange={(v) => setContact("linkedin", v)} placeholder="linkedin.com/in/yourname" />
              <Field label="GitHub" value={draft.contact.github} onChange={(v) => setContact("github", v)} placeholder="github.com/yourname" />
              <Field label="Portfolio / website" value={draft.contact.website} onChange={(v) => setContact("website", v)} placeholder="yourportfolio.com" />
            </div>
          </section>

          <section className="card space-y-3 p-4 sm:p-5"><div className="flex items-center gap-2"><span className="cv-icon"><Sparkles className="h-4 w-4" /></span><div><h2 className="text-sm font-bold text-slate-800 dark:text-zinc-100">Professional summary</h2><p className="text-xs text-slate-500 dark:text-zinc-400">A short introduction tailored to the role you want.</p></div></div><TextField label="Summary" value={draft.summary} onChange={(v) => change("summary", v)} rows={5} placeholder="Describe your experience, strengths, and the work you want to do." /></section>

          <section className="card p-4 sm:p-5">
            <div className="mb-4 flex items-center justify-between gap-3"><div className="flex items-center gap-2"><span className="cv-icon"><BriefcaseBusiness className="h-4 w-4" /></span><div><h2 className="text-sm font-bold text-slate-800 dark:text-zinc-100">Experience</h2><p className="text-xs text-slate-500 dark:text-zinc-400">Use one achievement or responsibility per line.</p></div></div><button disabled={draft.experience.length >= 30} onClick={addExperience} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-white/10 dark:text-zinc-200 dark:hover:bg-white/5"><Plus className="h-3.5 w-3.5" /> Add</button></div>
            {draft.experience.length === 0 && <p className="rounded-lg bg-slate-50 px-3 py-3 text-xs text-slate-500 dark:bg-white/[.03] dark:text-zinc-400">No experience added yet. Include internships, projects, or relevant work.</p>}
            <div className="space-y-4">{draft.experience.map((item, index) => <div key={item.id} className="space-y-3 border-t border-slate-100 pt-4 first:border-0 first:pt-0 dark:border-white/10"><div className="flex items-center justify-between"><span className="text-xs font-bold text-slate-600 dark:text-zinc-300">Position {index + 1}</span><button aria-label={`Remove position ${index + 1}`} onClick={() => { setDraft((current) => ({ ...current, experience: current.experience.filter((x) => x.id !== item.id) })); setSaved(false); }} className="rounded p-1 text-slate-400 hover:text-rose-600"><Trash2 className="h-4 w-4" /></button></div><div className="grid gap-3 sm:grid-cols-2"><Field label="Job title" value={item.jobTitle} onChange={(v) => updateExperience(item.id, { jobTitle: v })} placeholder="Role" /><Field label="Company" value={item.company} onChange={(v) => updateExperience(item.id, { company: v })} placeholder="Organization" /><Field label="Location" value={item.location} onChange={(v) => updateExperience(item.id, { location: v })} placeholder="City or Remote" /><div className="grid grid-cols-2 gap-2"><Field label="Start" value={item.startDate} onChange={(v) => updateExperience(item.id, { startDate: v })} placeholder="Jan 2024" /><Field label="End" value={item.current ? "" : item.endDate} onChange={(v) => updateExperience(item.id, { endDate: v })} placeholder="Present" /></div></div><label className="flex items-center gap-2 text-xs text-slate-600 dark:text-zinc-300"><input type="checkbox" checked={item.current} onChange={(e) => updateExperience(item.id, { current: e.target.checked, endDate: e.target.checked ? "" : item.endDate })} className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" /> I currently work here</label><TextField label="Achievements and responsibilities" value={item.description} onChange={(v) => updateExperience(item.id, { description: v })} rows={4} placeholder="Improved …\nBuilt …\nManaged …" /></div>)}</div>
          </section>

          <section className="card p-4 sm:p-5">
            <div className="mb-4 flex items-center justify-between gap-3"><div className="flex items-center gap-2"><span className="cv-icon"><GraduationCap className="h-4 w-4" /></span><div><h2 className="text-sm font-bold text-slate-800 dark:text-zinc-100">Education</h2><p className="text-xs text-slate-500 dark:text-zinc-400">Add degrees, courses, or relevant training.</p></div></div><button disabled={draft.education.length >= 30} onClick={addEducation} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-white/10 dark:text-zinc-200 dark:hover:bg-white/5"><Plus className="h-3.5 w-3.5" /> Add</button></div>
            {draft.education.length === 0 && <p className="rounded-lg bg-slate-50 px-3 py-3 text-xs text-slate-500 dark:bg-white/[.03] dark:text-zinc-400">No education added yet.</p>}
            <div className="space-y-4">{draft.education.map((item, index) => <div key={item.id} className="space-y-3 border-t border-slate-100 pt-4 first:border-0 first:pt-0 dark:border-white/10"><div className="flex items-center justify-between"><span className="text-xs font-bold text-slate-600 dark:text-zinc-300">Education {index + 1}</span><button aria-label={`Remove education ${index + 1}`} onClick={() => { setDraft((current) => ({ ...current, education: current.education.filter((x) => x.id !== item.id) })); setSaved(false); }} className="rounded p-1 text-slate-400 hover:text-rose-600"><Trash2 className="h-4 w-4" /></button></div><div className="grid gap-3 sm:grid-cols-2"><Field label="Institution" value={item.institution} onChange={(v) => updateEducation(item.id, { institution: v })} placeholder="School or institution" /><Field label="Degree / program" value={item.degree} onChange={(v) => updateEducation(item.id, { degree: v })} placeholder="Degree, major, or course" /><Field label="Location" value={item.location} onChange={(v) => updateEducation(item.id, { location: v })} placeholder="City" /><div className="grid grid-cols-2 gap-2"><Field label="Start" value={item.startDate} onChange={(v) => updateEducation(item.id, { startDate: v })} placeholder="2021" /><Field label="End" value={item.endDate} onChange={(v) => updateEducation(item.id, { endDate: v })} placeholder="2025" /></div></div><TextField label="Details (optional)" value={item.details} onChange={(v) => updateEducation(item.id, { details: v })} rows={2} placeholder="Honors, relevant coursework, or achievements" /></div>)}</div>
          </section>

          <section className="card space-y-4 p-4 sm:p-5"><div><h2 className="text-sm font-bold text-slate-800 dark:text-zinc-100">Skills</h2><p className="text-xs text-slate-500 dark:text-zinc-400">Separate skills with commas or line breaks.</p></div><TextField label="Skills" value={draft.skills} onChange={(v) => change("skills", v)} rows={3} placeholder="Data analysis, SQL, communication" /></section>

          <details className="card p-4 sm:p-5"><summary className="cursor-pointer list-none text-sm font-bold text-slate-800 marker:content-none dark:text-zinc-100">Optional sections <span className="ml-1 text-xs font-normal text-slate-500">Certifications, projects, languages, volunteering</span></summary><div className="mt-4 space-y-4"><TextField label="Certifications" value={draft.certifications} onChange={(v) => change("certifications", v)} rows={2} placeholder="Certification — Issuer — Year" /><TextField label="Projects" value={draft.projects} onChange={(v) => change("projects", v)} rows={3} placeholder="Project name — what you built and the result" /><TextField label="Languages" value={draft.languages} onChange={(v) => change("languages", v)} rows={2} placeholder="English (Professional), Indonesian (Native)" /><TextField label="Volunteering" value={draft.volunteer} onChange={(v) => change("volunteer", v)} rows={2} placeholder="Organization — role — contribution" /></div></details>
          <p className="px-1 text-[11px] leading-relaxed text-slate-500 dark:text-zinc-400">Your CV is saved only when you select <strong>Save draft</strong>. ApplyTrack stores the saved draft in your encrypted local vault.</p>
        </fieldset>

        <section className="min-w-0 xl:sticky xl:top-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-sm font-bold text-slate-800 dark:text-zinc-100">Live preview</h2><p className="text-xs text-slate-500 dark:text-zinc-400">Selectable text · {draft.template === "classic" ? "Classic" : "Compact"} ATS layout</p></div></div>
          <article className={`mx-auto min-h-[720px] max-w-[850px] bg-white text-[#182235] shadow-[0_12px_45px_rgba(31,41,55,.12)] ring-1 ring-slate-200/80 ${draft.template === "compact" ? "px-6 py-8 sm:px-12" : "px-6 py-10 sm:px-14"}`}>
            {documentContent ?? (
              <div className="flex min-h-[650px] flex-col items-center justify-center px-4 text-center">
                <h3 className="text-sm font-semibold text-slate-800">Your CV preview will appear here</h3>
                <p className="mt-1 max-w-xs text-xs text-slate-500">Fill in a section to see your CV take shape.</p>
              </div>
            )}
          </article>
        </section>
      </div>
      {documentContent && createPortal(<div id="cv-print-portal">{documentContent}</div>, document.body)}
      <style>{`.cv-icon{display:flex;height:32px;width:32px;flex:none;align-items:center;justify-content:center;border-radius:10px;background:#eef2ff;color:#5148e5}.dark .cv-icon{background:rgba(99,102,241,.15);color:#a5b4fc}`}</style>
    </main>
  );
}

function renderCv(draft: CvDraft) {
  const compact = draft.template === "compact";
  const contactDetails = [
    draft.contact.email, draft.contact.phone, draft.contact.location, draft.contact.linkedin, draft.contact.github, draft.contact.website,
  ].map((value) => value.trim()).filter(Boolean);
  const fullName = draft.contact.fullName.trim();
  const summary = draft.summary.trim();
  const experience = draft.experience.filter(({ jobTitle, company, location, startDate, endDate, description }) =>
    [jobTitle, company, location, startDate, endDate, description].some((value) => value.trim()));
  const education = draft.education.filter(({ institution, degree, location, startDate, endDate, details }) =>
    [institution, degree, location, startDate, endDate, details].some((value) => value.trim()));
  const skills = lines(draft.skills);
  const moreSections = [
    ["Certifications", lines(draft.certifications)],
    ["Projects", lines(draft.projects)],
    ["Languages", lines(draft.languages)],
    ["Activities & Volunteering", lines(draft.volunteer)],
  ] as const;

  if (!fullName && !contactDetails.length && !summary && !experience.length && !education.length &&
    !skills.length && !moreSections.some(([, items]) => items.length)) return null;

  const spacing = compact ? "mt-3" : "mt-5";
  const heading = "mb-2 border-b border-slate-200 pb-1 text-xs font-bold text-slate-800";
  const copy = "text-xs leading-relaxed text-slate-700";
  const dateStyle = "cv-print-muted text-xs text-slate-600";

  return (
    <div className="[overflow-wrap:anywhere]">
      {(fullName || contactDetails.length > 0) && (
        <header className={`border-b border-slate-300 ${compact ? "pb-3" : "pb-5"}`}>
          {fullName && <h1 className={`font-bold tracking-tight text-slate-950 ${compact ? "text-2xl" : "text-3xl"}`}>{fullName}</h1>}
          {contactDetails.length > 0 && <p className={`mt-2 ${dateStyle}`}>{contactDetails.join(" | ")}</p>}
        </header>
      )}
      {summary && (
        <section className={spacing}>
          <h2 className={heading}>Professional Summary</h2>
          <p className={`whitespace-pre-line ${copy}`}>{summary}</p>
        </section>
      )}
      {experience.length > 0 && (
        <section className={spacing}>
          <h2 className={heading}>Experience</h2>
          <div className={compact ? "space-y-2" : "space-y-4"}>
            {experience.map((item) => {
              const title = [item.jobTitle.trim(), item.company.trim()].filter(Boolean).join(" · ");
              const dates = [item.startDate.trim(), item.current ? "Present" : item.endDate.trim()].filter(Boolean).join(" – ");
              const achievements = lines(item.description);
              return (
                <div key={item.id} className="cv-print-entry">
                  {title && <h3 className="text-xs font-bold text-slate-900">{title}</h3>}
                  {(dates || item.location.trim()) && <p className={dateStyle}>{[dates, item.location.trim()].filter(Boolean).join(" | ")}</p>}
                  {achievements.length > 0 && (
                    <ul className={`mt-1 list-disc pl-4 ${copy}`}>
                      {achievements.map((line, index) => <li key={index}>{line}</li>)}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
      {education.length > 0 && (
        <section className={spacing}>
          <h2 className={heading}>Education</h2>
          <div className={compact ? "space-y-2" : "space-y-3"}>
            {education.map((item) => {
              const title = [item.institution.trim(), item.degree.trim()].filter(Boolean).join(" · ");
              const dates = [item.startDate.trim(), item.endDate.trim()].filter(Boolean).join(" – ");
              return (
                <div key={item.id} className="cv-print-entry">
                  {title && <h3 className="text-xs font-bold text-slate-900">{title}</h3>}
                  {(dates || item.location.trim()) && <p className={dateStyle}>{[dates, item.location.trim()].filter(Boolean).join(" | ")}</p>}
                  {item.details.trim() && <p className={`mt-1 whitespace-pre-line ${copy}`}>{item.details}</p>}
                </div>
              );
            })}
          </div>
        </section>
      )}
      {skills.length > 0 && (
        <section className={spacing}>
          <h2 className={heading}>Skills</h2>
          <p className={`whitespace-pre-line ${copy}`}>{skills.join("\n")}</p>
        </section>
      )}
      {moreSections.filter(([, items]) => items.length).map(([title, items]) => (
        <section key={title} className={spacing}>
          <h2 className={heading}>{title}</h2>
          <ul className={`list-disc pl-4 ${copy}`}>
            {items.map((item, index) => <li key={index}>{item}</li>)}
          </ul>
        </section>
      ))}
    </div>
  );
}
