import { Fragment, useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import Link from "@/ui/navigation";
import type { CvDraft } from "./page";
import { chatCvEdit, readReviewConfig, redactReviewText, reviewCv } from "./review-cv";
import type { AiConfig, CvChatTurn, CvReview, ReviewSection, ReviewTask } from "./review-cv";

type Target = {
  key: string;
  mode: "full" | "section";
  section?: ReviewSection;
  label: string;
  original: string;
  itemId?: string;
};

type ChatItem = CvChatTurn & { editedKeys?: string[] };

const fieldStyle = "mt-1 block w-full rounded-lg border border-slate-200 bg-white p-2 text-xs text-slate-800 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100";
const actionStyle = "rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold disabled:opacity-50 dark:border-white/15";
const primaryStyle = "rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50";

function formatInlineBold(text: string): ReactNode {
  const parts: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const match of text.matchAll(/\*\*([^*\n]+)\*\*/g)) {
    const idx = match.index ?? 0;
    if (idx > last) parts.push(text.slice(last, idx));
    parts.push(<strong key={key++}>{match[1]}</strong>);
    last = idx + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts.length ? parts : text;
}

function renderAssistantText(text: string) {
  const blocks: ReactNode[] = [];
  let bullets: string[] = [];
  const flushBullets = (key: number) => {
    if (!bullets.length) return;
    blocks.push(
      <ul key={`ul-${key}`} className="list-disc space-y-0.5 pl-4">
        {bullets.map((item, idx) => <li key={idx}>{formatInlineBold(item)}</li>)}
      </ul>,
    );
    bullets = [];
  };
  text.split(/\r?\n/).forEach((raw, idx) => {
    const line = raw.trim();
    if (!line) {
      flushBullets(idx);
      return;
    }
    if (/^[-•*]\s+/.test(line)) {
      bullets.push(line.replace(/^[-•*]\s+/, ""));
    } else {
      flushBullets(idx);
      blocks.push(<p key={`p-${idx}`}>{formatInlineBold(line)}</p>);
    }
  });
  flushBullets(9999);
  return <div className="space-y-1.5">{blocks}</div>;
}

export function ReviewPanel({
  draft,
  workingDraft,
  hasPendingEdits,
  importedSource,
  editorBusy,
  onRunningChange,
  onPreviewPatch,
  onMergePatch,
  onApplySection,
  onApplyFull,
  onClose,
}: {
  draft: CvDraft;
  workingDraft: CvDraft;
  hasPendingEdits: boolean;
  importedSource: string;
  editorBusy: boolean;
  onRunningChange?: (running: boolean) => void;
  onPreviewPatch?: (patch: Partial<CvDraft> | null) => void;
  onMergePatch?: (patch: Partial<CvDraft>) => void;
  onApplySection: (section: ReviewSection, text: string, itemId?: string) => void;
  onApplyFull: (patch: Partial<CvDraft>) => void;
  onClose: () => void;
}) {
  const targets: Target[] = [
    { key: "full", mode: "full", label: "Full CV (all sections)", original: JSON.stringify(draft) },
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
  const [includeSource, setIncludeSource] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [jobDescription, setJobDescription] = useState("");

  const [config, setConfig] = useState<AiConfig>({
    configured: false,
    provider: "openai",
    endpoint: "",
    model: "",
    contextTokens: 128_000,
    hasKey: false,
    cvEditorPersona: "",
    jobReviewPersona: "",
  });
  const [configBusy, setConfigBusy] = useState(true);

  const [review, setReview] = useState<CvReview>();
  const [suggestion, setSuggestion] = useState("");
  const [chatLog, setChatLog] = useState<ChatItem[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [error, setError] = useState("");
  const [running, setRunning] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);

  const current = targets.find((target) => target.key === selected.key);
  const stale = current?.original !== selected.original;

  useEffect(() => {
    onRunningChange?.(running);
    return () => onRunningChange?.(false);
  }, [running, onRunningChange]);

  useEffect(() => {
    let active = true;
    void readReviewConfig().then((loaded) => {
      if (active) setConfig(loaded);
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

  useEffect(() => {
    if (chatLog.length) chatEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [chatLog]);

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
    setChatLog([]);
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
    setChatLog([]);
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

  async function sendChat(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const message = chatInput.trim();
    if (!message || pending.current || editorBusy || configBusy || !config.configured) return;
    const controller = new AbortController();
    pending.current = controller;
    setError("");
    setChatInput("");
    const historyForApi: CvChatTurn[] = chatLog.map(({ role, content }) => ({ role, content }));
    setChatLog((prev) => [...prev, { role: "user", content: message }]);
    setRunning(true);
    try {
      const result = await chatCvEdit({
        endpoint: config.endpoint,
        draft,
        pendingDraft: hasPendingEdits ? workingDraft : null,
        reviewNotes: review?.notes,
        importedSource: includeSource ? importedSource : undefined,
        jobDescription,
        history: historyForApi,
        message,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        const editedKeys = result.draft ? Object.keys(result.draft).filter((k) => k !== "template") : undefined;
        setChatLog((prev) => [...prev, { role: "assistant", content: result.reply, editedKeys }]);
        if (result.draft) onMergePatch?.(result.draft);
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : "AI chat request failed.");
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setRunning(false);
      }
    }
  }

  return (
    <div className="flex flex-col gap-3.5" aria-labelledby="cv-review-title">
      <header className="flex items-start justify-between gap-2 border-b border-slate-100 pb-3 dark:border-white/10">
        <div className="min-w-0">
          <h2 id="cv-review-title" className="text-sm font-bold text-slate-900 dark:text-white">AI CV Editor</h2>
          <p className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-zinc-400">
            {config.configured
              ? `${config.model} · 128k${config.cvEditorPersona ? " · Custom persona" : ""}`
              : "Configure AI in AI Settings"}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Link href="/ai-settings" className={actionStyle}>Settings</Link>
          <button type="button" className={actionStyle} onClick={onClose}>Close</button>
        </div>
      </header>

      {!configBusy && !config.configured && (
        <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-200">
          <p>AI is not configured yet. Set your endpoint, API key, model, and optional persona in AI Settings.</p>
          <Link href="/ai-settings" className={primaryStyle + " inline-block"}>Open AI Settings</Link>
        </div>
      )}

      <form onSubmit={runAi} className="space-y-3">
        <fieldset disabled={running || !config.configured || configBusy} className="space-y-2.5">
          <label className="block text-xs font-medium text-slate-700 dark:text-zinc-300">
            Scope
            <select className={fieldStyle} value={current ? selected.key : ""} onChange={(event) => {
              const target = targets.find((item) => item.key === event.target.value);
              if (target) select(target);
            }}>
              {!current && <option value="" disabled>Select another section</option>}
              {targets.map((target) => <option key={target.key} value={target.key}>{target.label}</option>)}
            </select>
          </label>
          <label className="block text-xs font-medium text-slate-700 dark:text-zinc-300">
            Action
            <select className={fieldStyle} value={task} onChange={(event) => { setTask(event.target.value as ReviewTask); setReview(undefined); }}>
              <option value="edit">Review &amp; Edit (live diff in center)</option>
              <option value="review">Review only (ATS notes)</option>
            </select>
          </label>

          {importedSource && (
            <label className="flex items-start gap-2 text-[11px] text-slate-600 dark:text-zinc-300">
              <input type="checkbox" checked={includeSource} onChange={(event) => setIncludeSource(event.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" />
                <span>Send the original PDF or DOCX text for full CV review and chat</span>
            </label>
          )}

          {selected.mode === "section" && (
            <label className="block text-xs font-medium text-slate-700 dark:text-zinc-300">
              Section text
              <textarea className={fieldStyle} rows={3} value={reviewText} maxLength={20000}
                onChange={(event) => { setReviewText(event.target.value); setReview(undefined); }} />
            </label>
          )}

          <label className="block text-xs font-medium text-slate-700 dark:text-zinc-300">
            Instruction (optional)
            <textarea className={fieldStyle} rows={2} value={instruction} maxLength={4000}
              placeholder="e.g. Fix PDF import glitches, tighten bullets…"
              onChange={(event) => { setInstruction(event.target.value); setReview(undefined); }} />
          </label>
          <details className="text-xs">
            <summary className="cursor-pointer font-medium text-slate-600 dark:text-zinc-400">Job description (optional)</summary>
            <textarea className={fieldStyle} rows={3} value={jobDescription} maxLength={20000}
              placeholder="Paste target job description…"
              onChange={(event) => { setJobDescription(event.target.value); setReview(undefined); }} />
          </details>
        </fieldset>

        {stale && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-amber-800 dark:text-amber-300" role="status">
            CV changed. {current && <button type="button" className={actionStyle} disabled={running} onClick={() => select(current)}>Load latest</button>}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" className={primaryStyle + " flex-1"}
            disabled={editorBusy || configBusy || !config.configured || running || stale || (selected.mode === "section" && !reviewText.trim())}>
            {task === "review" ? "Run ATS review" : selected.mode === "full" ? "Review & Edit full CV" : "Review & Edit section"}
          </button>
          {running && (
            <button type="button" className={actionStyle} onClick={() => pending.current?.abort()}>Cancel</button>
          )}
        </div>
      </form>

      {error && <p role="alert" className="rounded-lg bg-rose-50 px-2.5 py-2 text-xs text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">{error}</p>}
      {running && <p role="status" className="text-xs text-slate-500 dark:text-zinc-400">AI sedang memproses…</p>}

      {review && (
        <div className="space-y-3 border-t border-slate-100 pt-3 dark:border-white/10">
          {review.notes.length > 0 && (
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-zinc-400">ATS Review Notes</h3>
              <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs leading-relaxed text-slate-700 dark:text-zinc-200">
                {review.notes.map((note, index) => <li key={index}>{note}</li>)}
              </ul>
            </div>
          )}

          {review.mode === "section" && review.task === "edit" && (
            <div className="space-y-2">
              <label className="block text-xs font-medium text-slate-700 dark:text-zinc-300">
                Edited text
                <textarea className={fieldStyle} rows={4} value={suggestion} maxLength={5000}
                  onChange={(event) => {
                    const next = event.target.value;
                    setSuggestion(next);
                    onPreviewPatch?.(buildSectionPatch(selected, next));
                  }} />
              </label>
              {/\[redacted\]/i.test(suggestion) && (
                <p role="alert" className="text-[11px] text-amber-800 dark:text-amber-300">
                  Contains [redacted]. Remove or replace before applying.
                </p>
              )}
              <button type="button" className={primaryStyle + " w-full"} disabled={editorBusy || stale || !suggestion.trim()}
                onClick={() => selected.section && onApplySection(selected.section, suggestion.trim(), selected.itemId)}>
                Apply section edit
              </button>
            </div>
          )}

          {review.mode === "full" && review.task === "edit" && review.draft && (
            <button type="button" className={primaryStyle + " w-full"} disabled={editorBusy || stale}
              onClick={() => review.draft && onApplyFull(review.draft)}>
              Apply all edits
            </button>
          )}
        </div>
      )}

      {config.configured && (
        <div className="space-y-2.5 border-t border-slate-100 pt-3 dark:border-white/10">
          {chatLog.length > 0 && (
            <div className="space-y-2.5" aria-live="polite">
              {chatLog.map((item, idx) => (
                <Fragment key={idx}>
                  {item.role === "user" ? (
                    <div className="ml-auto max-w-[88%] rounded-xl rounded-br-sm bg-indigo-600 px-3 py-2 text-xs leading-relaxed text-white">
                      {item.content}
                    </div>
                  ) : (
                    <div className="space-y-1 text-xs leading-relaxed text-slate-700 dark:text-zinc-200">
                      {renderAssistantText(item.content)}
                      {item.editedKeys && item.editedKeys.length > 0 && (
                        <p className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                          Updated in center diff: {item.editedKeys.join(", ")}
                        </p>
                      )}
                    </div>
                  )}
                </Fragment>
              ))}
              <div ref={chatEndRef} />
            </div>
          )}
          <p className="text-xs text-slate-600 dark:text-zinc-300">Sending a message shares your CV and chat context with your configured AI endpoint.</p>
          <form onSubmit={sendChat} className="sticky bottom-0 flex gap-1.5 bg-white pt-2 dark:bg-[#111216]">
            <input
              type="text"
              value={chatInput}
              maxLength={3000}
              disabled={running || editorBusy || configBusy}
              onChange={(event) => setChatInput(event.target.value)}
              placeholder="Beri masukan / minta revisi bagian CV…"
              className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-indigo-500 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100"
            />
            <button type="submit" className={primaryStyle} disabled={running || editorBusy || configBusy || !chatInput.trim()}>
              Send
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
