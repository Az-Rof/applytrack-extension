"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { request } from "@/ui/data";
import { useRightRail } from "@/ui/components/layout/app-shell";
import { ReviewPanel } from "./review-panel";
import { changedSections, diffLineLists, diffSectionLabels, diffWords, mergeDraftBySections } from "./cv-diff";
import type { DiffSection, DiffToken } from "./cv-diff";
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

const bulletPrefix = /^(?:[•●○◦▪▫■▸►‣⁃∙\uf0b7]\s*|[-–—*]\s+)/u;

function lines(value: string) {
  return value.split(/\r?\n/).map((item) => item.trim().replace(bulletPrefix, "")).filter(Boolean);
}

type BulletGroup = { text: string; sublines: string[] };

type StructuredBlock = { heading: string; subtitle: string; bullets: string[] };

function parseStructuredBlocks(value: string): StructuredBlock[] | null {
  const rawLines = value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!rawLines.length) return null;
  const hasBullet = rawLines.some((line) => bulletPrefix.test(line));
  const hasPlain = rawLines.some((line) => !bulletPrefix.test(line));
  if (!hasBullet || !hasPlain) return null;

  const blocks: StructuredBlock[] = [];
  let current: StructuredBlock | null = null;
  for (const line of rawLines) {
    if (bulletPrefix.test(line)) {
      if (!current) {
        current = { heading: "", subtitle: "", bullets: [] };
        blocks.push(current);
      }
      current.bullets.push(line.replace(bulletPrefix, ""));
    } else if (!current || current.bullets.length > 0 || current.subtitle) {
      current = { heading: line, subtitle: "", bullets: [] };
      blocks.push(current);
    } else {
      current.subtitle = line;
    }
  }
  return blocks;
}
function groupedLines(value: string): BulletGroup[] {
  const groups: BulletGroup[] = [];
  for (const raw of value.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const indented = /^\s{2,}/.test(raw) && !bulletPrefix.test(trimmed);
    const text = trimmed.replace(bulletPrefix, "");
    if (indented && groups.length > 0) groups[groups.length - 1].sublines.push(text);
    else groups.push({ text, sublines: [] });
  }
  return groups;
}

function safeHref(raw: string): string | null {
  if (!raw || /\s/.test(raw)) return null;
  try {
    const candidate = /^https?:\/\//i.test(raw) ? raw : "https://" + raw;
    const url = new URL(candidate);
    return (url.protocol === "http:" || url.protocol === "https:") && url.hostname.includes(".") ? url.href : null;
  } catch {
    return null;
  }
}

const richToken = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(\s*[—–-]\s*)(https?:\/\/[^\s)]+)|(https?:\/\/[^\s)]+)/gi;

function renderRichText(text: string): ReactNode {
  const nodes: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const match of text.matchAll(richToken)) {
    const index = match.index ?? 0;
    if (index > last) nodes.push(text.slice(last, index));
    if (match[1] && match[2]) {
      const href = safeHref(match[2]);
      nodes.push(href
        ? <a key={key++} href={href} target="_blank" rel="noreferrer" className="cv-link text-indigo-700 underline underline-offset-2">{match[1]}</a>
        : match[0]);
    } else if (match[3] && match[4]) {
      const href = safeHref(match[4].replace(/[.,;]+$/, ""));
      const trailing = match[4].match(/[.,;]+$/)?.[0] ?? "";
      nodes.push(match[3]);
      nodes.push(href
        ? <a key={key++} href={href} target="_blank" rel="noreferrer" className="cv-link text-indigo-700 underline underline-offset-2">Link</a>
        : match[4]);
      if (trailing) nodes.push(trailing);
    } else if (match[5]) {
      const clean = match[5].replace(/[.,;]+$/, "");
      const trailing = match[5].slice(clean.length);
      const href = safeHref(clean);
      nodes.push(href
        ? <a key={key++} href={href} target="_blank" rel="noreferrer" className="cv-link text-indigo-700 underline underline-offset-2">{clean}</a>
        : match[5]);
      if (trailing) nodes.push(trailing);
    }
    last = index + match[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes.length ? nodes : text;
}

function Field({ label, value, onChange, placeholder, type = "text", maxLength = 300, disabled = false }: {
  label: string; value: string; onChange: (value: string) => void; placeholder?: string; type?: string; maxLength?: number; disabled?: boolean;
}) {
  return <label className={labelClass}>{label}<input className={inputClass + (disabled ? " cursor-not-allowed opacity-60" : "")} type={type} maxLength={maxLength} disabled={disabled} value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} /></label>;
}

function TextField({ label, value, onChange, placeholder, rows = 4, maxLength = 5000 }: {
  label: string; value: string; onChange: (value: string) => void; placeholder?: string; rows?: number; maxLength?: number;
}) {
  return <label className={labelClass}>{label}<textarea className={`${inputClass} min-h-24 resize-y`} rows={rows} maxLength={maxLength} value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} /></label>;
}

