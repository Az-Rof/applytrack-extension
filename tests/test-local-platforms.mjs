import test from "node:test";
import assert from "node:assert/strict";
import { applyPlatformRows } from "../src/job-boards/platform-sync.mjs";
import { emptyData, saveApplication, validateData } from "../src/applications/model.mjs";
import { platformForUrl } from "../src/job-boards/platforms.mjs";
import { fetchBoardRows } from "../src/job-boards/board-readers.mjs";
import { loadIndeedPostingDetails } from "../src/job-boards/indeed-posting.mjs";
import { readKalibrrApplications } from "../src/job-boards/readers.mjs";
import { aggregateGlintsPayloads } from "../src/job-boards/parsers/glints-client.ts";

const day = "2026-11-15T00:00:00.000Z";
const after = "2026-11-17T00:00:00.000Z";
const sync = (data, platform, payload, trigger) => applyPlatformRows(data, platform, payload, trigger, after);
const names = { jobTitle: "Developer", companyName: "Example" };

test("Indeed sync reads a posting from a normal tab when the background request gets 403", async (t) => {
  const { chrome, fetch, _rootProps } = globalThis;
  t.after(() => Object.assign(globalThis, { chrome, fetch, _rootProps }));
  const jobKey = "abcdef9876543210";
  const jobUrl = "https://id.indeed.com/viewjob?jk=" + jobKey + "&hl=en";
  const requested = [];
  const closed = [];
  globalThis.fetch = async (url) => { requested.push(url); return new Response("", { status: 403 }); };
  globalThis._rootProps = { preloadedVJData: {
    jobKey,
    jobInfoWrapperModel: { jobInfoModel: { structuredDataJobSummaryModel: {
      jobTypeAndShiftSectionApp: { jobType: ["Contract", "Full-time"] },
      salary: "Rp 6.000.000 per month",
    } } },
  } };
  globalThis.chrome = {
    tabs: {
      create: async (options) => {
        assert.deepEqual(options, { url: jobUrl, active: false, windowId: 7 });
        return { id: 19 };
      },
      get: async () => ({ status: "complete", url: jobUrl }),
      remove: async (id) => { closed.push(id); },
    },
    scripting: {
      executeScript: async ({ target, world, func, args }) => {
        assert.deepEqual(target, { tabId: 19 });
        assert.equal(world, "MAIN");
        return [{ result: func(...args) }];
      },
    },
  };
  const details = await loadIndeedPostingDetails([{ jobKey, jobUrl }], 7);
  assert.equal(details.get(jobKey)?.employmentType, "Contract, Full-time");
  assert.equal(details.get(jobKey)?.salary, "Rp 6.000.000 per month");
  assert.deepEqual(requested, [jobUrl]);
  assert.deepEqual(closed, [19]);
  const data = emptyData();
  sync(data, "Indeed", { jobs: [{ ...names, jobKey, status: "APPLIED", importMissing: true }] });
  assert.equal(sync(data, "Indeed", { jobs: [{ jobKey, status: "APPLIED", ...details.get(jobKey) }] }).updated, 1);
  assert.equal(data.applications[0].salary, "Rp 6.000.000 per month");
});

test("Indeed sync opens My Jobs in the background and cleans up its temporary tab", async (t) => {
  const originalChrome = globalThis.chrome;
  t.after(() => { globalThis.chrome = originalChrome; });
  const tabsOpened = [];
  const tabsClosed = [];
  const syncTab = { id: 12, url: "https://myjobs.indeed.com/applied", status: "complete" };
  const jobs = [{ status: "APPLIED", jobKey: "1234567890abcdef" }];
  let redirected = false;
  globalThis.chrome = { tabs: {
    create: async (options) => { tabsOpened.push(options); return syncTab; },
    get: async () => redirected ? { ...syncTab, url: "https://secure.indeed.com/auth" } : syncTab,
    sendMessage: async () => ({ jobs, listRead: true, unknownStatuses: 1 }),
    remove: async (id) => { tabsClosed.push(id); },
  } };
  const regularTab = { id: 4, windowId: 2, url: "https://www.indeed.com/jobs?q=developer" };
  assert.deepEqual(await fetchBoardRows(regularTab, "Indeed"), { jobs, skipped: 1 });
  assert.deepEqual(tabsOpened, [{ active: false, windowId: 2, url: syncTab.url }]);
  assert.deepEqual(tabsClosed, [12]);
  assert.deepEqual(await fetchBoardRows({ id: 5, url: "https://myjobs.indeed.com/archived" }, "Indeed"), { jobs, skipped: 1 });
  assert.equal(tabsOpened.length, 1);
  redirected = true;
  await assert.rejects(fetchBoardRows(regularTab, "Indeed"), /Sign in to Indeed/);
  assert.deepEqual(tabsClosed, [12, 12]);
});

