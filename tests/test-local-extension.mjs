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
  const firstPassword = upgradeFrom ? "automated-test passphrase" : "Qa7!xT2#";
  const secondPassword = upgradeFrom ? "automated-test replacement" : "Zt6!pN3#";
  const backupPassphrase = "automated-test backup";
  const checkPasswordToggle = (id) => `(async () => {
    const input = document.getElementById(${JSON.stringify(id)});
    const button = document.querySelector('.password-toggle[aria-controls="' + input.id + '"]');
    if (button.querySelector('svg')?.namespaceURI !== 'http://www.w3.org/2000/svg') return false;
    const sample = 'test-only';
    input.value = sample;
    button.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    const shown = input.type === 'text' && button.getAttribute('aria-pressed') === 'true' && input.value === sample;
    button.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    const hidden = input.type === 'password' && button.getAttribute('aria-pressed') === 'false' && input.value === sample;
    input.value = '';
    return shown && hidden;
  })()`;
  if (!upgradeFrom) {
    const rejected = await call("setup", { password: "Qa7!xT2", code: firstCode });
    assert.equal(rejected.ok, false);
    assert.match(rejected.error, /8 and 256 characters/);
    assert.equal(await evaluate("document.querySelector('[name=password]').minLength"), 8);
    assert.equal(await evaluate(checkPasswordToggle("password-password")), true);
    assert.equal(await evaluate(checkPasswordToggle("password-confirmation")), true);
  }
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
  assert.equal((await call("export", { passphrase: "Qa7!xT2#" })).ok, false);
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
  const changedPassword = "Ye9!pR2?";
  if (!upgradeFrom) {
    const rejected = await call("change-password", { currentPassword: secondPassword, password: "Ye9!pR2" });
    assert.equal(rejected.ok, false);
    assert.match(rejected.error, /8 and 256 characters/);
    await expectOk("change-password", { currentPassword: secondPassword, password: changedPassword });
    await withNavigation(() => expectOk("lock"));
    await heading("Unlock ApplyTrack");
    await withNavigation(() => expectOk("unlock", { password: changedPassword }));
    await heading("Developer");
    await expectOk("change-password", { currentPassword: changedPassword, password: secondPassword });
  }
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
  assert.equal(await evaluate(checkPasswordToggle("password-password")), true);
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
  await evaluate("[...document.querySelectorAll('button')].find(button => button.textContent === 'Change password').click()");
  await until(() => evaluate("Boolean(document.querySelector('#password-currentPassword'))"));
  assert.equal(await evaluate("document.querySelector('#password-password').minLength"), 8);
  assert.equal(await evaluate(checkPasswordToggle("password-currentPassword")), true);
  assert.equal(await evaluate(checkPasswordToggle("password-password")), true);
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
    const toggle = await popupClient.call("Runtime.evaluate", {
      expression: checkPasswordToggle("authPassword"), returnByValue: true, awaitPromise: true,
    });
    assert.equal(toggle.result.value, true, toggle.exceptionDetails?.exception?.description);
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
    const glintsFirstId = "b1000000-0000-4000-8000-000000000001";
    const glintsSecondId = "b1000000-0000-4000-8000-000000000002";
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
        body = ["/capture-fixture", "/id/jobs"].includes(url.pathname) ?
          '<!doctype html><main><h1>Job search</h1><article><h2>Recommended job</h2>' +
          '<span data-automation="advertiser-name">Other Company</span><span data-automation="job-detail-salary">Rp 99 juta</span></article>' +
          '<section role="dialog"><h2 data-automation="job-detail-title">Selected Analyst</h2>' +
          '<span data-automation="advertiser-name">Selected Company</span>' +
          (url.searchParams.get("jobId") === "895"
            ? '<a href="/id/Data-Entry-Role-jobs/in-Pagedangan-Banten">Pagedangan, Banten</a>' +
              '<a href="/id/Data-Entry-Role-jobs/contract-temp">Kontrak/Temporer</a><span>Gaji tidak ditampilkan</span>'
            : '<span data-automation="job-detail-location">Bekasi, Jawa Barat</span>' +
              '<span data-automation="job-detail-work-type">Kontrak/Temporer</span><span data-automation="job-detail-salary">Gaji tidak ditampilkan</span>') +
          '<a href="/id/job/891">Open posting</a>' +
          (url.pathname === "/id/jobs" ? (url.searchParams.get("jobId") === "895"
            ? '<a id="preview-apply" data-automation="job-detail-apply" href="/id/job/895/apply" target="_blank" rel="noopener" ' +
              'onclick="window.open(\'about:blank\',\'_blank\',\'noopener\');return false">Lamaran Cepat</a>'
            : url.searchParams.get("jobId") === "894"
            ? '<button id="preview-apply" data-automation="job-detail-apply">Lamaran Cepat</button>'
            : '<a id="preview-apply" data-automation="job-detail-apply" href="/id/job/893/apply">Lamaran Cepat</a>') : "") +
          '</section></main>' :
          api ? JSON.stringify([{ data, errors }]) :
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
      } else if (url.hostname === "glints.com" && url.pathname.startsWith("/api/v2/v2/jobs/") && url.pathname.endsWith("/applications")) {
        const submittedJobId = url.pathname.split("/").at(-2);
        responseCode = url.searchParams.has("failed") ? 422 : 200;
        body = JSON.stringify({ data: {
          id: "b1000000-0000-4000-8000-000000000004",
          JobId: url.searchParams.has("mismatch") ? glintsSecondId : submittedJobId,
          createdAt: "2026-12-08T03:28:00.000Z",
        } });
      } else if (url.hostname === "glints.com" && url.pathname.startsWith("/api/v2/job/")) {
        const first = url.pathname.endsWith(glintsFirstId);
        body = JSON.stringify({ data: {
          id: first ? glintsFirstId : glintsSecondId, isApplied: false,
          title: first ? "Operations Assistant" : "Fullstack Developer",
          company: { displayName: first ? "First Company" : "Second Company" },
          type: "CONTRACTOR", shouldShowSalary: false,
          location: { name: first ? "Sepatan" : "Bekasi Timur", level: 4, parents: [
            { name: first ? "Tangerang" : "Bekasi", level: 3 },
            { name: first ? "Banten" : "Jawa Barat", level: 2 },
          ] },
        } });
      } else if (url.hostname === "glints.com" && url.pathname === "/id/opportunities/jobs/recommended") {
        body = '<!doctype html><main><h1>Pekerjaan yang direkomendasikan untuk kamu</h1>' +
          '<aside><article><a href="/id/opportunities/jobs/operations-assistant/' + glintsFirstId + '">Operations Assistant</a>' +
          '<a href="/id/companies/first">First Company</a><span>Kontrak</span><span>Gaji Tidak Ditampilkan</span><span>Tangerang, Banten</span></article>' +
          '<article><a href="/id/opportunities/jobs/fullstack-developer/' + glintsSecondId + '">Fullstack Developer</a>' +
          '<a href="/id/companies/second">Second Company</a><span>Kontrak</span><span>Gaji Tidak Ditampilkan</span><span>Bekasi, Jawa Barat</span></article></aside>' +
          '<section id="selected-job"><header><h2>Operations Assistant</h2><a href="/id/companies/first">First Company</a>' +
          '<button>Lamar</button></header></section></main>' +
          '<script>Promise.all(["' + glintsFirstId + '", "' + glintsSecondId + '"].map(id => fetch("/api/v2/job/" + id).then(response => response.json()))).then(() => document.body.dataset.loaded="yes")</script>';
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
              if (path.pathname === "/api/me/applications/b1000000-0000-4000-8000-000000000004") return Response.json({
                isAuthenticated: true, data: {
                  id: "b1000000-0000-4000-8000-000000000004", JobId: "${glintsFirstId}",
                  status: "NEW", createdAt: "2026-12-08T03:28:00.000Z",
                  job: { id: "${glintsFirstId}", title: "Operations Assistant", company: { name: "First Company" },
                    type: "CONTRACTOR", location: { level: 3, name: "Tangerang", parents: [{ level: 2, name: "Banten" }] } },
                },
              });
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
      await openFixture("https://id.jobstreet.com/id/jobs?jobId=893");
      await clickFixture("#preview-apply");
      await until(async () => (await site.call("Runtime.evaluate", {
        expression: "location.pathname === '/id/job/893/apply' && document.readyState === 'complete'", returnByValue: true,
      })).result.value);
      assert.equal((await expectOk("read")).applications.some(({ externalId }) => externalId === "893"), false);
      await site.call("Runtime.evaluate", {
        expression: "fetch('/graphql', {method:'POST', body:'submit'}).then(r=>r.json())", awaitPromise: true,
      });
      const previewApplication = await until(async () => (await expectOk("read")).applications
        .find(({ externalId, jobTitle }) => externalId === "893" && jobTitle === "Selected Analyst"))
        .catch((error) => { throw new Error("JobStreet preview lost the selected job details during navigation", { cause: error }); });
      assert.equal(previewApplication.companyName, "Selected Company");
      assert.equal(previewApplication.location, "Bekasi, Jawa Barat");
      assert.equal(previewApplication.employmentType, "Kontrak/Temporer");
      assert.equal(previewApplication.salary, "");
      await openFixture("https://id.jobstreet.com/id/jobs?jobId=895");
      const oldTargets = new Set((await browser.call("Target.getTargets")).targetInfos.map(({ targetId }) => targetId));
      await clickFixture("#preview-apply");
      const applyTab = await until(async () => (await fetch(restartedBase + "/json").then((response) => response.json()))
        .find(({ id, type, url }) => type === "page" && url === "about:blank" && !oldTargets.has(id)));
      const applySite = await connect(applyTab.webSocketDebuggerUrl);
      const jobStreetWorker = (await browser.call("Target.getTargets")).targetInfos
        .find(({ type, url }) => type === "service_worker" && url.endsWith("/worker.mjs"));
      const { sessionId: postingSession } = await browser.call("Target.attachToTarget", { targetId: jobStreetWorker.targetId, flatten: true });
      try {
        const posting = '<script>window.SEEK_REDUX_DATA = ' + JSON.stringify({ jobdetails: { result: { job: {
          id: "895", workTypes: { label: "Kontrak/Temporer" }, location: { label: "Pagedangan, Banten" },
          salary: { label: "Gaji tidak ditampilkan" },
        } } } }) + ';</script>';
        await browser.call("Runtime.evaluate", {
          expression: "globalThis.previousFixtureFetch = fetch; globalThis.fetch = async (url, options) => " +
            "url === 'https://id.jobstreet.com/id/job/895' ? new Response(" + JSON.stringify(posting) +
            ") : previousFixtureFetch(url, options);",
        }, postingSession);
        await applySite.call("Fetch.enable", { patterns: [{ urlPattern: "https://id.jobstreet.com/*" }] });
        applySite.on("Fetch.requestPaused", ({ requestId, request }) => {
          const api = new URL(request.url).pathname === "/graphql";
          const body = api ? JSON.stringify({ data: { submitApplication: { applicationId: "new-tab-confirmed" } } }) :
            '<!doctype html><main><h1>Form lamaran</h1><button id="submit">Kirim lamaran</button></main>';
          void applySite.call("Fetch.fulfillRequest", { requestId, responseCode: 200, body: Buffer.from(body).toString("base64"),
            responseHeaders: [{ name: "Content-Type", value: api ? "application/json" : "text/html" }],
          });
        });
        await applySite.call("Page.navigate", { url: "https://id.jobstreet.com/id/job/895/apply" });
        await until(async () => (await applySite.call("Runtime.evaluate", {
          expression: "document.readyState === 'complete' && !!document.querySelector('#submit')", returnByValue: true,
        })).result.value);
        const capturedInNewTab = async () => (await expectOk("read")).applications.find(({ externalId }) => externalId === "895");
        assert.equal(await capturedInNewTab(), undefined);
        await applySite.call("Runtime.evaluate", {
          expression: "fetch('/graphql', {method:'POST', body:'submit'}).then(r=>r.json())", awaitPromise: true,
        });
        const newTabApplication = await until(capturedInNewTab)
          .catch((error) => { throw new Error("JobStreet lost the job when the native apply form opened a new tab", { cause: error }); });
        assert.equal(newTabApplication.jobTitle, "Selected Analyst");
        assert.equal(newTabApplication.companyName, "Selected Company");
        assert.equal(newTabApplication.status, "APPLIED");
        const enrichedApplication = await until(async () => {
          const item = await capturedInNewTab();
          return item?.employmentType && item?.location && item;
        }).catch((error) => { throw new Error("JobStreet Auto Capture missed the posting metadata", { cause: error }); });
        assert.equal(enrichedApplication.employmentType, "Kontrak/Temporer");
        assert.equal(enrichedApplication.location, "Pagedangan, Banten");
        assert.equal(enrichedApplication.salary, "");
        assert.equal(enrichedApplication.id, newTabApplication.id);
        assert.equal(enrichedApplication.history.length, 1);
      } finally {
        await browser.call("Runtime.evaluate", {
          expression: "globalThis.fetch = previousFixtureFetch; delete globalThis.previousFixtureFetch;",
        }, postingSession);
        await browser.call("Target.detachFromTarget", { sessionId: postingSession });
        applySite.close();
        await browser.call("Target.closeTarget", { targetId: applyTab.id });
      }
      await openFixture("https://id.jobstreet.com/id/jobs?jobId=894");
      await clickFixture("#preview-apply");
      const capturedInPreview = async () => (await expectOk("read")).applications.find(({ externalId }) => externalId === "894");
      assert.equal(await capturedInPreview(), undefined);
      await site.call("Runtime.evaluate", {
        expression: "fetch('/graphql', {method:'POST', body:'failed-submit'}).then(r=>r.json())", awaitPromise: true,
      });
      await delay(100);
      assert.equal(await capturedInPreview(), undefined);
      await site.call("Runtime.evaluate", {
        expression: "fetch('/graphql', {method:'POST', body:'submit'}).then(r=>r.json())", awaitPromise: true,
      });
      const inlineApplication = await until(capturedInPreview)
        .catch((error) => { throw new Error("JobStreet ignored server confirmation on a search preview", { cause: error }); });
      assert.equal(inlineApplication.jobTitle, "Selected Analyst");
      assert.equal(inlineApplication.status, "APPLIED");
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
      const jobTabId = await openFixture("https://id.jobstreet.com/capture-fixture");
      const capturePath = "capture-panel.html?tabId=" + jobTabId;
      await evaluate("chrome.tabs.update(" + jobTabId + ", {active:true})");
      await evaluate("chrome.sidePanel.setOptions(" + JSON.stringify({ tabId: jobTabId, path: capturePath, enabled: true }) + ")");
      const beforePanel = await evaluate("chrome.tabs.query({}).then(tabs => tabs.length)");
      const nativeOpen = await target.call("Runtime.evaluate", {
        expression: "chrome.sidePanel.open({tabId:" + jobTabId + "})",
        awaitPromise: true, userGesture: true,
      });
      assert.equal(nativeOpen.exceptionDetails, undefined, nativeOpen.exceptionDetails?.exception?.description);
      const panelTarget = await until(async () => (await browser.call("Target.getTargets")).targetInfos
        .find(({ url }) => url.endsWith(capturePath)));
      assert.equal(await evaluate("chrome.tabs.query({}).then(tabs => tabs.length)"), beforePanel);
      const { sessionId: panelSession } = await browser.call("Target.attachToTarget", { targetId: panelTarget.targetId, flatten: true });
      const panelEvaluate = async (expression) => {
        const response = await browser.call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, panelSession);
        if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
        return response.result.value;
      };
      try {
        await until(() => panelEvaluate("document.querySelector('[name=jobTitle]').value === 'Selected Analyst'"));
        await browser.call("Emulation.setEmulatedMedia", {
          features: [{ name: "prefers-color-scheme", value: "dark" }],
        }, panelSession);
        await evaluate("localStorage.removeItem('applytrack-theme')");
        const panelTheme = () => panelEvaluate("getComputedStyle(document.documentElement).colorScheme");
        await until(async () => (await panelTheme()) === "light");
        await evaluate("localStorage.setItem('applytrack-theme', 'dark')");
        await until(async () => (await panelTheme()) === "dark");
        await evaluate("localStorage.setItem('applytrack-theme', 'light')");
        await until(async () => (await panelTheme()) === "light");
        const draft = await panelEvaluate("Object.fromEntries(new FormData(document.querySelector('form')))");
        assert.equal(draft.companyName, "Selected Company");
        assert.equal(draft.platform, "JobStreet");
        assert.equal(draft.location, "Bekasi, Jawa Barat");
        assert.equal(draft.employmentType, "Kontrak/Temporer");
        assert.equal(draft.salary, "");
        assert.equal(draft.jobUrl, "https://id.jobstreet.com/id/job/891");
        assert.equal(draft.status, "SAVED");
        assert.equal((await expectOk("read")).applications.some(({ jobUrl }) => jobUrl === draft.jobUrl), false);
        await panelEvaluate("document.querySelector('[name=jobTitle]').value = 'Edited Analyst'; document.querySelector('form').requestSubmit()");
        await until(() => panelEvaluate("document.querySelector('#status').textContent === 'Job saved to your applications.'"));
        const [saved] = (await expectOk("read")).applications.filter(({ jobUrl }) => jobUrl === draft.jobUrl);
        assert.equal(saved.jobTitle, "Edited Analyst");
        assert.equal(saved.status, "SAVED");
        await panelEvaluate(`(() => {
          const form = document.querySelector('form');
          form.elements.namedItem('jobUrl').value = 'https://id.jobstreet.com/id/job/892';
          const choice = form.elements.namedItem('status');
          choice.value = 'APPLIED';
          choice.dispatchEvent(new Event('change'));
          form.requestSubmit();
        })()`);
        await until(() => panelEvaluate("document.querySelector('#status').textContent === 'Application saved as applied.'"));
        const [applied] = (await expectOk("read")).applications.filter(({ jobUrl }) => jobUrl.endsWith("/job/892"));
        assert.equal(applied.status, "APPLIED");
        await withNavigation(() => expectOk("lock"));
        await until(() => panelEvaluate("document.querySelector('#status')?.textContent === 'Unlock ApplyTrack to continue.'" +
          " && document.querySelector('[name=jobTitle]').value === ''"));
        await withNavigation(() => expectOk("unlock", { password: secondPassword }));
      } finally {
        await browser.call("Target.detachFromTarget", { sessionId: panelSession });
      }
      console.log("Chrome side panel captured the selected JobStreet listing without a new tab and saved an edited draft.");
      const recommendedTab = await openFixture("https://glints.com/id/opportunities/jobs/recommended");
      await site.call("Runtime.evaluate", {
        expression: "document.querySelector('aside').remove();",
      });
      await clickFixture("#selected-job button");
      const fromRecommended = async () => (await expectOk("read")).applications.filter(({ externalId }) =>
        externalId === glintsFirstId || externalId === glintsSecondId);
      await site.call("Runtime.evaluate", {
        expression: `(() => {
          const selected = document.querySelector('#selected-job');
          selected.querySelector('h2').textContent = 'Fullstack Developer';
          selected.querySelector('a').href = '/id/companies/second';
          selected.querySelector('a').textContent = 'Second Company';
          selected.insertAdjacentHTML('beforeend',
            '<div role="dialog"><p>Selamat, lamaran kamu sebagai <strong>Operations Assistant</strong>' +
            ' di <strong>First Company</strong> berhasil terkirim.</p></div>');
        })()`,
      });
      const submitGlints = async (query = "") => (await site.call("Runtime.evaluate", {
        expression: `new Promise(resolve => {
          const request = new XMLHttpRequest();
          request.open("POST", ${JSON.stringify("/api/v2/v2/jobs/" + glintsFirstId + "/applications" + query)});
          request.responseType = "json";
          request.addEventListener("load", () => resolve(request.status));
          request.send();
        })`,
        awaitPromise: true, returnByValue: true,
      })).result.value;
      assert.equal(await submitGlints("?failed"), 422);
      assert.equal(await submitGlints("?mismatch"), 200);
      await delay(250);
      assert.equal((await fromRecommended()).length, 0);
      assert.equal(await submitGlints(), 200);
      const [recommendedCapture] = await until(async () => {
        const rows = await fromRecommended();
        return rows.length === 1 && rows[0].externalId === glintsFirstId && rows;
      }).catch((error) => { throw new Error("Glints Auto Capture missed the submitted job when the recommendation preview changed", { cause: error }); });
      assert.equal(recommendedCapture.jobTitle, "Operations Assistant");
      assert.equal(recommendedCapture.companyName, "First Company");
      assert.match(recommendedCapture.location, /^Tangerang(?:, Banten)?$/);
      assert.equal(recommendedCapture.employmentType, "Contract");
      assert.equal(recommendedCapture.status, "APPLIED");
      assert.equal(recommendedCapture.appliedAt, "2026-12-08T03:28:00.000Z");
      console.log("Chrome Glints captured the confirmed For You job without a visible job link after the preview changed.");
      const glintsModalId = "b1000000-0000-4000-8000-000000000003";
      await openFixture("https://glints.com/id/opportunities/jobs/capture-fixture/" + glintsModalId);
      await site.call("Runtime.evaluate", {
        expression: "document.querySelector('#apply').onclick = null; document.querySelector('#apply').textContent = 'LAMAR'",
      });
      await clickFixture("#apply");
      const capturedFromModal = async () => (await expectOk("read")).applications.filter(({ externalId }) => externalId === glintsModalId);
      assert.equal((await capturedFromModal()).length, 0);
      await site.call("Runtime.evaluate", {
        expression: `document.querySelector('main').insertAdjacentHTML('beforeend',
          '<div id="glints-modal" hidden><div><img alt=""><p>Selamat, lamaran kamu sebagai <strong>Capture fixture</strong> di <strong>Fixture Company</strong> berhasil terkirim.</p>' +
          '<section>' + 'Informasi tambahan dari Glints. '.repeat(12) + '</section></div></div>')`,
      });
      assert.equal((await capturedFromModal()).length, 0);
      await site.call("Runtime.evaluate", { expression: "document.querySelector('#glints-modal').hidden = false" });
      const [modalApplication] = await until(async () => {
        const rows = await capturedFromModal();
        return rows.length === 1 && rows;
      }).catch((error) => { throw new Error("Glints missed the Indonesian application confirmation modal", { cause: error }); });
      assert.equal(modalApplication.status, "APPLIED");
      assert.equal(modalApplication.jobTitle, "Capture fixture");
      await openFixture("https://glints.com/id/opportunities/jobs/recommended");
      const draftTarget = await browser.call("Target.createTarget", {
        url: new URL("capture-panel.html?tabId=" + recommendedTab, dashboard.url).href, background: true,
      });
      const draftPage = await until(async () => (await fetch(restartedBase + "/json").then((response) => response.json()))
        .find(({ id }) => id === draftTarget.targetId));
      const glintsPanel = await connect(draftPage.webSocketDebuggerUrl);
      const glintsDraft = async () => (await glintsPanel.call("Runtime.evaluate", {
        expression: "document.querySelector('#source-title')?.textContent === 'Job details found' && " +
          "Object.fromEntries(new FormData(document.querySelector('form')))", returnByValue: true,
      })).result?.value;
      try {
        const first = await until(glintsDraft);
        assert.equal(first.jobTitle, "Operations Assistant");
        assert.equal(first.companyName, "First Company");
        assert.equal(first.location, "Tangerang, Banten");
        assert.match(first.employmentType, /kontrak|contract/i);
        assert.equal(first.salary, "");
        assert.match(first.jobUrl, new RegExp(glintsFirstId + "$"));
        await site.call("Runtime.evaluate", {
          expression: "document.querySelector('aside').remove(); document.querySelector('#selected-job h2').textContent = 'Fullstack Developer';" +
            "document.querySelector('#selected-job a').href = '/id/companies/second'; document.querySelector('#selected-job a').textContent = 'Second Company';",
        });
        await until(async () => (await site.call("Runtime.evaluate", {
          expression: "document.body.dataset.loaded === 'yes'", returnByValue: true,
        })).result.value);
        await glintsPanel.call("Runtime.evaluate", { expression: "document.querySelector('#refresh').click()" });
        const second = await until(async () => {
          const values = await glintsDraft();
          return values?.jobUrl?.endsWith(glintsSecondId) && values;
        });
        assert.equal(second.jobTitle, "Fullstack Developer");
        assert.equal(second.companyName, "Second Company");
        assert.equal(second.location, "Bekasi, Jawa Barat");
        assert.equal(second.employmentType, "Contract");
        assert.equal(second.salary, "");
        await site.call("Runtime.evaluate", {
          expression: "document.querySelector('#selected-job h2').textContent = 'Another job';",
        });
        await glintsPanel.call("Runtime.evaluate", { expression: "document.querySelector('#refresh').click()" });
        const unknown = await until(async () => {
          const values = await glintsDraft();
          return values?.jobTitle === "Another job" && values;
        });
        assert.equal(unknown.jobUrl, "");
        assert.equal(unknown.location, "");
        assert.equal(unknown.employmentType, "");
      } finally {
        glintsPanel.close();
        await browser.call("Target.closeTarget", { targetId: draftTarget.targetId });
      }
      console.log("Chrome Glints capture read the selected recommendation and refreshed after changing jobs.");
      await openFixture("https://glints.com/id/opportunities/jobs/recommended");
      await site.call("Runtime.evaluate", {
        expression: `(() => {
          const header = document.querySelector('#selected-job header');
          header.querySelector('h2').textContent = 'Fullstack Developer';
          header.querySelector('a').textContent = 'Second Company';
          header.querySelector('button').onclick = () => window.open('about:blank', '_blank', 'noopener');
        })()`,
      });
      const beforeGlintsApply = new Set((await browser.call("Target.getTargets")).targetInfos.map(({ targetId }) => targetId));
      await clickFixture("#selected-job button");
      const glintsForm = await until(async () => (await fetch(restartedBase + "/json").then((response) => response.json()))
        .find(({ id, type, url }) => type === "page" && url === "about:blank" && !beforeGlintsApply.has(id)));
      const glintsFormSite = await connect(glintsForm.webSocketDebuggerUrl);
      try {
        await glintsFormSite.call("Fetch.enable", { patterns: [{ urlPattern: "https://glints.com/*" }] });
        glintsFormSite.on("Fetch.requestPaused", ({ requestId }) => {
          void glintsFormSite.call("Fetch.fulfillRequest", { requestId, responseCode: 200,
            body: Buffer.from('<!doctype html><main><h1>Glints application form</h1><div id="result"></div></main>').toString("base64"),
            responseHeaders: [{ name: "Content-Type", value: "text/html" }],
          });
        });
        await glintsFormSite.call("Page.navigate", { url: "https://glints.com/id/jobs/" + glintsSecondId + "/apply" });
        await until(async () => (await glintsFormSite.call("Runtime.evaluate", {
          expression: "document.readyState === 'complete' && Boolean(document.querySelector('#result'))", returnByValue: true,
        })).result.value);
        const captured = async () => (await expectOk("read")).applications.filter(({ externalId }) => externalId === glintsSecondId);
        assert.equal((await captured()).length, 0);
        await glintsFormSite.call("Runtime.evaluate", {
          expression: "document.querySelector('#result').innerHTML = '<div role=\"status\">Lamaranmu berhasil dikirim!</div>'",
        });
        const [application] = await until(async () => {
          const rows = await captured();
          return rows.length === 1 && rows;
        }).catch((error) => { throw new Error("Glints Auto Capture lost the job when the apply form opened in a new tab", { cause: error }); });
        assert.equal(application.jobTitle, "Fullstack Developer");
        assert.equal(application.companyName, "Second Company");
        assert.equal(application.status, "APPLIED");
      } finally {
        glintsFormSite.close();
        await browser.call("Target.closeTarget", { targetId: glintsForm.id });
      }
      console.log("Chrome Glints automatic capture preserved the selected job across a new apply tab.");
      const fallbackId = "b1000000-0000-4000-8000-000000000006";
      const fallbackApplicationId = "b1000000-0000-4000-8000-000000000007";
      await openFixture("https://glints.com/id/opportunities/jobs/recommended");
      const { sessionId: glintsWorkerSession } = await browser.call("Target.attachToTarget", { targetId: worker.targetId, flatten: true });
      try {
        await browser.call("Runtime.evaluate", {
          expression: `(() => {
            const original = globalThis.fetch;
            const row = {
              id: "${fallbackApplicationId}", createdAt: new Date().toISOString(), status: "NEW",
              job: { id: "${fallbackId}", title: "Data Annotator di Jakarta", type: "CONTRACTOR",
                company: { name: "Fixture ISG" }, location: { level: 3, name: "Jakarta Pusat" } },
            };
            globalThis.restoreGlintsFallbackFetch = () => { globalThis.fetch = original; };
            globalThis.fetch = async (url, options) => {
              const path = new URL(url).pathname;
              if (path === "/api/me/applications") return Response.json({ count: 2, data: [
                { ...row, id: "b1000000-0000-4000-8000-000000000008", createdAt: "2020-01-01T00:00:00Z",
                  job: { ...row.job, id: "b1000000-0000-4000-8000-000000000009" } },
                { ...row, job: { ...row.job, company: undefined, CompanyId: "b1000000-0000-4000-8000-000000000010" } },
              ] });
              if (path === "/api/me/applications/" + row.id) return Response.json({ data: row });
              if (path === "/api/companies") return Response.json({ data: [
                { id: "b1000000-0000-4000-8000-000000000010", name: "Fixture ISG" },
              ] });
              return original(url, options);
            };
          })()`,
        }, glintsWorkerSession);
        await site.call("Runtime.evaluate", {
          expression: `document.querySelector('main').insertAdjacentHTML('beforeend',
            '<div role="dialog"><div>Selamat, lamaran kamu sebagai <strong>Data Annotator di Jakarta</strong>' +
            ' di <strong>Fixture ISG</strong> berhasil terkirim.</div><p>Informasi tambahan.</p></div>')`,
        });
        const fallback = await until(async () => (await expectOk("read")).applications.find(({ jobUrl }) => jobUrl.endsWith(fallbackId)))
          .catch((error) => { throw new Error("Glints did not capture the confirmed For You job from recent history", { cause: error }); });
        assert.equal(fallback.jobTitle, "Data Annotator di Jakarta");
        assert.equal(fallback.companyName, "Fixture ISG");
        assert.equal(fallback.employmentType, "Contract");
        assert.equal(fallback.status, "APPLIED");
        console.log("Chrome Glints For You matched the personalized modal to the recent application without a POST signal.");
      } finally {
        await browser.call("Runtime.evaluate", { expression: "globalThis.restoreGlintsFallbackFetch?.()" }, glintsWorkerSession);
        await browser.call("Target.detachFromTarget", { sessionId: glintsWorkerSession });
      }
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
