export const boards = {
  Glints: ["https://*.glints.com/*"],
  JobStreet: ["https://id.jobstreet.com/*"],
  LinkedIn: ["https://*.linkedin.com/*"],
  Indeed: ["https://*.indeed.com/*"],
  Kalibrr: ["https://*.kalibrr.com/*", "https://*.kalibrr.id/*"],
};

export function platformForUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return undefined;
    for (const [platform, patterns] of Object.entries(boards)) {
      if (patterns.some((pattern) => {
        const host = pattern.slice("https://".length, -2);
        return host.startsWith("*.")
          ? url.hostname === host.slice(2) || url.hostname.endsWith(host.slice(1))
          : url.hostname === host;
      })) return platform;
    }
  } catch {
    return undefined;
  }
}

export function postingId(platform, value) {
  if (!value || platformForUrl(value) !== platform) return "";
  const url = new URL(value);
  switch (platform) {
    case "Glints": return url.pathname.match(/\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})(?:\/|$)/i)?.[1]?.toLowerCase() ?? "";
    case "JobStreet": return url.pathname.match(/\/job\/(\d+)(?:\/|$)/)?.[1] ?? "";
    case "LinkedIn": return url.pathname.match(/^\/jobs\/view\/(?:[^/]+-)?(\d{1,24})\/?$/i)?.[1] ??
      (/^\d{1,24}$/.test(url.searchParams.get("currentJobId") ?? "") ? url.searchParams.get("currentJobId") : "");
    case "Indeed": {
      const key = url.searchParams.get("jk") ?? url.searchParams.get("vjk") ?? "";
      return /^[a-f0-9]{16}$/i.test(key) ? key.toLowerCase() : "";
    }
    case "Kalibrr": return url.pathname.match(/\/jobs\/(\d{1,24})(?:\/|$)/)?.[1] ?? "";
    default: return "";
  }
}

export function linkedInStage(value) {
  if (platformForUrl(value) !== "LinkedIn") return undefined;
  const url = new URL(value);
  const stage = url.searchParams.get("stage");
  return /^\/jobs-tracker\/?$/.test(url.pathname) && ["clicked_apply", "applied"].includes(stage) ? stage : undefined;
}

export const jobStreetApplied = /^https:\/\/id\.jobstreet\.com\/(?:id\/)?my-activity\/applied-jobs\/?(?:[?#]|$)/;
export const indeedMyJobs = /^https:\/\/myjobs\.indeed\.com\/(?:applied|interviews|archived)\/?(?:[?#]|$)/;

const matchingIndeed = ["https://myjobs.indeed.com/*"];
const script = (name, matches, files, world = "ISOLATED", runAt = "document_start") => ({
  id: "applytrack-" + name, matches, js: files, world, runAt,
});
const scripts = {
  Glints: [
    script("glints", boards.Glints, ["adapters/content.js"], "ISOLATED", "document_idle"),
    script("glints-page", boards.Glints, ["adapters/glints-page.js"], "MAIN"),
  ],
  JobStreet: [
    script("jobstreet", boards.JobStreet, ["adapters/content.js", "adapters/jobstreet.js"]),
    script("jobstreet-page", boards.JobStreet, ["adapters/jobstreet-page.js"], "MAIN"),
  ],
  LinkedIn: [script("linkedin", boards.LinkedIn, ["adapters/content.js"], "ISOLATED", "document_idle")],
  Indeed: [
    script("indeed-details", ["https://id.indeed.com/*", "https://www.indeed.com/*"], ["adapters/indeed-details.js"], "MAIN"),
    script("indeed-details-bridge", ["https://id.indeed.com/*", "https://www.indeed.com/*"], ["adapters/indeed-details-bridge.js"]),
    script("indeed", ["https://smartapply.indeed.com/*"], ["adapters/indeed-snapshot.js", "adapters/indeed-apply.js"], "ISOLATED", "document_idle"),
    script("indeed-myjobs", matchingIndeed, ["adapters/indeed-myjobs.js"]),
    script("indeed-myjobs-page", matchingIndeed, ["adapters/indeed-myjobs-page.js"], "MAIN"),
  ],
  Kalibrr: [
    script("kalibrr", boards.Kalibrr, ["adapters/content.js"], "ISOLATED", "document_idle"),
    script("kalibrr-page", boards.Kalibrr, ["adapters/kalibrr-page.js"], "MAIN"),
  ],
};

let registration = Promise.resolve();

export function reconcileScripts() {
  const next = registration.then(async () => {
    const current = new Set((await chrome.scripting.getRegisteredContentScripts()).map(({ id }) => id));
    for (const [platform, spec] of Object.entries(scripts)) {
      if (await chrome.permissions.contains({ origins: boards[platform] })) {
        const newScripts = spec.filter(({ id }) => !current.has(id));
        if (newScripts.length) await chrome.scripting.registerContentScripts(newScripts);
      } else {
        const ids = spec.filter(({ id }) => current.has(id)).map(({ id }) => id);
        if (ids.length) await chrome.scripting.unregisterContentScripts({ ids });
      }
    }
  });
  registration = next.catch(() => {});
  return next;
}
