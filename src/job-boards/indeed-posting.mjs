const jobKeyPattern = /^[a-f0-9]{16}$/i;

function readRootProps(html) {
  const match = /window\._rootProps\s*=\s*\{/.exec(html);
  if (!match) return;
  const start = match.index + match[0].length - 1;
  let depth = 0;
  let quoted = false;
  for (let index = start; index < html.length; index++) {
    const char = html[index];
    if (quoted) {
      if (char === "\\") index++;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) return JSON.parse(html.slice(start, index + 1));
  }
}

// Also injected directly into a loaded job page, so all parsing stays self-contained.
function readIndeedFields(expectedKey, rootProps = globalThis._rootProps) {
  const clean = (value, max = 100) => typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, max) : "";
  function formatSalary(models, header) {
    const label = models.map((model) => clean(typeof model === "string" ? model : model?.formattedText || model?.label))
      .find((value) => /\d/.test(value));
    if (label) return label;
    const currency = header?.salaryCurrency;
    if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) return "";
    const min = header.salaryMin;
    const max = header.salaryMax;
    const valid = (number) => Number.isFinite(number) && number > 0;
    const amounts = [...new Set([min, max].filter(valid))].sort((a, b) => a - b);
    if (!amounts.length) return "";
    const formatter = new Intl.NumberFormat(currency === "IDR" ? "id-ID" : "en", { style: "currency", currency });
    const prefix = valid(min) && !valid(max) ? "From " : valid(max) && !valid(min) ? "Up to " : "";
    const period = ({
      HOUR: "hour", HOURLY: "hour", DAY: "day", DAILY: "day", WEEK: "week", WEEKLY: "week",
      MONTH: "month", MONTHLY: "month", YEAR: "year", YEARLY: "year", ANNUAL: "year",
    })[clean(header.salaryType).toUpperCase()];
    return prefix + amounts.map((amount) => formatter.format(amount)).join(" – ") + (period ? " / " + period : "");
  }
  const page = rootProps?.preloadedVJData;
  const job = page?.jobInfoWrapperModel?.jobInfoModel;
  const summary = job?.structuredDataJobSummaryModel;
  const key = page?.jobKey ?? summary?.jobKey;
  if (typeof key !== "string" || key.toLowerCase() !== expectedKey || !job) return {};
  const section = job.jobDescriptionSectionModel?.jobDetailsSection;
  const types = [summary?.jobTypeAndShiftSectionApp?.jobType, section?.jobTypes, job.jobMetadataHeaderModel?.jobType]
    .map((source) => [source].flat().map((type) => clean(typeof type === "string" ? type : type?.label)).filter(Boolean))
    .find((values) => values.length) ?? [];
  return {
    employmentType: clean([...new Set(types)].join(", ")),
    salary: clean(formatSalary([summary?.salary, section?.salaryInfoModel, page.salaryInfoModel], job.jobInfoHeaderModel)),
    location: clean(job.jobInfoHeaderModel?.formattedLocation, 200),
  };
}

export function readIndeedPostingDetails(html, expectedKey) {
  return readIndeedFields(expectedKey, readRootProps(html) ?? null);
}

function matchingPostingUrl(key, rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (url.protocol === "https:" && !url.port && /^(?:id|www)\.indeed\.com$/.test(url.hostname) &&
      /^\/viewjob\/?$/.test(url.pathname) && url.searchParams.get("jk")?.toLowerCase() === key) {
      const language = url.searchParams.get("hl");
      return "https://" + url.hostname + "/viewjob?jk=" + key +
        (language && /^[a-z]{2}(?:-[a-z]{2})?$/i.test(language) ? "&hl=" + language : "");
    }
  } catch {
    // Some entries only provide a job key.
  }
}

async function fetchPosting(key, url, signal) {
  try {
    const response = await fetch(url, {
      credentials: "include", signal, redirect: "error",
    });
    if (response.ok) return { fields: readIndeedPostingDetails(await response.text(), key) };
    if (response.status === 403 || response.status === 429) return { fields: {}, status: response.status };
  } catch {
    // Unavailable or malformed postings do not block history sync.
  }
  return { fields: {} };
}

