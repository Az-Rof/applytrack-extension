import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { access, cp, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { readJobPage } from "../src/job-boards/capture.mjs";
import { boards } from "../src/job-boards/platforms.mjs";
import { readApplicationsWorkbook, writeApplicationsWorkbook } from "../src/ui/spreadsheet.ts";

const executable = process.argv[2];
if (!executable) throw new Error("Pass the path to a Chromium browser that supports unpacked extensions.");
const build = resolve("dist");
const upgradeFrom = process.argv.find((arg) => arg.startsWith("--upgrade-from="))?.slice("--upgrade-from=".length);
let extension = build;
let storageModule = "vault/storage.mjs";
const platformFixtures = process.argv.includes("--platform-fixtures");
const tempRoot = await realpath(tmpdir());
const profile = await mkdtemp(join(tempRoot, "applytrack-test-"));

async function until(action) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = await action().catch(() => undefined);
    if (result) return result;
    await delay(150);
  }
  throw new Error("Timed out waiting for the browser or expected UI.");
}

function connect(url) {
  const socket = new WebSocket(url);
  return new Promise((resolve, reject) => {
    socket.addEventListener("error", reject, { once: true });
    socket.addEventListener("open", () => {
      let id = 0;
      const pending = new Map();
      const listeners = new Map();
      socket.addEventListener("message", ({ data }) => {
        const message = JSON.parse(data);
        if (message.method) listeners.get(message.method)?.(message.params);
        if (message.id) {
          pending.get(message.id)?.(message);
          pending.delete(message.id);
        }
      });
      resolve({
        close: () => socket.close(),
        on: (event, listener) => listeners.set(event, listener),
        call(method, params = {}, sessionId) {
          const request = ++id;
          return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
              pending.delete(request);
              reject(new Error(method + " timed out"));
            }, 10000);
            pending.set(request, (message) => {
              clearTimeout(timeout);
              if (message.error) reject(new Error(method + ": " + message.error.message + " " + (message.error.data ?? "")));
              else resolve(message.result);
            });
            socket.send(JSON.stringify({ id: request, method, params, sessionId }));
          });
        },
      });
    }, { once: true });
  });
}

let processHandle;
let browser;
let target;

async function start() {
  processHandle = spawn(executable, [
    "--headless=new", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=0",
    "--disable-background-networking", "--disable-component-update", "--disable-gpu", "--enable-logging=stderr",
    "--user-data-dir=" + profile, "--disable-extensions-except=" + extension, "--load-extension=" + extension,
    "about:blank",
  ], { stdio: process.env.APPLYTRACK_TEST_BROWSER_LOG ? "inherit" : "ignore", windowsHide: true });
  const { baseUrl, version } = await until(async () => {
    const [port] = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split(/\r?\n/);
    const baseUrl = "http://127.0.0.1:" + port;
    return { baseUrl, version: await fetch(baseUrl + "/json/version").then((response) => response.json()) };
  });
  browser = await connect(version.webSocketDebuggerUrl);
  return baseUrl;
}

async function stop() {
  target?.close();
  target = undefined;
  if (!processHandle || processHandle.exitCode !== null || processHandle.signalCode !== null) return;
  const exited = new Promise((resolve) => processHandle.once("exit", resolve));
  if (browser) {
    await browser.call("Browser.close").catch(() => processHandle.kill());
    browser.close();
    browser = undefined;
  } else {
    processHandle.kill();
  }
  await exited;
}

async function evaluate(expression) {
  const result = await target.call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
}

const call = (action, input) => evaluate("chrome.runtime.sendMessage(" + JSON.stringify({ type: "vault-request", action, input }) + ")");
const expectOk = async (action, input) => {
  const response = await call(action, input);
  assert.equal(response?.ok, true, response?.error);
  return response.value;
};
const heading = (title) => until(async () => await evaluate("document.querySelector('h1')?.textContent") === title)
  .catch(async () => {
    const actual = await evaluate("document.querySelector('h1')?.textContent ?? document.body.textContent.slice(0, 120)");
    const manifestVersion = await evaluate("chrome.runtime?.getManifest().version").catch(() => undefined);
    const status = await call("status").catch((error) => error.message);
    throw new Error("Expected heading " + title + ", saw " + actual + " (manifest " + manifestVersion + ", status " + JSON.stringify(status) + ")");
  });
async function withNavigation(operation) {
  try {
    return await operation();
  } catch (error) {
    if (!/navigated or closed|Execution context was destroyed/i.test(error.message)) throw error;
  }
}

