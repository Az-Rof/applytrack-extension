import type { Application, ApplicationRecord, ApplicationSortField, SortDirection } from "@/applications/types";
import { progressPercent, type ApplicationStatus, type AutoStatusTarget } from "@/applications/status";
import type { InsightReport } from "@/analytics/insight-rules";
import { boards } from "@/job-boards/platforms.mjs";

export type { ApplicationSortField, SortDirection } from "@/applications/types";

type ReminderStatus = "PENDING" | "DONE" | "DISMISSED";
type ReminderRecord = {
  id: string;
  applicationId: string;
  type: string;
  message: string;
  dueAt: string;
  done: boolean;
  status?: ReminderStatus;
};

type VaultData = {
  applications: ApplicationRecord[];
  reminders: ReminderRecord[];
  latestReport?: InsightReport & { createdAt: string };
};

type Reply<T> = { ok: true; value: T } | { ok: false; error?: string };

export async function request<T>(action: string, input?: unknown): Promise<T> {
  const reply: Reply<T> | undefined = await chrome.runtime.sendMessage({ type: "vault-request", action, input });
  if (!reply?.ok) throw new Error(reply?.error ?? "ApplyTrack could not complete the request.");
  return reply.value;
}

let inFlight: Promise<VaultData> | undefined;
export function readData() {
  if (!inFlight) inFlight = request<VaultData>("read").finally(() => { inFlight = undefined; });
  return inFlight;
}

function viewApplication(entry: ApplicationRecord): Application {
  const { history, ...fields } = entry;
  return {
    ...fields, source: entry.source ?? "MANUAL",
    jobFlag: entry.jobFlag || null, jobUrl: entry.jobUrl || null,
    appliedAt: new Date(entry.appliedAt), updatedAt: new Date(entry.updatedAt),
    createdAt: new Date(entry.createdAt || entry.appliedAt),
    lastStatusChangeAt: new Date(entry.lastStatusChangeAt || history.at(-1)?.changedAt || entry.appliedAt),
    statusHistory: history.slice().reverse(),
  };
}

type Filters = {
  q?: string;
  platform?: string;
  status?: ApplicationStatus;
  from?: string;
  to?: string;
  sortBy?: ApplicationSortField;
  sortDir?: SortDirection;
  skip?: number;
  take?: number;
};

const normalizePlatform = (platform: string) => platform.trim().replace(/\s+/g, " ").toLowerCase();
const recognizedPlatforms = new Set(Object.keys(boards).map(normalizePlatform));

function matchesPlatformFilter(itemPlatform: string, filterPlatform?: string) {
  if (!filterPlatform) return true;
  const platform = normalizePlatform(itemPlatform);
  if (normalizePlatform(filterPlatform) === "others") return !recognizedPlatforms.has(platform);
  return platform === normalizePlatform(filterPlatform);
}

export async function listApplications(filters: Filters = {}) {
  const { applications } = await readData();
  const q = filters.q?.trim().toLowerCase();
  const from = filters.from ? Date.parse(filters.from + "T00:00:00") : NaN;
  const to = filters.to ? Date.parse(filters.to + "T23:59:59.999") : NaN;
  const rows = applications.filter((item) =>
    !item.archived && matchesPlatformFilter(item.platform, filters.platform) &&
    (!filters.status || filters.status === item.status) &&
    (!q || [item.jobTitle, item.companyName, item.location]
      .some((value) => value?.toLowerCase().includes(q))) &&
    (!Number.isFinite(from) || Date.parse(item.appliedAt) >= from) &&
    (!Number.isFinite(to) || Date.parse(item.appliedAt) <= to),
  ).map(viewApplication);
  const sortBy = filters.sortBy ?? "appliedAt";
  const order = filters.sortDir === "asc" ? 1 : -1;
  rows.sort((a, b) => {
    const left = sortBy === "progress" ? progressPercent(a.status) : a[sortBy];
    const right = sortBy === "progress" ? progressPercent(b.status) : b[sortBy];
    const compared = left instanceof Date && right instanceof Date
      ? left.getTime() - right.getTime()
      : typeof left === "number" && typeof right === "number"
        ? left - right
        : String(left).localeCompare(String(right));
    return order * compared || b.appliedAt.getTime() - a.appliedAt.getTime() || a.id.localeCompare(b.id);
  });
  const skip = Math.max(0, filters.skip ?? 0);
  const take = Math.min(200, Math.max(1, filters.take ?? 50));
  return { items: rows.slice(skip, skip + take), total: rows.length };
}

