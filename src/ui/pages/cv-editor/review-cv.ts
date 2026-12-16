import { request } from "@/ui/data";
import type { CvDraft } from "./page";

export type ReviewSection = "summary" | "experience" | "skills";
export type CvReview = { suggestion: string; notes: string[] };
type ReviewConfig = { configured: boolean };
type ReviewReply = { ok: true; value: CvReview } | { ok: false; error: string };

export function readReviewConfig() {
  return request<ReviewConfig>("read-cv-review-config");
}

export function saveReviewKey(apiKey: string | null) {
  return request<ReviewConfig>("save-cv-review-key", { apiKey });
}

export function redactReviewText(text: string, contact: CvDraft["contact"]): string {
  const knownValues = Object.values(contact).map((value) => value.trim())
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
    .replace(/\+?\d(?:[\d ().-]{6,}\d)/g, (number) =>
      number.replace(/\D/g, "").length >= 8 && !/^\d{4}\s*-\s*\d{4}$|^\d{4}-\d\d-\d\d$/.test(number)
        ? "[redacted]" : number);
}

export async function reviewCv({ section, text, jobDescription, signal }: {
  section: ReviewSection;
  text: string;
  jobDescription: string;
  signal: AbortSignal;
}): Promise<CvReview> {
  signal.throwIfAborted();
  const granted = await chrome.permissions.request({ origins: ["https://openrouter.ai/*"] });
  signal.throwIfAborted();
  if (!granted) throw new Error("Allow ApplyTrack to connect to OpenRouter to generate a suggestion.");

  return new Promise((resolve, reject) => {
    const port = chrome.runtime.connect({ name: "cv-review" });
    const abort = () => {
      port.disconnect();
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    port.onDisconnect.addListener(() => {
      signal.removeEventListener("abort", abort);
      reject(new Error(chrome.runtime.lastError?.message ?? "The review ended before a response arrived."));
    });
    port.onMessage.addListener((reply: ReviewReply) => {
      signal.removeEventListener("abort", abort);
      port.disconnect();
      if (reply.ok) resolve(reply.value);
      else reject(new Error(reply.error));
    });
    port.postMessage({ section, text, jobDescription });
  });
}
