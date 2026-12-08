import { readJobPage } from "../capture.mjs";

/**
 * ApplyTrack — Content Script
 *
 * Strategy:
 *  1. Snapshot job details when the user starts applying.
 *  2. Detect the site's submission confirmation.
 *  3. Send the payload to the background service worker, which writes to the local vault.
 */

const PLATFORM_RULES = {
  "glints.com": { name: "Glints" },
  "id.jobstreet.com": { name: "JobStreet" },
  "linkedin.com": { name: "LinkedIn" },
  "kalibrr.com": { name: "Kalibrr" },
  "kalibrr.id": { name: "Kalibrr" },
  "indeed.com": { name: "Indeed" },
};

function platformForHost() {
  const host = location.hostname.replace(/^www\./, "");
  for (const key of Object.keys(PLATFORM_RULES)) {
    if (host === key || host.endsWith(`.${key}`)) return PLATFORM_RULES[key].name;
  }
  return "Others";
}

/* ------------------------------- scraping ------------------------------- */

function firstText(selectors) {
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el && el.textContent && el.textContent.trim()) {
      return el.textContent.trim().replace(/\s+/g, " ");
    }
  }
  return "";
}

/** Parse schema.org baseSalary (single value or min–max range) to text. */
function jsonLdSalary(node) {
  const bs = node.baseSalary;
  const v = bs?.value ?? {};
  const currency = bs?.currency || v.currency || "";
  if (v.value != null) {
    return `${v.value}${currency ? ` ${currency}` : ""}`.trim();
  }
  if (v.minValue != null || v.maxValue != null) {
    const range = [v.minValue, v.maxValue].filter((x) => x != null).join(" - ");
    const unit = v.unitText ? ` / ${String(v.unitText).toLowerCase()}` : "";
    return `${range}${currency ? ` ${currency}` : ""}${unit}`.trim();
  }
  return "";
}

/** Standalone employment-type words (EN/ID) → canonical label. */
const EMPLOYMENT_TYPE_WORDS = {
  "full-time": "Full-time",
  "full time": "Full-time",
  "penuh waktu": "Full-time",
  permanent: "Full-time",
  "part-time": "Part-time",
  "part time": "Part-time",
  "paruh waktu": "Part-time",
  contract: "Contract",
  kontrak: "Contract",
  temporary: "Contract",
  internship: "Internship",
  intern: "Internship",
  magang: "Internship",
  freelance: "Freelance",
  full_time: "Full-time",
  part_time: "Part-time",
  contractor: "Contractor",
  project_based: "Freelance",
};

/** Scan small leaf elements for a standalone employment-type word. */
function findEmploymentType() {
  const els = document.querySelectorAll("div, span, p, li, td, a, button");
  const limit = Math.min(els.length, 3000);
  for (let i = 0; i < limit; i++) {
    const el = els[i];
    if (el.children.length > 0) continue; // leaves only — avoid big containers
    const text = (el.textContent ?? "").trim().toLowerCase().replace(/\s+/g, " ");
    if (!text || text.length > 25) continue;
    const mapped = EMPLOYMENT_TYPE_WORDS[text];
    if (mapped) return mapped;
  }
  return "";
}

/** Best-effort: first salary-looking amount (Rp/IDR) in the main content. */
function findSalaryText() {
  const root = document.querySelector("main") ?? document.body;
  const text = (root.innerText || "").replace(/\s+/g, " ");
  const m = text.match(
    /(?:Rp|IDR)\s?[\d.,]+\s*(?:[-–—]\s*(?:Rp\s?)?[\d.,]+)?(?:\s*\/?\s*(?:bulan|bln|month|jam|hour|hari|day|tahun|thn|year))?/i,
  );
  return m ? m[0].trim() : "";
}

