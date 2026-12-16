import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { CvDraft } from "./page";
import { readReviewConfig, redactReviewText, reviewCv, saveReviewConfig } from "./review-cv";
import type { AiConfig, AiProvider, CvReview, ReviewSection, ReviewTask } from "./review-cv";

type Target = {
  key: string;
  mode: "full" | "section";
  section?: ReviewSection;
  label: string;
  original: string;
  itemId?: string;
};

const defaultEndpoints: Record<AiProvider, string> = {
  openai: "https://openrouter.ai/api/v1/chat/completions",
  anthropic: "https://api.anthropic.com/v1/messages",
};
const defaultModels: Record<AiProvider, string> = {
  openai: "openai/gpt-4.1-mini",
  anthropic: "claude-sonnet-4-20250514",
};

const fieldStyle = "mt-1 block w-full rounded-lg border border-slate-200 bg-white p-2 text-sm text-slate-800 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100";
const actionStyle = "rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold disabled:opacity-50 dark:border-white/15";
const primaryStyle = "rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50";

export function ReviewPanel({
  draft,
  importedSource,
  editorBusy,
  onRunningChange,
  onPreviewPatch,
  onApplySection,
  onApplyFull,
  onClose,
}: {
  draft: CvDraft;
  importedSource: string;
  editorBusy: boolean;
  onRunningChange?: (running: boolean) => void;
  onPreviewPatch?: (patch: Partial<CvDraft> | null) => void;
  onApplySection: (section: ReviewSection, text: string, itemId?: string) => void;
  onApplyFull: (patch: Partial<CvDraft>) => void;
  onClose: () => void;
}) {
  const targets: Target[] = [
    { key: "full", mode: "full", label: "Full CV (review & edit all sections)", original: JSON.stringify(draft) },
    { key: "summary", mode: "section", section: "summary", label: "Professional summary", original: draft.summary },
    ...draft.experience.map((item, index): Target => ({
      key: `experience:${item.id}`,
      mode: "section",
      section: "experience",
      label: item.jobTitle.trim() ? `Experience · ${item.jobTitle.trim()}` : `Experience ${index + 1}`,
      original: item.description,
      itemId: item.id,
    })),
    ...draft.education.map((item, index): Target => ({
      key: `education:${item.id}`,
      mode: "section",
      section: "education",
      label: item.institution.trim() ? `Education · ${item.institution.trim()}` : `Education ${index + 1}`,
      original: item.details,
      itemId: item.id,
    })),
    { key: "skills", mode: "section", section: "skills", label: "Skills", original: draft.skills },
    { key: "certifications", mode: "section", section: "certifications", label: "Certifications", original: draft.certifications },
    { key: "projects", mode: "section", section: "projects", label: "Projects", original: draft.projects },
    { key: "languages", mode: "section", section: "languages", label: "Languages", original: draft.languages },
    { key: "volunteer", mode: "section", section: "volunteer", label: "Activities & Volunteering", original: draft.volunteer },
  ];

  const [selected, setSelected] = useState<Target>(targets[0]);
  const [task, setTask] = useState<ReviewTask>("edit");
  const [reviewText, setReviewText] = useState("");
  const [includeSource, setIncludeSource] = useState(Boolean(importedSource));
  const [instruction, setInstruction] = useState("");
  const [jobDescription, setJobDescription] = useState("");

  const [config, setConfig] = useState<AiConfig>({
    configured: false,
    provider: "openai",
    endpoint: defaultEndpoints.openai,
    model: defaultModels.openai,
    contextTokens: 128_000,
    hasKey: false,
  });
  const [provider, setProvider] = useState<AiProvider>("openai");
  const [endpoint, setEndpoint] = useState(defaultEndpoints.openai);
  const [model, setModel] = useState(defaultModels.openai);
  const [apiKey, setApiKey] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(true);
  const [configBusy, setConfigBusy] = useState(true);

  const [review, setReview] = useState<CvReview>();
  const [suggestion, setSuggestion] = useState("");
  const [error, setError] = useState("");
  const [running, setRunning] = useState(false);
  const pending = useRef<AbortController | null>(null);

  const current = targets.find((target) => target.key === selected.key);
  const stale = current?.original !== selected.original;

  useEffect(() => {
    onRunningChange?.(running);
    return () => onRunningChange?.(false);
  }, [running, onRunningChange]);

  useEffect(() => {
    let active = true;
    void readReviewConfig().then((loaded) => {
      if (!active) return;
      setConfig(loaded);
      setProvider(loaded.provider);
      setEndpoint(loaded.endpoint);
      setModel(loaded.model);
      setSettingsOpen(!loaded.configured);
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : "Could not load AI settings.");
    }).finally(() => {
      if (active) setConfigBusy(false);
    });
    return () => {
      active = false;
      pending.current?.abort();
    };
  }, []);

  async function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (configBusy || running) return;
    setConfigBusy(true);
    setError("");
    try {
      const saved = await saveReviewConfig({
        provider,
        endpoint: endpoint.trim(),
        model: model.trim(),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      setConfig(saved);
      setProvider(saved.provider);
      setEndpoint(saved.endpoint);
      setModel(saved.model);
      setApiKey("");
      if (saved.configured) setSettingsOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save AI settings.");
    } finally {
      setConfigBusy(false);
    }
  }

  async function clearSettings() {
    setConfigBusy(true);
    setError("");
    try {
      const cleared = await saveReviewConfig({ clear: true });
      setConfig(cleared);
      setProvider(cleared.provider);
      setEndpoint(cleared.endpoint);
      setModel(cleared.model);
      setApiKey("");
      setSettingsOpen(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not clear AI settings.");
    } finally {
      setConfigBusy(false);
    }
  }

  function buildSectionPatch(target: Target, nextText: string): Partial<CvDraft> | null {
    if (!target.section) return null;
    if (target.section === "experience" && target.itemId) {
      return { experience: draft.experience.map((item) => item.id === target.itemId ? { ...item, description: nextText } : item) };
    }
    if (target.section === "education" && target.itemId) {
      return { education: draft.education.map((item) => item.id === target.itemId ? { ...item, details: nextText } : item) };
    }
    if (target.section !== "experience" && target.section !== "education") {
      return { [target.section]: nextText };
    }
    return null;
  }

  function select(target: Target) {
    setSelected(target);
    setReviewText(target.mode === "section" ? redactReviewText(target.original, draft.contact) : "");
    setReview(undefined);
    setSuggestion("");
    setError("");
    onPreviewPatch?.(null);
  }

  async function runAi(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || editorBusy || configBusy || !config.configured || stale) return;
    if (selected.mode === "section" && !reviewText.trim()) return;
    const controller = new AbortController();
    pending.current = controller;
    setError("");
    setReview(undefined);
    onPreviewPatch?.(null);
    setRunning(true);
    try {
      const result = await reviewCv({
        endpoint: config.endpoint,
        mode: selected.mode,
        task,
        section: selected.section,
        text: selected.mode === "section" ? reviewText : undefined,
        draft: selected.mode === "full" ? draft : undefined,
        importedSource: selected.mode === "full" && includeSource ? importedSource : undefined,
        instruction,
        jobDescription,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        setReview(result);
        const nextSuggestion = result.suggestion ?? "";
        setSuggestion(nextSuggestion);
        if (result.task === "edit") {
          if (result.mode === "full" && result.draft) onPreviewPatch?.(result.draft);
          else if (result.mode === "section" && nextSuggestion) onPreviewPatch?.(buildSectionPatch(selected, nextSuggestion));
        }
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : "AI editor request failed.");
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setRunning(false);
      }
    }
  }

  const switchProvider = (next: AiProvider) => {
    setProvider(next);
    if (!endpoint.trim() || endpoint === defaultEndpoints[provider]) setEndpoint(defaultEndpoints[next]);
    if (!model.trim() || model === defaultModels[provider]) setModel(defaultModels[next]);
  };

  return (
    <section className="card space-y-4 p-4 sm:p-5" aria-labelledby="cv-review-title">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="cv-review-title" className="text-base font-bold">AI CV Editor (Review & Edit)</h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
            {config.configured
              ? `${config.provider === "anthropic" ? "Anthropic" : "OpenAI"}-compatible · ${config.model} · 128k context`
              : "Configure any OpenAI- or Anthropic-compatible endpoint (128k context)."}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className={actionStyle} onClick={() => setSettingsOpen((open) => !open)}>
            {settingsOpen ? "Hide AI settings" : "AI settings"}
          </button>
          <button type="button" className={actionStyle} onClick={onClose}>Close</button>
        </div>
      </header>

      {settingsOpen && (
        <form onSubmit={saveSettings} className="space-y-3 rounded-lg bg-slate-50 p-3 dark:bg-white/5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">AI Endpoint & Model Settings</h3>
            <span className="text-xs text-slate-500 dark:text-zinc-400">Context budget: 128k tokens · Encrypted in local vault</span>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <label className="text-xs font-medium">
              API format
              <select className={fieldStyle} value={provider} disabled={configBusy || running}
                onChange={(event) => switchProvider(event.target.value as AiProvider)}>
                <option value="openai">OpenAI-compatible (/chat/completions)</option>
                <option value="anthropic">Anthropic-compatible (/messages)</option>
              </select>
            </label>
            <label className="text-xs font-medium">
              AI model
              <input className={fieldStyle} type="text" value={model} disabled={configBusy || running} maxLength={200}
                placeholder={defaultModels[provider]} onChange={(event) => setModel(event.target.value)} />
            </label>
            <label className="text-xs font-medium md:col-span-2">
              URL endpoint
              <input className={fieldStyle} type="url" value={endpoint} disabled={configBusy || running} maxLength={500}
                placeholder={defaultEndpoints[provider]} onChange={(event) => setEndpoint(event.target.value)} />
            </label>
            <label className="text-xs font-medium md:col-span-2">
              API key {config.hasKey && <span className="font-normal text-emerald-700 dark:text-emerald-300">(key saved for the current provider and origin)</span>}
              <input className={fieldStyle} type="password" autoComplete="off" spellCheck={false} value={apiKey}
                disabled={configBusy || running} maxLength={500}
                placeholder={config.hasKey ? "Enter a new key to replace saved key" : "Paste API key (optional for http://localhost)"}
                onChange={(event) => setApiKey(event.target.value)} />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button className={primaryStyle} type="submit" disabled={configBusy || running || !endpoint.trim() || !model.trim()}>
              {configBusy ? "Saving…" : "Save AI settings"}
            </button>
            {config.configured && (
              <button type="button" className={actionStyle} disabled={configBusy || running} onClick={() => void clearSettings()}>
                Clear settings
              </button>
            )}
          </div>
        </form>
      )}

      <form onSubmit={runAi} className="space-y-4">
        <fieldset disabled={running || !config.configured || configBusy} className="grid min-w-0 gap-3 md:grid-cols-2">
          <label className="text-sm font-medium">
            Target scope
            <select className={fieldStyle} value={current ? selected.key : ""} onChange={(event) => {
              const target = targets.find((item) => item.key === event.target.value);
              if (target) select(target);
            }}>
              {!current && <option value="" disabled>Select another section</option>}
              {targets.map((target) => <option key={target.key} value={target.key}>{target.label}</option>)}
            </select>
          </label>
          <label className="text-sm font-medium">
            Action
            <select className={fieldStyle} value={task} onChange={(event) => { setTask(event.target.value as ReviewTask); setReview(undefined); }}>
              <option value="edit">Review & Edit (suggest ready-to-apply changes)</option>
              <option value="review">Review only (ATS notes without editing)</option>
            </select>
          </label>

          {selected.mode === "full" && importedSource && (
            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-zinc-300 md:col-span-2">
              <input type="checkbox" checked={includeSource} onChange={(event) => setIncludeSource(event.target.checked)}
                className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" />
              Include imported PDF/DOCX Markdown source (helps AI fix layout/import glitches)
            </label>
          )}

          {selected.mode === "section" && (
            <label className="text-sm font-medium md:col-span-2">
              Text used for review
              <textarea className={fieldStyle} rows={4} value={reviewText} maxLength={20000}
                onChange={(event) => { setReviewText(event.target.value); setReview(undefined); }} />
              <span className="mt-1 block text-xs font-normal text-slate-500 dark:text-zinc-400">
                Contact details are masked where recognized. Review before sending.
              </span>
            </label>
          )}

          <label className="text-sm font-medium">
            Instruction for AI (optional)
            <textarea className={fieldStyle} rows={3} value={instruction} maxLength={4000}
              placeholder="e.g. Fix PDF import formatting, tighten bullet points for ATS, keep Indonesian language…"
              onChange={(event) => { setInstruction(event.target.value); setReview(undefined); }} />
          </label>
          <label className="text-sm font-medium">
            Job description (optional)
            <textarea className={fieldStyle} rows={3} value={jobDescription} maxLength={20000}
              placeholder="Paste target job description to tailor wording & keywords…"
              onChange={(event) => { setJobDescription(event.target.value); setReview(undefined); }} />
          </label>
        </fieldset>

        {stale && (
          <div className="flex flex-wrap items-center gap-2 text-sm" role="status">
            The CV changed. Load the latest content to run AI again.
            {current && <button type="button" className={actionStyle} disabled={running} onClick={() => select(current)}>Load latest</button>}
          </div>
        )}

        <p className="text-xs text-slate-600 dark:text-zinc-400">
          Sending runs against your configured endpoint ({config.endpoint}). Review all suggested edits before applying.
        </p>

        {error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{error}</p>}

        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" className={primaryStyle}
            disabled={editorBusy || configBusy || !config.configured || running || stale || (selected.mode === "section" && !reviewText.trim())}>
            {task === "review" ? "Run ATS review" : selected.mode === "full" ? "Review & Edit full CV" : "Review & Edit section"}
          </button>
          {running && (
            <>
              <button type="button" className={actionStyle} onClick={() => pending.current?.abort()}>Cancel</button>
              <span role="status" className="text-sm">Running AI editor…</span>
            </>
          )}
        </div>
      </form>

      {review && (
        <div className="space-y-3 border-t border-slate-200 pt-4 dark:border-white/10">
          {review.notes.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold">ATS Review Notes</h3>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
                {review.notes.map((note, index) => <li key={index}>{note}</li>)}
              </ul>
            </div>
          )}

          {review.mode === "section" && review.task === "edit" && (
            <>
              <div className="grid gap-3 md:grid-cols-2">
                <div>
                  <h3 className="text-sm font-medium">Original</h3>
                  <p className="mt-1 whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-2 text-sm dark:bg-white/5">{selected.original}</p>
                </div>
                <label className="text-sm font-medium">
                  Edited text
                  <textarea className={fieldStyle} rows={5} value={suggestion} maxLength={5000}
                    onChange={(event) => {
                      const next = event.target.value;
                      setSuggestion(next);
                      onPreviewPatch?.(buildSectionPatch(selected, next));
                    }} />
                </label>
              </div>
              {/\[redacted\]/i.test(suggestion) && (
                <p role="alert" className="text-xs text-amber-800 dark:text-amber-300">
                  The suggested text still contains [redacted]. Remove or replace it before applying.
                </p>
              )}
              <button type="button" className={primaryStyle} disabled={editorBusy || stale || !suggestion.trim()}
                onClick={() => selected.section && onApplySection(selected.section, suggestion.trim(), selected.itemId)}>
                Apply section edit
              </button>
            </>
          )}

          {review.mode === "full" && review.task === "edit" && review.draft && (
            <div className="space-y-2 rounded-lg bg-slate-50 p-3 text-xs dark:bg-white/5">
              <p className="font-semibold text-slate-800 dark:text-zinc-100">Full CV edit ready to apply</p>
              <p className="text-slate-600 dark:text-zinc-300">
                Experience entries: {review.draft.experience?.length ?? draft.experience.length} · Education entries: {review.draft.education?.length ?? draft.education.length}.
                You can inspect the live preview and save only when satisfied.
              </p>
              <button type="button" className={primaryStyle} disabled={editorBusy || stale}
                onClick={() => review.draft && onApplyFull(review.draft)}>
                Apply full CV edit
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