async function grantFixturePermissions() {
  if (platformFixtures) {
    const manifestPath = join(extension, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    manifest.host_permissions = Object.values(boards).flat();
    await writeFile(manifestPath, JSON.stringify(manifest));
  }
}

try {
  if (platformFixtures || upgradeFrom) {
    extension = join(profile, "fixture-extension");
    await cp(upgradeFrom ? resolve(upgradeFrom) : build, extension, { recursive: true });
    if (upgradeFrom) {
      storageModule = await access(join(extension, storageModule)).then(() => storageModule, () => "storage.mjs");
    }
    await grantFixturePermissions();
  }
  const baseUrl = await start();
  const dashboard = await until(async () => (await fetch(baseUrl + "/json").then((response) => response.json()))
    .find(({ type, url }) => type === "page" && /^chrome-extension:.*vault\.html$/.test(url))).catch(async (error) => {
      const { targetInfos } = await browser.call("Target.getTargets");
      throw new Error(error.message + " Targets: " + targetInfos.map(({ url }) => url).join(", "));
    });
  target = await connect(dashboard.webSocketDebuggerUrl);
  await heading("Create your password");
  const firstCode = await evaluate("document.querySelector('code').textContent");
  const firstPassword = "automated-test passphrase";
  const secondPassword = "automated-test replacement";
  const backupPassphrase = "automated-test backup";
  await evaluate("(function(){for(const field of document.querySelectorAll('input[type=password]')) field.value=" +
    JSON.stringify(firstPassword) + "; document.querySelector('input[type=checkbox]').click(); document.querySelector('form').requestSubmit();})()");
  await until(async () => await evaluate("document.querySelector('h1')?.textContent") === "Overview");
  const dashboardStyle = await evaluate("({height:getComputedStyle(document.querySelector('header')).height, font:getComputedStyle(document.body).fontFamily, configured:getComputedStyle(document.body).getPropertyValue('--font-sans'), hasSidebar:!!document.querySelector('aside'), styles:[...document.styleSheets].map(sheet=>sheet.href)})");
  assert.match(dashboardStyle.font, /Inter/, JSON.stringify(dashboardStyle));
  assert.equal(dashboardStyle.hasSidebar, true);
  assert.equal(dashboardStyle.height, "56px");
  assert.deepEqual(await expectOk("status"), { configured: true, unlocked: true });

  await evaluate("document.querySelector('main a[href=\"#/applications/new\"]').click()");
  await heading("Add Application");
  await evaluate("document.querySelector('[name=jobTitle]').value='Developer'; document.querySelector('[name=companyName]').value='Example'; document.querySelector('[name=platform]').value='LinkedIn'; document.querySelector('main form').requestSubmit()");
  await heading("Developer");
  const [app] = (await expectOk("read")).applications;
  await evaluate("(() => { const select = document.querySelector('main select'); select.value = 'INTERVIEW'; select.dispatchEvent(new Event('change', {bubbles:true})); })()");
  await until(async () => (await expectOk("read")).applications[0].status === "INTERVIEW");
  assert.equal((await expectOk("read")).applications[0].history.length, 2);
  await expectOk("add-reminder", { applicationId: app.id, dueAt: "2030-01-01", message: "Check in" });

  const backup = await expectOk("export", { passphrase: backupPassphrase });
  assert.equal(JSON.stringify(backup).includes("Developer"), false);
  const preview = await expectOk("preview-import", { backup, passphrase: backupPassphrase });
  assert.equal(preview.added, 0);
  await expectOk("import", { backup, passphrase: backupPassphrase, revision: preview.revision, mode: "merge" });
  assert.equal((await expectOk("read")).applications.length, 1);
  const corrupt = { ...backup, payload: { ...backup.payload, ciphertext: "AA==" } };
  assert.equal((await call("preview-import", { backup: corrupt, passphrase: backupPassphrase })).ok, false);
  const stored = await evaluate(`
    (async () => {
      const { readVault } = await import(chrome.runtime.getURL(${JSON.stringify(storageModule)}));
      return JSON.stringify(await readVault());
    })()
  `);
  assert.equal(stored.includes("Developer"), false);
  assert.equal(stored.includes(firstPassword), false);
  assert.equal(stored.includes(firstCode), false);

  await withNavigation(() => expectOk("lock"));
  await heading("Unlock ApplyTrack");
  assert.equal((await call("read")).ok, false);
  assert.equal((await call("unlock", { password: "incorrect" })).ok, false);

  await evaluate("[...document.querySelectorAll('button')].find(x=>x.textContent==='Forgot password?').click()");
  await heading("Recover access");
  const nextCode = await evaluate("document.querySelector('code').textContent");
  assert.notEqual(nextCode, firstCode);
  await evaluate("(function(){document.querySelector('[name=oldCode]').value=" + JSON.stringify(firstCode) +
    "; for(const field of document.querySelectorAll('input[type=password]')) field.value=" + JSON.stringify(secondPassword) +
    "; document.querySelector('input[type=checkbox]').click(); document.querySelector('form').requestSubmit();})()");
  await heading("Developer");
  await withNavigation(() => expectOk("lock"));
  await heading("Unlock ApplyTrack");
  assert.equal((await call("recover", { password: firstPassword, oldCode: firstCode, code: nextCode })).ok, false);
  assert.equal((await call("unlock", { password: firstPassword })).ok, false);
  await withNavigation(() => expectOk("unlock", { password: secondPassword }));
  await heading("Developer");
  assert.equal((await expectOk("read")).applications[0].status, "INTERVIEW");
  await expectOk("settings", { lockMinutes: null, notifications: false });

  await stop();
  await rm(join(profile, "DevToolsActivePort"), { force: true });
  if (upgradeFrom) {
    const resolvedExtension = await realpath(extension);
    if (dirname(resolvedExtension) !== profile || basename(resolvedExtension) !== "fixture-extension") {
      throw new Error("Upgrade must replace the copy inside the temporary Chrome profile.");
    }
    await rm(resolvedExtension, { recursive: true });
    await cp(build, extension, { recursive: true });
    await grantFixturePermissions();

    // Cold-loading unpacked files can reuse the old service worker in Chromium.
    // Clear that cache in the disposable profile and retain its IndexedDB.
    const browserProfile = await realpath(join(profile, "Default"));
    if (dirname(browserProfile) !== profile) throw new Error("Expected an isolated Chrome profile.");
    const workerCache = await realpath(join(browserProfile, "Service Worker")).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (workerCache) {
      if (dirname(workerCache) !== browserProfile) throw new Error("Unexpected worker cache path.");
      await rm(workerCache, { recursive: true });
    }
  }
  const restartedBase = await start();
  const dashboardUrl = dashboard.url.replace("vault.html", "dashboard.html");
  const tab = await browser.call("Target.createTarget", { url: dashboardUrl });
  const reopened = await until(async () => (await fetch(restartedBase + "/json").then((response) => response.json()))
    .find(({ id }) => id === tab.targetId));
  target = await connect(reopened.webSocketDebuggerUrl);
  await heading("Unlock ApplyTrack");
  await withNavigation(() => expectOk("unlock", { password: secondPassword }));
  await heading("Overview");
  const reopenedData = await expectOk("read");
  assert.equal(reopenedData.applications.length, 1);
  assert.equal(reopenedData.applications[0].id, app.id);
  assert.equal(reopenedData.applications[0].status, "INTERVIEW");
  assert.equal(reopenedData.applications[0].history.length, 2);
  assert.equal(reopenedData.reminders[0].applicationId, app.id);
  assert.equal(reopenedData.settings.lockMinutes, null);
  if (upgradeFrom) {
    const manifest = JSON.parse(await readFile(join(build, "manifest.json"), "utf8"));
    assert.equal(await evaluate("chrome.runtime.getManifest().version"), manifest.version);
    console.log("Chrome upgrade preserved the extension origin, vault, history, reminders, and settings.");
  }
  assert.equal(await evaluate("chrome.alarms.get('vault-lock').then(Boolean)"), false);
  await withNavigation(() => expectOk("reset", { confirmation: "DELETE" }));
  await heading("Create your password");
  await withNavigation(() => expectOk("setup", { password: secondPassword, code: nextCode, backup, passphrase: backupPassphrase }));
  await evaluate("location.replace('dashboard.html')");
  await heading("Overview");
  const restored = await expectOk("read");
  assert.equal(restored.applications.length, 1);
  assert.equal(restored.applications[0].history.length, 2);
  assert.equal(restored.reminders.length, 1);
  await evaluate("window.settingsRouteMarker = 1; document.querySelector('aside a[href=\"#/settings\"]').click()");
  await heading("Local settings");
  assert.equal(await evaluate("window.settingsRouteMarker"), 1);
  assert.equal(await evaluate("location.pathname + location.hash"), "/dashboard.html#/settings");
  await evaluate("document.querySelector('select[name=lockMinutes]').value='30'; document.querySelector('main form').requestSubmit()");
  await until(async () => (await expectOk("read")).settings.lockMinutes === 30);
  assert.equal(await evaluate("chrome.alarms.get('vault-lock').then(Boolean)"), true);
  await evaluate("document.querySelector('select[name=lockMinutes]').value='never'; document.querySelector('main form').requestSubmit()");
  await until(async () => (await expectOk("read")).settings.lockMinutes === null);
  await expectOk("touch");
  assert.equal(await evaluate("chrome.alarms.get('vault-lock').then(Boolean)"), false);
  await withNavigation(() => evaluate("location.assign('vault.html?settings')"));
  await heading("Local settings");
  assert.equal(await evaluate("location.pathname + location.hash"), "/dashboard.html#/settings");
  assert.equal((await expectOk("read")).applications.length, 1);
  await withNavigation(() => expectOk("lock"));
  await heading("Unlock ApplyTrack");
  await withNavigation(() => expectOk("unlock", { password: secondPassword }));
  await heading("Local settings");
  assert.equal(await evaluate("location.pathname + location.hash"), "/dashboard.html#/settings");
  await evaluate(`(() => {
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (!this.download.endsWith(".xlsx")) return click.call(this);
      window.excelDownload = fetch(this.href).then((response) => response.arrayBuffer());
      HTMLAnchorElement.prototype.click = click;
    };
    [...document.querySelectorAll("button")].find((button) => button.textContent === "Export Excel").click();
  })()`);
  const bytes = await until(() => evaluate("window.excelDownload?.then((value) => Array.from(new Uint8Array(value)))"));
  const exported = await readApplicationsWorkbook(Uint8Array.from(bytes).buffer);
  assert.equal(exported.length, 1);
  assert.equal(exported[0].jobTitle, "Developer");
  assert.equal(exported[0].status, "INTERVIEW");
  assert.equal(exported[0].appliedAt, restored.applications[0].appliedAt);

  const workbook = await writeApplicationsWorkbook([
    restored.applications[0],
    { ...restored.applications[0], id: "", jobTitle: "Excel analyst", jobUrl: "https://example.org/job",
      salary: "Rp 5.000.000 per month", employmentType: "Contract", location: "Bandung", companyLocation: "Jakarta",
      notes: "=Plain text", appliedAtUnknown: true },
  ]);
  const importBytes = Buffer.from(await workbook.arrayBuffer()).toString("base64");
  async function previewExcel() {
    await evaluate(`(() => {
      [...document.querySelectorAll("button")].find((button) => button.textContent === "Import Excel").click();
    })()`);
    await until(() => evaluate("Boolean(document.querySelector('[name=excelFile]'))"));
    await evaluate(`(() => {
      const input = document.querySelector("[name=excelFile]");
      const transfer = new DataTransfer();
      const bytes = Uint8Array.from(atob(${JSON.stringify(importBytes)}), (char) => char.charCodeAt(0));
      transfer.items.add(new File([bytes], "applications.xlsx"));
      input.files = transfer.files;
      input.form.requestSubmit();
    })()`);
  }
  await previewExcel();
  await until(() => evaluate("document.querySelector('[role=status]')?.textContent.includes('1 new · 1 duplicate to skip')"));
  assert.equal((await expectOk("read")).applications.length, 1);
  await evaluate("[...document.querySelectorAll('button')].find((button) => button.textContent === 'Import applications').click()");
  const importedExcel = await until(async () => (await expectOk("read")).applications.find(({ jobTitle }) => jobTitle === "Excel analyst"));
  assert.equal(importedExcel.salary, "Rp 5.000.000 per month");
  assert.equal(importedExcel.employmentType, "Contract");
  assert.equal(importedExcel.location, "Bandung");
  assert.equal(importedExcel.companyLocation, "Jakarta");
  assert.equal(importedExcel.notes, "=Plain text");
  assert.equal(importedExcel.appliedAtUnknown, true);
  assert.equal((await expectOk("read")).applications[0].history.length, 2);
  await previewExcel();
  await until(() => evaluate("document.querySelector('[role=status]')?.textContent.includes('0 new · 2 duplicates')"));
  assert.equal(await evaluate("[...document.querySelectorAll('button')].find((button) => button.textContent === 'Import applications').disabled"), true);
  await expectOk("delete-application", { id: importedExcel.id });
  console.log("Chrome Excel settings passed export, import preview, importing a new row, and duplicate prevention.");
  for (const [route, title] of [
    ["/applications", "Applications"], ["/analytics", "Analytics"], ["/reminders", "Reminders"],
    ["/insights", "Insights"], ["/sync", "Sync Hub"],
  ]) {
    await evaluate("document.querySelector('nav a[href=" + JSON.stringify("#" + route) + "]').click()");
    await heading(title);
    if (route === "/applications") {
      await until(async () => await evaluate("document.querySelector('tbody')?.textContent.includes('Developer')"));
    }
    if (route === "/insights") {
      await evaluate("[...document.querySelectorAll('button')].find(x=>x.textContent==='Generate report').click()");
      await until(async () => (await expectOk("read")).latestReport?.generatedBy === "rules");
    }
  }
  const popupTarget = await browser.call("Target.createTarget", { url: dashboard.url.replace("vault.html", "popup.html") });
  const popup = await until(async () => (await fetch(restartedBase + "/json").then((response) => response.json()))
    .find(({ id }) => id === popupTarget.targetId));
  const popupClient = await connect(popup.webSocketDebuggerUrl);
  try {
    await until(async () => {
      const { result } = await popupClient.call("Runtime.evaluate", {
        expression: "!document.querySelector('#authLoggedIn').hidden && document.querySelector('#activity').textContent.includes('Developer')",
        returnByValue: true,
      });
      return result.value;
    });
  } finally {
    popupClient.close();
    await browser.call("Target.closeTarget", { targetId: popupTarget.targetId });
  }
  const legacy = {
    format: "applytrack-legacy", version: 1,
    applications: restored.applications.map(({ history, ...entry }) => ({
      ...entry, source: "IMPORT", jobClosed: true, jobClosedAt: "2026-11-15T00:00:00.000Z",
      lastFollowUpAt: "2026-11-20T00:00:00.000Z", statusHistory: history,
    })),
    reminders: restored.reminders.map((entry) => ({ ...entry, status: "PENDING", type: "INTERVIEW_PREP" })),
  };
  const legacyPreview = await expectOk("preview-import", { backup: legacy });
  await expectOk("import", { backup: legacy, revision: legacyPreview.revision, mode: "replace" });
  const imported = await expectOk("read");
  assert.equal(imported.applications[0].history.length, 2);
  assert.equal(imported.applications[0].source, "IMPORT");
  assert.equal(imported.applications[0].jobClosedAt, "2026-11-15T00:00:00.000Z");
  assert.equal(imported.applications[0].lastFollowUpAt, "2026-11-20T00:00:00.000Z");
  assert.equal(imported.reminders[0].type, "INTERVIEW_PREP");
  const extraction = await evaluate(`
    (() => {
      const metadata = document.createElement("script");
      metadata.type = "application/ld+json";
      metadata.textContent = JSON.stringify({
        "@type": "JobPosting", title: "QA Engineer",
        hiringOrganization: { name: "Example Corp" },
        jobLocation: { address: { addressLocality: "Jakarta" } },
      });
      document.head.append(metadata);
      const result = (${readJobPage.toString()})();
      metadata.remove();
      return result;
    })()
  `);
  assert.equal(extraction.jobTitle, "QA Engineer");
  assert.equal(extraction.companyName, "Example Corp");
  assert.equal(extraction.location, "Jakarta");
  console.log("Chrome extension passed setup, edit and history, encrypted persistence, backup merge and restore, recovery, restart, legacy import, and structured-data extraction.");
  if (platformFixtures) {
    await expectOk("register-boards");
    await expectOk("auto-capture", { platform: "Kalibrr", enabled: true });
    const fixture = await browser.call("Target.createTarget", { url: "about:blank" });
    const fixtureTarget = await until(async () => (await fetch(restartedBase + "/json").then((response) => response.json()))
      .find(({ id }) => id === fixture.targetId));
    const site = await connect(fixtureTarget.webSocketDebuggerUrl);
    let kalibrrSignedIn = true;
    let kalibrrRetryRow = false;
    const row = (id, status = "Application Complete") => ({
      job_id: id, date_application_completed: "2026-11-15T00:00:00Z", state_category: { name: status },
      job: { id, name: "Test job " + id, company: { name: "Fixture Company", code: "fixture" }, slug: "test-job", active: true },
    });
    const fixtureHosts = [
      "glints.com", "id.jobstreet.com", "www.linkedin.com", "myjobs.indeed.com", "id.indeed.com", "smartapply.indeed.com", "jobseeker.kalibrr.com",
    ];
    await site.call("Fetch.enable", { patterns: fixtureHosts.map((host) => ({ urlPattern: "https://" + host + "/*" })) });
    site.on("Fetch.requestPaused", ({ requestId, request }) => {
      const url = new URL(request.url);
      const id = url.pathname.match(/\/(\d+)$/)?.[1];
      const applied = { dateTimeUtc: "2026-11-15T00:00:00Z" };
      const seek = {
        applicationRequestId: "seek-fixture", isExternal: false, isActive: true, appliedAt: applied,
        events: [{ status: "Applied", timestamp: applied }],
        job: { id: "987", title: "JobStreet fixture", advertiser: { name: "Fixture Company" } },
      };
      const indeed = {
        jobKey: "abcdef9876543210", jobTitle: "Indeed fixture", company: { name: "Fixture Company" },
        jobUrl: "https://id.indeed.com/viewjob?jk=abcdef9876543210&hl=en",
        indeedApplyable: true, hasIaAppId: true, applicationStatus: "DELIVERY_SUCCESS",
        applyTime: Date.parse("2026-11-15"), statuses: { selfReportedStatus: { status: "UNSET", timestamp: Date.parse("2026-11-15") } },
      };
      const api = url.pathname.startsWith("/api/") || url.pathname.startsWith("/kjp/jobs/") || url.pathname === "/graphql";
      let body = "<!doctype html><title>Job board fixture</title><main>Job board fixture</main>";
      let responseCode = 200;
      const posting = '<script type="application/ld+json">' + JSON.stringify({
        "@type": "JobPosting", title: "Capture fixture", hiringOrganization: { name: "Fixture Company" },
      }) + "</script>";
      const apply = posting + '<main><button id="apply">Apply</button><button id="submit">Submit application</button><h2 id="result"></h2></main>';
      if (url.hostname === "jobseeker.kalibrr.com" && api) {
        const job = { ...row(id).job, tenure: "Full time", base_salary: 5000000, salary_currency: "IDR", salary_shown: true,
          google_location: { formatted_address: "Bandung, Indonesia" } };
        const submittedJob = { ...job, google_location: ["456", "457"].includes(id) ? null : job.google_location };
        if (!kalibrrSignedIn && request.method === "GET") responseCode = 401;
        if (url.pathname === "/kjp/jobs/457") responseCode = 404;
        body = JSON.stringify(url.pathname.startsWith("/kjp") ? job :
          request.method === "POST" ? { ...row(id), job: submittedJob } :
          [row("456", "For Interview"), row("789"), ...(kalibrrRetryRow ? [row("790")] : [])]);
      } else if (url.hostname === "id.jobstreet.com") {
        const submitted = ["submit", "failed-submit"].includes(request.postData);
        const data = submitted ? { submitApplication: { applicationId: "fixture-application" } } :
          request.postData === "details" ? { jobDetails: { job: { id: "888", workTypes: { label: "Kontrak/Temporer" },
            salary: { label: "Rp 5 juta" }, location: { label: "Jakarta Selatan" } } } } :
            { viewer: { appliedJobs: { edges: [{ node: seek }] } } };
        const errors = request.postData === "failed-submit" ? [{ message: "Fixture submission rejected" }] : undefined;
        body = api ? JSON.stringify([{ data, errors }]) :
          url.pathname.includes("/job/") ? '<!doctype html><title>Capture fixture</title>' + apply :
            body + '<script>fetch("/graphql", {method:"POST"})</script>';
        if (api && !request.postData) body = JSON.stringify({ data });
      } else if (url.hostname === "myjobs.indeed.com") {
        body = api ? JSON.stringify({ success: true, body: { appStatusJobs: [indeed] } }) :
          body + '<script>fetch("/api/v1/appStatusJobs")</script>';
      } else if (url.hostname === "smartapply.indeed.com") {
        const key = url.searchParams.get("jk") || "1234567890abcdef";
        body = '<!doctype html><main><h1>' + (url.searchParams.has("jk")
          ? "Your application has been submitted to Fixture Company!" : "Your application has been submitted") +
          '</h1></main><script>window._initialData = ' +
          JSON.stringify({ jobInfo: { jk: key, jobTitle: "Smart Apply fixture", jobCompany: "Fixture Company" } }) + ';</script>';
      } else if (url.hostname === "id.indeed.com" && api) {
        body = JSON.stringify([{ data: { viewjob: {
          job: { key: "1234567890abcdef", compensation: { formattedText: "Rp 3.200.000 per month" },
            location: { formatted: { long: "Surabaya, Jawa Timur" } } },
          details: { jobTypeAndShiftSchedule: { jobTypes: ["Full-time"] } },
        } } }]);
      } else if (url.hostname === "id.indeed.com" && url.searchParams.has("vjk")) {
        body = '<!doctype html><main><aside><div>Rp. 1.000.000 a month</div></aside>' +
          '<article><h1>Smart Apply fixture</h1><button id="apply">Apply with Indeed</button>' +
          '<section><h2>Job details</h2><div>Rp. 5.830.000 - Rp. 10.000.000 a month</div><div>Full-time</div></section></article></main>';
      } else if (url.hostname === "www.linkedin.com") {
        body = url.pathname.startsWith("/jobs/view/") ? '<!doctype html><title>Capture fixture</title>' + apply :
          url.searchParams.get("stage") === "clicked_apply" ?
            '<!doctype html><main><article><a href="/jobs/view/678">Capture fixture</a><div>Fixture Company</div>' +
            '<a href="/jobs/view/678?trk=tracker">View job</a><p>Did you finish applying?</p><button id="confirm">Yes</button></article>' +
            '<div id="notice" role="status"></div></main>' :
            '<!doctype html><title>Job board fixture</title><main><div><a href="/jobs/view/345">Developer</a><div>Fixture Company</div>' +
            '<div data-test-job-location>Semarang, Central Java</div>' +
            '<div>Dilamar <span>2j yang lalu</span><span>(Diposting 1mgg yang lalu)</span></div></div>' +
            '<div><a href="/jobs/view/346">Data Engineer</a><div>Fixture Company</div>' +
            '<div>Dilamar 1h yang lalu (Dibagikan 2mgg yang lalu)</div></div></main>';
      } else if (url.hostname === "glints.com" && url.pathname === "/id/user/applications") {
        body = '<!doctype html><title>My applications</title><main><div role="status">Lamaranmu berhasil dikirim!</div></main>';
      } else if (url.hostname === "glints.com" && url.pathname.startsWith("/id/opportunities/jobs/")) {
        body = '<!doctype html><title>Capture fixture</title>' + posting +
          '<main><button id="apply">Lamar Cepat</button><div id="result" role="status"></div></main>' +
          '<script>document.querySelector("#apply").onclick=()=>setTimeout(()=>location.href="/id/user/applications",250)</script>';
      }
      void site.call("Fetch.fulfillRequest", {
        requestId, responseCode, body: Buffer.from(body).toString("base64"),
        responseHeaders: [{ name: "Content-Type", value: api ? "application/json" : "text/html" }],
      });
    });
    async function openFixture(url) {
      await site.call("Page.navigate", { url });
      await until(async () => {
        const ready = await site.call("Runtime.evaluate", {
          expression: "document.readyState === 'complete' && location.href === " + JSON.stringify(url), returnByValue: true,
        });
        return ready.result.value;
      });
      return evaluate("chrome.tabs.query({url:" + JSON.stringify(new URL(url).origin + "/*") + "}).then(([tab])=>tab.id)");
    }
    async function clickFixture(selector) {
      const { result } = await site.call("Runtime.evaluate", {
        expression: "(() => { const r = document.querySelector(" + JSON.stringify(selector) +
          ").getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()",
        returnByValue: true,
      });
      assert.ok(result.value, "Fixture has a visible " + selector + " button");
      await site.call("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...result.value });
      await site.call("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...result.value });
    }
    try {
      const tabId = await openFixture("https://jobseeker.kalibrr.com/c/fixture/jobs/456/test-job");
      const submit = (id) => site.call("Runtime.evaluate", {
        expression: "fetch('/api/candidate/job_applications/" + id + "', {method:'POST'}).then(r=>r.status)",
        awaitPromise: true, returnByValue: true,
      });
      await submit("456");
      const captured = await until(async () => (await expectOk("read")).applications.find(({ externalId, location }) =>
        externalId === "456" && location === "Bandung, Indonesia"));
      assert.equal(captured.history.length, 1);
      assert.equal(captured.status, "APPLIED");
      await submit("457");
      const withoutLocation = await until(async () => (await expectOk("read")).applications.find(({ externalId }) => externalId === "457"));
      assert.equal(withoutLocation.location, "");
      await expectOk("delete-application", { id: withoutLocation.id });
      await expectOk("save-application", { id: captured.id, location: "" });
      const sync = await expectOk("sync-board", { platform: "Kalibrr", tabId });
      assert.equal(sync.created, 1);
      assert.equal(sync.updated, 1);
      const backfilled = (await expectOk("read")).applications.find(({ id }) => id === captured.id);
      assert.equal(backfilled.location, "Bandung, Indonesia", "Kalibrr sync fills an existing empty location");
      assert.ok((await expectOk("read")).applications.some(({ externalId, employmentType, salary }) =>
        externalId === "789" && employmentType === "Full time" && salary.includes("5.000.000")));
      assert.equal((await expectOk("read")).applications.find(({ externalId }) => externalId === "789").location, "Bandung, Indonesia");
      const repeated = await expectOk("sync-board", { platform: "Kalibrr", tabId });
      assert.equal(repeated.unchanged, 2);
      await withNavigation(() => expectOk("lock"));
      await heading("Unlock ApplyTrack");
      await site.call("Runtime.evaluate", {
        expression: "new Promise((resolve) => { window.addEventListener('message', function listener(event) { if (event.data?.type === 'applytrack:kalibrr-submitted') { window.removeEventListener('message', listener); resolve(); } }); void fetch('/api/candidate/job_applications/555', {method:'POST'}); })",
        awaitPromise: true,
      });
      await delay(250);
      await withNavigation(() => expectOk("unlock", { password: secondPassword }));
      await heading("Sync Hub");
      assert.equal((await expectOk("read")).applications.some(({ externalId }) => externalId === "555"), false);
      kalibrrSignedIn = false;
      const pending = await expectOk("sync-board", { platform: "Kalibrr", tabId, retryOnVisit: true });
      assert.equal(pending.pending, true);
      assert.match(pending.reason, /signed in/);
      kalibrrSignedIn = true;
      kalibrrRetryRow = true;
      await browser.call("Target.activateTarget", { targetId: fixture.targetId });
      await openFixture("https://jobseeker.kalibrr.com/c/fixture/jobs/790/test-job");
      await until(async () => (await expectOk("read")).applications.some(({ externalId }) => externalId === "790"));
      console.log("Chrome platform fixture passed Kalibrr automatic capture, local sync, duplicate checks, and locked capture pause.");
      for (const [platform, url] of [
        ["JobStreet", "https://id.jobstreet.com/id/my-activity/applied-jobs"],
        ["LinkedIn", "https://www.linkedin.com/jobs-tracker/?stage=applied"],
        ["Indeed", "https://myjobs.indeed.com/applied"],
      ]) {
        const tabId = await openFixture(url);
        let result;
        if (platform === "JobStreet") {
          const { targetInfos } = await browser.call("Target.getTargets");
          const worker = targetInfos.find(({ type, url }) => type === "service_worker" && url.endsWith("/worker.mjs"));
          assert.ok(worker);
          const { sessionId } = await browser.call("Target.attachToTarget", { targetId: worker.targetId, flatten: true });
          try {
            const html = '<script>window.SEEK_REDUX_DATA = ' + JSON.stringify({
              jobdetails: { result: { job: {
                id: "987", workTypes: { label: "Kontrak/Temporer" }, salary: { label: "Rp 5 juta" },
                location: { label: "Jakarta Raya" },
              } } },
            }) + ';</script>';
            await browser.call("Runtime.evaluate", {
              expression: "globalThis.fetch = async (url) => new Response(" + JSON.stringify(html) +
                ", {status: url === 'https://id.jobstreet.com/id/job/987' ? 200 : 404});",
            }, sessionId);
            result = await expectOk("sync-board", { platform, tabId });
            const item = (await expectOk("read")).applications.find(({ externalId }) => externalId === "seek-fixture");
            assert.equal(item.employmentType, "Kontrak/Temporer");
            assert.equal(item.salary, "Rp 5 juta");
            assert.equal(item.location, "Jakarta Raya");
          } finally {
            await browser.call("Target.detachFromTarget", { sessionId });
          }
        } else if (platform === "Indeed") {
          const { targetInfos } = await browser.call("Target.getTargets");
          const worker = targetInfos.find(({ type, url }) => type === "service_worker" && url.endsWith("/worker.mjs"));
          assert.ok(worker);
          const { sessionId } = await browser.call("Target.attachToTarget", { targetId: worker.targetId, flatten: true });
          try {
            const html = '<script>window._rootProps = ' + JSON.stringify({ preloadedVJData: {
              jobKey: "abcdef9876543210",
              jobInfoWrapperModel: { jobInfoModel: {
                structuredDataJobSummaryModel: { jobTypeAndShiftSectionApp: { jobType: ["Contract", "Part-time"] } },
                jobInfoHeaderModel: { salaryCurrency: "IDR", salaryMin: 8000000, salaryMax: 9600000, salaryType: "MONTHLY",
                  formattedLocation: "Bekasi, Jawa Barat" },
              } },
            } }) + ';</script>';
            await browser.call("Runtime.evaluate", {
              expression: "globalThis.fixtureRequests = []; globalThis.fetch = async (url, init) => { const requested = new URL(url); fixtureRequests.push([requested.hostname, requested.searchParams.get('hl'), init.credentials]); if (requested.hostname !== 'id.indeed.com' || requested.searchParams.get('jk') !== 'abcdef9876543210' || requested.searchParams.get('hl') !== 'en' || init.credentials !== 'include') return new Response('', {status:404}); return new Response(" +
                JSON.stringify(html) + ", {headers:{'Content-Type':'text/html'}}); }",
            }, sessionId);
            result = await until(() => expectOk("sync-board", { platform, tabId }));
            const requests = await browser.call("Runtime.evaluate", {
              expression: "globalThis.fixtureRequests", returnByValue: true,
            }, sessionId);
            assert.deepEqual(requests.result.value, [["id.indeed.com", "en", "include"]]);
            const item = (await expectOk("read")).applications.find(({ externalId }) => externalId === "abcdef9876543210");
            assert.equal(item.employmentType, "Contract, Part-time", "Indeed sync reads job type without a visited posting");
            assert.match(item.salary, /8\.000\.000.*9\.600\.000.*\/ month/, "Indeed sync reads the Indonesian monthly salary");
            assert.equal(item.location, "Bekasi, Jawa Barat");
          } finally {
            await browser.call("Target.detachFromTarget", { sessionId });
          }
        } else result = await expectOk("sync-board", { platform, tabId });
        assert.equal(result.created, platform === "LinkedIn" ? 2 : 1, platform);
      }
      console.log("Chrome platform fixtures passed JobStreet, LinkedIn, and Indeed history sync.");
      const linkedinApplied = (await expectOk("read")).applications.find(({ externalId }) => externalId === "345");
      assert.equal(linkedinApplied.location, "Semarang, Central Java");
      assert.notEqual(linkedinApplied.appliedAtUnknown, true, "Read the relative Applied time from LinkedIn");
      const age = Date.now() - Date.parse(linkedinApplied.appliedAt);
      assert.ok(age >= 2 * 3_600_000 && age < 2 * 3_600_000 + 60_000, "Use Applied, independent of the posting age");
      assert.equal(linkedinApplied.appliedAtApproximate, true);
      const linkedinYesterday = (await expectOk("read")).applications.find(({ externalId }) => externalId === "346");
      const ageDays = Date.now() - Date.parse(linkedinYesterday.appliedAt);
      assert.ok(ageDays >= 86_400_000 && ageDays < 86_460_000, "Indonesian 1h means one day");
      const glintsTab = await openFixture("https://glints.com/id");
      const { targetInfos } = await browser.call("Target.getTargets");
      const worker = targetInfos.find(({ type, url }) => type === "service_worker" && url.endsWith("/worker.mjs"));
      assert.ok(worker, "Local extension worker should be available");
      const { sessionId } = await browser.call("Target.attachToTarget", { targetId: worker.targetId, flatten: true });
      try {
        const mocked = await browser.call("Runtime.evaluate", {
          expression: `(() => {
            const row = {
              id: "61d8606e-336e-44b5-9061-8d5df3f0cc1b", createdAt: "2026-11-15", status: "IN_REVIEW",
              job: {
                id: "30c71169-4dc1-4ce4-b526-15d05c6349d1", title: "Glints fixture",
                CompanyId: "7b739f3b-12a2-442f-b51a-eb642c1217bb",
              },
            };
            globalThis.fixtureGlintsLocationRequests = 0;
            globalThis.fixtureGlintsJobLocationReady = false;
            globalThis.fetch = async (url) => {
              const path = new URL(url);
              if (path.origin !== "https://glints.com") throw new Error("Unexpected request: " + url);
              if (path.pathname === "/api/me/applications") return Response.json({ count: 1, data: [row] });
              if (path.pathname === "/api/me/applications/" + row.id) return Response.json({ data: row });
              if (path.pathname === "/api/companies" && path.searchParams.get("includeHierarchicalLocation") === "true" &&
                JSON.parse(path.searchParams.get("attributes")).includes("LocationId")) {
                return Response.json({ data: [{ id: row.job.CompanyId, name: "Fixture Company",
                  hierarchicalLocation: { level: 3, defaultName: "Jakarta Selatan" } }] });
              }
              if (path.pathname === "/api/v2/job/" + row.job.id) {
                globalThis.fixtureGlintsLocationRequests++;
                if (!globalThis.fixtureGlintsJobLocationReady) return new Response("", { status: 404 });
                return Response.json({ data: { id: row.job.id, location: { level: 4, name: "Gondokusuman",
                  parents: [{ level: 3, name: "Yogyakarta" }] } } });
              }
              throw new Error("Unexpected Glints endpoint: " + path.pathname);
            };
            return true;
          })()`, returnByValue: true,
        }, sessionId);
        assert.equal(mocked.result.value, true);
        assert.equal((await expectOk("sync-board", { platform: "Glints", tabId: glintsTab })).created, 1);
        const imported = (await expectOk("read")).applications.find(({ platform }) => platform === "Glints");
        assert.equal(imported.status, "HR_SCREENING");
        assert.equal(imported.companyLocation, "Jakarta Selatan");
        assert.equal(imported.location, "");
        await evaluate("document.querySelector('nav a[href=\"#/applications\"]').click()");
        await heading("Applications");
        assert.ok(await evaluate("Array.from(document.querySelectorAll('td')).some(cell => cell.textContent.trim() === 'Company: Jakarta Selatan')"));
        await browser.call("Runtime.evaluate", { expression: "globalThis.fixtureGlintsJobLocationReady = true" }, sessionId);
        assert.equal((await expectOk("sync-board", { platform: "Glints", tabId: glintsTab })).updated, 1);
        const enriched = (await expectOk("read")).applications.find(({ id }) => id === imported.id);
        assert.equal(enriched.location, "Yogyakarta");
        assert.equal(enriched.companyLocation, "Jakarta Selatan");
        assert.equal((await expectOk("sync-board", { platform: "Glints", tabId: glintsTab })).unchanged, 1);
        const locationRequests = await browser.call("Runtime.evaluate", {
          expression: "globalThis.fixtureGlintsLocationRequests", returnByValue: true,
        }, sessionId);
        assert.equal(locationRequests.result.value, 2);
        console.log("Chrome platform fixture passed Glints history sync.");
      } finally {
        await browser.call("Target.detachFromTarget", { sessionId });
      }
      const captures = [
        ["Glints", "https://glints.com/id/opportunities/jobs/developer/aa071169-4dc1-4ce4-b526-15d05c6349d1", "aa071169-4dc1-4ce4-b526-15d05c6349d1"],
        ["JobStreet", "https://id.jobstreet.com/id/job/888", "888"],
        ["LinkedIn", "https://www.linkedin.com/jobs/view/678", "678"],
        ["Indeed", "https://smartapply.indeed.com/beta/indeedapply/form/post-apply", "1234567890abcdef"],
      ];
      for (const [platform, url, id] of captures) {
        await expectOk("auto-capture", { platform, enabled: true });
        if (platform === "Indeed") {
          await openFixture("https://id.indeed.com/jobs");
          await site.call("Runtime.evaluate", {
            expression: "new Promise(resolve => { const request = new XMLHttpRequest(); request.open('POST', '/graphql'); request.responseType = 'json'; request.onloadend = resolve; request.send(); })",
            awaitPromise: true,
          });
          await until(() => evaluate("chrome.storage.session.get('indeedDetails').then(x=>!!x.indeedDetails)"));
        }
        await openFixture(url);
        if (platform !== "Indeed") {
          await delay(200);
          if (platform === "JobStreet") {
            await site.call("Runtime.evaluate", { expression: "fetch('/graphql',{method:'POST',body:'details'}).then(r=>r.json())", awaitPromise: true });
            await delay(100);
          }
          await clickFixture("#apply");
          if (platform === "JobStreet") {
            assert.equal((await expectOk("read")).applications.some(({ externalId }) => externalId === id), false);
            await openFixture(url + "/apply");
            await site.call("Runtime.evaluate", { expression: "fetch('/graphql',{method:'POST',body:'submit'}).then(r=>r.json())", awaitPromise: true });
          }
        }
        const application = await until(async () => (await expectOk("read")).applications.find(({ externalId }) => externalId === id))
          .catch((error) => { throw new Error(platform + " application was not captured", { cause: error }); });
        assert.equal(application.status, platform === "LinkedIn" ? "CLICKED_APPLY" : "APPLIED");
        if (platform === "JobStreet") {
          assert.equal(application.employmentType, "Kontrak/Temporer");
          assert.equal(application.salary, "Rp 5 juta");
          assert.equal(application.location, "Jakarta Selatan");
        }
        if (platform === "Indeed") {
          assert.equal(application.employmentType, "Full-time");
          assert.equal(application.salary, "Rp 3.200.000 per month");
          assert.equal(application.location, "Surabaya, Jawa Timur");
          await expectOk("save-application", { id: application.id, salary: "", employmentType: "Part-time" });
          await openFixture("https://id.indeed.com/jobs");
          await site.call("Runtime.evaluate", { expression: "fetch('/graphql').then(r=>r.json())", awaitPromise: true });
          const enriched = await until(async () => (await expectOk("read")).applications
            .find(({ id, salary }) => id === application.id && salary));
          assert.equal(enriched.salary, "Rp 3.200.000 per month");
          assert.equal(enriched.employmentType, "Part-time");
          assert.equal(enriched.history.length, application.history.length);
        }
      }
      for (const [id, samePage] of [["889", true], ["890", false]]) {
        const url = "https://id.jobstreet.com/id/job/" + id;
        await openFixture(url);
        await clickFixture("#apply");
        assert.equal((await expectOk("read")).applications.some(({ externalId }) => externalId === id), false);
        if (samePage) {
          await site.call("Runtime.evaluate", {
            expression: "fetch('/graphql', {method:'POST', body:'failed-submit'}).then(r=>r.json())", awaitPromise: true,
          });
          await delay(100);
          assert.equal((await expectOk("read")).applications.some(({ externalId }) => externalId === id), false);
          await site.call("Runtime.evaluate", {
            expression: "new Promise(resolve => { const request = new XMLHttpRequest(); request.open('POST', '/graphql');" +
              "request.responseType = 'json'; request.onloadend = resolve; request.send('submit'); })",
            awaitPromise: true,
          });
        } else {
          await openFixture(url + "/apply");
          await site.call("Runtime.evaluate", {
            expression: "document.querySelector('#submit').onclick = () => {" +
              "const status = document.querySelector('#result'); status.textContent = 'Lamaran kamu sudah berhasil dikirimkan!';" +
              "setTimeout(() => status.textContent = '', 100); };",
          });
          await clickFixture("#submit");
        }
        const item = await until(async () => (await expectOk("read")).applications.find(({ externalId }) => externalId === id))
          .catch((error) => { throw new Error("JobStreet " + (samePage ? "same-page mutation" : "form confirmation") + " was missed", { cause: error }); });
        assert.equal(item.status, "APPLIED");
      }
      const panelKey = "1234567890abcde1";
      const emptyKey = "1234567890abcde2";
      await openFixture("https://id.indeed.com/?vjk=" + panelKey);
      await clickFixture("#apply");
      for (const jobKey of [panelKey, emptyKey]) {
        await openFixture("https://smartapply.indeed.com/beta/indeedapply/form/post-apply?jk=" + jobKey);
        const item = await until(async () => (await expectOk("read")).applications.find(({ externalId }) => externalId === jobKey));
        assert.equal(item.status, "APPLIED");
        assert.equal(item.salary, jobKey === panelKey ? "Rp. 5.830.000 - Rp. 10.000.000 a month" : "");
        assert.equal(item.employmentType, jobKey === panelKey ? "Full-time" : "");
      }
      const fallbackKey = "1234567890abcde3";
      const fallbackHtml = '<script>window._rootProps = ' + JSON.stringify({
        preloadedVJData: { jobKey: fallbackKey, jobInfoWrapperModel: { jobInfoModel: {
          structuredDataJobSummaryModel: { salary: {}, jobTypeAndShiftSectionApp: { jobType: [] } },
          jobDescriptionSectionModel: { jobDetailsSection: {
            salaryInfoModel: { formattedText: "Rp 7 juta per bulan" }, jobTypes: ["Kontrak", "Paruh waktu"],
          } },
        } } },
      }) + ';</script>';
      const fallbackWorker = await until(async () => (await browser.call("Target.getTargets")).targetInfos
        .find(({ type, url }) => type === "service_worker" && url.endsWith("/worker.mjs")));
      const { sessionId: fallbackSession } = await browser.call("Target.attachToTarget", { targetId: fallbackWorker.targetId, flatten: true });
      try {
        await browser.call("Runtime.evaluate", {
          expression: "globalThis.originalFixtureFetch = globalThis.fetch; globalThis.fetch = async (url, init) => {" +
            "const target = new URL(url); return target.pathname === '/viewjob' && target.searchParams.get('jk') === " +
            JSON.stringify(fallbackKey) + " && init?.credentials === 'include' ? new Response(" +
            JSON.stringify(fallbackHtml) + ") : new Response('', {status:404}); }",
        }, fallbackSession);
        await openFixture("https://smartapply.indeed.com/beta/indeedapply/form/post-apply?jk=" + fallbackKey);
        const item = await until(async () => (await expectOk("read")).applications
          .find(({ externalId, salary }) => externalId === fallbackKey && salary));
        assert.equal(item.salary, "Rp 7 juta per bulan");
        assert.equal(item.employmentType, "Kontrak, Paruh waktu");
      } finally {
        await browser.call("Runtime.evaluate", { expression: "globalThis.fetch = globalThis.originalFixtureFetch; delete globalThis.originalFixtureFetch;" }, fallbackSession);
        await browser.call("Target.detachFromTarget", { sessionId: fallbackSession });
      }
      console.log("Chrome platform fixtures passed Glints, JobStreet, LinkedIn, and Indeed automatic capture.");
      const linkedinTracker = await openFixture("https://www.linkedin.com/jobs-tracker/?stage=clicked_apply");
      const linkedinEntries = async () => (await expectOk("read")).applications.filter(({ platform, externalId }) =>
        platform === "LinkedIn" && externalId === "678");
      const [clicked] = await linkedinEntries();
      await expectOk("sync-board", { platform: "LinkedIn", tabId: linkedinTracker });
      assert.equal((await linkedinEntries()).length, 1);
      await clickFixture("#confirm");
      assert.equal((await linkedinEntries())[0].status, "CLICKED_APPLY");
      await site.call("Runtime.evaluate", {
        expression: "document.querySelector('#notice').textContent = 'Moved to “Applied” in Job Tracker.'",
      });
      const promoted = await until(async () => {
        const [entry] = await linkedinEntries();
        return entry?.status === "APPLIED" && entry;
      });
      assert.equal(promoted.id, clicked.id);
      assert.equal(promoted.history.length, 2);
      await expectOk("sync-board", { platform: "LinkedIn", tabId: linkedinTracker });
      assert.equal((await linkedinEntries())[0].status, "APPLIED");
      assert.equal((await linkedinEntries()).length, 1);
      console.log("Chrome LinkedIn fixture passed Clicked Apply sync, confirmation, and duplicate checks.");
    } finally {
      site.close();
    }
  }
} finally {
  await stop();
  const resolvedProfile = await realpath(profile);
  if (dirname(resolvedProfile) === tempRoot && basename(resolvedProfile).startsWith("applytrack-test-")) {
    await rm(resolvedProfile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
}