function fromJsonLd() {
  const scripts = document.querySelectorAll('script[type="application/ld+json"]');
  for (const s of scripts) {
    try {
      const data = JSON.parse(s.textContent);
      const list = (Array.isArray(data) ? data : [data])
        .flatMap((node) => [node, ...(Array.isArray(node?.["@graph"]) ? node["@graph"] : [])]);
      for (const node of list) {
        if (node?.["@type"] === "JobPosting" || node?.["@type"]?.includes?.("JobPosting")) {
          return {
            jobTitle: node.title ?? "",
            companyName:
              (typeof node.hiringOrganization === "string"
                ? node.hiringOrganization
                : node.hiringOrganization?.name) ?? "",
            location: [node.jobLocation].flat().map((place) => {
              const address = place?.address;
              if (typeof address === "string") return address.trim();
              const parts = [address?.addressLocality, address?.addressRegion]
                .filter((value) => typeof value === "string" && value.trim()).map((value) => value.trim());
              const country = address?.addressCountry?.name ?? address?.addressCountry;
              return [...new Set(parts)].join(", ") || (typeof country === "string" ? country.trim() : "");
            }).filter(Boolean).join(" · ") || (node.jobLocationType === "TELECOMMUTE" ? "Remote" : ""),
            employmentType: Array.isArray(node.employmentType)
              ? node.employmentType[0]
              : node.employmentType ?? "",
            salary: jsonLdSalary(node),
            description: (node.description ?? "").replace(/<[^>]+>/g, " ").slice(0, 3000),
          };
        }
      }
    } catch {
      /* ignore malformed JSON-LD */
    }
  }
  return null;
}

function companyNearJobTitle(selector, companyLink) {
  const heading = document.querySelector(selector) ?? document.querySelector("h1");
  const header = heading?.closest([
    "header", "[data-testid*='JobInfoHeader']",
    ".job-details-jobs-unified-top-card", ".jobs-unified-top-card",
    ".jobsearch-JobInfoHeader",
  ].join(", "));
  if (!header) return "";
  const names = new Set([...header.querySelectorAll(companyLink)]
    .map((link) => (link.innerText ?? "").trim().replace(/\s+/g, " "))
    .filter(Boolean));
  return names.size === 1 ? [...names][0] : "";
}

function linkedInDetailsNearApply(button) {
  for (let node = button.parentElement, depth = 0; node && depth < 7; node = node.parentElement, depth++) {
    const headings = node.querySelectorAll("h1, h2, [role='heading']");
    if (!headings.length) continue;
    if (headings.length > 1) return {};
    const links = node.querySelectorAll("a[href*='/company/'], a[href*='/showcase/']");
    const names = new Set([...links].map((link) => link.innerText?.trim()).filter(Boolean));
    if (names.size > 1) return {};
    if (names.size === 1) return {
      jobTitle: headings[0].innerText?.trim().slice(0, 200),
      companyName: [...names][0].slice(0, 200),
    };
  }
  return {};
}