export async function getApplication(id: string) {
  const { applications } = await readData();
  const entry = applications.find((app) => app.id === id);
  return entry ? viewApplication(entry) : null;
}

type SaveResult = { id: string; duplicate?: never } | { duplicate: string; id?: never };
type ApplicationInput = Partial<Pick<ApplicationRecord, "jobTitle" | "companyName" | "platform" | "location" |
  "jobUrl" | "employmentType" | "salary" | "appliedAt" | "status" | "notes">>;

export function saveApplication(fields: ApplicationInput, id?: string) {
  const input = { ...fields, id };
  if (fields.appliedAt && /^\d{4}-\d{2}-\d{2}$/.test(fields.appliedAt)) {
    input.appliedAt = new Date(fields.appliedAt + "T12:00:00").toISOString();
  } else if (!id && !fields.appliedAt) {
    input.appliedAt = new Date().toISOString();
  }
  if (!id && !input.status) input.status = "APPLIED";
  return request<SaveResult>("save-application", input);
}

export async function changeApplicationStatus(id: string, status: ApplicationStatus) {
  const result = await saveApplication({ status }, id);
  if (result.duplicate) throw new Error("Resolve the duplicate before updating this application.");
}

export function deleteApplication(id: string) {
  return request<void>("delete-application", { id });
}

export function bulkApplications(input: { ids: string[] } & (
  { action: "status"; status: ApplicationStatus } | { action: "delete" }
)) {
  return request<{ updated?: number; deleted?: number }>("bulk-applications", input);
}

export async function listReminders() {
  const { applications, reminders } = await readData();
  const items = new Map(applications.map((app) => [app.id, app]));
  return reminders.flatMap((entry) => {
    const app = items.get(entry.applicationId);
    if (!app) return [];
    const status: ReminderStatus = entry.status ?? (entry.done ? "DONE" : "PENDING");
    return [{
      ...entry, status,
      application: { id: app.id, jobTitle: app.jobTitle, companyName: app.companyName, platform: app.platform },
    }];
  }).sort((a, b) => Number(a.done) - Number(b.done) || a.dueAt.localeCompare(b.dueAt));
}

export const generateFollowUpReminders = () => request<{ created: number }>("scan-reminders");
export const applyAutoStatusRule = () => request<{ updated: number; target: AutoStatusTarget }>("run-inactivity-rule");
export const finishReminder = (id: string, status: Exclude<ReminderStatus, "PENDING">) =>
  request("finish-reminder", { id, status });

type InactivityRule = { autoRejectDays: number | null; target: AutoStatusTarget };
export const getInactivityRule = () => request<InactivityRule>("inactivity-rule");
export const setInactivityRule = (days: number | null, target: AutoStatusTarget) =>
  request<InactivityRule>("set-inactivity-rule", { days, target });

export async function getPlatformSyncOverview() {
  const { applications } = await readData();
  const groups = new Map<string, { platform: string; count: number; lastUpdatedAt: Date }>();
  for (const app of applications) {
    if (app.archived) continue;
    const lastUpdatedAt = new Date(app.updatedAt);
    const group = groups.get(app.platform) ?? { platform: app.platform, count: 0, lastUpdatedAt };
    group.count++;
    if (lastUpdatedAt > group.lastUpdatedAt) group.lastUpdatedAt = lastUpdatedAt;
    groups.set(app.platform, group);
  }
  return [...groups.values()];
}

export async function getLatestReport() {
  return (await readData()).latestReport ?? null;
}
