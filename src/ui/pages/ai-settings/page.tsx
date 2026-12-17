"use client";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Sparkles, Check, LoaderCircle, RotateCcw } from "lucide-react";
import { readReviewConfig, saveReviewConfig } from "../cv-editor/review-cv";
import type { AiConfig, AiProvider } from "../cv-editor/review-cv";

const defaultEndpoints: Record<AiProvider, string> = {
  openai: "https://openrouter.ai/api/v1/chat/completions",
  anthropic: "https://api.anthropic.com/v1/messages",
};
const defaultModels: Record<AiProvider, string> = {
  openai: "openai/gpt-4.1-mini",
  anthropic: "claude-sonnet-4-20250514",
};
const defaultPersonaHints = {
  cvEditor: "You are an expert ATS CV Reviewer and Editor inside ApplyTrack.",
  jobReview: "You are a candid, practical recruiter and career advisor. Explain where the candidate's experience, seniority, or technical skills fall short. Use English unless the user requests another language.",
};

const fieldStyle = "mt-1.5 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100";

export default function AiSettingsPage() {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [savedNotice, setSavedNotice] = useState("");
  const [error, setError] = useState("");

  const [config, setConfig] = useState<AiConfig>({
    configured: false,
    provider: "openai",
    endpoint: defaultEndpoints.openai,
    model: defaultModels.openai,
    contextTokens: 128_000,
    hasKey: false,
    cvEditorPersona: "",
    jobReviewPersona: "",
  });
  const [provider, setProvider] = useState<AiProvider>("openai");
  const [endpoint, setEndpoint] = useState(defaultEndpoints.openai);
  const [model, setModel] = useState(defaultModels.openai);
  const [apiKey, setApiKey] = useState("");
  const [cvEditorPersona, setCvEditorPersona] = useState("");
  const [jobReviewPersona, setJobReviewPersona] = useState("");

  useEffect(() => {
    let active = true;
    void readReviewConfig().then((loaded) => {
      if (!active) return;
      setConfig(loaded);
      setProvider(loaded.provider);
      setEndpoint(loaded.endpoint);
      setModel(loaded.model);
      setCvEditorPersona(loaded.cvEditorPersona ?? "");
      setJobReviewPersona(loaded.jobReviewPersona ?? "");
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : "Could not load AI settings.");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, []);

  const switchProvider = (next: AiProvider) => {
    setProvider(next);
    if (!endpoint.trim() || endpoint === defaultEndpoints[provider]) setEndpoint(defaultEndpoints[next]);
    if (!model.trim() || model === defaultModels[provider]) setModel(defaultModels[next]);
  };

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    setSavedNotice("");
    try {
      const saved = await saveReviewConfig({
        provider,
        endpoint: endpoint.trim(),
        model: model.trim(),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        cvEditorPersona,
        jobReviewPersona,
      });
      setConfig(saved);
      setProvider(saved.provider);
      setEndpoint(saved.endpoint);
      setModel(saved.model);
      setCvEditorPersona(saved.cvEditorPersona ?? "");
      setJobReviewPersona(saved.jobReviewPersona ?? "");
      setApiKey("");
      setSavedNotice("AI settings saved to your encrypted local vault.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save AI settings.");
    } finally {
      setBusy(false);
    }
  }

  async function clear() {
    if (!window.confirm("Clear your saved AI endpoint, API key, model, and persona overrides?")) return;
    setBusy(true);
    setError("");
    setSavedNotice("");
    try {
      const cleared = await saveReviewConfig({ clear: true });
      setConfig(cleared);
      setProvider(cleared.provider);
      setEndpoint(cleared.endpoint);
      setModel(cleared.model);
      setCvEditorPersona("");
      setJobReviewPersona("");
      setApiKey("");
      setSavedNotice("AI settings cleared.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not clear AI settings.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-3xl space-y-5 pb-10">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
              <Sparkles className="h-4 w-4" />
            </span>
            <h1 className="text-2xl font-bold tracking-tight text-[#1C1C1C] dark:text-white">AI Settings</h1>
          </div>
          <p className="mt-1.5 text-sm text-slate-500 dark:text-zinc-400">
            Global AI provider, model, and persona settings shared by ATS CV Editor and AI Job Review.
          </p>
        </div>
        <span className={`rounded-full px-3 py-1 text-xs font-semibold ${config.configured ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300" : "bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-zinc-300"}`}>
          {config.configured ? "Configured · 128k context" : "Not configured"}
        </span>
      </header>

      {loading && (
        <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-500 dark:border-white/10 dark:bg-white/[.03] dark:text-zinc-400">
          <LoaderCircle className="h-4 w-4 animate-spin" /> Loading encrypted AI settings…
        </div>
      )}
      {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-500/20 dark:bg-rose-500/10 dark:text-rose-200">{error}</div>}
      {savedNotice && <div role="status" className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-500/20 dark:bg-emerald-500/10 dark:text-emerald-200"><Check className="h-4 w-4" /> {savedNotice}</div>}

      <form onSubmit={save} className="space-y-5">
        <fieldset disabled={loading || busy} className="space-y-5">
          <section className="card space-y-4 p-5">
            <div>
              <h2 className="text-sm font-bold text-slate-800 dark:text-zinc-100">Provider &amp; Model</h2>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                Supports any OpenAI-compatible or Anthropic-compatible endpoint (including OpenRouter, custom proxies, and local Ollama). Stored encrypted in your local vault.
              </p>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="text-xs font-semibold text-slate-600 dark:text-zinc-300">
                API format
                <select className={fieldStyle} value={provider} onChange={(event) => switchProvider(event.target.value as AiProvider)}>
                  <option value="openai">OpenAI-compatible (/chat/completions)</option>
                  <option value="anthropic">Anthropic-compatible (/messages)</option>
                </select>
              </label>
              <label className="text-xs font-semibold text-slate-600 dark:text-zinc-300">
                AI model
                <input className={fieldStyle} type="text" value={model} maxLength={200} required
                  placeholder={defaultModels[provider]} onChange={(event) => setModel(event.target.value)} />
              </label>
              <label className="text-xs font-semibold text-slate-600 dark:text-zinc-300 sm:col-span-2">
                URL endpoint
                <input className={fieldStyle} type="url" value={endpoint} maxLength={500} required
                  placeholder={defaultEndpoints[provider]} onChange={(event) => setEndpoint(event.target.value)} />
                <span className="mt-1 block font-normal text-slate-400 dark:text-zinc-500">
                  Base URLs ending in <code>/v1</code> are normalized automatically.
                </span>
              </label>
              <label className="text-xs font-semibold text-slate-600 dark:text-zinc-300 sm:col-span-2">
                API key {config.hasKey && <span className="font-normal text-emerald-700 dark:text-emerald-300">(key saved for the current provider and origin)</span>}
                <input className={fieldStyle} type="password" autoComplete="off" spellCheck={false} value={apiKey} maxLength={500}
                  placeholder={config.hasKey ? "Enter a new key to replace saved key" : "Paste API key (optional for http://localhost)"}
                  onChange={(event) => setApiKey(event.target.value)} />
              </label>
            </div>
          </section>

          <section className="card space-y-4 p-5">
            <div>
              <h2 className="text-sm font-bold text-slate-800 dark:text-zinc-100">Persona Override (Optional)</h2>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                Customize the tone, language, or role of the AI. Leave blank to use ApplyTrack’s built-in persona (output JSON schema &amp; anti-fabrication rules are always preserved).
              </p>
            </div>
            <div className="space-y-4">
              <div>
                <div className="flex items-center justify-between">
                  <label htmlFor="cv-editor-persona" className="text-xs font-semibold text-slate-600 dark:text-zinc-300">
                    ATS CV Editor persona
                  </label>
                  {cvEditorPersona && (
                    <button type="button" onClick={() => setCvEditorPersona("")} className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-800 dark:text-zinc-400 dark:hover:text-zinc-200">
                      <RotateCcw className="h-3 w-3" /> Reset default
                    </button>
                  )}
                </div>
                <textarea id="cv-editor-persona" className={fieldStyle} rows={3} maxLength={4000} value={cvEditorPersona}
                  placeholder={`Default: ${defaultPersonaHints.cvEditor}`}
                  onChange={(event) => setCvEditorPersona(event.target.value)} />
              </div>

              <div>
                <div className="flex items-center justify-between">
                  <label htmlFor="job-review-persona" className="text-xs font-semibold text-slate-600 dark:text-zinc-300">
                    AI Job Review persona (Side Panel)
                  </label>
                  {jobReviewPersona && (
                    <button type="button" onClick={() => setJobReviewPersona("")} className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-800 dark:text-zinc-400 dark:hover:text-zinc-200">
                      <RotateCcw className="h-3 w-3" /> Reset default
                    </button>
                  )}
                </div>
                <textarea id="job-review-persona" className={fieldStyle} rows={3} maxLength={4000} value={jobReviewPersona}
                  placeholder={`Default: ${defaultPersonaHints.jobReview}`}
                  onChange={(event) => setJobReviewPersona(event.target.value)} />
              </div>
            </div>
          </section>

          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" disabled={busy || !endpoint.trim() || !model.trim()}
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50">
              {busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
              {busy ? "Saving…" : "Save AI settings"}
            </button>
            {config.configured && (
              <button type="button" onClick={() => void clear()} disabled={busy}
                className="inline-flex h-10 items-center gap-2 rounded-xl border border-rose-200 bg-white px-4 text-sm font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-500/20 dark:bg-white/[.04] dark:text-rose-300">
                Clear settings
              </button>
            )}
          </div>
        </fieldset>
      </form>
    </main>
  );
}