export default function CvEditorPage() {
  const { setRightRailContent } = useRightRail();
  const [draft, setDraft] = useState<CvDraft>(blankDraft);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewRunning, setReviewRunning] = useState(false);
  const [importedSource, setImportedSource] = useState("");
  const [pendingPatch, setPendingPatch] = useState<Partial<CvDraft> | null>(null);
  const [selectedDiffSections, setSelectedDiffSections] = useState<Set<DiffSection>>(new Set());
  const [previewMode, setPreviewMode] = useState<"diff" | "final">("diff");
  const [uploadMessage, setUploadMessage] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  const loadDraft = async (confirmDiscard = false) => {
    if (confirmDiscard && dirty && !window.confirm("Discard unsaved edits and reload the saved CV draft?")) return;
    setLoading(true);
    setLoadError("");
    setSaveError("");
    try {
      const result = await request<{ draft: CvDraft | null; revision: number }>("read-cv-draft");
      setDraft(result.draft ? normalizeDraft(result.draft) : blankDraft());
      setRevision(result.revision ?? 0);
      setDirty(false);
      setSaved(false);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Could not load the saved CV draft.");
    } finally {
      setLoading(false);
    }
  };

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

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const markDirty = () => { setSaved(false); setDirty(true); };
  const setContact = (key: keyof CvDraft["contact"], value: string) => {
    setDraft((current) => ({ ...current, contact: { ...current.contact, [key]: value } }));
    markDirty();
  };
  const updateExperience = (id: string, patch: Partial<CvExperience>) => {
    setDraft((current) => ({ ...current, experience: current.experience.map((item) => item.id === id ? { ...item, ...patch } : item) }));
    markDirty();
  };
  const updateEducation = (id: string, patch: Partial<CvEducation>) => {
    setDraft((current) => ({ ...current, education: current.education.map((item) => item.id === id ? { ...item, ...patch } : item) }));
    markDirty();
  };
  const change = (key: keyof CvDraft, value: string) => {
    setDraft((current) => ({ ...current, [key]: value }));
    markDirty();
  };
  const addExperience = () => { setDraft((current) => ({ ...current, experience: [...current.experience, { id: makeId(), jobTitle: "", company: "", location: "", startDate: "", endDate: "", current: false, description: "" }] })); markDirty(); };
  const addEducation = () => { setDraft((current) => ({ ...current, education: [...current.education, { id: makeId(), institution: "", degree: "", location: "", startDate: "", endDate: "", details: "" }] })); markDirty(); };

  const saveDraft = async () => {
    setSaving(true); setSaveError("");
    try {
      const result = await request<{ revision: number }>("save-cv-draft", { draft, revision });
      setRevision(result.revision); setSaved(true); setDirty(false);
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
      setRevision(result.revision); setDraft(blankDraft()); setSaved(false); setDirty(false);
      setImportedSource("");
      setPendingPatch(null);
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
      const { draft: imported, source } = await importCv(file, draft.template);
      if (renderCv(draft) && !window.confirm("Replace the current CV editor contents with the uploaded CV?")) return;
      setDraft(imported);
      setImportedSource(source);
      setPendingPatch(null);
      markDirty();
      setReviewOpen(false);
      setUploadMessage("CV imported into the editor. Review it, then save your draft.");
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Could not import this CV.");
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  const handlePreviewPatch = (patch: Partial<CvDraft> | null) => {
    setPendingPatch(patch);
    if (patch) {
      setSelectedDiffSections(new Set(changedSections(draft, patch)));
      setPreviewMode("diff");
    } else {
      setSelectedDiffSections(new Set());
    }
  };

  const handleMergePatch = (incoming: Partial<CvDraft>) => {
    setPendingPatch((prev) => {
      const merged: Partial<CvDraft> = {
        ...(prev ?? {}),
        ...incoming,
        ...(prev?.contact || incoming.contact ? { contact: { ...draft.contact, ...(prev?.contact ?? {}), ...(incoming.contact ?? {}) } } : {}),
      };
      setSelectedDiffSections(new Set(changedSections(draft, merged)));
      setPreviewMode("diff");
      return merged;
    });
  };

  const applyPendingPatch = () => {
    if (!pendingPatch || !selectedDiffSections.size) return;
    setDraft((current) => normalizeDraft(mergeDraftBySections(current, pendingPatch, selectedDiffSections)));
    setPendingPatch(null);
    setSelectedDiffSections(new Set());
    markDirty();
    setReviewRunning(false);
    setReviewOpen(false);
  };

  const diffKeys = pendingPatch ? changedSections(draft, pendingPatch) : [];
  const mergedPreviewDraft = useMemo(
    () => (pendingPatch ? mergeDraftBySections(draft, pendingPatch, selectedDiffSections) : draft),
    [draft, pendingPatch, selectedDiffSections],
  );
  const documentContent = renderCv(draft);
  const previewContent = pendingPatch
    ? (previewMode === "diff" ? renderCvDiff(draft, mergedPreviewDraft) : renderCv(mergedPreviewDraft))
    : documentContent;

  useEffect(() => {
    if (!reviewOpen) {
      setRightRailContent(null);
      return;
    }
    setRightRailContent(
      <ReviewPanel
        draft={draft}
        workingDraft={mergedPreviewDraft}
        hasPendingEdits={Boolean(pendingPatch)}
        importedSource={importedSource}
        editorBusy={saving || uploading}
        onRunningChange={setReviewRunning}
        onPreviewPatch={handlePreviewPatch}
        onMergePatch={handleMergePatch}
        onClose={() => { setReviewRunning(false); setPendingPatch(null); setReviewOpen(false); }}
        onApplySection={(section, text, itemId) => {
          if (section === "experience" && itemId) updateExperience(itemId, { description: text });
          else if (section === "education" && itemId) updateEducation(itemId, { details: text });
          else if (section !== "experience" && section !== "education") change(section, text);
          setPendingPatch(null);
          setReviewRunning(false);
          setReviewOpen(false);
        }}
        onApplyFull={(patch) => {
          setDraft((current) => normalizeDraft({
            ...current,
            ...patch,
            contact: { ...current.contact, ...(patch.contact ?? {}) },
          }));
          setPendingPatch(null);
          markDirty();
          setReviewRunning(false);
          setReviewOpen(false);
        }}
      />,
    );
  }, [reviewOpen, draft, mergedPreviewDraft, importedSource, saving, uploading, setRightRailContent]);

  useEffect(() => () => setRightRailContent(null), [setRightRailContent]);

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
          @page{size:A4;margin:0}
          html,body{height:auto!important;overflow:visible!important;background:#fff!important;margin:0!important;padding:0!important}
          body:has(> #cv-print-portal) > *:not(#cv-print-portal){display:none!important}
          #cv-print-portal{display:block!important}
          #cv-print-portal .cv-print-sheet{width:100%;border-collapse:collapse}
          #cv-print-portal .cv-print-spacer{height:12mm}
          #cv-print-portal .cv-print-body{padding:0 13mm;vertical-align:top}
          #cv-print-portal *{color:#111!important}
          #cv-print-portal a.cv-link{color:#1d4ed8!important;text-decoration:underline!important}
          #cv-print-portal .cv-print-muted{color:#444!important}
          #cv-print-portal h2,#cv-print-portal h3,#cv-print-portal .cv-print-entry > h3 + p{break-after:avoid}
          #cv-print-portal li{break-inside:avoid}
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
          <button type="button" aria-expanded={reviewOpen} onClick={() => setReviewOpen((open) => !open)} disabled={loading || saving || uploading} className="inline-flex h-10 items-center gap-2 rounded-xl border border-indigo-200 bg-white px-3.5 text-sm font-semibold text-indigo-700 shadow-sm hover:bg-indigo-50 disabled:opacity-50 dark:border-indigo-400/20 dark:bg-white/[.04] dark:text-indigo-200"><Sparkles className="h-4 w-4" /> AI Editor</button>
          <button onClick={() => window.print()} disabled={!documentContent || loading || uploading} className="inline-flex h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-semibold text-slate-700 shadow-sm hover:bg-slate-50 disabled:opacity-50 dark:border-white/10 dark:bg-white/[.04] dark:text-zinc-200"><Printer className="h-4 w-4" /> Save as PDF</button>
          <button onClick={saveDraft} disabled={saving || loading || uploading} className="inline-flex h-10 items-center gap-2 rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60">{saving ? <LoaderCircle className="h-4 w-4 animate-spin" /> : saved ? <Check className="h-4 w-4" /> : <Save className="h-4 w-4" />}{saving ? "Saving…" : saved ? "Draft saved" : "Save draft"}</button>
          <button onClick={clearDraft} disabled={saving || loading || uploading} className="inline-flex h-10 items-center gap-2 rounded-xl border border-rose-200 bg-white px-3 text-sm font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-500/20 dark:bg-white/[.04] dark:text-rose-300"><Trash2 className="h-4 w-4" /> Clear draft</button>
        </div>
      </header>

      {loadError && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-200"><span>Saved draft could not be loaded: {loadError}</span><button type="button" onClick={() => void loadDraft(false)} disabled={loading} className="rounded-lg border border-amber-300 px-2.5 py-1 text-xs font-semibold hover:bg-amber-100 dark:border-amber-400/30 dark:hover:bg-amber-500/20">Retry</button></div>}
      {saveError && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-500/20 dark:bg-rose-500/10 dark:text-rose-200"><span>{saveError}</span><button type="button" onClick={() => void loadDraft(true)} disabled={loading || saving} className="rounded-lg border border-rose-300 px-2.5 py-1 text-xs font-semibold hover:bg-rose-100 dark:border-rose-400/30 dark:hover:bg-rose-500/20">Reload saved draft</button></div>}
      {uploadMessage && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-500/20 dark:bg-emerald-500/10 dark:text-emerald-200">{uploadMessage}</div>}
      {loading && <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-500 dark:border-white/10 dark:bg-white/[.03] dark:text-zinc-400"><LoaderCircle className="h-4 w-4 animate-spin" />Loading your encrypted CV draft…</div>}

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(380px,.9fr)_minmax(540px,1.1fr)]">
        <fieldset aria-label="CV sections" disabled={loading || saving || uploading || reviewRunning} className="min-w-0 space-y-4">
          <section className="card p-4 sm:p-5">
            <div className="mb-4 flex items-center gap-2"><span className="cv-icon"><UserRound className="h-4 w-4" /></span><div><h2 className="text-sm font-bold text-slate-800 dark:text-zinc-100">Template and contact</h2><p className="text-xs text-slate-500 dark:text-zinc-400">Start with a layout and add your own information.</p></div></div>
            <div className="mb-4 grid grid-cols-2 gap-2">
              {(["classic", "compact"] as const).map((template) => <button key={template} type="button" onClick={() => { setDraft((current) => ({ ...current, template })); markDirty(); }} aria-pressed={draft.template === template} className={`rounded-xl border p-3 text-left transition ${draft.template === template ? "border-indigo-400 bg-indigo-50/70 ring-1 ring-indigo-200 dark:border-indigo-400/60 dark:bg-indigo-500/10 dark:ring-indigo-500/20" : "border-slate-200 hover:border-slate-300 dark:border-white/10 dark:hover:border-white/20"}`}><span className="block text-xs font-bold capitalize text-slate-800 dark:text-zinc-100">{template}</span><span className="mt-1 block text-[11px] leading-relaxed text-slate-500 dark:text-zinc-400">{template === "classic" ? "Roomy headings and balanced spacing" : "Tighter spacing for a concise one-page CV"}</span></button>)}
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
            <div className="space-y-4">{draft.experience.map((item, index) => <div key={item.id} className="space-y-3 border-t border-slate-100 pt-4 first:border-0 first:pt-0 dark:border-white/10"><div className="flex items-center justify-between"><span className="text-xs font-bold text-slate-600 dark:text-zinc-300">Position {index + 1}</span><button type="button" aria-label={`Remove position ${index + 1}`} onClick={() => { setDraft((current) => ({ ...current, experience: current.experience.filter((x) => x.id !== item.id) })); markDirty(); }} className="rounded p-1 text-slate-400 hover:text-rose-600"><Trash2 className="h-4 w-4" /></button></div><div className="grid gap-3 sm:grid-cols-2"><Field label="Job title" value={item.jobTitle} onChange={(v) => updateExperience(item.id, { jobTitle: v })} placeholder="Role" /><Field label="Company" value={item.company} onChange={(v) => updateExperience(item.id, { company: v })} placeholder="Organization" /><Field label="Location" value={item.location} onChange={(v) => updateExperience(item.id, { location: v })} placeholder="City or Remote" /><div className="grid grid-cols-2 gap-2"><Field label="Start" value={item.startDate} onChange={(v) => updateExperience(item.id, { startDate: v })} placeholder="Jan 2024" /><Field label="End" disabled={item.current} value={item.current ? "" : item.endDate} onChange={(v) => updateExperience(item.id, { endDate: v })} placeholder="Present" /></div></div><label className="flex items-center gap-2 text-xs text-slate-600 dark:text-zinc-300"><input type="checkbox" checked={item.current} onChange={(e) => updateExperience(item.id, { current: e.target.checked, endDate: e.target.checked ? "" : item.endDate })} className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" /> I currently work here</label><TextField label="Achievements and responsibilities" value={item.description} onChange={(v) => updateExperience(item.id, { description: v })} rows={4} placeholder="Improved …\nBuilt …\nManaged …" /></div>)}</div>
          </section>

          <section className="card p-4 sm:p-5">
            <div className="mb-4 flex items-center justify-between gap-3"><div className="flex items-center gap-2"><span className="cv-icon"><GraduationCap className="h-4 w-4" /></span><div><h2 className="text-sm font-bold text-slate-800 dark:text-zinc-100">Education</h2><p className="text-xs text-slate-500 dark:text-zinc-400">Add degrees, courses, or relevant training.</p></div></div><button disabled={draft.education.length >= 30} onClick={addEducation} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-white/10 dark:text-zinc-200 dark:hover:bg-white/5"><Plus className="h-3.5 w-3.5" /> Add</button></div>
            {draft.education.length === 0 && <p className="rounded-lg bg-slate-50 px-3 py-3 text-xs text-slate-500 dark:bg-white/[.03] dark:text-zinc-400">No education added yet.</p>}
            <div className="space-y-4">{draft.education.map((item, index) => <div key={item.id} className="space-y-3 border-t border-slate-100 pt-4 first:border-0 first:pt-0 dark:border-white/10"><div className="flex items-center justify-between"><span className="text-xs font-bold text-slate-600 dark:text-zinc-300">Education {index + 1}</span><button type="button" aria-label={`Remove education ${index + 1}`} onClick={() => { setDraft((current) => ({ ...current, education: current.education.filter((x) => x.id !== item.id) })); markDirty(); }} className="rounded p-1 text-slate-400 hover:text-rose-600"><Trash2 className="h-4 w-4" /></button></div><div className="grid gap-3 sm:grid-cols-2"><Field label="Institution" value={item.institution} onChange={(v) => updateEducation(item.id, { institution: v })} placeholder="School or institution" /><Field label="Degree / program" value={item.degree} onChange={(v) => updateEducation(item.id, { degree: v })} placeholder="Degree, major, or course" /><Field label="Location" value={item.location} onChange={(v) => updateEducation(item.id, { location: v })} placeholder="City" /><div className="grid grid-cols-2 gap-2"><Field label="Start" value={item.startDate} onChange={(v) => updateEducation(item.id, { startDate: v })} placeholder="2021" /><Field label="End" value={item.endDate} onChange={(v) => updateEducation(item.id, { endDate: v })} placeholder="2025" /></div></div><TextField label="Details (optional)" value={item.details} onChange={(v) => updateEducation(item.id, { details: v })} rows={2} placeholder="Honors, relevant coursework, or achievements" /></div>)}</div>
          </section>

          <section className="card space-y-4 p-4 sm:p-5"><div><h2 className="text-sm font-bold text-slate-800 dark:text-zinc-100">Skills</h2><p className="text-xs text-slate-500 dark:text-zinc-400">Separate skills with commas or line breaks.</p></div><TextField label="Skills" value={draft.skills} onChange={(v) => change("skills", v)} rows={3} placeholder="Data analysis, SQL, communication" /></section>

          <details className="card p-4 sm:p-5"><summary className="cursor-pointer list-none text-sm font-bold text-slate-800 marker:content-none dark:text-zinc-100">Optional sections <span className="ml-1 text-xs font-normal text-slate-500">Certifications, projects, languages, volunteering</span></summary><div className="mt-4 space-y-4"><TextField label="Certifications" value={draft.certifications} onChange={(v) => change("certifications", v)} rows={2} placeholder="Certification — Issuer — Year" /><TextField label="Projects" value={draft.projects} onChange={(v) => change("projects", v)} rows={3} placeholder="Project name — what you built and the result" /><TextField label="Languages" value={draft.languages} onChange={(v) => change("languages", v)} rows={2} placeholder="English (Professional), Indonesian (Native)" /><TextField label="Volunteering" value={draft.volunteer} onChange={(v) => change("volunteer", v)} rows={2} placeholder="Organization — role — contribution" /></div></details>
          <p className="px-1 text-[11px] leading-relaxed text-slate-500 dark:text-zinc-400">Your CV is saved only when you select <strong>Save draft</strong>. ApplyTrack stores the saved draft in your encrypted local vault.</p>
        </fieldset>

        <section className="min-w-0 xl:sticky xl:top-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-800 dark:text-zinc-100">Live preview</h2>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                {pendingPatch ? "Reviewing AI changes · Red = removed, Green = added" : `Selectable text · ${draft.template === "classic" ? "Classic" : "Compact"} ATS layout`}
              </p>
            </div>
            {pendingPatch && (
              <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-0.5 text-xs dark:border-white/10 dark:bg-zinc-900">
                <button type="button" onClick={() => setPreviewMode("diff")} className={`rounded-md px-2.5 py-1 font-semibold ${previewMode === "diff" ? "bg-indigo-600 text-white" : "text-slate-600 dark:text-zinc-300"}`}>Diff</button>
                <button type="button" onClick={() => setPreviewMode("final")} className={`rounded-md px-2.5 py-1 font-semibold ${previewMode === "final" ? "bg-indigo-600 text-white" : "text-slate-600 dark:text-zinc-300"}`}>Final</button>
              </div>
            )}
          </div>
          {pendingPatch && (
            <div className="mb-3 space-y-2 rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 text-xs dark:border-indigo-400/20 dark:bg-indigo-500/10">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-indigo-950 dark:text-indigo-100">
                  {diffKeys.length ? `Select sections to apply (${selectedDiffSections.size}/${diffKeys.length})` : "No text differences detected"}
                </span>
                <div className="flex items-center gap-2">
                  <button type="button" onClick={applyPendingPatch} disabled={!selectedDiffSections.size || saving || uploading} className="rounded-lg bg-indigo-600 px-2.5 py-1 font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">Apply selected</button>
                  <button type="button" onClick={() => handlePreviewPatch(null)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-50 dark:border-white/15 dark:bg-zinc-900 dark:text-zinc-200">Discard</button>
                </div>
              </div>
              {diffKeys.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {diffKeys.map((key) => (
                    <label key={key} className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-indigo-200 bg-white px-2 py-1 font-medium text-slate-700 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-200">
                      <input type="checkbox" checked={selectedDiffSections.has(key)} onChange={(event) => {
                        setSelectedDiffSections((prev) => {
                          const next = new Set(prev);
                          if (event.target.checked) next.add(key);
                          else next.delete(key);
                          return next;
                        });
                      }} className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" />
                      {diffSectionLabels[key]}
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}
          <article className={`mx-auto min-h-[720px] max-w-[850px] bg-white text-[#182235] shadow-[0_12px_45px_rgba(31,41,55,.12)] ring-1 ring-slate-200/80 ${draft.template === "compact" ? "px-6 py-8 sm:px-12" : "px-6 py-10 sm:px-14"}`}>
            {previewContent ?? (
              <div className="flex min-h-[650px] flex-col items-center justify-center px-4 text-center">
                <h3 className="text-sm font-semibold text-slate-800">Your CV preview will appear here</h3>
                <p className="mt-1 max-w-xs text-xs text-slate-500">Fill in a section to see your CV take shape.</p>
              </div>
            )}
          </article>
        </section>
      </div>
      {documentContent && createPortal(
        <div id="cv-print-portal">
          <table className="cv-print-sheet">
            <thead><tr><td className="cv-print-spacer" /></tr></thead>
            <tbody><tr><td className="cv-print-body">{documentContent}</td></tr></tbody>
            <tfoot><tr><td className="cv-print-spacer" /></tr></tfoot>
          </table>
        </div>,
        document.body,
      )}
      <style>{`.cv-icon{display:flex;height:32px;width:32px;flex:none;align-items:center;justify-content:center;border-radius:10px;background:#eef2ff;color:#5148e5}.dark .cv-icon{background:rgba(99,102,241,.15);color:#a5b4fc}`}</style>
    </main>
  );
}

function renderCv(draft: CvDraft) {
  const compact = draft.template === "compact";
  const contactItems: ReactNode[] = [];
  const pushContact = (value: string, kind: "text" | "email" | "url" = "text") => {
    const trimmed = value.trim();
    if (!trimmed) return;
    if (kind === "email") {
      contactItems.push(<a key={`c-${contactItems.length}`} href={`mailto:${trimmed}`} className="cv-link text-indigo-700 underline underline-offset-2">{trimmed}</a>);
    } else if (kind === "url") {
      const href = safeHref(trimmed);
      contactItems.push(href
        ? <a key={`c-${contactItems.length}`} href={href} target="_blank" rel="noreferrer" className="cv-link text-indigo-700 underline underline-offset-2">{trimmed}</a>
        : trimmed);
    } else {
      contactItems.push(trimmed);
    }
  };
  pushContact(draft.contact.email, "email");
  pushContact(draft.contact.phone);
  pushContact(draft.contact.location);
  pushContact(draft.contact.linkedin, "url");
  pushContact(draft.contact.github, "url");
  pushContact(draft.contact.website, "url");

  const fullName = draft.contact.fullName.trim();
  const summary = draft.summary.trim();
  const experience = draft.experience.filter(({ jobTitle, company, location, startDate, endDate, description }) =>
    [jobTitle, company, location, startDate, endDate, description].some((value) => value.trim()));
  const education = draft.education.filter(({ institution, degree, location, startDate, endDate, details }) =>
    [institution, degree, location, startDate, endDate, details].some((value) => value.trim()));
  const skillGroups = groupedLines(draft.skills);
  const skillsAsList = skillGroups.length > 1 || skillGroups.some((g) => g.sublines.length > 0) ||
    /^(?:[•●○◦▪▫■▸►‣⁃∙\uf0b7]|[-–—*]\s)/u.test(draft.skills.trim());
  const moreSections = [
    ["Certifications", draft.certifications, false],
    ["Projects", draft.projects, true],
    ["Languages", draft.languages, false],
    ["Activities & Volunteering", draft.volunteer, true],
  ] as const;

  if (!fullName && !contactItems.length && !summary && !experience.length && !education.length &&
    !skillGroups.length && !moreSections.some(([, raw]) => raw.trim())) return null;

  const spacing = compact ? "mt-2.5" : "mt-3.5";
  const heading = "mb-1.5 border-b border-slate-200 pb-0.5 text-xs font-bold text-slate-800";
  const copy = compact ? "text-[11px] leading-snug text-slate-700" : "text-xs leading-snug text-slate-700";
  const dateStyle = "cv-print-muted text-xs text-slate-600";

  return (
    <div className="[overflow-wrap:anywhere]">
      {(fullName || contactItems.length > 0) && (
        <header className={`border-b border-slate-300 ${compact ? "pb-2" : "pb-3"}`}>
          {fullName && <h1 className={`font-bold tracking-tight text-slate-950 ${compact ? "text-xl" : "text-2xl"}`}>{fullName}</h1>}
          {contactItems.length > 0 && (
            <p className={`mt-1.5 ${dateStyle}`}>
              {contactItems.map((node, index) => <Fragment key={index}>{index > 0 ? " | " : ""}{node}</Fragment>)}
            </p>
          )}
        </header>
      )}
      {summary && (
        <section className={spacing}>
          <h2 className={heading}>Professional Summary</h2>
          <p className={`whitespace-pre-line ${copy}`}>{renderRichText(summary)}</p>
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
                  {title && <h3 className="text-xs font-bold text-slate-900">{renderRichText(title)}</h3>}
                  {(dates || item.location.trim()) && <p className={dateStyle}>{[dates, item.location.trim()].filter(Boolean).join(" | ")}</p>}
                  {achievements.length > 0 && (
                    <ul className={`mt-1 list-disc pl-4 ${copy}`}>
                      {achievements.map((line, index) => <li key={index}>{renderRichText(line)}</li>)}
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
              const detailLines = lines(item.details);
              return (
                <div key={item.id} className="cv-print-entry">
                  {title && <h3 className="text-xs font-bold text-slate-900">{renderRichText(title)}</h3>}
                  {(dates || item.location.trim()) && <p className={dateStyle}>{[dates, item.location.trim()].filter(Boolean).join(" | ")}</p>}
                  {detailLines.length > 0 && (
                    <ul className={`mt-1 list-disc pl-4 ${copy}`}>
                      {detailLines.map((line, index) => <li key={index}>{renderRichText(line)}</li>)}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
      {skillGroups.length > 0 && (
        <section className={spacing}>
          <h2 className={heading}>Skills</h2>
          {skillsAsList ? (
            <ul className={`list-disc space-y-0.5 pl-4 ${copy}`}>
              {skillGroups.map((group, index) => (
                <li key={index}>
                  {renderRichText(group.text)}
                  {group.sublines.map((sub, subIndex) => <div key={subIndex} className="text-slate-600">{renderRichText(sub)}</div>)}
                </li>
              ))}
            </ul>
          ) : (
            <p className={`whitespace-pre-line ${copy}`}>{renderRichText(skillGroups[0].text)}</p>
          )}
        </section>
      )}
      {moreSections.filter(([, raw]) => raw.trim()).map(([title, raw, structured]) => {
        const blocks = structured ? parseStructuredBlocks(raw) : null;
        if (blocks) {
          return (
            <section key={title} className={spacing}>
              <h2 className={heading}>{title}</h2>
              <div className={compact ? "space-y-2" : "space-y-3"}>
                {blocks.map((block, index) => (
                  <div key={index} className="cv-print-entry">
                    {block.heading && <h3 className="text-xs font-bold text-slate-900">{renderRichText(block.heading)}</h3>}
                    {block.subtitle && <p className={dateStyle}>{renderRichText(block.subtitle)}</p>}
                    {block.bullets.length > 0 && (
                      <ul className={`mt-1 list-disc space-y-0.5 pl-4 ${copy}`}>
                        {block.bullets.map((item, idx) => <li key={idx}>{renderRichText(item)}</li>)}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            </section>
          );
        }
        const items = groupedLines(raw);
        return (
          <section key={title} className={spacing}>
            <h2 className={heading}>{title}</h2>
            <ul className={`list-disc space-y-0.5 pl-4 ${copy}`}>
              {items.map((group, index) => (
                <li key={index}>
                  {renderRichText(group.text)}
                  {group.sublines.map((sub, subIndex) => <div key={subIndex} className="text-slate-600">{renderRichText(sub)}</div>)}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function renderDiffTokens(tokens: DiffToken[]) {
  return tokens.map((token, index) => {
    if (token.type === "del") return <del key={index} className="rounded bg-rose-100 px-0.5 text-rose-800 line-through">{token.value}</del>;
    if (token.type === "add") return <ins key={index} className="rounded bg-emerald-100 px-0.5 text-emerald-900 no-underline">{token.value}</ins>;
    return <Fragment key={index}>{token.value}</Fragment>;
  });
}

function renderWordDiff(oldText: string, newText: string) {
  if (oldText === newText) return renderRichText(newText);
  return renderDiffTokens(diffWords(oldText, newText));
}

function renderBulletDiff(oldLines: string[], newLines: string[], className: string) {
  const rows = diffLineLists(oldLines, newLines);
  if (!rows.length) return null;
  return (
    <ul className={`mt-1 list-disc pl-4 ${className}`}>
      {rows.map((row, index) => {
        if (row.type === "del") return <li key={index} className="rounded bg-rose-50 px-1 text-rose-800 line-through">{row.text}</li>;
        if (row.type === "add") return <li key={index} className="rounded bg-emerald-50 px-1 text-emerald-900">{row.text}</li>;
        if (row.type === "change") return <li key={index}>{renderDiffTokens(row.tokens)}</li>;
        return <li key={index}>{renderRichText(row.text)}</li>;
      })}
    </ul>
  );
}

function pairEntries<T extends { id: string }>(oldItems: T[], newItems: T[]) {
  const used = new Set<number>();
  const paired: { oldItem?: T; newItem?: T; key: string }[] = [];
  for (let i = 0; i < newItems.length; i++) {
    const next = newItems[i];
    let matchIndex = oldItems.findIndex((o, idx) => !used.has(idx) && o.id === next.id);
    if (matchIndex < 0 && i < oldItems.length && !used.has(i)) matchIndex = i;
    if (matchIndex >= 0) {
      used.add(matchIndex);
      paired.push({ oldItem: oldItems[matchIndex], newItem: next, key: next.id });
    } else {
      paired.push({ newItem: next, key: next.id });
    }
  }
  oldItems.forEach((oldItem, idx) => {
    if (!used.has(idx)) paired.push({ oldItem, key: "del-" + oldItem.id });
  });
  return paired;
}

function renderCvDiff(base: CvDraft, target: CvDraft) {
  const compact = target.template === "compact";
  const spacing = compact ? "mt-3" : "mt-5";
  const heading = "mb-2 border-b border-slate-200 pb-1 text-xs font-bold text-slate-800";
  const copy = "text-xs leading-relaxed text-slate-700";
  const dateStyle = "text-xs text-slate-600";

  const oldContact = [base.contact.email, base.contact.phone, base.contact.location, base.contact.linkedin, base.contact.github, base.contact.website].map((v) => v.trim()).filter(Boolean).join(" | ");
  const newContact = [target.contact.email, target.contact.phone, target.contact.location, target.contact.linkedin, target.contact.github, target.contact.website].map((v) => v.trim()).filter(Boolean).join(" | ");
  const expPairs = pairEntries(base.experience, target.experience);
  const eduPairs = pairEntries(base.education, target.education);
  const moreSections = [
    ["Certifications", lines(base.certifications), lines(target.certifications)],
    ["Projects", lines(base.projects), lines(target.projects)],
    ["Languages", lines(base.languages), lines(target.languages)],
    ["Activities & Volunteering", lines(base.volunteer), lines(target.volunteer)],
  ] as const;

  return (
    <div className="[overflow-wrap:anywhere]">
      {(base.contact.fullName.trim() || target.contact.fullName.trim() || oldContact || newContact) && (
        <header className={`border-b border-slate-300 ${compact ? "pb-3" : "pb-5"}`}>
          <h1 className={`font-bold tracking-tight text-slate-950 ${compact ? "text-2xl" : "text-3xl"}`}>
            {renderWordDiff(base.contact.fullName.trim(), target.contact.fullName.trim())}
          </h1>
          {(oldContact || newContact) && <p className={`mt-2 ${dateStyle}`}>{renderWordDiff(oldContact, newContact)}</p>}
        </header>
      )}
      {(base.summary.trim() || target.summary.trim()) && (
        <section className={spacing}>
          <h2 className={heading}>Professional Summary</h2>
          <p className={`whitespace-pre-line ${copy}`}>{renderWordDiff(base.summary.trim(), target.summary.trim())}</p>
        </section>
      )}
      {expPairs.length > 0 && (
        <section className={spacing}>
          <h2 className={heading}>Experience</h2>
          <div className={compact ? "space-y-2" : "space-y-4"}>
            {expPairs.map(({ oldItem, newItem, key }) => {
              const oldTitle = oldItem ? [oldItem.jobTitle.trim(), oldItem.company.trim()].filter(Boolean).join(" · ") : "";
              const newTitle = newItem ? [newItem.jobTitle.trim(), newItem.company.trim()].filter(Boolean).join(" · ") : "";
              const oldMeta = oldItem ? [[oldItem.startDate.trim(), oldItem.current ? "Present" : oldItem.endDate.trim()].filter(Boolean).join(" – "), oldItem.location.trim()].filter(Boolean).join(" | ") : "";
              const newMeta = newItem ? [[newItem.startDate.trim(), newItem.current ? "Present" : newItem.endDate.trim()].filter(Boolean).join(" – "), newItem.location.trim()].filter(Boolean).join(" | ") : "";
              const tone = !oldItem ? "rounded-lg border border-emerald-200 bg-emerald-50/40 p-2" : !newItem ? "rounded-lg border border-rose-200 bg-rose-50/40 p-2" : "";
              return (
                <div key={key} className={tone}>
                  {(oldTitle || newTitle) && <h3 className="text-xs font-bold text-slate-900">{renderWordDiff(oldTitle, newTitle)}</h3>}
                  {(oldMeta || newMeta) && <p className={dateStyle}>{renderWordDiff(oldMeta, newMeta)}</p>}
                  {renderBulletDiff(oldItem ? lines(oldItem.description) : [], newItem ? lines(newItem.description) : [], copy)}
                </div>
              );
            })}
          </div>
        </section>
      )}
      {eduPairs.length > 0 && (
        <section className={spacing}>
          <h2 className={heading}>Education</h2>
          <div className={compact ? "space-y-2" : "space-y-3"}>
            {eduPairs.map(({ oldItem, newItem, key }) => {
              const oldTitle = oldItem ? [oldItem.institution.trim(), oldItem.degree.trim()].filter(Boolean).join(" · ") : "";
              const newTitle = newItem ? [newItem.institution.trim(), newItem.degree.trim()].filter(Boolean).join(" · ") : "";
              const oldMeta = oldItem ? [[oldItem.startDate.trim(), oldItem.endDate.trim()].filter(Boolean).join(" – "), oldItem.location.trim()].filter(Boolean).join(" | ") : "";
              const newMeta = newItem ? [[newItem.startDate.trim(), newItem.endDate.trim()].filter(Boolean).join(" – "), newItem.location.trim()].filter(Boolean).join(" | ") : "";
              const tone = !oldItem ? "rounded-lg border border-emerald-200 bg-emerald-50/40 p-2" : !newItem ? "rounded-lg border border-rose-200 bg-rose-50/40 p-2" : "";
              return (
                <div key={key} className={tone}>
                  {(oldTitle || newTitle) && <h3 className="text-xs font-bold text-slate-900">{renderWordDiff(oldTitle, newTitle)}</h3>}
                  {(oldMeta || newMeta) && <p className={dateStyle}>{renderWordDiff(oldMeta, newMeta)}</p>}
                  {renderBulletDiff(oldItem ? lines(oldItem.details) : [], newItem ? lines(newItem.details) : [], copy)}
                </div>
              );
            })}
          </div>
        </section>
      )}
      {(base.skills.trim() || target.skills.trim()) && (
        <section className={spacing}>
          <h2 className={heading}>Skills</h2>
          {renderBulletDiff(lines(base.skills), lines(target.skills), copy)}
        </section>
      )}
      {moreSections.filter(([, oldItems, newItems]) => oldItems.length || newItems.length).map(([title, oldItems, newItems]) => (
        <section key={title} className={spacing}>
          <h2 className={heading}>{title}</h2>
          {renderBulletDiff(oldItems, newItems, copy)}
        </section>
      ))}
    </div>
  );
}
