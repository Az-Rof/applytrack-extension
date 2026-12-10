import { aggregateGlintsPayloads } from "./platform-sync.mjs";

const GLINTS_ORIGIN = "https://glints.com";

const PAGE_SIZE = 20;

const MAX_PAGES = 50;

const MAX_DETAILS = 500;

const MAX_JOB_LOCATION_LOOKUPS = 100;

const JOB_LOCATION_CONCURRENCY = 4;

const JOB_LOCATION_TIMEOUT_MS = 5_000;

const PULL_DELAY_MS = 300;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function detailInclude() {
  return encodeURIComponent(
    JSON.stringify([
      {
        association: "Job",
        include: [
          { association: "Company", attributes: ["id", "name", "brandName", "logo"] },
          { association: "JobSkills" },
          { association: "Groups" },
          { association: "JobSalaries" },
          { association: "City" },
          { association: "Country" },
        ],
      },
    ]),
  );
}

async function glintsGetJson(path, signal) {
  const res = await fetch(GLINTS_ORIGIN + path, {
    credentials: "include",
    headers: { Accept: "application/json, text/plain, */*" },
    ...(signal ? { signal } : {}),
  });
  if (res.status === 401) {
    throw new Error("Glints session expired — open glints.com and log in");
  }
  if (res.status === 403) {
    const text = await res.text().catch(() => "");
    if (/^\s*<!doctype/i.test(text)) {
      throw new Error(
        "Glints firewall blocked this request — open glints.com in this browser and retry",
      );
    }
    throw new Error("Glints session expired — open glints.com and log in");
  }
  if (!res.ok) {
    throw new Error(`Glints API returned HTTP ${res.status}`);
  }
  return res.json();
}

export async function findRecentGlintsApplication(title, company, observedAt) {
  const clean = (value) => typeof value === "string" ? value.trim().replace(/\s+/g, " ").toLowerCase() : "";
  const expectedTitle = clean(title);
  const expectedCompany = clean(company);
  const observed = Date.parse(observedAt);
  if (!expectedTitle || !expectedCompany || !Number.isFinite(observed)) return undefined;
  const json = await glintsGetJson(
    "/api/me/applications?limit=20&offset=0&include=Job&order=createdAt%20DESC",
    AbortSignal.timeout(5_000),
  );
  const rows = Array.isArray(json?.data) ? json.data.slice(0, 20) : [];
  const margin = 10 * 60_000;
  const shortlist = rows.filter((row) => {
    const job = row?.job ?? row?.links?.job;
    return clean(job?.title) === expectedTitle &&
      Math.abs(Date.parse(row?.createdAt) - observed) <= margin &&
      typeof row?.id === "string" && UUID_RE.test(row.id);
  });
  if (!shortlist.length || shortlist.length > 3) return undefined;
  const details = (await Promise.all(shortlist.map((row) =>
    glintsGetJson(`/api/me/applications/${row.id}?includeApplicationStatusTracking=true&include=${detailInclude()}`, AbortSignal.timeout(5_000))
      .catch(() => undefined)))).filter(Boolean);
  const companyIds = [...new Set(details.map((entry) => {
    const job = entry?.data?.job ?? entry?.data?.links?.job;
    const inlineCompany = job?.company ?? job?.links?.company;
    return job?.CompanyId ?? inlineCompany?.id;
  }).filter((id) => typeof id === "string" && UUID_RE.test(id)))];
  const companies = [];
  if (companyIds.length) {
    const attributes = encodeURIComponent(JSON.stringify(["id", "name", "brandName", "logo", "LocationId"]));
    const where = encodeURIComponent(JSON.stringify({ id: { $in: companyIds } }));
    companies.push(await glintsGetJson(
      `/api/companies?includeHierarchicalLocation=true&attributes=${attributes}&where=${where}`, AbortSignal.timeout(5_000),
    ).catch(() => undefined));
  }
  const matches = aggregateGlintsPayloads({ list: shortlist, details, companies }).candidates.filter((row) =>
    clean(row.jobTitle) === expectedTitle && clean(row.companyName) === expectedCompany &&
    Math.abs(Date.parse(row.appliedAt) - observed) <= margin);
  return matches.length === 1 ? matches[0] : undefined;
}