test("LinkedIn captures external clicks, merges Applied and keeps manual changes", () => {
  const data = emptyData();
  const job = { id: "123", ...names };
  assert.equal(sync(data, "LinkedIn", {
    ...names, jobUrl: "https://www.linkedin.com/jobs/search/?currentJobId=123", clickedApply: true, appliedAt: day,
  }, "capture").created, 1);
  assert.equal(data.applications[0].status, "CLICKED_APPLY");
  assert.equal(sync(data, "LinkedIn", { stage: "applied", jobs: [job] }).updated, 1);
  assert.equal(data.applications.length, 1);
  assert.equal(data.applications[0].status, "APPLIED");
  assert.equal(data.applications[0].history.length, 2);
  const { id } = data.applications[0];
  saveApplication(data, { id, status: "INTERVIEW" });
  assert.equal(sync(data, "LinkedIn", { stage: "applied", jobs: [job] }).conflicts.length, 1);
  assert.equal(data.applications[0].status, "INTERVIEW");
});

test("LinkedIn repairs imported dates from an Applied row and preserves them on later undated syncs", () => {
  const data = emptyData();
  const job = { id: "321", ...names };
  sync(data, "LinkedIn", { stage: "applied", jobs: [job] });
  assert.equal(data.applications[0].appliedAtUnknown, true);
  sync(data, "LinkedIn", { stage: "applied", jobs: [{ ...job, appliedAt: "2026-11-16T12:00:00Z", appliedAtApproximate: true }] });
  assert.equal(data.applications[0].appliedAtApproximate, true);
  assert.equal(sync(data, "LinkedIn", { stage: "applied", jobs: [{ ...job, appliedAt: after, appliedAtApproximate: true }] }).unchanged, 1);
  sync(data, "LinkedIn", { stage: "applied", jobs: [{ ...job, appliedAt: day }] });
  assert.equal(data.applications[0].appliedAt, day);
  assert.equal(data.applications[0].appliedAtUnknown, false);
  assert.equal(sync(data, "LinkedIn", { stage: "applied", jobs: [job] }).unchanged, 1);
});

test("sync keeps published employment and salary fields without inventing hidden Kalibrr salaries", () => {
  const data = emptyData();
  sync(data, "Indeed", { jobs: [{ ...names, jobKey: "1234567890abcdef", status: "APPLIED", importMissing: true,
    employmentType: "Full-time, Contract", salary: "From Rp. 3.200.000 a month" }] });
  assert.equal(data.applications[0].employmentType, "Full-time, Contract");
  assert.match(data.applications[0].salary, /3\.200\.000/);
  const job = { id: "321", ...names, companyCode: "example", slug: "developer", appliedAt: day,
    tenure: "Full time", baseSalary: 5000000, salaryCurrency: "IDR" };
  sync(data, "Kalibrr", { jobs: [job] });
  assert.equal(data.applications[1].employmentType, "Full time");
  assert.equal(data.applications[1].salary, "");
  sync(data, "Kalibrr", { jobs: [{ ...job, salaryShown: true }] });
  assert.match(data.applications[1].salary, /5\.000\.000/);
});

test("JobStreet capture merges with an applied-jobs timeline", () => {
  const data = emptyData();
  const appliedAt = { dateTimeUtc: day };
  const snapshot = {
    applicationRequestId: "SEEK-1", isExternal: false, isActive: false, appliedAt,
    events: [{ status: "Applied", timestamp: appliedAt }, { status: "NotSuitable", timestamp: { dateTimeUtc: after } }],
    job: { id: "123", title: names.jobTitle, advertiser: { name: names.companyName } },
  };
  sync(data, "JobStreet", { ...names, jobUrl: "https://id.jobstreet.com/job/123", appliedAt: day }, "capture");
  assert.equal(sync(data, "JobStreet", { jobs: [snapshot, { ...snapshot, isExternal: true }] }).updated, 1);
  assert.equal(data.applications.length, 1);
  assert.equal(data.applications[0].externalId, "SEEK-1");
  assert.equal(data.applications[0].jobClosed, true);
  assert.equal(data.applications[0].status, "REJECTED");
  assert.equal(sync(data, "JobStreet", { jobs: [snapshot] }).unchanged, 1);
  assert.equal(data.applications[0].history.length, 2);
});

