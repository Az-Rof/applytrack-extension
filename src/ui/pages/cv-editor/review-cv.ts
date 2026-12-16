import { request } from "@/ui/data";
import type { CvDraft } from "./page";

export type AiProvider = "openai" | "anthropic";
export type ReviewSection =
  | "summary"
  | "experience"
  | "education"
  | "skills"
  | "certifications"
  | "projects"
  | "languages"
  | "volunteer";
export type ReviewMode = "full" | "section";
export type ReviewTask = "edit" | "review";

export type AiConfig = {
  configured: boolean;
  provider: AiProvider;
  endpoint: string;
  model: string;
  contextTokens: number;
  hasKey: boolean;
  cvEditorPersona: string;
  jobReviewPersona: string;
};

export type AiConfigInput = {
  provider: AiProvider;
  endpoint: string;
  model: string;
  apiKey?: string | null;
  cvEditorPersona?: string;
  jobReviewPersona?: string;
} | { clear: true };

export type CvReview = {
  mode: ReviewMode;
  task: ReviewTask;
  notes: string[];
  suggestion?: string;
  draft?: Partial<CvDraft>;
};

type ReviewReply = { ok: true; value: CvReview } | { ok: false; error: string };

export function readReviewConfig() {
  return request<AiConfig>("read-cv-review-config");
}

export function saveReviewConfig(config: AiConfigInput) {
  return request<AiConfig>("save-cv-review-key", config);
}

export function redactReviewText(text: string, contact: CvDraft["contact"]): string {
  const nameParts = contact.fullName.trim().split(/\s+/).filter((part) => part.length >= 3);
  const contactValues = Object.entries(contact)
    .filter(([key, value]) => !(key === "location" && /^(?:remote|hybrid|onsite|on-site)$/i.test(value.trim())))
    .map(([, value]) => value.trim());
  const knownValues = [...new Set([...contactValues, ...nameParts])]
    .filter((value) => value.length > 1).sort((a, b) => b.length - a.length);
  let redacted = text;
  for (const value of knownValues) {
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    const match = new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}(?=$|[^\\p{L}\\p{N}])`, "giu");
    redacted = redacted.replace(match, "$1[redacted]");
  }
  return redacted
    .replace(/[\w.!#$%&'*+/=?^_`{|}~-]+@[\w.-]+\.[a-z]{2,}/gi, "[redacted]")
    .replace(/(?:https?:\/\/)?(?:[\w-]+\.)?linkedin\.com\/in\/[^\s,;]+/gi, "[redacted]")
    .replace(/(?:https?:\/\/)?(?:www\.)?github\.com\/[\w.-]+/gi, "[redacted]")
    .replace(/(?:\+?\d|\(\d)[\d ().–-]{6,}\d/g, (number) => {
      const digits = number.replace(/\D/g, "").length;
      const nonPhone = /^\d{4}\s*[-–]\s*\d{4}$|^\d{4}[-.]\d\d[-.]\d\d$|^\d\d\.\d\d\.\d{4}$|^\d{1,3}(?:\.\d{3})+$/.test(number);
      return digits >= 8 && !nonPhone ? "[redacted]" : number;
    });
}

export type CvChatTurn = { role: "user" | "assistant"; content: string };
export type CvChatReply = { reply: string; draft?: Partial<CvDraft> };

export async function chatCvEdit({
  endpoint,
  draft,
  pendingDraft,
  reviewNotes,
  importedSource,
  jobDescription,
  history,
  message,
  signal,
}: {
  endpoint: string;
  draft: CvDraft;
  pendingDraft?: CvDraft | null;
  reviewNotes?: string[];
  importedSource?: string;
  jobDescription: string;
  history: CvChatTurn[];
  message: string;
  signal: AbortSignal;
}): Promise<CvChatReply> {
  signal.throwIfAborted();
  let originPattern: string;
  try {
    originPattern = new URL(endpoint).origin + "/*";
  } catch {
    throw new Error("Enter a valid AI endpoint URL in AI Settings.");
  }
  const granted = await chrome.permissions.request({ origins: [originPattern] });
  signal.throwIfAborted();
  if (!granted) throw new Error(`Allow ApplyTrack to connect to ${originPattern} to chat with the AI editor.`);

  return new Promise((resolve, reject) => {
    const port = chrome.runtime.connect({ name: "cv-review" });
    const abort = () => {
      port.disconnect();
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    port.onDisconnect.addListener(() => {
      signal.removeEventListener("abort", abort);
      reject(new Error(chrome.runtime.lastError?.message ?? "The AI chat ended before a response arrived."));
    });
    port.onMessage.addListener((reply: { ok: true; value: CvChatReply } | { ok: false; error: string }) => {
      signal.removeEventListener("abort", abort);
      port.disconnect();
      if (reply.ok) resolve(reply.value);
      else reject(new Error(reply.error));
    });
    port.postMessage({ type: "cv-edit-chat", endpoint, draft, pendingDraft, reviewNotes, importedSource, jobDescription, history, message });
  });
}

export async function reviewCv({
  endpoint,
  mode,
  task,
  section,
  text,
  draft,
  importedSource,
  instruction,
  jobDescription,
  signal,
}: {
  endpoint: string;
  mode: ReviewMode;
  task: ReviewTask;
  section?: ReviewSection;
  text?: string;
  draft?: CvDraft;
  importedSource?: string;
  instruction: string;
  jobDescription: string;
  signal: AbortSignal;
}): Promise<CvReview> {
  signal.throwIfAborted();
  let originPattern: string;
  try {
    originPattern = new URL(endpoint).origin + "/*";
  } catch {
    throw new Error("Enter a valid AI endpoint URL in settings.");
  }
  const granted = await chrome.permissions.request({ origins: [originPattern] });
  signal.throwIfAborted();
  if (!granted) throw new Error(`Allow ApplyTrack to connect to ${originPattern} to run the AI editor.`);

  return new Promise((resolve, reject) => {
    const port = chrome.runtime.connect({ name: "cv-review" });
    const abort = () => {
      port.disconnect();
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    port.onDisconnect.addListener(() => {
      signal.removeEventListener("abort", abort);
      reject(new Error(chrome.runtime.lastError?.message ?? "The AI request ended before a response arrived."));
    });
    port.onMessage.addListener((reply: ReviewReply) => {
      signal.removeEventListener("abort", abort);
      port.disconnect();
      if (reply.ok) resolve(reply.value);
      else reject(new Error(reply.error));
    });
    port.postMessage({ endpoint, mode, task, section, text, draft, importedSource, instruction, jobDescription });
  });
}