export async function findGlintsSubmittedApplication(jobId, applicationId, appliedAt) {
  if (!UUID_RE.test(jobId ?? "") || !UUID_RE.test(applicationId ?? "") ||
    typeof appliedAt !== "string" || !Number.isFinite(Date.parse(appliedAt))) return undefined;
  const submittedAt = Date.parse(appliedAt);
  let detail;
  for (let attempt = 0; attempt < 3; attempt++) {
    detail = await glintsGetJson(
      `/api/me/applications/${applicationId}?includeApplicationStatusTracking=true&include=${detailInclude()}`,
      AbortSignal.timeout(5_000),
    ).catch(() => undefined);
    const row = detail?.data;
    const job = row?.job ?? row?.links?.job;
    const createdAt = Date.parse(row?.createdAt);
    if (row?.id === applicationId && job?.id === jobId &&
      Number.isFinite(createdAt) && Math.abs(createdAt - submittedAt) <= 5 * 60_000) break;
    detail = undefined;
    if (attempt < 2) await sleep(250 * (attempt + 1));
  }
  const row = detail?.data;
  const job = row?.job ?? row?.links?.job;
  if (row?.id !== applicationId || job?.id !== jobId ||
    Math.abs(Date.parse(row.createdAt) - submittedAt) > 5 * 60_000) return undefined;
  const inlineCompany = job.company ?? job.links?.company;
  const companyId = job.CompanyId ?? inlineCompany?.id;
  const companies = [];
  if (typeof companyId === "string" && UUID_RE.test(companyId)) {
    const attributes = encodeURIComponent(JSON.stringify(["id", "name", "brandName", "logo", "LocationId"]));
    const where = encodeURIComponent(JSON.stringify({ id: { $in: [companyId] } }));
    companies.push(await glintsGetJson(
      `/api/companies?includeHierarchicalLocation=true&attributes=${attributes}&where=${where}`,
      AbortSignal.timeout(5_000),
    ).catch(() => undefined));
  }
  const [candidate] = aggregateGlintsPayloads({ list: [], details: [detail], companies }).candidates;
  return candidate?.companyName !== "Unknown Company" ? candidate : undefined;
}

function hasReadableGlintsLocation(job) {
  const location = job?.location;
  const hasText = (value) => typeof value === "string" && Boolean(value.trim());
  return Boolean(
    hasText(job?.links?.city?.name)
    || hasText(location?.name)
    || hasText(location?.defaultName)
    || (Array.isArray(location?.parents) &&
      location.parents.some((parent) => [2, 3, 4].includes(parent?.level) &&
        (hasText(parent?.name) || hasText(parent?.defaultName))))
    || hasText(job?.country?.name),
  );
}