test("JobStreet sync fills missing details from matching postings and keeps unavailable salaries empty", async () => {
  const { enrichJobStreetRows } = await import("../src/job-boards/jobstreet-posting.mjs");
  const data = emptyData();
  const rows = ["123", "456", "789"].map((id) => ({
    isExternal: false, appliedAt: { dateTimeUtc: day },
    job: { id, title: names.jobTitle, advertiser: { name: names.companyName } },
  }));
  sync(data, "JobStreet", { jobs: rows });
  data.applications[2].employmentType = "Manual";
  data.applications[2].salary = "Manual salary";
  data.applications[2].location = "Manual location";
  const pages = {
    123: { id: "123", location: { label: "Jakarta Raya" }, workTypes: { label: "Kontrak/Temporer" }, salary: null },
    456: { id: "456", workTypes: { label: "Full time" }, salary: { label: "Rp 5.500.000 per month" } },
  };
  const requested = [];
  const fetchPosting = async (url) => {
    const id = new URL(url).pathname.split("/").at(-1);
    requested.push(id);
    return new Response('<script>window.SEEK_REDUX_DATA = ' +
      JSON.stringify({ jobdetails: { result: { job: pages[id] } } }) + ';</script>');
  };

  const jobs = await enrichJobStreetRows(rows, data.applications, fetchPosting);
  assert.equal(sync(data, "JobStreet", { jobs }).updated, 2);
  assert.deepEqual(requested, ["123", "456"]);
  assert.equal(data.applications[0].location, "Jakarta Raya");
  assert.equal(data.applications[2].location, "Manual location");
  assert.deepEqual(data.applications.map(({ employmentType, salary }) => [employmentType, salary]), [
    ["Kontrak/Temporer", ""], ["Full time", "Rp 5.500.000 per month"], ["Manual", "Manual salary"],
  ]);
  assert.equal(sync(data, "JobStreet", { jobs }).unchanged, 3);
  assert.ok(data.applications.every(({ history }) => history.length === 1));
});

test("Glints imports a platform application and retains newer progress", () => {
  const data = emptyData();
  const posting = "30c71169-4dc1-4ce4-b526-15d05c6349d1";
  const job = {
    id: "61d8606e-336e-44b5-9061-8d5df3f0cc1b", createdAt: day, status: "IN_REVIEW",
    JobId: posting,
    job: { id: posting, title: names.jobTitle, company: { name: names.companyName }, Company: { name: names.companyName },
      location: { level: 2, name: "Jakarta Raya" }, country: { name: "Indonesia" } },
  };
  const make = (row) => ({ list: [row], details: [], companies: [] });
  assert.equal(sync(data, "Glints", make(job)).created, 1);
  assert.equal(data.applications[0].status, "HR_SCREENING");
  assert.equal(data.applications[0].location, "Jakarta Raya");
  assert.equal(sync(data, "Glints", make({ ...job, status: "NEW" })).unchanged, 1);
  assert.equal(data.applications.length, 1);

  const withoutLocation = {
    ...job,
    id: "127a6222-8420-4ab2-bc12-62aad2978cda",
    job: { ...job.job, id: "cb973255-6d8e-45b0-90c9-f7d511ff2864", location: undefined, country: undefined },
  };
  const jobLocation = {
    id: withoutLocation.job.id,
    location: {
      id: "c47e5115-7816-44a3-aeeb-05f2dedcc412", level: 4, name: "District",
      parents: [
        { id: "9b94b6a4-a5f8-431a-ae49-55bd5589bc2f", level: 3, name: "City" },
        { id: "d9144d5b-0aa0-4da4-9024-44b7fc9df0e5", level: 2, name: "Province" },
      ],
    },
  };
  assert.equal(sync(data, "Glints", { ...make(withoutLocation), jobLocations: [jobLocation] }).created, 1);
  assert.equal(data.applications[1].location, "City");
});

test("Glints keeps company location separate from the job location", () => {
  const payload = aggregateGlintsPayloads({
    list: [{
      id: "61d8606e-336e-44b5-9061-8d5df3f0cc1b", createdAt: day, status: "IN_REVIEW",
      links: { job: {
        id: "30c71169-4dc1-4ce4-b526-15d05c6349d1", title: names.jobTitle,
        CompanyId: "127a6222-8420-4ab2-bc12-62aad2978cda",
        location: { level: 3, name: "Posting City" },
      } },
    }],
    details: [],
    companies: [{ data: [{
      id: "127a6222-8420-4ab2-bc12-62aad2978cda", name: names.companyName,
      hierarchicalLocation: { level: 4, defaultName: "Office District", parents: [
        { level: 3, defaultName: "Office City" },
      ] },
    }] }],
  });
  assert.equal(payload.candidates.length, 1);
  assert.equal(payload.candidates[0].location, "Posting City");
  assert.equal(payload.candidates[0].companyLocation, "Office City");
});

