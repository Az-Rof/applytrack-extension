import { request } from "./data.ts";
import { boards, platformForUrl } from "../job-boards/platforms.mjs";

const $ = (id) => document.getElementById(id);
const themeKey = "applytrack-theme";
const clearKey = "applytrack-popup-clear";
let tab;
let platform;
let configured = false;
let unlocked = false;

function status(message, tone = "") {
  $("status").className = "status " + tone;
  $("status").textContent = message;
}

function theme() {
  const dark = localStorage.getItem(themeKey) === "dark";
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  $("themeToggle").textContent = dark ? "☀" : "☾";
}

async function dashboard(path = "dashboard.html") {
  await chrome.tabs.create({ url: chrome.runtime.getURL(path) });
  window.close();
}

function entry(label, detail, button, badge) {
  const row = document.createElement("li");
  const text = document.createElement("div");
  text.className = "act-top";
  const title = document.createElement("span");
  title.className = "act-label";
  title.textContent = label;
  const date = document.createElement("small");
  date.textContent = detail;
  text.append(title);
  if (badge) {
    const indicator = document.createElement("span");
    indicator.className = "act-badge " + (badge === "Clicked Apply" ? "dup" : "ok");
    indicator.textContent = badge;
    text.append(indicator);
  }
  row.append(text, date);
  if (button) {
    row.className = "clickable";
    row.tabIndex = 0;
    row.addEventListener("click", button);
    row.addEventListener("keydown", (event) => { if (event.key === "Enter") button(); });
  }
  return row;
}

async function render() {
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  tab = active;
  platform = platformForUrl(tab?.url);
  const state = await request("status");
  ({ configured, unlocked } = state);
  $("authLoggedOut").hidden = unlocked;
  $("authLoggedIn").hidden = !unlocked;
  $("authPassword").hidden = !configured;
  $("passwordForm").hidden = !configured;
  $("setup").hidden = configured;
  $("recover").hidden = !configured;
  $("tabName").textContent = platform ?? "Current tab";
  $("tabPill").textContent = platform ? "Supported" : "Manual capture";
  $("tabPill").classList.toggle("ready", Boolean(platform));
  $("tabDot").classList.toggle("ready", Boolean(platform));
  $("sync").disabled = !unlocked || !platform;
  $("sync").textContent = platform ? "Sync " + platform : "Sync applications";
  $("capture").disabled = true;
  $("aiReview").disabled = true;
  if (unlocked && Number.isInteger(tab?.id)) {
    await chrome.sidePanel.setOptions({ tabId: tab.id, path: "capture-panel.html?tabId=" + tab.id, enabled: true });
    $("capture").disabled = false;
    $("aiReview").disabled = false;
  }
  $("autoCaptureToggle").disabled = !unlocked || !platform;

  const list = $("activity");
  list.replaceChildren();
  $("clearActivity").hidden = true;
  $("autoCaptureToggle").checked = false;
  if (!unlocked) {
    list.append(entry("Unlock ApplyTrack to see activity.", ""));
    return;
  }
  const data = await request("read");
  const since = Number(localStorage.getItem(clearKey) ?? 0);
  const recent = data.applications.filter((app) => Date.parse(app.updatedAt) > since)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 5);
  if (platform) {
    const access = await chrome.permissions.contains({ origins: boards[platform] });
    $("autoCaptureToggle").checked = access && data.settings.autoCapture?.[platform] === true;
  }
  $("clearActivity").hidden = recent.length === 0;
  for (const app of recent) list.append(entry(app.jobTitle + " · " + app.companyName,
    app.platform + " · " + new Date(app.updatedAt).toLocaleString(),
    () => void dashboard("dashboard.html#/applications/" + encodeURIComponent(app.id)),
    app.status === "CLICKED_APPLY" ? "Clicked Apply" : app.source === "IMPORT" ? "Synced" :
      app.source === "EXTENSION" ? "Captured" : "Updated"));
  if (!recent.length) list.append(entry("No recent activity.", ""));
}

