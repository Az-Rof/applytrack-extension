import { aggregateGlintsPayloads, mapPlatformStatus, normalizeAppliedJobNode } from "./parsers/index.ts";
import { findDuplicate, statuses } from "../applications/model.mjs";
import { platformForUrl, postingId } from "./platforms.mjs";

export { aggregateGlintsPayloads };

const baseline = new Set(["SAVED", "CLICKED_APPLY", "APPLIED"]);
const terminal = new Set(["OFFER", "ACCEPTED", "REJECTED", "WITHDRAWN"]);
const indeedStatuses = new Set(["APPLIED", "INTERVIEW", "OFFER", "ACCEPTED", "REJECTED", "WITHDRAWN"]);
const text = (value, limit = 200) => typeof value === "string" ? value.trim().slice(0, limit) : "";
const date = (value) => {
  if (!["string", "number"].includes(typeof value) && !(value instanceof Date)) return undefined;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : undefined;
};

export function normalizeGlintsCapturedSalary(value) {
  const match = String(value ?? "").match(/^\s*(\d+)\s*[-–]\s*(\d+)\s+IDR\s*\/\s*month\s*$/i);
  if (!match) return value;
  const amounts = match.slice(1).map(Number);
  if (amounts.some((amount) => !Number.isSafeInteger(amount) || amount <= 0)) return value;
  const format = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 });
  return `IDR ${format.format(amounts[0])} – ${format.format(amounts[1])} / month`;
}

function kalibrrSalary(job) {
  if (job.salaryShown !== true || !/^[A-Z]{3}$/.test(job.salaryCurrency)) return "";
  const values = [job.baseSalary, job.maximumSalary].filter((value) => Number.isFinite(value) && value > 0);
  if (!values.length) return "";
  const format = new Intl.NumberFormat(job.salaryCurrency === "IDR" ? "id-ID" : "en", {
    style: "currency", currency: job.salaryCurrency, maximumFractionDigits: 2,
  });
  const range = [...new Set(values)].sort((a, b) => a - b).map((value) => format.format(value)).join(" – ");
  return range + (job.salaryInterval ? " / " + text(job.salaryInterval, 30) : "");
}

function cleanCandidate(platform, row, now) {
  const jobUrl = text(row?.jobUrl, 2000);
  if (platformForUrl(jobUrl) !== platform) return undefined;
  const url = new URL(jobUrl);
  if (url.username || url.password) return undefined;
  const id = postingId(platform, jobUrl);
  if (!id || !Object.hasOwn(statuses, row.status)) return undefined;
  const jobTitle = text(row.jobTitle);
  const companyName = text(row.companyName);
  if (!jobTitle || !companyName) return undefined;
  const employmentType = text(row.employmentType, 100);
  return {
    ...row, jobTitle, companyName, platform, jobUrl: url.href,
    externalId: text(row.externalId) || id,
    location: text(row.location), companyLocation: text(row.companyLocation),
    employmentType: platform === "Glints" && /^contractor$/i.test(employmentType) ? "Contract" : employmentType,
    salary: text(row.salary, 100),
    jobFlag: row.jobFlag === undefined ? undefined : text(row.jobFlag),
    appliedAt: date(row.appliedAt) ?? now, observedAt: date(row.observedAt),
    reportedAppliedAt: date(row.appliedAt),
  };
}

