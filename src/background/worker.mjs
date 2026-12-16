import {
  createBackup, decryptVault, encryptVault, newDataKey, normalizeCode,
  openBackup, protect, requireVaultPassword, unprotect,
} from "../vault/crypto.mjs";
import { deleteVault, readVault, writeVault } from "../vault/storage.mjs";
import { emptyData, importExcelApplications, lockDurations, mergeData, saveApplication, saveReminder, statuses, validateCvDraft, validateData, validateReport } from "../applications/model.mjs";
import { applyRule, rule, scanReminders, setRule } from "../reminders/reminder-rules.mjs";
import { readJobPage } from "../job-boards/capture.mjs";
import { loadIndeedCaptureDetails, loadIndeedPostingDetails } from "../job-boards/indeed-posting.mjs";
import { enrichJobStreetRows, jobStreetSalaryLabel, loadJobStreetPostingDetails } from "../job-boards/jobstreet-posting.mjs";
import { acceptJobStreetRows, fetchBoardRows, fetchKalibrrPostingLocation } from "../job-boards/board-readers.mjs";
import { findRecentGlintsApplication, findGlintsSubmittedApplication } from "../job-boards/readers.mjs";
import { applyPlatformRows, normalizeGlintsCapturedSalary } from "../job-boards/platform-sync.mjs";
import { boards, indeedMyJobs, linkedInStage, platformForUrl, postingId, reconcileScripts } from "../job-boards/platforms.mjs";
import { defaultAiConfig, generateCvEditChat, generateCvReview, generateJobMatchChat, generateJobMatchReview, publicAiConfig, validateAiConfig } from "./cv-review.mjs";

const SESSION = "vaultSession";
const LOCK_ALARM = "vault-lock";
const REMINDER_ALARM = "check-reminders";
const PASSWORD = "applytrack-password-v1";
const RECOVERY = "applytrack-recovery-v1";
const trustedPages = ["dashboard.html", "popup.html", "vault.html", "capture-panel.html"];
const boardSyncs = new Map();
const activeReviews = new Set();
const pendingSyncKey = (platform) => "pending-sync:" + platform;
let operations = Promise.resolve();

function serialize(action) {
  const result = operations.then(action);
  operations = result.catch(() => {});
  return result;
}

function stateChanged(kind) {
  void chrome.runtime.sendMessage({ type: "vault-changed", kind }).catch(() => {});
}

function cancelCvReviews() {
  for (const controller of activeReviews) controller.abort();
}

async function lock() {
  cancelCvReviews();
  const transient = Object.keys(await chrome.storage.session.get(null)).filter((key) => key.startsWith("apply-flow:"));
  await chrome.storage.session.remove([SESSION, "indeedDetails", ...transient]);
  await chrome.alarms.clear(LOCK_ALARM);
  stateChanged("lock");
}

async function remember(key, settings) {
  const expiresAt = settings.lockMinutes === null ? null : Date.now() + settings.lockMinutes * 60_000;
  const current = (await chrome.storage.session.get(SESSION))[SESSION];
  const id = current?.expiresAt === null || current?.expiresAt > Date.now() ? current.id : undefined;
  await chrome.storage.session.set({ [SESSION]: { key: [...key], expiresAt, id: id ?? crypto.randomUUID() } });
  if (expiresAt === null) await chrome.alarms.clear(LOCK_ALARM);
  else await chrome.alarms.create(LOCK_ALARM, { when: expiresAt });
}

async function activeSession() {
  const state = (await chrome.storage.session.get(SESSION))[SESSION];
  if (!state) return null;
  if (state.expiresAt !== null && state.expiresAt <= Date.now()) {
    await lock();
    return null;
  }
  return state;
}

async function session() {
  const state = await activeSession();
  return state && new Uint8Array(state.key);
}

async function openData(record) {
  const key = record && await session();
  if (!key) throw new Error("Unlock ApplyTrack to continue.");
  const data = await decryptVault(key, record.payload);
  for (const application of data.applications) {
    if (application.platform === "Glints" && /^contractor$/i.test(application.employmentType ?? "")) {
      application.employmentType = "Contract";
    }
    if (application.platform === "Glints" && application.source === "EXTENSION") {
      application.salary = normalizeGlintsCapturedSalary(application.salary);
    }
  }
  return { key, data };
}

async function unlockKey(secret, envelope, purpose) {
  try {
    return await unprotect(secret, envelope, purpose);
  } catch {
    throw new Error(purpose === PASSWORD ? "Incorrect password." : "Incorrect recovery code.");
  }
}

async function importData(input) {
  if (input.backup?.format === "applytrack-legacy") return validateData(input.backup, true);
  return validateData(await openBackup(input.passphrase, input.backup));
}

async function checkReminders() {
  const record = await readVault();
  const key = record && await session();
  if (!key) return;
  const data = await decryptVault(key, record.payload);
  if (!data.settings.notifications) return;
  const due = data.reminders.filter((item) => !item.done && Date.parse(item.dueAt) <= Date.now());
  const notified = new Set((await chrome.storage.session.get("notified"))?.notified ?? []);
  if (due.some((item) => !notified.has(item.id))) {
    await chrome.notifications.create("applytrack-reminders", {
      type: "basic", iconUrl: "icons/icon128.png", title: "ApplyTrack reminders",
      message: "You have a follow-up due. Open ApplyTrack to view it.",
    });
    await chrome.storage.session.set({ notified: due.map(({ id }) => id) });
  }
}

function refreshReminders() {
  void serialize(checkReminders).catch(() => {});
}