function bind(id, event, handler) {
  $(id).addEventListener(event, async (action) => {
    try {
      await handler(action);
    } catch (error) {
      status(error.message ?? "Could not complete the action.", "error");
    }
  });
}

bind("themeToggle", "click", () => {
  localStorage.setItem(themeKey, localStorage.getItem(themeKey) === "dark" ? "light" : "dark");
  theme();
});
bind("options", "click", () => dashboard("dashboard.html#/settings"));
bind("open", "click", () => dashboard());
bind("setup", "click", () => dashboard("vault.html"));
bind("recover", "click", () => dashboard("vault.html?recover"));
function showLoginPassword(visible) {
  $("authPassword").type = visible ? "text" : "password";
  const toggle = $("authPasswordToggle");
  toggle.setAttribute("aria-label", visible ? "Hide local password" : "Show local password");
  toggle.setAttribute("aria-pressed", String(visible));
}
bind("authPasswordToggle", "click", () => showLoginPassword($("authPassword").type === "password"));
bind("authLogout", "click", async () => {
  await request("lock");
  await render();
  status("ApplyTrack is locked.");
});
bind("passwordForm", "submit", async (event) => {
  event.preventDefault();
  await request("unlock", { password: $("authPassword").value });
  $("authPassword").value = "";
  showLoginPassword(false);
  await render();
  status("ApplyTrack is unlocked.", "ok");
});
bind("autoCaptureToggle", "change", async (event) => {
  const enabled = event.target.checked;
  try {
    if (enabled && !await chrome.permissions.request({ origins: boards[platform] })) {
      throw new Error("Site access was not granted.");
    }
    await request("register-boards");
    await request("auto-capture", { platform, enabled });
    status(enabled ? "Refresh the job board tab to start auto-capture." : "Auto-capture paused.", "ok");
  } catch (error) {
    event.target.checked = !enabled;
    throw error;
  }
});
bind("sync", "click", async () => {
  $("sync").disabled = true;
  try {
    if (!await chrome.permissions.request({ origins: boards[platform] })) throw new Error("Site access was not granted.");
    status("Syncing " + platform + "…");
    const summary = await request("sync-board", { platform, tabId: tab.id, retryOnVisit: true });
    if (summary.pending) {
      status(summary.reason + " Sync will retry when you return to this job board with ApplyTrack unlocked.");
      return;
    }
    await render();
    status(summary.created + " new · " + summary.updated + " updated · " + summary.unchanged +
      " unchanged · " + summary.skipped + " skipped" +
      (summary.conflicts.length ? " · " + summary.conflicts.length + " conflicts" : "") +
      (summary.detailsUnavailable ? " · " + summary.detailsUnavailable + " without job details" : ""), "ok");
  } finally {
    $("sync").disabled = !unlocked || !platform;
  }
});
bind("capture", "click", async () => {
  $("capture").disabled = true;
  try {
    void chrome.sidePanel.setOptions({ tabId: tab.id, path: "capture-panel.html?tabId=" + tab.id, enabled: true });
    await chrome.sidePanel.open({ tabId: tab.id });
    window.close();
  } finally {
    $("capture").disabled = !unlocked;
  }
});
bind("aiReview", "click", async () => {
  $("aiReview").disabled = true;
  try {
    void chrome.sidePanel.setOptions({ tabId: tab.id, path: "capture-panel.html?tabId=" + tab.id + "&mode=review", enabled: true });
    await chrome.sidePanel.open({ tabId: tab.id });
    window.close();
  } finally {
    $("aiReview").disabled = !unlocked;
  }
});
bind("clearActivity", "click", async () => {
  localStorage.setItem(clearKey, String(Date.now()));
  await render();
});
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "vault-changed" && ["lock", "unlock"].includes(message.kind)) void render().catch((error) => status(error.message, "error"));
});
theme();
void render().catch((error) => status(error.message, "error"));