export function sourceRows(platform, payload, trigger) {
  if (trigger === "capture") {
    return [{
      ...payload,
      ...(platform === "Glints" ? { salary: normalizeGlintsCapturedSalary(payload?.salary) } : {}),
      status: platform === "LinkedIn" && payload?.clickedApply === true ? "CLICKED_APPLY" : "APPLIED",
      timeline: undefined, observedAt: undefined, explicitReset: false,
      jobClosed: undefined, jobFlag: undefined, externalId: undefined,
    }];
  }
  if (platform === "Glints" || platform === "JobStreet") {
    const rawRows = platform === "Glints"
      ? aggregateGlintsPayloads(payload).candidates
      : payload.jobs.filter((row) => row?.isExternal === false).map(normalizeAppliedJobNode).filter(Boolean);
    return rawRows.map((row) => {
      const timeline = (row.timeline ?? []).flatMap((step) => {
        const changedAt = date(step.at);
        return changedAt ? [{
          changedAt, newStatus: mapPlatformStatus(platform, step.status),
          note: text(step.message, 450) || "Synced from " + platform + " [" + text(step.status, 100) + "]",
        }] : [];
      }).sort((a, b) => a.changedAt.localeCompare(b.changedAt));
      const last = timeline.at(-1);
      return {
        ...row, timeline, observedAt: last?.changedAt,
        status: last?.newStatus ?? mapPlatformStatus(platform, row.platformStatus),
      };
    });
  }
  if (platform === "LinkedIn") {
    if (!["applied", "clicked_apply"].includes(payload.stage)) return [];
    return payload.jobs.flatMap((job) => {
      if (!/^\d{1,24}$/.test(job?.id ?? "")) return [];
      return [{
        jobTitle: job.jobTitle, companyName: job.companyName, location: job.location,
        externalId: String(job.id), jobUrl: "https://www.linkedin.com/jobs/view/" + job.id + "/",
        appliedAt: payload.stage === "applied" ? job.appliedAt : undefined,
        appliedAtApproximate: payload.stage === "applied" && job.appliedAtApproximate === true,
        status: payload.stage === "clicked_apply" ? "CLICKED_APPLY" : "APPLIED",
      }];
    });
  }
  if (platform === "Kalibrr") {
    return payload.jobs.flatMap((job) => {
      const validSegment = (value) => typeof value === "string" && value.length <= 200 && /^[^/\\]+$/.test(value) && ![".", ".."].includes(value);
      if (!/^\d{1,24}$/.test(job?.id ?? "") || !validSegment(job.companyCode) ||
        !validSegment(job.slug) || !date(job.appliedAt)) return [];
      return [{
        jobTitle: job.jobTitle, companyName: job.companyName, location: job.location, externalId: String(job.id), appliedAt: job.appliedAt,
        jobUrl: "https://www.kalibrr.id/c/" + encodeURIComponent(job.companyCode) + "/jobs/" + job.id + "/" + encodeURIComponent(job.slug),
        jobClosed: typeof job.jobClosed === "boolean" ? job.jobClosed : undefined,
        jobClosedAt: date(job.jobClosedAt),
        employmentType: job.tenure, salary: kalibrrSalary(job),
        status: mapPlatformStatus(platform, text(job.platformStatus, 100)),
      }];
    });
  }
  if (platform === "Indeed") return payload.jobs.flatMap((job) => {
    if (!indeedStatuses.has(job?.status)) return [];
    const id = /^[a-f0-9]{16}$/i.test(job.jobKey ?? "") ? job.jobKey.toLowerCase() : "";
    if (!id && (!text(job.jobTitle) || !text(job.companyName))) return [];
    return [{
      jobTitle: job.jobTitle, companyName: job.companyName, location: job.location, appliedAt: job.appliedAt,
      employmentType: job.employmentType, salary: job.salary,
      jobClosed: typeof job.jobClosed === "boolean" ? job.jobClosed : undefined,
      applicationViewedAt: date(job.applicationViewedAt),
      candidateReviewed: job.candidateReviewed === true,
      status: job.status, explicitReset: job.explicitReset === true, observedAt: date(job.confirmedAt),
      externalId: id, jobUrl: id ? "https://www.indeed.com/viewjob?jk=" + id : "",
      doNotCreate: job.importMissing !== true || !id,
    }];
  });
  return [];
}

function resolveIndeed(applications, row) {
  const normalized = (value) => text(value).toLowerCase().replace(/\s+/g, " ");
  const matches = applications.filter((app) => app.platform === "Indeed" &&
    (row.externalId ? row.externalId === postingId("Indeed", app.jobUrl) || row.externalId === app.externalId : false));
  if (matches.length) return matches;
  if (!normalized(row.jobTitle) || !normalized(row.companyName)) return [];
  return applications.filter((app) => app.platform === "Indeed" && (!row.externalId || !app.jobUrl) &&
    normalized(app.jobTitle) === normalized(row.jobTitle) && normalized(app.companyName) === normalized(row.companyName));
}