function selectedLinkedInJobId() {
  if (!/^\/jobs\//i.test(location.pathname)) return;
  const id = location.pathname.match(/^\/jobs\/view\/(?:[^/]+-)?(\d{1,24})\/?$/i)?.[1] ??
    new URLSearchParams(location.search).get("currentJobId");
  return /^\d{1,24}$/.test(id ?? "") ? id : undefined;
}

function linkedInSelectedCard(id) {
  if (!id) return {};
  const card = document.querySelector(`[data-job-id="${id}"], [data-occludable-job-id="${id}"]`);
  if (!card) return {};
  const title = card.querySelector(".job-card-list__title, a[href*='/jobs/view/']");
  const company = card.querySelector(".job-card-container__primary-description, .artdeco-entity-lockup__subtitle, [data-testid='company-name']");
  return { jobTitle: title?.innerText?.trim(), companyName: company?.innerText?.trim() };
}

function scrapePage() {
  const platform = platformForHost();
  const jsonLd = fromJsonLd() ?? {};

  let jobTitle = jsonLd.jobTitle;
  let companyName = jsonLd.companyName;
  const linkedInId = platform === "LinkedIn" ? selectedLinkedInJobId() : undefined;

  // Platform-specific selectors (best-effort, kept short & resilient)
  if (platform === "LinkedIn") {
    const card = linkedInSelectedCard(linkedInId);
    jobTitle ||= firstText([
      ".job-details-jobs-unified-top-card__job-title h1",
      ".jobs-unified-top-card__job-title",
    ]);
    jobTitle ||= card.jobTitle;
    companyName ||= firstText([
      ".job-details-jobs-unified-top-card__company-name",
      ".jobs-unified-top-card__company-name",
      ".jobs-details__main-content a[href*='/company/']",
      ".jobs-search__job-details--container a[href*='/company/']",
    ]);
    companyName ||= card.companyName;
    companyName ||= companyNearJobTitle("main h1", "a[href*='/company/'], a[href*='/showcase/']");
    if (!companyName && /^\/jobs\/view\/(?:[^/]+-)?\d+\/?$/i.test(location.pathname)) {
      companyName = new URLSearchParams(location.search).get("companyName")?.trim().slice(0, 200);
    }
    const [titleHint, companyHint, siteHint] = document.title.split("|").map((part) => part.trim());
    if (linkedInId && siteHint === "LinkedIn" && companyHint && (!jobTitle || jobTitle === titleHint)) {
      jobTitle ||= titleHint;
      companyName ||= companyHint;
    }
    if (/^\/jobs\/view\//i.test(location.pathname)) jobTitle ||= firstText(["main h1", "h1"]);
  } else if (platform === "Glints") {
    jobTitle ||= firstText(["h1"]);
    companyName ||= firstText(["a[href*='/companies/']", "[data-testid='company-name']"]);
  } else if (platform === "JobStreet") {
    jobTitle ||= firstText(["[data-automation='job-detail-title']", "main h1"]);
    companyName ||= firstText(["[data-automation='advertiser-name']", "[data-automation='job-detail-company']"]);
  } else if (platform === "Kalibrr") {
    jobTitle ||= firstText(["h1"]);
    companyName ||= firstText(["a[href*='/c/']", ".company-name"]);
  } else if (platform === "Indeed") {
    jobTitle ||= firstText([".jobsearch-JobInfoHeader-title", "h1"]);
    companyName ||= firstText([
      "[data-testid='inlineHeader-companyName']",
      "[data-testid='companyName']",
      "[data-company-name='true']",
      ".jobsearch-InlineCompanyRating-companyName",
      ".jobsearch-CompanyInfoContainer a",
    ]);
    companyName ||= companyNearJobTitle(".jobsearch-JobInfoHeader-title", "a[href*='/cmp/']");
  }

  jobTitle ||= platform === "LinkedIn" ? "" : document.title.split(/[|\-–]/)[0].trim();
  const canonical = linkedInId
    ? `https://www.linkedin.com/jobs/view/${linkedInId}`
    : document.querySelector('link[rel="canonical"]')?.href ?? location.href;

  return {
    jobTitle,
    companyName,
    platform,
    location: (jsonLd.location || firstText(["[data-automation='job-detail-location']", "[data-test-job-location]",
      "[data-testid='job-location']", ".topcard__flavor--bullet", ".location"])).slice(0, 200),
    employmentType: (() => {
      const raw = jsonLd.employmentType || findEmploymentType();
      return EMPLOYMENT_TYPE_WORDS[raw.toLowerCase()] || raw;
    })(),
    salary: jsonLd.salary || findSalaryText(),
    jobUrl: canonical,

    appliedAt: new Date().toISOString(),
  };
}

/* ----------------------------- apply detection ----------------------------
 * Two-phase capture: clicking "Apply/Lamar" usually only OPENS the
 * application flow (CV upload, questionnaires, skills steps). The capture is
 * sent when the site confirms submission. Job data is snapshotted
 * when the flow opens, while the job details are still on screen.
 */

const LINKEDIN_EASY_APPLY_RE =
  /\b(?:(?:easy|quick)[\s_-]*apply|(?:lamar|melamar|lamaran)\s+(?:mudah|cepat))\b/i;
const LINKEDIN_EXTERNAL_APPLY_RE =
  /^(?:apply(?: now| for this job)?|lamar(?: sekarang| pekerjaan ini)?|melamar|ajukan lamaran)$|^(?:apply (?:to|for|on|at)|(?:lamar|melamar) (?:untuk|ke|di|posisi))\s/i;
const LINKEDIN_EXTERNAL_HINT_RE = /\b(?:company (?:site|website)|external (?:site|website)|apply off[ -]?site|situs (?:web )?(?:perusahaan|eksternal)|situs pihak ketiga)\b/i;
const LINKEDIN_NEW_TAB_RE =
  /[\s,.:—–-]*(?:\(\s*)?(?:(?:opens?|opening)(?: (?:in|a|new|another))* (?:tab|window)|(?:membuka|dibuka)(?: (?:di|dalam))? (?:tab|jendela) baru)\s*\)?[.!]?$/i;
const LINKEDIN_TRACKER_QUESTION_RE =
  /(?:anda sudah selesai melamar|sudahkah anda melamar|did you (?:finish applying|apply|complete your application)|have you (?:finished applying|applied))/i;
const LINKEDIN_SUBMIT_RE = /\b(?:submit\s+application|kirim\s+lamaran)\b/i;
const LINKEDIN_SUCCESS_RE =
  /^(?:lamaran (?:anda |kamu )?(?:(?:telah|sudah|berhasil) )?dikirim(?: ke (.{1,200}?))?|(?:your )?application (?:(?:has been|was) )?(?:successfully )?(?:sent|submitted)(?: to (.{1,200}?))?)[.!]?$/i;

const FLOW_TIMEOUT_MS = 10 * 60 * 1000; // user has 10 minutes to finish

let lastCapture = 0;
let flowActive = false;
let captured = false;
let flowDeadline = 0;
let pendingPayload = null;
let linkedinSubmitPending = false;
let linkedinSuccessWasVisible = false;

function labelOf(el) {
  if (!el) return "";
  return [
    el.getAttribute?.("aria-label"),
    el.getAttribute?.("title"),
    el.getAttribute?.("data-testid"),
    el.innerText,
  ]
    .filter(Boolean)
    .join(" ");
}

/** Phase 1: an Apply-like interaction opens the flow — snapshot, don't send. */
function startFlow() {
  if (capturePlatform !== "LinkedIn" && captured && Date.now() - lastCapture < 30_000) return;
  flowActive = true;
  captured = false;
  flowDeadline = Date.now() + FLOW_TIMEOUT_MS;
  // The job details are on screen right now — success screens replace them.
  pendingPayload = scrapePage();
  linkedinSubmitPending = false;
}

async function sendCaptureMessage(message) {
  try {
    // A tab opened before an extension reload can still run this script.
    if (!chrome.runtime?.id) return;
    return await chrome.runtime.sendMessage(message);
  } catch (error) {
    // Reloading between the check and the send can also invalidate the context.
    if (!/extension context invalidated/i.test(error?.message ?? "")) {
      console.warn("ApplyTrack could not send the capture.", error);
    }
  }
}

function sendCapture(payload, reason) {
  return sendCaptureMessage({ type: "APPLYTRACK_CAPTURE", payload, reason });
}

function isLinkedInClickedApplyTracker() {
  return /^\/jobs-tracker\/?$/i.test(location.pathname) &&
    new URLSearchParams(location.search).get("stage") === "clicked_apply";
}

let linkedInTrackerJob;
let lastLinkedInClickedJob;

function isLinkedInTrackerConfirmation(button) {
  const labels = [button.innerText, button.getAttribute("aria-label")];
  if (!labels.some((value) => /^(?:ya|yes|sudah)$/i.test(value?.trim() ?? ""))) return false;
  for (let node = button.parentElement; node && node !== document.body; node = node.parentElement) {
    const text = (node.innerText ?? "").trim().replace(/\s+/g, " ");
    if (text.length > 700) return false;
    if (!LINKEDIN_TRACKER_QUESTION_RE.test(text)) continue;
    const links = new Map();
    for (const link of node.querySelectorAll("a[href*='/jobs/view/']")) {
      const url = new URL(link.href);
      if (!/(^|\.)linkedin\.com$/i.test(url.hostname)) continue;
      const id = url.pathname.match(/^\/jobs\/view\/(?:[^/]+-)?(\d{1,24})\/?$/i)?.[1];
      if (id && !links.has(id) && link.innerText?.trim()) links.set(id, link);
    }
    if (links.size > 1) return;
    if (!links.size) continue;
    const [[id, link]] = links;
    const cleanTitle = (value) => value.replace(/\s*\((?:pekerjaan terverifikasi|verified job)\)\s*$/i, "").trim();
    const jobTitle = cleanTitle((link.innerText ?? "").split(/\r?\n/)[0]);
    const lines = (node.innerText ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const index = lines.findIndex((line) => cleanTitle(line) === jobTitle);
    const companyLine = index < 0 ? "" : lines.slice(index + 1).find((line) => cleanTitle(line) !== jobTitle);
    const companyName = companyLine?.split(/[·•]/)[0].trim();
    if (id && jobTitle && companyName &&
      !/^(?:posted|diposting|dibagikan|anda|did you|add (?:a )?note|tambahkan catatan)\b/i.test(companyName)) {
      return { id, jobTitle: jobTitle.slice(0, 200), companyName: companyName.slice(0, 200) };
    }
    return;
  }
  return false;
}

function isLinkedInExternalApply(button, label) {
  if (LINKEDIN_EASY_APPLY_RE.test(label)) return false;
  const labels = [button.innerText, button.getAttribute("aria-label"), button.getAttribute("title")];
  return labels.some((value) => {
    const text = (value ?? "").trim().replace(/\s+/g, " ").replace(LINKEDIN_NEW_TAB_RE, "").trim();
    return LINKEDIN_EXTERNAL_APPLY_RE.test(text);
  }) || LINKEDIN_EXTERNAL_HINT_RE.test(label) ||
    /\b(?:apply[-_](?:external|offsite)|(?:external|offsite)[-_]apply)\b/i.test(button.getAttribute("data-testid") ?? "");
}

function watchLinkedInTrackerConfirmation() {
  let observed = "";
  new MutationObserver(() => {
    const promotesApplication = isLinkedInClickedApplyTracker();
    if (!promotesApplication && !/^\/jobs\//i.test(location.pathname)) {
      observed = "";
      return;
    }
    const pattern = promotesApplication
      ? /\b(?:dipindahkan ke\s+["“]?dilamar|moved to\s+["“]?applied)\b/i
      : /(?:dipindahkan ke.{0,100}\bdiklik lamar\b|moved to.{0,100}\bclicked apply\b)/i;
    const notices = document.querySelectorAll("a[href*='jobs-tracker'], [role='alert'], [role='status'], [aria-live], button, [role='link']");
    const current = [...notices].some((notice) => {
      if (notice.matches?.("button, [role='link']") &&
        !/^(?:diklik lamar|clicked apply|dilamar|applied)$/i.test(notice.innerText?.trim() ?? "")) return false;
      if (!notice.getClientRects().length) return false;
      for (let node = notice, depth = 0; node && depth < 5; node = node.parentElement, depth++) {
        const text = (node.innerText ?? "").trim().replace(/\s+/g, " ");
        if (text.length > 160) break;
        if (pattern.test(text)) return true;
      }
      return false;
    });
    const confirmation = current ? (promotesApplication ? "applied" : "clicked_apply") : "";
    if (confirmation && confirmation !== observed) {
      if (promotesApplication) {
        const pending = linkedInTrackerJob;
        linkedInTrackerJob = undefined;
        if (pending?.expiresAt > Date.now()) {
          void sendCaptureMessage({ type: "APPLYTRACK_LINKEDIN_CONFIRM_EXTERNAL", job: pending.job });
        }
      } else if (selectedLinkedInJobId() && lastLinkedInClickedJob !== location.href) {
        captureClickedApply();
      }
    }
    observed = confirmation;
  }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["hidden", "aria-hidden"] });
}

/** Phase 2: completion detected — send the (snapshotted) application. */
function capture(reason, delay = 2500) {
  const now = Date.now();
  if (capturePlatform !== "LinkedIn" && now - lastCapture < 30_000) return;
  lastCapture = now;
  captured = true;
  flowActive = false;
  const payload = pendingPayload;
  pendingPayload = null;
  const send = () => {
    const data = payload ?? scrapePage();
    void sendCapture(data, reason);
  };
  if (delay) setTimeout(send, delay);
  else send();
}

/** LinkedIn's regular Apply button often leaves LinkedIn for an employer site.
 * Record that event as a click; it does not prove the application was sent.
 */
function captureClickedApply(button) {
  flowActive = false;
  pendingPayload = null;
  const payload = scrapePage();
  if (button && (!payload.jobTitle || !payload.companyName)) {
    const details = linkedInDetailsNearApply(button);
    payload.jobTitle ||= details.jobTitle;
    payload.companyName ||= details.companyName;
  }
  const pageUrl = location.href;
  payload.clickedApply = true;
  if (payload.companyName) lastLinkedInClickedJob = pageUrl;
  void sendCapture(payload, "linkedin-clicked-apply").then((result) => {
    if (!result?.ok && !result?.skipped && lastLinkedInClickedJob === pageUrl) {
      lastLinkedInClickedJob = undefined;
    }
  });
}

function linkedInSubmissionConfirmation() {
  const text = document.body?.innerText ?? "";
  for (const line of text.split(/\r?\n/)) {
    const match = line.trim().replace(/\s+/g, " ").match(LINKEDIN_SUCCESS_RE);
    if (match) return { companyName: match[1] ?? match[2] };
  }
  return null;
}

const capturePlatform = platformForHost();

if (capturePlatform === "JobStreet") globalThis.applyTrackJobStreetFormDetails = scrapePage;

if (capturePlatform === "LinkedIn") {
  watchLinkedInTrackerConfirmation();
  function onLinkedInClick(event) {
    if (!event.isTrusted) return;
    if (event.type === "auxclick" && event.button !== 1) return;
    const target = event.target instanceof Element ? event.target : null;
    const button = target?.closest("button, a, [role='button'], input[type='submit']");
    if (!button) return;
    if (isLinkedInClickedApplyTracker()) {
      const job = event.type !== "auxclick" && isLinkedInTrackerConfirmation(button);
      linkedInTrackerJob = job ? { job, expiresAt: Date.now() + 15_000 } : undefined;
      return;
    }
    if (!selectedLinkedInJobId()) return;
    const label = labelOf(button);
    const externalApply = isLinkedInExternalApply(button, label);

    if (event.type === "auxclick") {
      if (button.tagName === "A" && externalApply &&
        !button.closest("[role='dialog'], dialog")) captureClickedApply(button);
      return;
    }

    if (flowActive && LINKEDIN_SUBMIT_RE.test(label)) {
      linkedinSuccessWasVisible = Boolean(linkedInSubmissionConfirmation());
      linkedinSubmitPending = true;
    } else if (LINKEDIN_EASY_APPLY_RE.test(label)) {
      startFlow();
    } else if (externalApply && !button.closest("[role='dialog'], dialog")) {
      captureClickedApply(button);
    }
  }
  document.addEventListener("click", onLinkedInClick, true);
  document.addEventListener("auxclick", onLinkedInClick, true);

  setInterval(() => {
    if (!flowActive) return;
    if (Date.now() > flowDeadline) {
      flowActive = false;
      pendingPayload = null;
      linkedinSubmitPending = false;
      return;
    }
    if (!linkedinSubmitPending) return;
    const confirmation = linkedInSubmissionConfirmation();
    if (confirmation && !linkedinSuccessWasVisible) {
      if (confirmation.companyName) pendingPayload.companyName = confirmation.companyName;
      pendingPayload.appliedAt = new Date().toISOString();
      capture("linkedin-application-confirmed", 0);
    }
    linkedinSuccessWasVisible = Boolean(confirmation);
  }, 500);
} else if (capturePlatform === "Kalibrr") {
  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin ||
      event.data?.type !== "applytrack:kalibrr-submitted") return;
    void sendCaptureMessage({ type: "APPLYTRACK_KALIBRR_SUBMITTED", job: event.data.job });
  });
} else if (capturePlatform === "Glints") {
  const applyLabel = /^(?:apply(?: now| for this job)?|quick apply|easy apply|lamar(?: cepat| sekarang| pekerjaan ini)?|melamar|ajukan lamaran)$/i;
  const success = /^(?:(?:lamaran(?:mu| kamu| anda)?|aplikasi(?:mu| kamu| anda)?)\s+(?:(?:telah|sudah|berhasil|sukses)\s+)*(?:dikirim|terkirim|diajukan)|berhasil melamar|(?:your )?application (?:has been |was )?(?:successfully )?(?:submitted|sent)|(?:you (?:have |successfully ))?successfully applied|thank(?:s| you) for applying)\b/i;
  const personalizedSuccess = /^selamat,\s*lamaran (?:kamu|anda) sebagai .+? di .+? berhasil terkirim[.!]?$/iu;
  const alreadyAppliedNotice = /^kamu sudah melamar pekerjaan ini\.?\s*silakan cek aplikasi untuk (?:memantau|pantau) statusnya\.?(?:\s*cek lamaran saya untuk melacak status lamaran kamu\.?)?$/iu;
  const confirmationElements = 'p, [role="dialog"], [role="status"], [role="alert"], [aria-live], h1, h2, h3, h4, h5, h6';
  let snapshot;
  let deadline = 0;
  let captureSent = false;
  let localSnapshot = false;

  const flowMessage = (type, payload) => sendCaptureMessage({ type, payload });
  const applicationsRoute = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/){0,2}user\/applications(?:\/|$)/i;
  const jobRoute = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/){0,2}(?:opportunities\/)?jobs(?:\/|$)/i;
  const recommendationRoute = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/){0,2}(?:opportunities\/)?jobs\/recommended(?:\/|$)/i;
  const jobId = (url) => {
    try { return new URL(url).pathname.match(/\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})(?:\/|$)/i)?.[1]?.toLowerCase(); }
    catch { return undefined; }
  };

  function isSupportedFlowRoute(payload) {
    if (!payload?.jobUrl || (!jobRoute.test(location.pathname) && !applicationsRoute.test(location.pathname))) return false;
    if (applicationsRoute.test(location.pathname)) return true;
    if (recommendationRoute.test(location.pathname)) return Boolean(jobId(payload.jobUrl));
    const currentId = jobId(location.href);
    if (currentId) return currentId === jobId(payload.jobUrl);
    const selected = readJobPage();
    const selectedId = jobId(selected.jobUrl);
    return selectedId ? selectedId === jobId(payload.jobUrl)
      : Boolean(selected.jobTitle && selected.jobTitle === payload.jobTitle && selected.companyName === payload.companyName);
  }

  function clearFlow() {
    snapshot = undefined;
    deadline = 0;
    void flowMessage("APPLYTRACK_FLOW_WRITE", null);
  }

  function captureConfirmed() {
    if (!snapshot || captureSent || Date.now() > deadline) return;
    if (!isSupportedFlowRoute(snapshot)) {
      clearFlow();
      return;
    }
    captureSent = true;
    const payload = { ...snapshot, appliedAt: new Date().toISOString() };
    snapshot = undefined;
    void sendCapture(payload, "glints-application-confirmed").finally(() => {
      if (!snapshot) void flowMessage("APPLYTRACK_FLOW_WRITE", null);
    });
  }

  function inspectConfirmation(node) {
    // On recommendations Glints can show a success card while the carousel
    // has already selected another job. The response observer below supplies
    // the submitted job identity for this route.
    if (recommendationRoute.test(location.pathname)) return false;
    for (let element = node instanceof Element ? node : node.parentElement, depth = 0;
      element && element !== document.body && depth < 4; element = element.parentElement, depth++) {
      if (!element.getClientRects().length || element.closest("[hidden], [aria-hidden='true']") ||
        element.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) === false) continue;
      const text = (element.innerText ?? "").trim().replace(/\s+/g, " ");
      if ((text.length <= 240 && success.test(text)) || (text.length <= 500 &&
        (personalizedSuccess.test(text) || alreadyAppliedNotice.test(text)))) {
        captureConfirmed();
        return true;
      }
    }
    return false;
  }

  const observer = new MutationObserver((mutations) => {
    if (!snapshot || Date.now() > deadline || captureSent) return;
    for (const { target, addedNodes, type } of mutations) {
      for (const node of addedNodes) {
        if (inspectConfirmation(node)) return;
        if (node instanceof Element && [...node.querySelectorAll(confirmationElements)].some(inspectConfirmation)) return;
      }
      if (type !== "childList" && (inspectConfirmation(target) ||
        (type === "attributes" && [...target.querySelectorAll(confirmationElements)].some(inspectConfirmation)))) return;
    }
  });
  observer.observe(document.body, {
    subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ["hidden", "aria-hidden", "class", "style"],
  });

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin ||
      !recommendationRoute.test(location.pathname) || event.data?.type !== "applytrack:glints-submitted" ||
      typeof event.data.jobId !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(event.data.jobId) ||
      typeof event.data.applicationId !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(event.data.applicationId) ||
      typeof event.data.appliedAt !== "string" || !Number.isFinite(Date.parse(event.data.appliedAt))) return;
    void sendCaptureMessage({
      type: "APPLYTRACK_GLINTS_SUBMITTED", jobId: event.data.jobId.toLowerCase(),
      applicationId: event.data.applicationId.toLowerCase(), appliedAt: event.data.appliedAt,
    });
  });

  function readGlintsSuccess(node) {
    if (!recommendationRoute.test(location.pathname) || !node.getClientRects().length ||
      node.closest("[hidden], [aria-hidden='true']") ||
      node.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) === false) return;
    const text = (node.innerText ?? "").trim().replace(/\s+/g, " ");
    if (!/^selamat,\s*lamaran (?:kamu|anda) sebagai .+ berhasil terkirim[.!]?$/iu.test(text)) return;
    const names = [...node.querySelectorAll("strong, b")].map((part) => part.innerText.trim().replace(/\s+/g, " ")).filter(Boolean);
    if (names.length < 2) return;
    const [jobTitle, companyName] = names.slice(0, 2);
    const pronoun = text.match(/^selamat,\s*lamaran (kamu|anda) sebagai /iu)?.[1] ?? "kamu";
    const expected = `Selamat, lamaran ${pronoun} sebagai ${jobTitle} di ${companyName} berhasil terkirim.`;
    if (normalizeConfirmation(text) !== normalizeConfirmation(expected) &&
      normalizeConfirmation(text) !== normalizeConfirmation(expected.slice(0, -1))) return;
    const key = normalizeConfirmation(jobTitle + "|" + companyName);
    if (seenGlintsConfirmations.has(key)) return;
    seenGlintsConfirmations.add(key);
    void sendCaptureMessage({ type: "APPLYTRACK_GLINTS_MODAL_CONFIRM", jobTitle, companyName, observedAt: new Date().toISOString() });
  }

  const seenGlintsConfirmations = new Set();

  function normalizeConfirmation(value) {
    return value.trim().replace(/\s+/g, " ").toLowerCase().replace(/[.!?]+$/, "");
  }

  const modalObserver = new MutationObserver((mutations) => {
    for (const { addedNodes, target } of mutations) {
      for (const node of [...addedNodes, target]) {
        const element = node instanceof Element ? node : node.parentElement;
        if (!element) continue;
        const roots = [element, ...element.querySelectorAll("strong, b, p, [role='dialog'], [role='alert'], [role='status']")];
        for (const root of roots) {
          for (let candidate = root, depth = 0; candidate && candidate !== document.body && depth < 5;
            candidate = candidate.parentElement, depth++) {
            const text = (candidate.innerText ?? "").trim().replace(/\s+/g, " ");
            if (/^selamat,\s*lamaran (?:kamu|anda) sebagai /iu.test(text) && /berhasil terkirim[.!]?$/iu.test(text)) {
              readGlintsSuccess(candidate);
              break;
            }
          }
        }
      }
    }
  });
  modalObserver.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["hidden", "aria-hidden", "class", "style"] });

  document.addEventListener("click", (event) => {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    const control = event.target.closest("button, a, [role='button'], input[type='submit']");
    if (!control || ![control.innerText, control.getAttribute("aria-label"), control.value]
      .some((label) => applyLabel.test(label?.trim().replace(/\s+/g, " ") ?? ""))) return;
    if (control instanceof HTMLAnchorElement && control.origin !== location.origin) return;
    const job = jobId(location.href) ? scrapePage() : readJobPage();
    if (!job.jobTitle || !job.companyName || !jobId(job.jobUrl)) return;
    snapshot = job;
    deadline = Date.now() + FLOW_TIMEOUT_MS;
    captureSent = false;
    localSnapshot = true;
    void flowMessage("APPLYTRACK_FLOW_WRITE", { ...snapshot, handoff: true, expiresAt: deadline });
    setTimeout(() => {
      if (snapshot && Date.now() >= deadline) clearFlow();
    }, FLOW_TIMEOUT_MS + 50);
  }, true);

  if (jobRoute.test(location.pathname) || applicationsRoute.test(location.pathname)) {
    void flowMessage("APPLYTRACK_FLOW_READ").then((result) => {
      const pending = result?.payload;
      if (!pending || localSnapshot) return;
      if (!isSupportedFlowRoute(pending)) {
        clearFlow();
        return;
      }
      snapshot = pending;
      deadline = pending.expiresAt;
      captureSent = false;
      if (Date.now() >= deadline) {
        clearFlow();
        return;
      }
      for (const node of document.querySelectorAll(confirmationElements)) {
        if (inspectConfirmation(node)) break;
      }
      setTimeout(() => {
        if (snapshot && Date.now() >= deadline) clearFlow();
      }, Math.max(0, deadline - Date.now()) + 50);
    });
  }
}
