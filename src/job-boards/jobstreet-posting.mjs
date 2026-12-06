import { postingId } from "./platforms.mjs";

const clean = (value, max = 100) => typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, max) : "";

export function readJobStreetPostingDetails(html, expectedId) {
  const state = /window\.SEEK_REDUX_DATA\s*=\s*(\{[\s\S]*?\})\s*;\s*(?=window\.|<\/script>)/.exec(html);
  if (!state) return {};
  try {
    const job = JSON.parse(state[1])?.jobdetails?.result?.job;
    if (String(job?.id) !== expectedId) return {};
    return {
      employmentType: clean(job.workTypes?.label), salary: clean(job.salary?.label), location: clean(job.location?.label, 200),
    };
  } catch {
    return {};
  }
}

export async function enrichJobStreetRows(jobs, applications, fetchPosting = fetch) {
  const existing = new Map(applications.filter(({ platform }) => platform === "JobStreet")
    .map((application) => [postingId("JobStreet", application.jobUrl), application]));
  const pending = new Set();
  for (const row of jobs) {
    const job = row?.job;
    if (row?.isExternal !== false || typeof job?.id !== "string" || !/^\d{1,24}$/.test(job.id)) continue;
    const saved = existing.get(job.id);
    const hasType = clean(job.workTypes?.label) || saved?.employmentType;
    const hasSalary = clean(job.salary?.label) || saved?.salary;
    const hasLocation = clean(job.location?.label, 200) || saved?.location;
    if (!hasType || !hasSalary || !hasLocation) pending.add(job.id);
  }

  const details = new Map();
  const queue = pending.values();
  const signal = AbortSignal.timeout(12_000);
  await Promise.all(Array.from({ length: Math.min(pending.size, 4) }, async () => {
    for (const id of queue) {
      if (signal.aborted) return;
      try {
        const response = await fetchPosting("https://id.jobstreet.com/id/job/" + id, { signal, redirect: "error" });
        if (!response.ok) continue;
        const fields = readJobStreetPostingDetails(await response.text(), id);
        if (fields.employmentType || fields.salary || fields.location) details.set(id, fields);
      } catch {
        // Keep importing the application list when a posting is unavailable.
      }
    }
  }));

  return jobs.map((row) => {
    const job = row?.job;
    const fields = details.get(job?.id);
    if (!fields) return row;
    return {
      ...row,
      job: {
        ...job,
        workTypes: clean(job.workTypes?.label) || !fields.employmentType ? job.workTypes : { label: fields.employmentType },
        salary: clean(job.salary?.label) || !fields.salary ? job.salary : { label: fields.salary },
        location: clean(job.location?.label, 200) || !fields.location ? job.location : { label: fields.location },
      },
    };
  });
}