function statusChange(existing, row) {
  if (existing.status === row.status) return "same";
  if (existing.statusManual) return "manual status retained";
  if (row.platform === "Indeed" && row.candidateReviewed === true && row.applicationViewedAt &&
    row.status === "APPLIED" && ["SAVED", "CLICKED_APPLY"].includes(existing.status)) return "same";
  if (row.status === "CLICKED_APPLY" && existing.status !== "SAVED") return "same";
  if (row.platform === "LinkedIn" && !["SAVED", "CLICKED_APPLY"].includes(existing.status)) return "same";
  if (row.status === "APPLIED" && !baseline.has(existing.status) &&
    !(row.platform === "Indeed" && row.explicitReset && row.observedAt)) return "same";
  if (row.platform === "Kalibrr" && terminal.has(existing.status)) return "same";
  if (existing.platformObservedAt && row.observedAt && row.observedAt <= existing.platformObservedAt) return "same";
  if (row.explicitReset && row.observedAt && existing.history.at(-1)?.changedAt > row.observedAt) return "same";
  return "update";
}

function historyFor(row, existing, now, trigger) {
  const history = existing?.history.slice() ?? [];
  let previous = existing?.status ?? null;
  const events = row.timeline?.length
    ? row.timeline.filter(({ changedAt }) => !existing?.platformObservedAt || changedAt > existing.platformObservedAt)
    : [];
  for (const event of events) {
    if (previous === event.newStatus) continue;
    history.push({ id: crypto.randomUUID(), oldStatus: previous, ...event });
    previous = event.newStatus;
  }
  if (previous !== row.status) history.push({
    id: crypto.randomUUID(), oldStatus: previous, newStatus: row.status,
    changedAt: row.observedAt ?? (row.platform === "Indeed" && row.status === "HR_SCREENING"
      ? latestIndeedViewedTime(row, existing) : undefined) ?? (existing ? now : row.appliedAt),
    note: trigger === "sync" ? "Synced from " + row.platform : "Captured from " + row.platform,
  });
  return history;
}

function latestIndeedViewedTime(row, existing) {
  const viewedAt = date(row.applicationViewedAt);
  if (!viewedAt) return undefined;
  const floor = [existing?.history.at(-1)?.changedAt, row.appliedAt]
    .filter((value) => typeof value === "string" && Number.isFinite(Date.parse(value)))
    .sort()
    .at(-1);
  return floor && floor > viewedAt ? floor : viewedAt;
}

function enrich(existing, row, now) {
  const result = { ...existing };
  for (const field of ["jobUrl", "location", "companyLocation", "employmentType", "salary"]) {
    if (!result[field] && row[field]) result[field] = row[field];
  }
  const id = postingId(row.platform, row.jobUrl);
  if (row.externalId && (!result.externalId || result.externalId === id || result.externalId === "job-" + id)) {
    result.externalId = row.externalId;
  }
  if (typeof row.jobClosed === "boolean") result.jobClosed = row.jobClosed;
  if (row.applicationViewedAt && (!result.applicationViewedAt || row.applicationViewedAt < result.applicationViewedAt)) {
    result.applicationViewedAt = row.applicationViewedAt;
  }
  if (row.jobClosed === false) result.jobClosedAt = undefined;
  if (row.jobClosed === true && date(row.jobClosedAt)) result.jobClosedAt = date(row.jobClosedAt);
  if (row.jobFlag !== undefined) result.jobFlag = row.jobFlag;
  const needsLinkedInDate = existing.appliedAtUnknown ||
    ["SAVED", "CLICKED_APPLY"].includes(existing.status) ||
    (existing.source === "IMPORT" && existing.appliedAtApproximate === undefined) ||
    (existing.appliedAtApproximate === true && !row.appliedAtApproximate);
  if (row.platform === "LinkedIn" && row.status === "APPLIED" && row.reportedAppliedAt && needsLinkedInDate) {
    result.appliedAt = row.reportedAppliedAt;
    result.appliedAtUnknown = false;
    result.appliedAtApproximate = row.appliedAtApproximate === true;
  }
  if (row.observedAt && (!result.platformObservedAt || row.observedAt > result.platformObservedAt)) {
    result.platformObservedAt = row.observedAt;
  }
  return JSON.stringify(result) === JSON.stringify(existing) ? existing : { ...result, updatedAt: now };
}