async function pullGlintsPayloads(knownLocationJobIds = []) {
  const knownJobIds = new Set(
    (Array.isArray(knownLocationJobIds) ? knownLocationJobIds : [])
      .filter((id) => typeof id === "string" && UUID_RE.test(id)),
  );
  const list = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const json = await glintsGetJson(
      `/api/me/applications?limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}&include=Job&order=createdAt%20DESC`,
    );
    const rows = Array.isArray(json?.data) ? json.data : [];
    list.push(...rows);
    const total = typeof json?.count === "number" ? json.count : list.length;
    if (rows.length < PAGE_SIZE || list.length >= total) break;
  }

  const applicationIds = [];
  const jobIds = new Set();
  const companyIds = new Set();
  for (const row of list) {
    if (typeof row?.id === "string" && UUID_RE.test(row.id)) {
      applicationIds.push(row.id);
    }
    const job = row?.job ?? row?.links?.job;
    if (typeof job?.id === "string" && UUID_RE.test(job.id)) {
      jobIds.add(job.id);
      if (hasReadableGlintsLocation(job)) knownJobIds.add(job.id);
    }
    const companyId = job?.CompanyId ?? job?.company?.id ?? job?.links?.company?.id;
    if (typeof companyId === "string" && UUID_RE.test(companyId)) {
      companyIds.add(companyId);
    }
  }

  const companies = [];
  const attributes = encodeURIComponent(
    JSON.stringify(["id", "name", "brandName", "logo", "LocationId"]),
  );
  const companyChunk = [];
  for (const id of companyIds) {
    companyChunk.push(id);
    if (companyChunk.length === 40) {
      const where = encodeURIComponent(
        JSON.stringify({ id: { $in: companyChunk.slice() } }),
      );
      companies.push(
        await glintsGetJson(
          `/api/companies?includeHierarchicalLocation=true&attributes=${attributes}&where=${where}`,
        ),
      );
      companyChunk.length = 0;
      await sleep(PULL_DELAY_MS);
    }
  }
  if (companyChunk.length) {
    const where = encodeURIComponent(
      JSON.stringify({ id: { $in: companyChunk.slice() } }),
    );
    companies.push(
      await glintsGetJson(
        `/api/companies?includeHierarchicalLocation=true&attributes=${attributes}&where=${where}`,
      ),
    );
  }

  const details = [];
  for (const id of applicationIds.slice(0, MAX_DETAILS)) {
    details.push(
      await glintsGetJson(
        `/api/me/applications/${id}?includeApplicationStatusTracking=true&include=${detailInclude()}`,
      ),
    );
    await sleep(PULL_DELAY_MS);
  }

  for (const detail of details) {
    const job = detail?.data?.job ?? detail?.data?.links?.job;
    if (typeof job?.id === "string" && UUID_RE.test(job.id) && hasReadableGlintsLocation(job)) {
      knownJobIds.add(job.id);
    }
  }

  const jobLocations = [];
  const missingLocationIds = [...jobIds]
    .filter((id) => !knownJobIds.has(id))
    .slice(0, MAX_JOB_LOCATION_LOOKUPS);
  const locationDeadline = Date.now() + 35_000;
  for (let start = 0; start < missingLocationIds.length; start += JOB_LOCATION_CONCURRENCY) {
    const remaining = locationDeadline - Date.now();
    if (remaining <= 0) break;
    const batch = missingLocationIds.slice(start, start + JOB_LOCATION_CONCURRENCY);
    const results = await Promise.all(batch.map(async (id) => {
      try {
        const json = await glintsGetJson(
          `/api/v2/job/${id}`,
          AbortSignal.timeout(Math.min(JOB_LOCATION_TIMEOUT_MS, remaining)),
        );
        return json?.data?.id === id ? json.data : undefined;
      } catch {
        // Location enrichment is optional; keep the applications and timelines.
        return undefined;
      }
    }));
    jobLocations.push(...results.filter(Boolean));
    if (start + JOB_LOCATION_CONCURRENCY < missingLocationIds.length) {
      await sleep(PULL_DELAY_MS);
    }
  }

  return { list, details, companies, jobLocations };
}

