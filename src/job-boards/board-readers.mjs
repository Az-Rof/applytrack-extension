import { pullGlintsPayloads, readKalibrrApplications, readLinkedInTrackerJobs } from "./readers.mjs";
import { indeedMyJobs, jobStreetApplied, linkedInStage, platformForUrl } from "./platforms.mjs";

const jobStreetUrl = "https://id.jobstreet.com/id/my-activity/applied-jobs";
const jobStreetRequests = new Map();
const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function scriptResult(tab, func, args = []) {
  const [entry] = await chrome.scripting.executeScript({
    target: { tabId: tab.id }, world: "MAIN", func, args,
  });
  return entry?.result;
}

export async function fetchKalibrrPostingLocation(tab, origin, id) {
  return scriptResult(tab, async (expectedOrigin, jobId) => {
    if (location.origin !== expectedOrigin || !/^\d{1,24}$/.test(jobId)) return "";
    const response = await fetch("/kjp/jobs/" + jobId, {
      credentials: "same-origin", redirect: "error", signal: AbortSignal.timeout(4_000),
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return "";
    const job = await response.json();
    if (String(job?.id) !== jobId) return "";
    const address = [job.google_location?.formatted_address, job.google_location?.raw_string]
      .find((value) => typeof value === "string" && value.trim());
    return address?.trim().slice(0, 200) ?? "";
  }, [origin, id]).catch(() => "");
}

async function readLinkedIn(tab) {
  const stage = linkedInStage(tab.url) ?? "applied";
  const ownTab = !linkedInStage(tab.url);
  const tracker = ownTab ? await chrome.tabs.create({
    active: false, windowId: tab.windowId, url: "https://www.linkedin.com/jobs-tracker/?stage=" + stage,
  }) : tab;
  try {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const current = await chrome.tabs.get(tracker.id);
      if (current.status === "complete" && linkedInStage(current.url) === stage) {
        const jobs = await scriptResult(tracker, readLinkedInTrackerJobs, [stage]);
        if (Array.isArray(jobs)) return { stage, jobs };
      } else if (current.status === "complete" && /\/(?:login|checkpoint|authwall)(?:[/?#]|$)/i.test(current.url ?? "")) {
        break;
      }
      await delay(500);
    }
    throw new Error("Sign in to LinkedIn and open the Applied or Clicked Apply list in Job Tracker.");
  } finally {
    if (ownTab) await chrome.tabs.remove(tracker.id).catch(() => {});
  }
}

async function readJobStreet(tab) {
  const ownTab = !jobStreetApplied.test(tab.url);
  const appliedTab = ownTab ? await chrome.tabs.create({ active: false, windowId: tab.windowId }) : tab;
  if (jobStreetRequests.has(appliedTab.id)) throw new Error("JobStreet sync is already running.");
  let timer;
  try {
    const jobs = await new Promise((resolve, reject) => {
      jobStreetRequests.set(appliedTab.id, resolve);
      timer = setTimeout(() => reject(new Error("JobStreet did not return Applied Jobs. Sign in and try again.")), 25_000);
      const load = ownTab ? chrome.tabs.update(appliedTab.id, { url: jobStreetUrl }) : chrome.tabs.reload(appliedTab.id);
      void load.catch(reject);
    });
    return { jobs };
  } finally {
    clearTimeout(timer);
    jobStreetRequests.delete(appliedTab.id);
    if (ownTab) await chrome.tabs.remove(appliedTab.id).catch(() => {});
  }
}

export function acceptJobStreetRows(sender, jobs) {
  if (!jobStreetApplied.test(sender.url ?? "") || !Array.isArray(jobs)) return false;
  const done = jobStreetRequests.get(sender.tab.id);
  if (!done) return false;
  done(jobs.slice(0, 1000));
  return true;
}

async function readIndeedSnapshot(tabId) {
  const snapshot = await chrome.tabs.sendMessage(tabId, { type: "APPLYTRACK_READ_INDEED_STATUSES" }, { frameId: 0 })
    .catch(() => null);
  if (snapshot?.jobs?.length || snapshot?.listRead) {
    return { jobs: snapshot.jobs, skipped: snapshot.unknownStatuses ?? 0 };
  }
}

async function readIndeed(tab) {
  const isMyJobs = indeedMyJobs.test(tab.url);
  if (isMyJobs) {
    const snapshot = await readIndeedSnapshot(tab.id);
    if (snapshot) return snapshot;
  }

  const path = isMyJobs ? new URL(tab.url).pathname : "/applied";
  const myJobs = await chrome.tabs.create({
    active: false, windowId: tab.windowId, url: "https://myjobs.indeed.com" + path,
  });
  try {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const current = await chrome.tabs.get(myJobs.id);
      if (indeedMyJobs.test(current.url)) {
        const snapshot = await readIndeedSnapshot(myJobs.id);
        if (snapshot) return snapshot;
      } else if (current.status === "complete" && current.url && current.url !== "about:blank") {
        throw new Error("Indeed redirected away from My Jobs. Sign in to Indeed and try again.");
      }
      await delay(500);
    }
    throw new Error("Indeed My Jobs did not load the application list. Try syncing again.");
  } finally {
    await chrome.tabs.remove(myJobs.id).catch(() => {});
  }
}

export async function fetchBoardRows(tab, platform, glintsKnownLocationIds) {
  if (platformForUrl(tab.url) !== platform) throw new Error("The active tab changed. Open the job board and try again.");
  switch (platform) {
    case "Glints": return pullGlintsPayloads(glintsKnownLocationIds);
    case "JobStreet": return readJobStreet(tab);
    case "LinkedIn": return readLinkedIn(tab);
    case "Indeed": return readIndeed(tab);
    case "Kalibrr": {
      const result = await scriptResult(tab, readKalibrrApplications, [true]);
      if (!Array.isArray(result?.jobs)) throw new Error(result?.error ?? "Could not read applications from Kalibrr.");
      return result;
    }
    default: throw new Error("Open a supported job board.");
  }
}