export function applyPlatformRows(data, platform, raw, trigger = "sync", now = new Date().toISOString()) {
  const summary = { created: 0, updated: 0, unchanged: 0, conflicts: [], skipped: 0 };
  for (const input of sourceRows(platform, raw, trigger).slice(0, 1000)) {
    const candidates = platform === "Indeed" && trigger !== "capture" ? resolveIndeed(data.applications, input) : [];
    if (candidates.length > 1) {
      summary.conflicts.push({ title: text(input.jobTitle) || "Indeed job", reason: "Multiple applications match" });
      continue;
    }
    const matched = candidates[0];
    let row = cleanCandidate(platform, {
      ...input, jobTitle: input.jobTitle || matched?.jobTitle, companyName: input.companyName || matched?.companyName,
      jobUrl: input.jobUrl || matched?.jobUrl,
    }, now) ?? (matched && !input.jobUrl ? { ...matched, ...input, platform, jobUrl: matched.jobUrl } : null);
    if (!row) {
      summary.skipped++;
      continue;
    }
    const existing = matched ?? findDuplicate(data.applications, row);
    const reviewedBaseline = platform === "Indeed" && trigger === "sync" && row.candidateReviewed === true &&
      row.status === "APPLIED" && row.applicationViewedAt && !row.explicitReset;
    if (reviewedBaseline && (!existing || (existing.platform === "Indeed" && existing.status === "APPLIED" && !existing.statusManual))) {
      row = { ...row, status: "HR_SCREENING" };
    }
    if (!existing) {
      if (row.doNotCreate) {
        summary.skipped++;
        continue;
      }
      data.applications.push({
        id: crypto.randomUUID(), platform, jobUrl: row.jobUrl, jobTitle: row.jobTitle,
        companyName: row.companyName, location: row.location, salary: row.salary, employmentType: row.employmentType,
        ...(row.companyLocation ? { companyLocation: row.companyLocation } : {}),
        externalId: row.externalId, notes: "", archived: false, jobClosed: row.jobClosed === true, jobFlag: row.jobFlag ?? "",
        appliedAt: row.appliedAt, updatedAt: now, status: row.status, statusManual: false,
        ...(platform === "LinkedIn" && row.status === "APPLIED" && !row.reportedAppliedAt ? { appliedAtUnknown: true } : {}),
        ...(platform === "LinkedIn" && row.status === "APPLIED" && row.reportedAppliedAt
          ? { appliedAtApproximate: row.appliedAtApproximate === true } : {}),
        source: trigger === "sync" ? "IMPORT" : "EXTENSION", createdAt: now,
        jobClosedAt: date(row.jobClosedAt),
        lastStatusChangeAt: row.observedAt ?? (row.status === "HR_SCREENING" ? latestIndeedViewedTime(row) : undefined) ?? row.appliedAt,
        applicationViewedAt: date(row.applicationViewedAt),
        platformObservedAt: row.observedAt, history: historyFor(row, undefined, now, trigger),
      });
      summary.created++;
      continue;
    }
    if (existing.platform !== platform) {
      summary.conflicts.push({ title: existing.jobTitle, reason: "URL belongs to an application on a different platform" });
      continue;
    }
    const decision = statusChange(existing, row);
    if (decision === "manual status retained") {
      summary.conflicts.push({ title: existing.jobTitle, reason: decision });
    }
    let next = enrich(existing, row, now);
    if (decision === "update") {
      const recentlySubmitted = ["SAVED", "CLICKED_APPLY"].includes(existing.status) &&
        !["SAVED", "CLICKED_APPLY"].includes(row.status);
      next = {
        ...next, status: row.status, updatedAt: now, history: historyFor(row, existing, now, trigger),
        lastStatusChangeAt: row.observedAt ?? (row.platform === "Indeed" && row.status === "HR_SCREENING"
          ? latestIndeedViewedTime(row, existing) : undefined) ?? now,
        ...(recentlySubmitted && (row.platform !== "LinkedIn" || row.reportedAppliedAt) ? { appliedAt: row.appliedAt } : {}),
        ...(recentlySubmitted && row.platform === "LinkedIn" && !row.reportedAppliedAt ? { appliedAtUnknown: true } : {}),
      };
    }
    if (next === existing) summary.unchanged++;
    else {
      data.applications[data.applications.indexOf(existing)] = next;
      summary.updated++;
    }
  }
  return summary;
}