async function capture(tabId) {
  let injection;
  try {
    [injection] = await chrome.scripting.executeScript({ target: { tabId }, func: readJobPage });
  } catch {
    throw new Error("Chrome blocked access to this tab. Use manual entry or open the job page directly.");
  }
  const draft = injection?.result;
  if (draft?.platform !== "Glints" || !draft.jobTitle || !draft.companyName ||
    (draft.jobUrl && draft.location && draft.employmentType)) return draft;
  const jobId = postingId("Glints", draft.jobUrl);
  try {
    const [details] = await chrome.scripting.executeScript({
      target: { tabId, documentIds: [injection.documentId] },
      func: readGlintsCaptureDetails, args: [jobId, draft.jobTitle, draft.companyName],
    });
    return { ...draft, ...details?.result };
  } catch {
    return draft;
  }
}

async function loadGlintsSubmissionDetails(sender, message) {
  const id = message.jobId;
  const url = new URL(sender.url);
  if (platformForUrl(sender.url) !== "Glints" ||
    !/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/){0,2}(?:opportunities\/)?jobs\/recommended(?:\/|$)/i.test(url.pathname) ||
    typeof id !== "string" || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id) ||
    typeof message.applicationId !== "string" || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(message.applicationId) ||
    typeof message.appliedAt !== "string" || !Number.isFinite(Date.parse(message.appliedAt))) return {};
  try {
    const current = await activeSession();
    if (!await hasAccess("Glints") || !current) return {};
    const record = await readVault();
    if (!record) return {};
    const { data } = await openData(record);
    if (data.settings.autoCapture?.Glints !== true) return {};
    const details = await findGlintsSubmittedApplication(
      id.toLowerCase(), message.applicationId.toLowerCase(), new Date(message.appliedAt).toISOString(),
    );
    if (postingId("Glints", details?.jobUrl) === id.toLowerCase() &&
      details?.platform === "Glints" && details.jobTitle && details.companyName) return { details, sessionId: current.id };
    const target = { tabId: sender.tab.id, ...(sender.documentId ? { documentIds: [sender.documentId] } : {}) };
    const [entry] = await chrome.scripting.executeScript({
      target, func: readGlintsCaptureDetails, args: [id.toLowerCase(), "", "", new Date(message.appliedAt).toISOString(), true],
    });
    const fallback = entry?.result;
    return postingId("Glints", fallback?.jobUrl) === id.toLowerCase() && fallback?.platform === "Glints" &&
      fallback.jobTitle && fallback.companyName ? { details: fallback, sessionId: current.id } : {};
  } catch {
    return {};
  }
}

async function readGlintsCaptureDetails(jobId, title, company, appliedAt, requireApplied = false) {
  if (location.origin !== "https://glints.com") return {};
  const normalize = (value) => typeof value === "string" ? value.trim().replace(/\s+/g, " ").toLowerCase() : "";
  const recent = performance.getEntriesByType("resource").flatMap(({ name }) => {
    const url = new URL(name);
    const id = url.pathname.match(/^\/api\/v2\/job\/([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})$/i)?.[1];
    return url.origin === location.origin && id ? [id.toLowerCase()] : [];
  });
  const candidates = jobId ? [jobId] : [...new Set(recent.reverse())].slice(0, 6);
  const signal = AbortSignal.timeout(3000);
  const matches = (await Promise.all(candidates.map(async (id) => {
    try {
      let data;
      for (let attempt = 0; attempt < (requireApplied ? 3 : 1); attempt++) {
        const reply = await fetch("/api/v2/job/" + id, {
          credentials: "same-origin", redirect: "error", cache: "no-store", signal,
        });
        if (!reply.ok) return;
        ({ data } = await reply.json());
        if (data?.isApplied !== false || attempt === 2) break;
        await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
      }
      const companies = [data?.company?.displayName, data?.company?.name, data?.company?.brandName];
      if (data?.id?.toLowerCase() !== id || (requireApplied && data.isApplied !== true) ||
        (title && normalize(data.title) !== normalize(title)) || (company && !companies.some((name) => normalize(name) === normalize(company)))) return;
      return data;
    } catch {
      // The panel still shows fields read from the page.
    }
  }))).filter(Boolean);
  if (matches.length !== 1) return {};
  const job = matches[0];
  const places = [job.location, ...(Array.isArray(job.location?.parents) ? job.location.parents : [])];
  const place = (level) => places.find((entry) => entry?.level === level);
  const label = (entry) => entry?.name || entry?.formattedName || entry?.defaultName;
  const locationLabel = [...new Set([label(place(3)), label(place(2))].filter(Boolean))].join(", ") || label(job.location);
    const types = { FULL_TIME: "Full-time", PART_TIME: "Part-time", CONTRACT: "Contract", CONTRACTOR: "Contract", INTERNSHIP: "Internship", PROJECT_BASED: "Freelance" };
  const companyName = [job.company?.displayName, job.company?.name, job.company?.brandName]
    .find((name) => typeof name === "string" && name.trim())?.trim().slice(0, 200);
  const salaryRow = Array.isArray(job.salaries) ? job.salaries.find((entry) =>
    /^[A-Z]{3}$/.test(entry?.CurrencyCode ?? "") && [entry.minAmount, entry.maxAmount].some((value) => Number.isFinite(value) && value > 0)) : undefined;
  const salaryValues = salaryRow ? [salaryRow.minAmount, salaryRow.maxAmount]
    .filter((value) => Number.isFinite(value) && value > 0) : [];
  const salary = job.shouldShowSalary === true && salaryRow ? [salaryRow.CurrencyCode,
    [...new Set(salaryValues)].sort((a, b) => a - b).join(" – ")].filter(Boolean).join(" ") : undefined;
  return {
    jobTitle: typeof job.title === "string" ? job.title.trim().slice(0, 200) : "",
    ...(companyName ? { companyName } : {}), platform: "Glints",
    ...(appliedAt ? { appliedAt } : {}),
    ...(typeof locationLabel === "string" && locationLabel ? { location: locationLabel.slice(0, 200) } : {}),
    ...(Object.hasOwn(types, job.type) ? { employmentType: types[job.type] } : {}),
    ...(job.shouldShowSalary === false ? { salary: "" } : salary ? { salary } : {}),
    jobUrl: "https://glints.com/id/jobs/" + job.id.toLowerCase(),
  };
}

