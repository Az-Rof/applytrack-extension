export const statuses = {
  SAVED: "Saved", CLICKED_APPLY: "Clicked Apply", APPLIED: "Applied", HR_SCREENING: "HR screening",
  INTERVIEW: "Interview", TECHNICAL_TEST: "Technical test", USER_INTERVIEW: "User interview",
  OFFER: "Offer", ACCEPTED: "Accepted", REJECTED: "Rejected", WITHDRAWN: "Withdrawn", NO_INFO: "No info",
};

import { boards, postingId } from "../job-boards/platforms.mjs";

export const lockDurations = [5, 15, 30, 60, null];

export function emptyData() {
  return { version: 1, applications: [], reminders: [], settings: { lockMinutes: 15, notifications: false } };
}

function field(value, length, required = false) {
  if (value == null && !required) return "";
  if (typeof value !== "string" || value.length > length || (required && !value.trim())) {
    throw new Error("Check the form for missing or oversized values.");
  }
  return value.trim();
}

function timestamp(value) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new Error("Enter a valid date.");
  return new Date(value).toISOString();
}

export function safeUrl(value) {
  if (!value) return "";
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error();
    return url.href;
  } catch {
    throw new Error("Enter a valid HTTP or HTTPS job URL.");
  }
}

function canonicalUrl(value) {
  if (!value) return "";
  const url = new URL(value);
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_|ref$|refid$|trk$|trackingid$|fbclid$)/i.test(key)) url.searchParams.delete(key);
  }
  url.searchParams.sort();
  return url.href.replace(/\/$/, "");
}

function status(value) {
  if (!Object.hasOwn(statuses, value)) throw new Error("Invalid application status.");
  return value;
}

function identity(value) {
  return field(value, 100, true);
}

function application(input, legacy = false) {
  let jobUrl;
  try {
    jobUrl = safeUrl(field(input.jobUrl, 2000));
  } catch (error) {
    if (!legacy) throw error;
    jobUrl = "";
  }
  return {
    jobTitle: field(input.jobTitle, 200, true),
    companyName: field(input.companyName, 200, true),
    platform: field(input.platform, 100, true),
    location: field(input.location, 200),
    companyLocation: field(input.companyLocation, 200),
    jobUrl,
    employmentType: field(input.employmentType, 100),
    salary: field(input.salary, 100),
    notes: field(input.notes, 5000),
    externalId: field(input.externalId, 200),
    jobClosed: input.jobClosed === true,
    jobFlag: field(input.jobFlag, 200),
    source: ["MANUAL", "IMPORT", "EXTENSION"].includes(input.source) ? input.source : "MANUAL",
    createdAt: input.createdAt ? timestamp(input.createdAt) : undefined,
    jobClosedAt: input.jobClosedAt ? timestamp(input.jobClosedAt) : undefined,
    applicationViewedAt: input.applicationViewedAt ? timestamp(input.applicationViewedAt) : undefined,
    lastFollowUpAt: input.lastFollowUpAt ? timestamp(input.lastFollowUpAt) : undefined,
    lastStatusChangeAt: input.lastStatusChangeAt ? timestamp(input.lastStatusChangeAt) : undefined,
    statusManual: input.statusManual === true || (legacy && input.source === "MANUAL"),
    platformObservedAt: input.platformObservedAt ? timestamp(input.platformObservedAt) : undefined,
    archived: input.archived === true,
    appliedAt: timestamp(input.appliedAt),
    appliedAtUnknown: input.appliedAtUnknown === true,
    appliedAtApproximate: typeof input.appliedAtApproximate === "boolean" ? input.appliedAtApproximate : undefined,
    status: status(input.status),
  };
}

export function findDuplicate(apps, entry) {
  const canonical = canonicalUrl(entry.jobUrl);
  const posting = postingId(entry.platform, entry.jobUrl);
  return apps.find((app) => app.id !== entry.id && (
    (canonical && canonical === canonicalUrl(app.jobUrl)) ||
    (posting && entry.platform === app.platform && posting === postingId(app.platform, app.jobUrl)) ||
    (entry.externalId && app.externalId === entry.externalId && app.platform.toLowerCase() === entry.platform.toLowerCase())
  ));
}