async function readKalibrrApplications(enrichDetails = false) {
  if (location.protocol !== "https:" || !/(^|\.)kalibrr\.(com|id)$/i.test(location.hostname)) {
    return { error: "Open a Kalibrr tab to sync." };
  }

  const query = new URLSearchParams({
    with_status: "true",
    with_profiler_status: "true",
    with_app_feedback_status: "true",
  });
  let rows;
  try {
    const response = await fetch(`/api/candidate/job_applications?${query}`, {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
      headers: { Accept: "application/json" },
    });
    if (response.status === 401 || response.status === 403 || response.type === "opaqueredirect") {
      return { error: "Open a tab where you are signed in to Kalibrr as a job seeker, then try again." };
    }
    if (response.status === 404) {
      return { error: "This Kalibrr site does not serve the candidate application list. Switch to your signed-in job seeker tab." };
    }
    if (!response.ok) return { error: `Kalibrr returned HTTP ${response.status}.` };
    rows = await response.json();
  } catch {
    return { error: "Could not load applications from this Kalibrr tab. Check your Kalibrr session and try again." };
  }

  if (!Array.isArray(rows)) return { error: "Kalibrr did not return an applications list. Sign in and try again." };
  const text = (value, max = 200) => typeof value === "string" ? value.trim().slice(0, max) : "";
  const lifecycle = (job) => {
    const endTime = Date.parse(job?.application_end_date);
    const deadlinePassed = Number.isFinite(endTime) && endTime < Date.now();
    const closed = job?.active === false || deadlinePassed;
    return {
      ...(typeof job?.active === "boolean" || deadlinePassed ? { jobClosed: closed } : {}),
      ...(closed && deadlinePassed ? { jobClosedAt: new Date(endTime).toISOString() } : {}),
    };
  };
  const metadata = (job) => ({
    location: text(job.google_location?.formatted_address) || text(job.google_location?.raw_string),
    tenure: text(job.tenure, 100),
    baseSalary: typeof job.base_salary === "number" ? job.base_salary : undefined,
    maximumSalary: typeof job.maximum_salary === "number" ? job.maximum_salary : undefined,
    salaryCurrency: text(job.salary_currency, 10),
    salaryInterval: text(job.salary_interval, 30),
    salaryShown: job.salary_shown === true,
  });
  const jobs = new Map();
  for (const row of rows) {
    const job = row?.job;
    const id = String(row?.job_id ?? "");
    const jobTitle = text(job?.name);
    const companyName = text(job?.company?.name) || text(job?.company_info?.name);
    const companyCode = text(job?.company?.code) || text(job?.company_info?.code);
    const slug = text(job?.slug);
    const appliedAt = Date.parse(row?.date_application_completed);
    if (!/^\d{1,24}$/.test(id) || !jobTitle || !companyName || !companyCode || !slug ||
      !Number.isFinite(appliedAt)) continue;
    const candidate = {
      id, jobTitle, companyName, companyCode, slug,
      appliedAt: new Date(appliedAt).toISOString(),
      platformStatus: text(row.state_category?.name, 100) || "Application Complete",
      ...metadata(job),
      ...lifecycle(job),
    };
    jobs.set(id, candidate);
  }
  if (enrichDetails) {
    const queue = [...jobs.values()].filter((job) => !job.tenure || job.salaryShown !== true || !job.location).values();
    const timeout = AbortSignal.timeout(12_000);
    await Promise.all(Array.from({ length: Math.min(jobs.size, 6) }, async () => {
      for (const candidate of queue) {
        if (timeout.aborted) break;
        try {
          const response = await fetch("/kjp/jobs/" + candidate.id, {
            credentials: "same-origin", redirect: "error", signal: timeout,
            headers: { Accept: "application/json" },
          });
          if (!response.ok) continue;
          const job = await response.json();
          if (String(job?.id) === candidate.id) {
            const details = metadata(job);
            Object.assign(candidate, details, { location: details.location || candidate.location });
            const detailLifecycle = lifecycle(job);
            if (candidate.jobClosed === undefined || detailLifecycle.jobClosed === true) {
              Object.assign(candidate, detailLifecycle);
            }
          }
        } catch {
          // The main list remains usable if job details are unavailable.
        }
      }
    }));
  }
  return { jobs: [...jobs.values()], skipped: rows.length - jobs.size };
}