async function hasAccess(platform) {
  return Object.hasOwn(boards, platform) && await chrome.permissions.contains({ origins: boards[platform] });
}

async function readIndeedDetails(key) {
  const cached = (await chrome.storage.session.get("indeedDetails")).indeedDetails;
  return cached ? decryptVault(key, cached) : {};
}

function fillMissingJobDetails(row, match) {
  return match ? {
    ...row, employmentType: row.employmentType || match.employmentType, salary: row.salary || match.salary,
    location: row.location || match.location,
  } : row;
}

async function savePlatformRows(record, key, data, platform, rows, trigger) {
  if (platform === "Indeed") {
    const details = await readIndeedDetails(key);
    rows = trigger === "capture" ? fillMissingJobDetails(rows, details[postingId("Indeed", rows?.jobUrl)])
      : { ...rows, jobs: rows.jobs.map((row) => fillMissingJobDetails(row, details[typeof row?.jobKey === "string" ? row.jobKey.toLowerCase() : ""])) };
  } else if (platform === "JobStreet" && trigger === "capture") {
    rows = { ...rows, salary: jobStreetSalaryLabel(rows.salary) };
  }
  const summary = applyPlatformRows(data, platform, rows, trigger);
  if (summary.created || summary.updated) {
    await writeVault({
      ...record, payload: await encryptVault(key, data), revision: record.revision + 1,
    });
    stateChanged("data");
  }
  return summary;
}

async function fillKalibrrCaptureLocation(sender, { jobId, applicationId, sessionId }) {
  const location = await fetchKalibrrPostingLocation(sender.tab, new URL(sender.url).origin, jobId);
  if (typeof location !== "string" || !location.trim()) return;
  await serialize(async () => {
    if ((await activeSession())?.id !== sessionId || !await hasAccess("Kalibrr")) return;
    const record = await readVault();
    const { key, data } = await openData(record);
    if (data.settings.autoCapture?.Kalibrr !== true) return;
    const item = data.applications.find(({ id }) => id === applicationId);
    if (!item || item.location || postingId("Kalibrr", item.jobUrl) !== jobId) return;
    item.location = location.trim().slice(0, 200);
    item.updatedAt = new Date().toISOString();
    await writeVault({
      ...record, payload: await encryptVault(key, data), revision: record.revision + 1,
    });
    stateChanged("data");
  });
}

async function fillCaptureMetadata({ platform, jobId, applicationId, sessionId, needsSalary, needsType }) {
  const fields = platform === "JobStreet" ? await loadJobStreetPostingDetails(jobId)
    : await loadIndeedCaptureDetails(jobId, { needsSalary, needsType });
  if (!fields.salary && !fields.employmentType && !fields.location) return;
  await serialize(async () => {
    if ((await activeSession())?.id !== sessionId || !await hasAccess(platform)) return;
    const record = await readVault();
    const { key, data } = await openData(record);
    if (data.settings.autoCapture?.[platform] !== true) return;
    const item = data.applications.find(({ id }) => id === applicationId);
    if (!item || item.platform !== platform || postingId(platform, item.jobUrl) !== jobId) return;
    if (!((!item.salary && fields.salary) || (!item.employmentType && fields.employmentType) ||
      (!item.location && fields.location))) return;
    Object.assign(item, fillMissingJobDetails(item, fields), { updatedAt: new Date().toISOString() });
    await writeVault({
      ...record, payload: await encryptVault(key, data), revision: record.revision + 1,
    });
    stateChanged("data");
  });
}

function syncBoard(input) {
  if (boardSyncs.has(input.platform)) return boardSyncs.get(input.platform);
  const operation = runBoardSync(input).finally(() => boardSyncs.delete(input.platform));
  boardSyncs.set(input.platform, operation);
  return operation;
}