export function importExcelApplications(data, rows, now = new Date().toISOString()) {
  if (!Array.isArray(rows) || rows.length > 20000) throw new Error("Choose a workbook with up to 20,000 applications.");

  const identityKeys = (entry) => {
    const url = canonicalUrl(entry.jobUrl);
    const posting = postingId(entry.platform, entry.jobUrl);
    const keys = [];
    if (entry.id) keys.push("id:" + entry.id);
    if (url) keys.push("url:" + url);
    if (posting) keys.push("posting:" + entry.platform + ":" + posting);
    return keys;
  };
  const withoutUrlKey = (entry) => JSON.stringify([
    entry.jobTitle.toLowerCase(), entry.companyName.toLowerCase(), entry.platform.toLowerCase(),
    entry.appliedAtUnknown ? "" : entry.appliedAt,
  ]);
  const known = new Set(data.applications.flatMap(identityKeys));
  const withoutUrl = new Set(data.applications.filter((entry) => !entry.jobUrl).map(withoutUrlKey));
  const applications = [];

  for (const [index, row] of rows.entries()) {
    try {
      if (!row || typeof row !== "object") throw new Error("Invalid application.");
      const id = field(row.id, 100);
      const entry = {
        ...application({
          jobTitle: row.jobTitle, companyName: row.companyName, platform: row.platform,
          location: row.location, companyLocation: row.companyLocation, jobUrl: row.jobUrl, employmentType: row.employmentType,
          salary: row.salary, notes: row.notes, status: row.status ?? "APPLIED",
          appliedAt: row.appliedAt || now, appliedAtUnknown: !row.appliedAt,
          appliedAtApproximate: row.appliedAt ? row.appliedAtApproximate === true : undefined,
          archived: row.archived, jobClosed: row.jobClosed, jobFlag: row.jobFlag,
          source: "IMPORT", createdAt: now, lastStatusChangeAt: now,
        }),
        id: id || crypto.randomUUID(),
      };
      const keys = identityKeys(entry);
      const fingerprint = !entry.jobUrl && withoutUrlKey(entry);
      if (keys.some((key) => known.has(key)) || (!id && fingerprint && withoutUrl.has(fingerprint))) continue;
      for (const key of keys) known.add(key);
      if (fingerprint) withoutUrl.add(fingerprint);
      applications.push({
        ...entry, updatedAt: now,
        history: [{ id: crypto.randomUUID(), oldStatus: null, newStatus: entry.status, changedAt: now, note: "Imported from Excel" }],
      });
    } catch (error) {
      const number = Number.isInteger(row?.rowNumber) ? row.rowNumber : index + 2;
      throw new Error("Row " + number + ": " + error.message);
    }
  }
  return { applications, added: applications.length, duplicates: rows.length - applications.length };
}

export function saveApplication(data, input) {
  const current = data.applications.find((entry) => entry.id === input.id);
  if (input.id && !current) throw new Error("This application no longer exists.");
  const entry = { ...application({ ...current, ...input }), id: current?.id ?? crypto.randomUUID() };
  const duplicate = findDuplicate(data.applications, entry);
  if (duplicate) return { duplicate: duplicate.id };
  const now = new Date().toISOString();
  const history = current?.history.slice() ?? [];
  if (current?.status !== entry.status) history.push({
    id: crypto.randomUUID(), oldStatus: current?.status ?? null, newStatus: entry.status,
    changedAt: now, note: field(input.statusNote, 500),
  });
  const manuallyChanged = current && current.status !== entry.status &&
    !(["SAVED", "CLICKED_APPLY"].includes(current.status) && entry.status === "APPLIED");
  const result = {
    ...entry,
    appliedAtUnknown: current?.appliedAtUnknown === true && (!input.appliedAt || entry.appliedAt === current.appliedAt),
    appliedAtApproximate: current && input.appliedAt && entry.appliedAt !== current.appliedAt ? false : entry.appliedAtApproximate,
    statusManual: entry.statusManual || Boolean(manuallyChanged) ||
      (!current && !["SAVED", "CLICKED_APPLY", "APPLIED"].includes(entry.status)),
    history, updatedAt: now, createdAt: entry.createdAt ?? now,
    lastStatusChangeAt: current?.status === entry.status ? entry.lastStatusChangeAt : now,
  };
  if (current) data.applications[data.applications.indexOf(current)] = result;
  else data.applications.push(result);
  return { id: result.id };
}

