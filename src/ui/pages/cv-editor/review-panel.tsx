import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { CvDraft } from "./page";
import { readReviewConfig, redactReviewText, reviewCv, saveReviewKey } from "./review-cv";
import type { CvReview, ReviewSection } from "./review-cv";

type Target = {
  key: string;
  section: ReviewSection;
  label: string;
  original: string;
  experienceId?: string;
};

const fieldStyle = "mt-1 block w-full rounded-lg border border-slate-200 bg-white p-2 text-sm text-slate-800 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100";
const actionStyle = "rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold disabled:opacity-50 dark:border-white/15";
const primaryStyle = "rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50";

export function ReviewPanel({ draft, editorBusy, onApply, onClose }: {
  draft: CvDraft;
  editorBusy: boolean;
  onApply: (section: ReviewSection, text: string, experienceId?: string) => void;
  onClose: () => void;
}) {
  const targets: Target[] = [
    { key: "summary", section: "summary", label: "Professional summary", original: draft.summary },
    ...draft.experience.map((item, index): Target => ({
      key: `experience:${item.id}`,
      section: "experience",
      label: item.jobTitle.trim() ? `Experience · ${item.jobTitle.trim()}` : `Experience ${index + 1}`,
      original: item.description,
      experienceId: item.id,
    })),
    { key: "skills", section: "skills", label: "Skills", original: draft.skills },
  ];
  const first = targets.find((target) => target.original.trim()) ?? targets[0];
  const [selected, setSelected] = useState(first);
  const [reviewText, setReviewText] = useState(() => redactReviewText(first.original, draft.contact));
  const [jobDescription, setJobDescription] = useState("");
  const [configured, setConfigured] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [configBusy, setConfigBusy] = useState(true);
  const [review, setReview] = useState<CvReview>();
  const [suggestion, setSuggestion] = useState("");
  const [error, setError] = useState("");
  const [running, setRunning] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const current = targets.find((target) => target.key === selected.key);
  const stale = current?.original !== selected.original;

  useEffect(() => {
    let active = true;
    void readReviewConfig().then(({ configured: hasKey }) => {
      if (active) setConfigured(hasKey);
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

  async function saveKey(value: string | null) {
    setConfigBusy(true);
    setError("");
    try {
      const result = await saveReviewKey(value);
      setConfigured(result.configured);
      setApiKey("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the AI API key.");
    } finally {
      setConfigBusy(false);
    }
  }

  function select(target: Target) {
    setSelected(target);
    setReviewText(redactReviewText(target.original, draft.contact));
    setReview(undefined);
    setError("");
  }

  async function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || editorBusy || configBusy || !configured || !reviewText.trim() || stale) return;
    const controller = new AbortController();
    pending.current = controller;
    setError("");
    setReview(undefined);
    setRunning(true);
    try {
      const result = await reviewCv({
        section: selected.section,
        text: reviewText,
        jobDescription,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        setReview(result);
        setSuggestion(result.suggestion);
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : "Could not review this section.");
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setRunning(false);
      }
    }
  }

  return (
    <section className="card space-y-4 p-4 sm:p-5" aria-labelledby="cv-review-title">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="cv-review-title" className="text-base font-bold">Review with AI</h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-zinc-400">Review one CV section with GPT-4.1 Mini through OpenRouter.</p>
        </div>
        <button type="button" className={actionStyle} onClick={onClose}>Close review</button>
      </header>
      <div className="space-y-3 rounded-lg bg-slate-50 p-3 dark:bg-white/5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold">OpenRouter API key</h3>
          {configured && <span role="status" className="text-xs text-slate-600 dark:text-zinc-300">Key saved</span>}
        </div>
        <p className="text-xs text-slate-600 dark:text-zinc-400">The key is saved in ApplyTrack’s encrypted local vault. It is sent to OpenRouter with your review request.</p>
        <form onSubmit={(event) => { event.preventDefault(); if (!configBusy && !running && apiKey.trim()) void saveKey(apiKey.trim()); }} className="flex flex-wrap items-end gap-2">
          <input aria-label="OpenRouter API key" type="password" autoComplete="off" spellCheck={false} value={apiKey}
            disabled={configBusy || running} maxLength={217}
            onChange={(event) => setApiKey(event.target.value)} placeholder={configured ? "Enter a new key to replace the saved key" : "Paste an OpenRouter API key"}
            className={fieldStyle + " min-w-0 flex-1 basis-52"} />
          <button className={primaryStyle} type="submit" disabled={configBusy || running || !apiKey.trim()}>{configBusy ? "Working…" : configured ? "Replace key" : "Save key"}</button>
          {configured && <button type="button" className={actionStyle} disabled={configBusy || running} onClick={() => void saveKey(null)}>Remove key</button>}
        </form>
      </div>
      <form onSubmit={generate} className="space-y-4">
        <fieldset disabled={running || !configured || configBusy} className="grid min-w-0 gap-3 md:grid-cols-2">
          <label className="text-sm font-medium md:col-span-2">
            CV section
            <select className={fieldStyle} value={current ? selected.key : ""} onChange={(event) => {
              const target = targets.find((item) => item.key === event.target.value);
              if (target) select(target);
            }}>
              {!current && <option value="" disabled>Select another section</option>}
              {targets.map((target) => <option key={target.key} value={target.key}>{target.label}</option>)}
            </select>
          </label>
          <label className="text-sm font-medium">
            Text used for review
            <textarea className={fieldStyle} rows={5} value={reviewText} maxLength={5000}
              onChange={(event) => { setReviewText(event.target.value); setReview(undefined); }} />
            <span className="mt-1 block text-xs font-normal text-slate-500 dark:text-zinc-400">Check the text and remove details you prefer to keep out of the review.</span>
          </label>
          <label className="text-sm font-medium">
            Job description (optional)
            <textarea className={fieldStyle} rows={5} value={jobDescription} maxLength={5000}
              onChange={(event) => { setJobDescription(event.target.value); setReview(undefined); }} />
          </label>
        </fieldset>
        {stale && (
          <div className="flex flex-wrap items-center gap-2 text-sm" role="status">
            The CV section changed. Load the latest text to review it again.
            {current && <button type="button" className={actionStyle} disabled={running} onClick={() => select(current)}>Load latest text</button>}
          </div>
        )}
        <p className="text-xs text-slate-600 dark:text-zinc-400">When you select Generate suggestion, the text in both fields above is sent to OpenRouter and the model provider for processing. The provider may charge your API credits and applies its own data policies. Contact details are masked where recognized, but review the text yourself before sending.</p>
        {error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{error}</p>}
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" className={primaryStyle} disabled={editorBusy || configBusy || !configured || running || stale || !reviewText.trim()}>
            Generate suggestion
          </button>
          {running && (
            <>
              <button type="button" className={actionStyle} onClick={() => pending.current?.abort()}>Cancel</button>
              <span role="status" className="text-sm">
                Preparing your suggestion…
              </span>
            </>
          )}
        </div>
      </form>
      {review && (
        <div className="space-y-3 border-t border-slate-200 pt-4 dark:border-white/10">
          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <h3 className="text-sm font-medium">Original CV section</h3>
              <p className="mt-1 whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-2 text-sm dark:bg-white/5">{selected.original}</p>
            </div>
            <label className="text-sm font-medium">
              Suggested text
              <textarea className={fieldStyle} rows={5} value={suggestion} maxLength={5000}
                onChange={(event) => setSuggestion(event.target.value)} />
            </label>
          </div>
          {review.notes.length > 0 && (
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {review.notes.map((note, index) => <li key={index}>{note}</li>)}
            </ul>
          )}
          <button type="button" className={primaryStyle} disabled={editorBusy || stale || !suggestion.trim()}
            onClick={() => onApply(selected.section, suggestion.trim(), selected.experienceId)}>
            Apply suggestion
          </button>
        </div>
      )}
    </section>
  );
}