async function runBoardSync({ tabId, platform, retryOnVisit }) {
  const start = await serialize(activeSession);
  if (!start) throw new Error("Unlock ApplyTrack to sync a job board.");
  if (!Number.isInteger(tabId) || !await hasAccess(platform)) throw new Error("Grant access to this job board first.");
  await reconcileScripts();
  const tab = await chrome.tabs.get(tabId);
  if (platformForUrl(tab.url) !== platform) throw new Error("The active tab changed. Open the job board and try again.");
  const pendingKey = pendingSyncKey(platform);
  const glintsKnownLocationIds = platform === "Glints" ? await serialize(async () => {
    if ((await activeSession())?.id !== start.id) throw new Error("ApplyTrack locked during sync. Try again.");
    const { data } = await openData(await readVault());
    return data.applications.filter((application) => application.platform === "Glints" && application.location)
      .map((application) => postingId("Glints", application.jobUrl)).filter(Boolean);
  }) : undefined;
  let rows;
  try {
    rows = await fetchBoardRows(tab, platform, glintsKnownLocationIds);
  } catch (error) {
    if (!retryOnVisit || !await hasAccess(platform)) throw error;
    const queued = await serialize(async () => {
      if ((await activeSession())?.id !== start.id) return false;
      await chrome.storage.session.set({ [pendingKey]: { stage: linkedInStage(tab.url) ?? null } });
      return true;
    });
    if (!queued) throw error;
    return { pending: true, reason: error.message };
  }
  let detailsUnavailable = 0;
  if (platform === "JobStreet" && rows.jobs.length) {
    const applications = await serialize(async () => {
      if ((await activeSession())?.id !== start.id || !await hasAccess(platform)) {
        throw new Error("ApplyTrack locked or access changed during sync. Try again.");
      }
      return (await openData(await readVault())).data.applications;
    });
    rows = { ...rows, jobs: await enrichJobStreetRows(rows.jobs, applications) };
  }
  if (platform === "Indeed" && rows.jobs.length) {
    const pending = await serialize(async () => {
      if ((await activeSession())?.id !== start.id) {
        throw new Error("ApplyTrack locked during sync. Try again.");
      }
      const { key, data } = await openData(await readVault());
      const cached = await readIndeedDetails(key);
      const existing = new Map(data.applications.filter((row) => row.platform === "Indeed")
        .map((row) => [postingId("Indeed", row.jobUrl) || row.externalId, row]));
      return rows.jobs.flatMap((row) => {
        const id = row?.jobKey?.toLowerCase();
        if (!id) return [];
        const saved = existing.get(id);
        const details = fillMissingJobDetails(row, cached[id]);
        const needsLocation = !(saved?.location || details.location);
        return (saved?.employmentType || details.employmentType) && (saved?.salary || details.salary) && !needsLocation
          ? [] : [{ jobKey: id, jobUrl: row.jobUrl, needsLocation }];
      });
    });
    const details = await loadIndeedPostingDetails(pending, tab.windowId);
    detailsUnavailable = new Set(pending.map(({ jobKey }) => jobKey)).size - details.size;
    rows = { ...rows, jobs: rows.jobs.map((row) => fillMissingJobDetails(row, details.get(row?.jobKey?.toLowerCase()))) };
  }
  return serialize(async () => {
    const current = await activeSession();
    if (!current || current.id !== start.id || !await hasAccess(platform)) {
      throw new Error("ApplyTrack locked or access changed during sync. Try again.");
    }
    const record = await readVault();
    const { key, data } = await openData(record);
    const summary = await savePlatformRows(record, key, data, platform, rows, "sync");
    await chrome.storage.session.remove(pendingKey);
    return { ...summary, skipped: summary.skipped + (rows.skipped ?? 0), detailsUnavailable };
  });
}

async function retryBoardSync(tab) {
  const platform = platformForUrl(tab?.url);
  if (!tab?.active || tab.status !== "complete" || !platform || boardSyncs.has(platform)) return;
  const key = pendingSyncKey(platform);
  const pending = (await chrome.storage.session.get(key))[key];
  if (!pending || (pending.stage && linkedInStage(tab.url) !== pending.stage)) return;
  await syncBoard({ tabId: tab.id, platform });
}

function retryActiveBoard() {
  void chrome.tabs.query({ active: true, lastFocusedWindow: true })
    .then(([tab]) => retryBoardSync(tab)).catch(() => {});
}