export function saveReminder(data, input) {
  const applicationId = identity(input.applicationId);
  if (!data.applications.some(({ id }) => id === applicationId)) throw new Error("This application no longer exists.");
  data.reminders.push({
    id: crypto.randomUUID(), applicationId, dueAt: timestamp(input.dueAt),
    message: field(input.message, 500, true), done: false, status: "PENDING",
    type: ["FOLLOW_UP", "INTERVIEW_PREP", "CUSTOM"].includes(input.type) ? input.type : "CUSTOM",
    createdAt: new Date().toISOString(),
  });
}

function unique(items) {
  if (new Set(items.map(({ id }) => id)).size !== items.length) throw new Error("The file contains repeated identifiers.");
}

export function validateCvDraft(draft) {
  if (!draft || !["classic", "compact"].includes(draft.template)) throw new Error("Choose a valid CV template.");
  const contactFields = ["fullName", "email", "phone", "location", "linkedin", "github", "website"];
  const entries = (rows, labels, detailKey) => {
    if (!Array.isArray(rows) || rows.length > 30) throw new Error("Use up to 30 entries per CV section.");
    const items = rows.map((row) => ({
      id: identity(row?.id),
      ...Object.fromEntries(labels.map((label) => [label, field(row[label], 300)])),
      [detailKey]: field(row[detailKey], 5000),
      ...(detailKey === "description" ? { current: row.current === true, ...(row.current === true ? { endDate: "" } : {}) } : {}),
    }));
    unique(items);
    return items;
  };
  return {
    template: draft.template,
    contact: Object.fromEntries(contactFields.map((label) => [label, field(draft.contact?.[label], 300)])),
    summary: field(draft.summary, 5000),
    experience: entries(draft.experience, ["jobTitle", "company", "location", "startDate", "endDate"], "description"),
    education: entries(draft.education, ["institution", "degree", "location", "startDate", "endDate"], "details"),
    ...Object.fromEntries(["skills", "certifications", "projects", "languages", "volunteer"]
      .map((label) => [label, field(draft[label], 5000)])),
  };
}

export function validateData(value, legacy = false) {
  if (value?.version !== 1 || !Array.isArray(value.applications) || !Array.isArray(value.reminders) ||
    value.applications.length > 20000 || value.reminders.length > 50000) {
    throw new Error("This file does not contain a supported ApplyTrack dataset.");
  }
  const applications = value.applications.map((row) => {
    const history = legacy ? row.statusHistory : row.history;
    if (!Array.isArray(history) || history.length > 10000) throw new Error("Invalid status history.");
    const entries = history.map((item) => ({
      id: identity(item.id), oldStatus: item.oldStatus == null ? null : status(item.oldStatus),
      newStatus: status(item.newStatus), changedAt: timestamp(item.changedAt), note: field(item.note, 5000),
    }));
    unique(entries);
    return { ...application(row, legacy), id: identity(row.id), history: entries, updatedAt: timestamp(row.updatedAt) };
  });
  const appIds = new Set(applications.map(({ id }) => id));
  const reminders = value.reminders.map((item) => {
    const applicationId = identity(item.applicationId);
    if (!appIds.has(applicationId)) throw new Error("The file contains a reminder without an application.");
    return {
      id: identity(item.id), applicationId, dueAt: timestamp(item.dueAt),
      message: field(item.message, 500, true),
      done: legacy ? item.status !== "PENDING" : item.done === true,
      status: ["DONE", "DISMISSED", "PENDING"].includes(item.status) ? item.status : item.done ? "DONE" : "PENDING",
      type: ["FOLLOW_UP", "INTERVIEW_PREP", "CUSTOM"].includes(item.type) ? item.type : "FOLLOW_UP",
      createdAt: item.createdAt ? timestamp(item.createdAt) : undefined,
      resolvedAt: item.resolvedAt ? timestamp(item.resolvedAt) : undefined,
    };
  });
  unique(applications);
  unique(reminders);
  const lockMinutes = value.settings?.lockMinutes;
  return {
    version: 1, applications, reminders, latestReport: value.latestReport ? validateReport(value.latestReport) : undefined,
    ...(value.cvDraft == null ? {} : { cvDraft: validateCvDraft(value.cvDraft) }),
    settings: {
      lockMinutes: lockDurations.includes(lockMinutes) ? lockMinutes : 15,
      notifications: value.settings?.notifications === true,
      autoRejectDays: Number.isInteger(value.settings?.autoRejectDays) && value.settings.autoRejectDays >= 1 &&
        value.settings.autoRejectDays <= 365 ? value.settings.autoRejectDays : null,
      autoStatusTarget: ["NO_INFO", "REJECTED", "WITHDRAWN"].includes(value.settings?.autoStatusTarget)
        ? value.settings.autoStatusTarget : "NO_INFO",
      lastBackupAt: typeof value.settings?.lastBackupAt === "string" ? timestamp(value.settings.lastBackupAt) : undefined,
      autoCapture: Object.fromEntries(Object.entries(value.settings?.autoCapture ?? {})
        .filter(([platform, enabled]) => Object.hasOwn(boards, platform) && enabled === true)),
    },
  };
}