function readLinkedInTrackerJobs(stage) {
  if (!/^\/jobs-tracker\/?$/.test(location.pathname) ||
    new URLSearchParams(location.search).get("stage") !== stage) return null;

  const root = document.querySelector("main, [role='main']") ?? document.body;
  const jobLinkSelector = "a[href*='/jobs/view/']";
  const jobs = new Map();
  const linesOf = (element) => (element.innerText ?? "").split(/\r?\n/)
    .map((line) => line.trim().replace(/\s+/g, " ")).filter(Boolean);
  function readAppliedAt(row, titleIndex) {
    if (stage !== "applied") return {};
    for (const time of row.querySelectorAll("time[datetime]")) {
      const container = time.closest("div, li, td");
      const label = container?.innerText?.trim() ?? "";
      if (!/^(?:applied|dilamar)\b/i.test(label) || container.querySelector("time[datetime]") !== time) continue;
      const raw = time.getAttribute("datetime");
      if (!/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(raw)) continue;
      const timestamp = Date.parse(raw.length === 10 ? raw + "T12:00:00" : raw);
      if (Number.isFinite(timestamp)) return { appliedAt: new Date(timestamp).toISOString() };
    }
    const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    const aliases = { mei: "may", agu: "aug", ags: "aug", okt: "oct", des: "dec" };
    for (const line of linesOf(row).slice(titleIndex + 1)) {
      const label = line.match(/^(?:applied|dilamar)(?:\s+(?:on|pada))?[\s:·]+([^(]+?)(?:\s*\(.*)?$/i)?.[1]?.trim();
      if (!label) continue;
      const relative = label.match(/^(\d+)\s*([a-z]+)\s+(?:yang lalu|ago)$/i);
      if (relative) {
        const indonesian = /\byang lalu$/i.test(label);
        const units = {
          m: 1, min: 1, mins: 1, minute: 1, minutes: 1, menit: 1,
          j: 60, jam: 60, hour: 60, hours: 60,
          h: indonesian ? 1440 : 60, hr: indonesian ? 1440 : 60,
          d: 1440, day: 1440, days: 1440, hari: 1440,
          w: 10080, week: 10080, weeks: 10080, mgg: 10080, minggu: 10080,
          mo: 43200, month: 43200, months: 43200, bln: 43200, bulan: 43200,
          yr: 525600, year: 525600, years: 525600, thn: 525600, tahun: 525600,
        };
        const minutes = Number(relative[1]) * (units[relative[2].toLowerCase()] ?? NaN);
        if (Number.isFinite(minutes) && minutes <= 100 * 525600) {
          return { appliedAt: new Date(Date.now() - minutes * 60_000).toISOString(), appliedAtApproximate: true };
        }
      }
      const match = label.match(/^(\d{1,2})\s+([a-z]+)(?:\s+(\d{4}))?$/i) ??
        label.match(/^([a-z]+)\s+(\d{1,2})(?:,?\s+(\d{4}))?$/i);
      if (!match) continue;
      const [day, rawMonth] = /^\d/.test(match[1]) ? [Number(match[1]), match[2]] : [Number(match[2]), match[1]];
      const abbreviation = rawMonth.slice(0, 3).toLowerCase();
      const month = months.indexOf(aliases[abbreviation] ?? abbreviation);
      if (month < 0) continue;
      const now = new Date();
      let year = match[3] ? Number(match[3]) : now.getFullYear();
      if (!match[3] && (month > now.getMonth() || month === now.getMonth() && day > now.getDate())) year--;
      const date = new Date(year, month, day, 12);
      if (date.getMonth() === month && date.getDate() === day) return { appliedAt: date.toISOString() };
    }
    return {};
  }
  function postingId(href) {
    if (typeof href !== "string") return;
    try {
      const url = new URL(href, location.origin);
      if (/(^|\.)linkedin\.com$/i.test(url.hostname)) {
        return url.pathname.match(/^\/jobs\/view\/(?:[^/]+-)?(\d{1,24})\/?$/i)?.[1];
      }
    } catch {
      // Ignore malformed links.
    }
  }
  function addJob(element, id, title) {
    const cleanTitle = (value) => value?.replace(/\s*\((?:pekerjaan terverifikasi|verified job)\)\s*$/i, "").trim();
    const jobTitle = cleanTitle(title ?? linesOf(element)[0]);
    if (!id || !jobTitle || jobs.has(id)) return;

    const cell = element.closest("td, [role='cell'], [role='gridcell']");
    let companyLine;
    let jobLocation;
    let applied = {};
    for (let node = element, depth = 0; node && node !== root && depth < 6; node = node.parentElement, depth++) {
      const postingIds = new Set([...node.querySelectorAll(jobLinkSelector)]
        .map((link) => postingId(link.href)).filter(Boolean));
      if (postingIds.size > 1) break;
      const lines = linesOf(node);
      const titleIndex = lines.findIndex((line) => cleanTitle(line) === jobTitle);
      const remaining = titleIndex < 0 ? [] : lines.slice(titleIndex + 1);
      if (titleIndex >= 0 && !applied.appliedAt) applied = readAppliedAt(node, titleIndex);
      const next = remaining.find((line) => cleanTitle(line) !== jobTitle);
      if (next && !/^(?:posted|diposting|dibagikan|applied|dilamar|add (?:a )?note|tambahkan catatan)\b/i.test(next)) {
        companyLine ||= next;
      }
      const locationField = node.querySelector('[data-test-job-location], [data-testid="job-location"]');
      if (locationField?.getClientRects().length) jobLocation ||= linesOf(locationField).join(", ");
      if (node === cell) break;
    }
    if (!companyLine) return;
    const [companyName, ...place] = companyLine.split(/\s*[·•]\s*/);
    if (!companyName || cleanTitle(companyName).toLowerCase() === jobTitle.toLowerCase()) return;
    jobs.set(id, {
      id,
      jobTitle: jobTitle.slice(0, 200),
      companyName: companyName.slice(0, 200),
      location: (jobLocation || place.join(" · ")).slice(0, 200),
      ...applied,
    });
  }
  const jobLinks = [...root.querySelectorAll(jobLinkSelector)].filter((link) => link.getClientRects().length);
  for (const link of jobLinks) addJob(link, postingId(link.href));

  // The tracker can render job details with a navigation action instead of an
  // href. Read the destination already bound to the rendered title.
  for (const paragraph of root.querySelectorAll("p")) {
    const fiberKey = Object.keys(paragraph).find((key) => key.startsWith("__reactFiber$"));
    if (!fiberKey || !paragraph.getClientRects().length) continue;
    for (let fiber = paragraph[fiberKey], depth = 0; fiber && depth < 20; fiber = fiber.return, depth++) {
      const props = fiber.memoizedProps;
      if (props?.viewTrackingSpecs?.viewName !== "opportunity-tracker-job-details" ||
        !Array.isArray(props.triggers)) continue;
      for (const trigger of props.triggers) {
        for (const action of trigger.action?.actions ?? []) {
          const id = postingId(action.value?.content?.url?.urlValue?.url);
          if (id) {
            const visibleText = paragraph.querySelector(":scope > [aria-hidden='true']")?.innerText?.trim();
            addJob(paragraph, id, visibleText || undefined);
          }
        }
      }
      break;
    }
  }
  if (jobs.size) return [...jobs.values()];
  if (jobLinks.length) return null;
  const emptyPattern = stage === "clicked_apply"
    ? /^(?:clicked apply|diklik lamar)\s*[·•]\s*0$/i
    : /^(?:applied|dilamar)\s*[·•]\s*0$|^(?:no (?:applied jobs|applications) yet|you haven.t applied to any jobs yet|belum ada (?:pekerjaan yang dilamar|lamaran)|anda belum melamar pekerjaan apa pun)[.!]?$/i;
  const empty = linesOf(root).some((line) => emptyPattern.test(line));
  return empty ? [] : null;
}

export { pullGlintsPayloads, readKalibrrApplications, readLinkedInTrackerJobs };