test("Kalibrr merges capture and history across both hostnames", () => {
  const data = emptyData();
  const job = { id: "12345", ...names, companyCode: "example", slug: "developer", appliedAt: day, location: "Bandung" };
  const payload = { ...names, jobUrl: "https://www.kalibrr.com/c/example/jobs/12345/developer", appliedAt: day };
  assert.equal(sync(data, "Kalibrr", payload, "capture").created, 1);
  assert.equal(sync(data, "Kalibrr", { jobs: [{ ...job, platformStatus: "For Interview" }] }).updated, 1);
  assert.equal(sync(data, "Kalibrr", { jobs: [{ ...job, platformStatus: "Application Complete" }] }).unchanged, 1);
  assert.equal(data.applications[0].status, "INTERVIEW");
  assert.equal(data.applications[0].location, "Bandung");
  assert.equal(data.applications.length, 1);
});

test("Kalibrr manual sync fills a missing application location from job details", async (t) => {
  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
  const originalFetch = globalThis.fetch;
  t.after(() => {
    if (originalLocation) Object.defineProperty(globalThis, "location", originalLocation);
    else delete globalThis.location;
    globalThis.fetch = originalFetch;
  });
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: { protocol: "https:", hostname: "jobseeker.kalibrr.com" },
  });
  const row = {
    job_id: "654321",
    date_application_completed: day,
    state_category: { name: "Application Complete" },
    job: {
      name: names.jobTitle,
      company: { name: names.companyName, code: "example" },
      slug: "developer",
    },
  };
  globalThis.fetch = async (url) => {
    if (String(url).startsWith("/api/candidate/job_applications?")) {
      return Response.json([row]);
    }
    assert.equal(String(url), "/kjp/jobs/654321");
    return Response.json({
      id: 654321,
      google_location: { formatted_address: "Jakarta Raya", raw_string: null },
    });
  };

  const result = await readKalibrrApplications(true);
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0].location, "Jakarta Raya");
  const data = emptyData();
  assert.equal(sync(data, "Kalibrr", { jobs: [{ ...result.jobs[0], location: "" }] }).created, 1);
  assert.equal(sync(data, "Kalibrr", result).updated, 1);
  assert.equal(data.applications[0].location, "Jakarta Raya");
  saveApplication(data, { id: data.applications[0].id, location: "Manual location" });
  assert.equal(sync(data, "Kalibrr", result).unchanged, 1);
  assert.equal(data.applications[0].location, "Manual location");
});

test("Indeed imports verified rows and updates by key without duplicating alternate URLs", () => {
  const data = emptyData();
  const jobKey = "fedcba9876543210";
  const payload = { ...names, jobUrl: "https://id.indeed.com/jobs?vjk=" + jobKey, appliedAt: day };
  assert.equal(sync(data, "Indeed", payload, "capture").created, 1);
  assert.equal(sync(data, "Indeed", { jobs: [{ jobKey, status: "INTERVIEW" }] }).updated, 1);
  assert.equal(data.applications[0].status, "INTERVIEW");
  assert.equal(sync(data, "Indeed", { jobs: [{ jobKey, status: "APPLIED" }] }).unchanged, 1);
  assert.equal(sync(data, "Indeed", { jobs: [{ jobKey, status: "APPLIED", explicitReset: true, confirmedAt: Date.parse(after) }] }).updated, 1);
  assert.equal(data.applications[0].status, "APPLIED");
  assert.equal(sync(data, "Indeed", { jobs: [{ jobKey: "0123456789abcdef", status: "OFFER" }] }).skipped, 1);
  assert.equal(data.applications.length, 1);
  assert.equal(validateData(data).applications[0].history.length, 3);
});

test("site permissions and capture are scoped to a recognized HTTPS job board", () => {
  assert.equal(platformForUrl("https://linkedin.com.example.net/jobs/view/123"), undefined);
  assert.equal(platformForUrl("http://www.linkedin.com/jobs/view/123"), undefined);
  assert.equal(platformForUrl("https://www.kalibrr.id/c/example/jobs/12345"), "Kalibrr");
  const data = emptyData();
  const foreign = { ...names, jobUrl: "https://www.linkedin.com/jobs/view/123" };
  assert.equal(sync(data, "Indeed", foreign, "capture").skipped, 1);
});