export function validateReport(report) {
  const list = (values) => {
    if (!Array.isArray(values) || values.length > 10) throw new Error("Invalid report.");
    return values.map((value) => field(value, 2000, true));
  };
  return {
    title: field(report.title, 200, true), summary: field(report.summary, 2000, true),
    insights: list(report.insights), recommendations: list(report.recommendations),
    generatedBy: "rules", createdAt: timestamp(report.createdAt),
  };
}

export function mergeData(current, incoming) {
  const apps = new Map(current.applications.map((app) => [app.id, app]));
  const mappedIds = new Map();
  let conflicts = 0;
  let added = 0;
  for (const entry of incoming.applications) {
    const existing = apps.get(entry.id) ?? findDuplicate([...apps.values()], entry);
    if (existing) {
      const { id, history, updatedAt, ...details } = existing;
      const incomingDetails = application(entry);
      const historyIds = new Set(history.map((step) => step.id));
      const missing = entry.history.filter((step) => !historyIds.has(step.id));
      const applicationViewedAt = [existing.applicationViewedAt, entry.applicationViewedAt]
        .filter(Boolean).sort()[0];
      if (JSON.stringify(application(details)) !== JSON.stringify(incomingDetails)) conflicts++;
      if (existing.status === entry.status) {
        apps.set(id, {
          ...details, id, updatedAt,
          ...(applicationViewedAt ? { applicationViewedAt } : {}),
          source: existing.source ?? entry.source,
          createdAt: existing.createdAt ?? entry.createdAt,
          jobClosedAt: existing.jobClosedAt ?? entry.jobClosedAt,
          lastFollowUpAt: existing.lastFollowUpAt ?? entry.lastFollowUpAt,
          lastStatusChangeAt: existing.lastStatusChangeAt ?? entry.lastStatusChangeAt,
          history: [...history, ...missing].sort((a, b) => a.changedAt.localeCompare(b.changedAt)),
        });
      } else if (applicationViewedAt && applicationViewedAt !== existing.applicationViewedAt) {
        apps.set(id, { ...existing, applicationViewedAt });
      }
      mappedIds.set(entry.id, id);
    } else {
      apps.set(entry.id, entry);
      mappedIds.set(entry.id, entry.id);
      added++;
    }
  }
  const reminders = new Map(current.reminders.map((item) => [item.id, item]));
  for (const entry of incoming.reminders) {
    if (!reminders.has(entry.id)) reminders.set(entry.id, { ...entry, applicationId: mappedIds.get(entry.applicationId) });
  }
  return {
    data: {
      ...current, applications: [...apps.values()], reminders: [...reminders.values()],
      latestReport: current.latestReport ?? incoming.latestReport,
      ...(current.cvDraft == null && incoming.cvDraft ? { cvDraft: incoming.cvDraft } : {}),
    },
    summary: { added, conflicts, reminders: reminders.size - current.reminders.length },
  };
}