async function platformMessage(message, sender, platform) {
  if (!await hasAccess(platform)) return { skipped: true };
  const current = await activeSession();
  if (!current) return { skipped: true };
  const record = await readVault();
  const { key, data } = await openData(record);
  if (message.type === "APPLYTRACK_INDEED_DETAILS") {
    if (typeof message.jobKey !== "string" || !/^[a-f0-9]{16}$/i.test(message.jobKey)) return { skipped: true };
    const tidy = (value, max = 100) => typeof value === "string" ? value.trim().slice(0, max) : "";
    const employmentType = tidy(message.employmentType);
    const salary = tidy(message.salary);
    const location = tidy(message.location, 200);
    if (!employmentType && !salary && !location) return { skipped: true };
    const details = await readIndeedDetails(key);
    const id = message.jobKey.toLowerCase();
    const previous = details[id];
    delete details[id];
    details[id] = {
      employmentType: employmentType || previous?.employmentType, salary: salary || previous?.salary,
      location: location || previous?.location,
    };
    await chrome.storage.session.set({
      indeedDetails: await encryptVault(key, Object.fromEntries(Object.entries(details).slice(-100))),
    });
    if (data.settings.autoCapture?.Indeed === true) {
      const matches = data.applications.filter((item) => item.platform === "Indeed" &&
        ["EXTENSION", "IMPORT"].includes(item.source) &&
        (postingId("Indeed", item.jobUrl) || item.externalId) === id);
      const [item] = matches;
      if (matches.length === 1 && ((!item.salary && salary) || (!item.employmentType && employmentType) || (!item.location && location))) {
        Object.assign(item, fillMissingJobDetails(item, details[id]), { updatedAt: new Date().toISOString() });
        await writeVault({
          ...record, payload: await encryptVault(key, data), revision: record.revision + 1,
        });
        stateChanged("data");
      }
    }
    return { ok: true };
  }
  if (data.settings.autoCapture?.[platform] !== true) return { skipped: true };
  const { type } = message;
  if (type === "APPLYTRACK_GLINTS_SUBMITTED") {
    const details = message.details;
    if (platform !== "Glints" || message.captureSessionId !== current.id || postingId("Glints", details?.jobUrl) !== message.jobId ||
      details?.platform !== "Glints" || !details.jobTitle || !details.companyName) return { skipped: true };
    const summary = await savePlatformRows(record, key, data, platform, details, "capture");
    return { ok: true, summary };
  }
  if (type === "APPLYTRACK_GLINTS_MODAL_CONFIRM") {
    const details = message.details;
    if (platform !== "Glints" || message.captureSessionId !== current.id ||
      !postingId("Glints", details?.jobUrl) || details?.platform !== "Glints" ||
      !details.jobTitle || !details.companyName) return { skipped: true };
    const summary = await savePlatformRows(record, key, data, platform, details, "capture");
    return { ok: true, summary };
  }
  if (type === "APPLYTRACK_FLOW_WRITE" || type === "APPLYTRACK_FLOW_READ") {
    const flowKey = "apply-flow:" + sender.tab.id;
    if (type === "APPLYTRACK_FLOW_READ") {
      const entry = (await chrome.storage.session.get(flowKey))[flowKey];
      const usable = (candidate) => candidate?.sessionId === current.id &&
        candidate.platform === platform && candidate.expiresAt > Date.now();
      const pathname = new URL(sender.url).pathname;
      const formJob = platform === "JobStreet" ? pathname.match(/^\/(?:id\/)?job\/(\d{1,24})\/apply(?:\/|$)/)?.[1]
        : platform === "Glints" && /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/){0,2}(?:opportunities\/)?jobs\//i.test(pathname)
          ? postingId(platform, sender.url) : undefined;
      if (usable(entry)) {
        const payload = await decryptVault(key, entry.payload);
        if (!formJob || postingId(platform, payload.jobUrl) === formJob) return { ok: true, payload };
      }
      if (!formJob) return { skipped: true };
      const openerId = sender.tab.openerTabId;
      const openerKey = Number.isInteger(openerId) ? "apply-flow:" + openerId : undefined;
      const entries = await chrome.storage.session.get(openerKey ?? null);
      const matches = [];
      for (const [source, candidate] of Object.entries(entries)) {
        if (source === flowKey || !source.startsWith("apply-flow:") || !usable(candidate) || !candidate.handoff) continue;
        const payload = await decryptVault(key, candidate.payload);
        if (postingId(platform, payload.jobUrl) === formJob) matches.push({ source, candidate, payload });
        if (matches.length > 1) return { skipped: true };
      }
      if (!matches.length) return { skipped: true };
      const [{ source, candidate, payload }] = matches;
      await chrome.storage.session.set({ [flowKey]: { ...candidate, handoff: false } });
      await chrome.storage.session.remove(source);
      return { ok: true, payload };
    }
    if (!message.payload) {
      await chrome.storage.session.remove(flowKey);
      return { ok: true };
    }
    const payload = message.payload;
    if (!postingId(platform, payload.jobUrl) || !Number.isFinite(payload.expiresAt) ||
      payload.expiresAt <= Date.now() || payload.expiresAt > Date.now() + 2 * 60 * 60_000 ||
      JSON.stringify(payload).length > 5000) return { skipped: true };
    await chrome.storage.session.set({
      [flowKey]: {
        sessionId: current.id, platform, expiresAt: payload.expiresAt,
        ...((platform === "JobStreet" || platform === "Glints") && payload.handoff === true && !payload.attempted ? { handoff: true } : {}),
        payload: await encryptVault(key, payload),
      },
    });
    return { ok: true };
  }

  let rows;
  let trigger = "auto";
  if (type === "APPLYTRACK_CAPTURE") {
    rows = message.payload;
    trigger = "capture";
  } else if (type === "APPLYTRACK_KALIBRR_SUBMITTED") {
    rows = { jobs: [message.job] };
  } else if (type === "APPLYTRACK_LINKEDIN_CONFIRM_EXTERNAL") {
    rows = { jobs: [message.job], stage: "applied" };
  } else if (type === "APPLYTRACK_INDEED_STATUS") {
    rows = { jobs: [message.job] };
  }
  if (!rows) return { skipped: true };
  const summary = await savePlatformRows(record, key, data, platform, rows, trigger);
  if ((platform === "Indeed" || platform === "JobStreet") && trigger === "capture" && !summary.skipped) {
    const jobId = postingId(platform, rows.jobUrl);
    const item = jobId && data.applications.find((application) =>
      application.platform === platform && postingId(platform, application.jobUrl) === jobId);
    if (item && (!item.salary || !item.employmentType || (platform === "JobStreet" && !item.location))) {
      return { ok: true, summary, metadataLookup: {
        platform, jobId, applicationId: item.id, sessionId: current.id, needsSalary: !item.salary, needsType: !item.employmentType,
      } };
    }
  }
  if (type === "APPLYTRACK_KALIBRR_SUBMITTED" && !summary.skipped && !message.job?.location) {
    const jobId = String(message.job?.id ?? "");
    if (/^\d{1,24}$/.test(jobId)) {
      const application = data.applications.find((item) =>
        item.platform === "Kalibrr" && postingId("Kalibrr", item.jobUrl) === jobId);
      if (application && !application.location) {
        return { ok: true, summary, locationLookup: { jobId, applicationId: application.id, sessionId: current.id } };
      }
    }
  }
  return { ok: true, summary };
}