export async function loadIndeedCaptureDetails(key, { needsSalary, needsType }) {
  if (!jobKeyPattern.test(key)) return {};
  const signal = AbortSignal.timeout(6_000);
  const first = await fetchPosting(key, "https://id.indeed.com/viewjob?jk=" + key, signal);
  if (first.status || signal.aborted ||
    ((!needsSalary || first.fields.salary) && (!needsType || first.fields.employmentType))) return first.fields;
  const second = await fetchPosting(key, "https://www.indeed.com/viewjob?jk=" + key, signal);
  return {
    salary: first.fields.salary || second.fields.salary,
    employmentType: first.fields.employmentType || second.fields.employmentType,
    location: first.fields.location || second.fields.location,
  };
}

async function readPostingTab(key, url, windowId, signal) {
  let tabId;
  try {
    ({ id: tabId } = await chrome.tabs.create({ active: false, url, windowId }));
    const until = Date.now() + 7_000;
    while (!signal.aborted && Date.now() < until) {
      const tab = await chrome.tabs.get(tabId);
      if (tab.status === "complete" && matchingPostingUrl(key, tab.url)) {
        const [entry] = await chrome.scripting.executeScript({
          target: { tabId }, world: "MAIN", func: readIndeedFields, args: [key],
        });
        return entry?.result ?? {};
      }
      if (tab.status === "complete" && tab.url && tab.url !== "about:blank") break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  } catch {
    // Redirects, blocked pages and closed tabs can leave the fields unavailable.
  } finally {
    if (tabId !== undefined) await chrome.tabs.remove(tabId).catch(() => {});
  }
  return {};
}

export async function loadIndeedPostingDetails(jobs, windowId) {
  const details = new Map();
  const urls = new Map();
  for (const { jobKey, jobUrl, needsLocation } of jobs) {
    if (typeof jobKey !== "string" || !jobKeyPattern.test(jobKey)) continue;
    const key = jobKey.toLowerCase();
    const url = matchingPostingUrl(key, jobUrl) ?? "https://id.indeed.com/viewjob?jk=" + key;
    urls.set(key, { url, needsLocation });
  }
  const queue = urls.entries();
  const deadline = AbortSignal.timeout(24_000);
  const hasDetails = ({ employmentType, salary, location }) => Boolean(employmentType || salary || location);
  const blockedOrigins = new Map();
  async function fetchForSync(key, url) {
    const origin = new URL(url).origin;
    const status = blockedOrigins.get(origin);
    if (status) return { fields: {}, status };
    const result = await fetchPosting(key, url, deadline);
    if (result.status) blockedOrigins.set(origin, result.status);
    return result;
  }
  await Promise.all(Array.from({ length: Math.min(urls.size, 3) }, async () => {
    for (const [key, { url, needsLocation }] of queue) {
      if (deadline.aborted) return;
      const primary = await fetchForSync(key, url);
      const { fields } = primary;
      const alternate = url.startsWith("https://id.") ? "www" : "id";
      const tryAlternate = !primary.status && (!hasDetails(fields) || (needsLocation && !fields.location));
      const second = tryAlternate && !deadline.aborted
        ? await fetchForSync(key, "https://" + alternate + ".indeed.com/viewjob?jk=" + key) : { fields: {} };
      const blocked = primary.status === 403 || second.status === 403;
      const throttled = primary.status === 429 || second.status === 429;
      const fromTab = blocked && !throttled && !deadline.aborted
        ? await readPostingTab(key, url, windowId, deadline) : {};
      const result = {
        employmentType: fields.employmentType || second.fields.employmentType || fromTab.employmentType,
        salary: fields.salary || second.fields.salary || fromTab.salary,
        location: fields.location || second.fields.location || fromTab.location,
      };
      if (hasDetails(result)) details.set(key, result);
    }
  }));
  return details;
}
