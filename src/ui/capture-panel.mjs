import { request } from "./data.ts";

const $ = (selector) => document.querySelector(selector);
const form = $("#capture-form");
const statusBox = $("#status");
const themeKey = "applytrack-theme";
const fields = ["jobTitle", "companyName", "platform", "location", "employmentType", "salary", "jobUrl", "status", "appliedAt", "notes"];
let dirty = false;
let busy = false;
const saveStatus = form.elements.namedItem("status");
const dateInput = form.elements.namedItem("appliedAt");

function syncTheme() {
  document.documentElement.dataset.theme = localStorage.getItem(themeKey) === "dark" ? "dark" : "light";
}

syncTheme();
window.addEventListener("storage", (event) => {
  if (event.key === themeKey || event.key === null) syncTheme();
});

function showStatus(message, tone = "") {
  statusBox.className = "status" + (tone ? " " + tone : "");
  statusBox.textContent = message;
}

function setBusy(value) {
  busy = value;
  $("#refresh").disabled = value;
  $("#save").disabled = value;
  form.querySelector(".grid").inert = value;
}

function assignDraft(draft = {}) {
  for (const name of fields) {
    if (name === "status" || name === "appliedAt") continue;
    const control = form.elements.namedItem(name);
    control.value = draft[name] == null ? "" : String(draft[name]);
  }
  saveStatus.value = "SAVED";
  updateStatusFields();
  const date = new Date();
  const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  dateInput.value = localDate;
  dirty = false;
}

async function readPage(refresh = false) {
  if (busy) return;
  if (refresh && dirty && !window.confirm("Re-reading the page will replace your edits. Continue?")) return;
  setBusy(true);
  $("#source-title").textContent = "Reading this tab…";
  $("#source-detail").textContent = "Checking the active job posting.";
  showStatus("");
  try {
    const result = await request("capture-panel-read");
    assignDraft(result?.draft ?? {});
    const hasJob = Boolean(result?.draft?.jobTitle || result?.draft?.companyName);
    $("#source-title").textContent = hasJob ? "Job details found" : "No job details found";
    $("#source-detail").textContent = result?.warning || (hasJob ? "Check the fields and make any needed edits." : "Enter the details below to save this job manually.");
  } catch (error) {
    $("#source-title").textContent = "Could not read the posting";
    $("#source-detail").textContent = "You can still enter the job details manually.";
    showStatus(error.message || "ApplyTrack could not read this page.", "err");
  } finally {
    setBusy(false);
  }
}

form.addEventListener("input", () => { dirty = true; });
function updateStatusFields() {
  const applied = saveStatus.value === "APPLIED";
  $("#applied-date").hidden = !applied;
  dateInput.disabled = !applied;
  $("#save").textContent = applied ? "Mark as applied" : "Save job";
}
saveStatus.addEventListener("change", updateStatusFields);
$("#refresh").addEventListener("click", () => void readPage(true));
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy) return;
  const data = new FormData(form);
  const status = String(data.get("status"));
  const appliedDate = String(data.get("appliedAt") || "");
  const appliedAt = appliedDate
    ? new Date(appliedDate + "T12:00:00").toISOString()
    : new Date().toISOString();
  const payload = Object.fromEntries(fields.map((name) => [name, String(data.get(name) ?? "").trim()]));
  payload.status = status;
  payload.appliedAt = appliedAt;
  payload.source = "EXTENSION";
  setBusy(true);
  showStatus("");
  try {
    const result = await request("save-application", payload);
    if (result?.duplicate) {
      showStatus("This job is already tracked. Open your dashboard to review the existing entry.", "warn");
      return;
    }
    showStatus(status === "APPLIED" ? "Application saved as applied." : "Job saved to your applications.", "ok");
    dirty = false;
  } catch (error) {
    showStatus(error.message || "Could not save this job. Please try again.", "err");
  } finally {
    setBusy(false);
  }
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "vault-changed" && message.kind === "lock") location.reload();
});

void readPage();