async function handle({ action, input = {} }, sender) {
  const record = await readVault();
  if (action === "status") return { configured: Boolean(record), unlocked: Boolean(record && await session()) };
  if (action === "lock") return lock();
  if (action === "capture-panel-read") {
    const page = new URL(sender.url);
    if (page.pathname !== "/capture-panel.html") throw new Error("Open the capture panel first.");
    const id = page.searchParams.get("tabId");
    const tabId = /^\d+$/.test(id ?? "") ? Number(id) : undefined;
    if (!Number.isSafeInteger(tabId)) throw new Error("Open Capture this job from the job tab.");
    const key = record && await session();
    if (!key) throw new Error("Unlock ApplyTrack to continue.");
    try {
      const draft = await capture(tabId);
      if (draft?.platform === "Glints" && !draft.jobUrl) {
        return { draft, tabId, warning: "Could not verify the selected job link. Open its detail page or enter the job link manually." };
      }
      if (draft?.platform !== "Indeed") return { draft, tabId };
      const details = await readIndeedDetails(key);
      return { draft: fillMissingJobDetails(draft, details[postingId("Indeed", draft.jobUrl)]), tabId };
    } catch {
      return { draft: {}, tabId, warning: "Could not read this page. You can enter job details manually." };
    }
  }
  if (action === "setup") {
    if (record) throw new Error("ApplyTrack is already set up.");
    const password = requireVaultPassword(input.password);
    const code = normalizeCode(input.code);
    const data = input.backup ? await importData(input) : emptyData();
    const key = newDataKey();
    const [payload, passwordKey, recoveryKey] = await Promise.all([
      encryptVault(key, data), protect(password, key, PASSWORD), protect(code, key, RECOVERY),
    ]);
    await writeVault({ payload, passwordKey, recoveryKey, revision: 1 });
    await remember(key, data.settings);
    refreshReminders();
    stateChanged("data");
    return;
  }
  if (action === "reset") {
    if (input.confirmation !== "DELETE") throw new Error("Type DELETE to confirm.");
    await deleteVault();
    await chrome.storage.session.remove(Object.keys(boards).map(pendingSyncKey));
    await lock();
    return;
  }
  if (!record) throw new Error("Set up ApplyTrack first.");
  if (action === "unlock") {
    const key = await unlockKey(input.password, record.passwordKey, PASSWORD);
    const data = await decryptVault(key, record.payload);
    await remember(key, data.settings);
    refreshReminders();
    stateChanged("unlock");
    retryActiveBoard();
    return;
  }
  if (action === "recover") {
    const code = normalizeCode(input.oldCode);
    const replacement = normalizeCode(input.code);
    if (code === replacement) throw new Error("Save a different recovery code.");
    const password = requireVaultPassword(input.password);
    const key = await unlockKey(code, record.recoveryKey, RECOVERY);
    const data = await decryptVault(key, record.payload);
    const [passwordKey, recoveryKey] = await Promise.all([
      protect(password, key, PASSWORD), protect(replacement, key, RECOVERY),
    ]);
    await writeVault({ ...record, passwordKey, recoveryKey });
    await remember(key, data.settings);
    stateChanged("unlock");
    retryActiveBoard();
    refreshReminders();
    return;
  }

  const { key, data } = await openData(record);
  if (action === "read-cv-draft") return { draft: data.cvDraft ?? null, revision: data.cvDraftRevision ?? 0 };
  if (action === "read-cv-review-config") {
    const config = data.cvAiConfig ?? (data.cvReviewKey ? { ...defaultAiConfig, apiKey: data.cvReviewKey } : null);
    return publicAiConfig(config);
  }
  if (action === "read") {
    const dashboardData = { ...data };
    delete dashboardData.cvDraft;
    delete dashboardData.cvDraftRevision;
    delete dashboardData.cvReviewKey;
    delete dashboardData.cvAiConfig;
    return dashboardData;
  }
  if (action === "inactivity-rule") return rule(data.settings);
  if (action === "touch") return remember(key, data.settings);
  if (action === "change-password" || action === "rotate-code") {
    await unlockKey(input.currentPassword, record.passwordKey, PASSWORD);
    const passwordKey = action === "change-password"
      ? await protect(requireVaultPassword(input.password), key, PASSWORD) : record.passwordKey;
    const recoveryKey = action === "rotate-code"
      ? await protect(normalizeCode(input.code), key, RECOVERY) : record.recoveryKey;
    await writeVault({ ...record, passwordKey, recoveryKey });
    return remember(key, data.settings);
  }

  let result;
  let updated = data;
  switch (action) {
    case "save-cv-review-key": {
      const existing = data.cvAiConfig ?? (data.cvReviewKey ? { ...defaultAiConfig, apiKey: data.cvReviewKey } : null);
      if (input === null || input.clear === true) {
        delete data.cvAiConfig;
        delete data.cvReviewKey;
      } else {
        data.cvAiConfig = validateAiConfig(input, existing);
        delete data.cvReviewKey;
      }
      cancelCvReviews();
      result = publicAiConfig(data.cvAiConfig ?? null);
      break;
    }
    case "save-cv-draft":
      if (input.revision !== (data.cvDraftRevision ?? 0)) {
        throw new Error("The saved draft changed. Reopen CV Editor before saving again.");
      }
      if (input.draft === null) delete data.cvDraft;
      else data.cvDraft = validateCvDraft(input.draft);
      data.cvDraftRevision = record.revision + 1;
      result = { revision: data.cvDraftRevision };
      break;
    case "save-application":
      result = saveApplication(data, input);
      if (result.duplicate) return result;
      break;
    case "delete-application":
      data.applications = data.applications.filter(({ id }) => id !== input.id);
      data.reminders = data.reminders.filter(({ applicationId }) => applicationId !== input.id);
      break;
    case "bulk-applications": {
      if (!Array.isArray(input.ids) || !input.ids.length || input.ids.length > 100 ||
        !input.ids.every((id) => typeof id === "string") ||
        !["delete", "status"].includes(input.action)) throw new Error("Select valid applications.");
      const selected = new Set(input.ids);
      const items = data.applications.filter(({ id }) => selected.has(id));
      if (input.action === "delete") {
        data.applications = data.applications.filter(({ id }) => !selected.has(id));
        data.reminders = data.reminders.filter(({ applicationId }) => !selected.has(applicationId));
        result = { deleted: items.length };
      } else {
        if (!Object.hasOwn(statuses, input.status)) throw new Error("Choose a valid status.");
        const changed = items.filter((item) => item.status !== input.status);
        for (const { id } of changed) {
          const saved = saveApplication(data, { id, status: input.status, statusNote: input.note });
          if (saved.duplicate) throw new Error("Resolve the duplicate before updating the selected applications.");
        }
        result = { updated: changed.length };
      }
      break;
    }
    case "scan-reminders":
      result = scanReminders(data);
      if (!result.created) return result;
      break;
    case "run-inactivity-rule":
      result = applyRule(data);
      if (!result.updated) return result;
      break;
    case "set-inactivity-rule":
      result = setRule(data.settings, input);
      break;
    case "save-report":
      data.latestReport = validateReport(input);
      result = data.latestReport;
      break;
    case "add-reminder":
      saveReminder(data, input);
      break;
    case "finish-reminder": {
      const reminder = data.reminders.find(({ id }) => id === input.id);
      if (!reminder) throw new Error("This reminder no longer exists.");
      reminder.done = true;
      reminder.status = input.status === "DISMISSED" ? "DISMISSED" : "DONE";
      reminder.resolvedAt = new Date().toISOString();
      result = reminder;
      break;
    }
    case "settings":
      if (!lockDurations.includes(input.lockMinutes)) throw new Error("Choose a valid lock duration.");
      data.settings = { ...data.settings, lockMinutes: input.lockMinutes, notifications: input.notifications === true };
      break;
    case "auto-capture":
      if (!Object.hasOwn(boards, input.platform) || (input.enabled && !await hasAccess(input.platform))) {
        throw new Error("Grant access to the job board before enabling auto-capture.");
      }
      data.settings.autoCapture = { ...data.settings.autoCapture, [input.platform]: input.enabled === true };
      break;
    case "export": {
      const backupData = { ...data };
      delete backupData.cvReviewKey;
      delete backupData.cvAiConfig;
      result = await createBackup(input.passphrase, backupData);
      data.settings.lastBackupAt = new Date().toISOString();
      break;
    }
    case "preview-excel-import":
    case "import-excel": {
      if (action === "import-excel" && input.revision !== record.revision) {
        throw new Error("Your data changed. Preview the Excel import again.");
      }
      const { applications, added, duplicates } = importExcelApplications(data, input.rows);
      if (action === "preview-excel-import") return { added, duplicates, revision: record.revision };
      result = { added, duplicates };
      if (!added) return result;
      data.applications.push(...applications);
      break;
    }
    case "preview-import":
    case "import": {
      const incoming = await importData(input);
      const merged = mergeData(data, incoming);
      if (action === "preview-import") {
        return {
          ...merged.summary, revision: record.revision,
          applications: incoming.applications.length, totalReminders: incoming.reminders.length,
        };
      }
      if (input.revision !== record.revision) throw new Error("Your data changed. Preview the import again.");
      if (!["merge", "replace"].includes(input.mode)) throw new Error("Choose how to import the file.");
      updated = input.mode === "replace" ? incoming : merged.data;
      if (data.cvReviewKey) updated.cvReviewKey = data.cvReviewKey;
      if (data.cvAiConfig) updated.cvAiConfig = data.cvAiConfig;
      if (updated.cvDraft !== data.cvDraft || input.mode === "replace") updated.cvDraftRevision = record.revision + 1;
      break;
    }
    default:
      throw new Error("Unknown ApplyTrack action.");
  }
  const payload = await encryptVault(key, updated);
  await writeVault({ ...record, payload, revision: record.revision + 1 });
  await remember(key, updated.settings);
  refreshReminders();
  stateChanged("data");
  return result;
}

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "install") void chrome.tabs.create({ url: chrome.runtime.getURL("vault.html") });
  void chrome.alarms.create(REMINDER_ALARM, { periodInMinutes: 1 });
  void reconcileScripts().catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  void chrome.alarms.create(REMINDER_ALARM, { periodInMinutes: 1 });
  void reconcileScripts().catch(() => {});
});
chrome.permissions.onAdded.addListener(() => void reconcileScripts().catch(() => {}));
chrome.permissions.onRemoved.addListener(({ origins }) => {
  if (origins?.length) cancelCvReviews();
  void reconcileScripts().catch(() => {});
  void serialize(async () => {
    for (const platform of Object.keys(boards)) {
      if (!await hasAccess(platform)) await chrome.storage.session.remove(pendingSyncKey(platform));
    }
  }).catch(() => {});
});
chrome.tabs.onUpdated.addListener((_tabId, change, tab) => {
  if (change.status === "complete" || change.url) void retryBoardSync(tab).catch(() => {});
});
chrome.tabs.onActivated.addListener(({ tabId }) => {
  void chrome.tabs.get(tabId).then(retryBoardSync).catch(() => {});
});
chrome.tabs.onRemoved.addListener((tabId) => void chrome.storage.session.remove("apply-flow:" + tabId));
chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === LOCK_ALARM) void serialize(session).catch(() => {});
  if (name === REMINDER_ALARM) refreshReminders();
});
chrome.notifications.onClicked.addListener((id) => {
  if (id === "applytrack-reminders") void chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html") });
});
chrome.runtime.onConnect.addListener((port) => {
  const sender = port.sender;
  const senderPath = sender?.url?.split(/[?#]/, 1)[0];
  const allowedReviewPages = [chrome.runtime.getURL("dashboard.html"), chrome.runtime.getURL("capture-panel.html")];
  if (port.name !== "cv-review" || sender?.id !== chrome.runtime.id || !allowedReviewPages.includes(senderPath)) return;

  const controller = new AbortController();
  const disconnect = () => controller.abort();
  port.onDisconnect.addListener(disconnect);
  port.onMessage.addListener(async function handleReview(input) {
    port.onMessage.removeListener(handleReview);
    activeReviews.add(controller);
    try {
      const { config, cvDraft } = await serialize(async () => {
        const { data } = await openData(await readVault());
        return {
          config: data.cvAiConfig ?? (data.cvReviewKey ? { ...defaultAiConfig, apiKey: data.cvReviewKey } : null),
          cvDraft: data.cvDraft ?? null,
        };
      });
      controller.signal.throwIfAborted();
      if (input?.type === "job-match" && input.endpoint !== config?.endpoint) {
        throw new Error("Pengaturan AI berubah. Coba analisis lagi.");
      }
      const value = input?.type === "job-match"
        ? await generateJobMatchReview(config, cvDraft, input.job, controller.signal)
        : input?.type === "job-match-chat"
          ? await generateJobMatchChat(config, cvDraft, input, controller.signal)
          : input?.type === "cv-edit-chat"
            ? await generateCvEditChat(config, input, controller.signal)
            : await generateCvReview(config, input, controller.signal);
      if (!controller.signal.aborted) port.postMessage({ ok: true, value });
    } catch (error) {
      if (!controller.signal.aborted) {
        port.postMessage({ ok: false, error: error instanceof Error ? error.message : "The review failed." });
      }
    } finally {
      activeReviews.delete(controller);
      if (!controller.signal.aborted) port.disconnect();
      else {
        try { port.disconnect(); } catch { /* The dashboard already disconnected. */ }
      }
    }
  });
});
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  const url = sender.url?.split(/[?#]/, 1)[0];
  if (sender.id !== chrome.runtime.id || !message || typeof message.type !== "string") return;
  const failure = (error) => respond({ ok: false, error: error instanceof Error ? error.message : "The operation failed." });
  if (message.type === "vault-request" && trustedPages.some((page) => chrome.runtime.getURL(page) === url)) {
    if ((message.action === "save-cv-review-key" && url !== chrome.runtime.getURL("dashboard.html")) ||
      (message.action === "read-cv-review-config" &&
        url !== chrome.runtime.getURL("dashboard.html") && url !== chrome.runtime.getURL("capture-panel.html"))) return;
    const operation = message.action === "sync-board" ? syncBoard(message.input ?? {})
      : message.action === "register-boards" ? reconcileScripts() : serialize(() => handle(message, sender));
    operation.then((value) => respond({ ok: true, value }), failure);
    return true;
  }
  const platform = platformForUrl(sender.url);
  if (!platform || sender.frameId !== 0 || !sender.tab?.id) return;
  if (message.type === "APPLYTRACK_SYNC_JOBSTREET" && platform === "JobStreet") {
    respond({ ok: acceptJobStreetRows(sender, message.jobs) });
    return;
  }
  const accepted = message.type === "APPLYTRACK_CAPTURE" ||
    (message.type === "APPLYTRACK_GLINTS_SUBMITTED" && platform === "Glints") ||
    (message.type === "APPLYTRACK_GLINTS_MODAL_CONFIRM" && platform === "Glints") ||
    (message.type.startsWith("APPLYTRACK_FLOW_") && (platform === "JobStreet" || platform === "Glints" ||
      /^https:\/\/smartapply\.indeed\.com\/beta\/indeedapply\//i.test(sender.url))) ||
    (message.type === "APPLYTRACK_KALIBRR_SUBMITTED" && platform === "Kalibrr") ||
    (message.type === "APPLYTRACK_LINKEDIN_CONFIRM_EXTERNAL" && linkedInStage(sender.url) === "clicked_apply") ||
    (message.type === "APPLYTRACK_INDEED_STATUS" && indeedMyJobs.test(sender.url)) ||
    (message.type === "APPLYTRACK_INDEED_DETAILS" && /^https:\/\/(?:id|www)\.indeed\.com\//.test(sender.url));
  if (!accepted) return;
  const prepare = message.type === "APPLYTRACK_GLINTS_SUBMITTED"
    ? loadGlintsSubmissionDetails(sender, message).then(({ details, sessionId }) => ({ ...message, details, captureSessionId: sessionId }))
    : message.type === "APPLYTRACK_GLINTS_MODAL_CONFIRM"
      ? (async () => {
        const url = new URL(sender.url);
        if (!/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/){0,2}(?:opportunities\/)?jobs\/recommended(?:\/|$)/i.test(url.pathname) ||
          typeof message.jobTitle !== "string" || typeof message.companyName !== "string" ||
          typeof message.observedAt !== "string" || Math.abs(Date.now() - Date.parse(message.observedAt)) > 30_000) return { ...message };
        const current = await activeSession();
        if (!current || !await hasAccess("Glints")) return { ...message };
        const record = await readVault();
        if (!record) return { ...message };
        const { data } = await openData(record);
        if (data.settings.autoCapture?.Glints !== true) return { ...message };
        const details = await findRecentGlintsApplication(message.jobTitle, message.companyName, message.observedAt).catch(() => undefined);
        return { ...message, details, captureSessionId: current.id };
      })()
      : Promise.resolve(message);
  prepare.then((prepared) => serialize(() => platformMessage(prepared, sender, platform))).then(async ({ locationLookup, metadataLookup, ...reply }) => {
    if (locationLookup) await fillKalibrrCaptureLocation(sender, locationLookup).catch(() => {});
    if (metadataLookup) await fillCaptureMetadata(metadataLookup).catch(() => {});
    return reply;
  }).then(respond, failure);
  return true;
});
