import { request } from "./data.ts";

const $ = (selector) => document.querySelector(selector);
const form = $("#capture-form");
const statusBox = $("#status");
const themeKey = "applytrack-theme";
const fields = ["jobTitle", "companyName", "platform", "location", "employmentType", "salary", "jobUrl", "status", "appliedAt", "notes"];
let dirty = false;
let busy = false;
let currentJob = {};
let lastReview = null;
let chatHistory = [];
let chatRunning = false;
let reviewRunning = false;
let reviewAbort = null;
let reviewConfig = null;
const initialMode = new URLSearchParams(location.search).get("mode") === "review" ? "review" : "capture";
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

function switchTab(mode) {
  const isReview = mode === "review";
  $("#capture-form").hidden = isReview;
  $("#review-pane").hidden = !isReview;
  $("#tab-capture").classList.toggle("active", !isReview);
  $("#tab-review").classList.toggle("active", isReview);
  $("#tab-capture").setAttribute("aria-selected", String(!isReview));
  $("#tab-review").setAttribute("aria-selected", String(isReview));
  $("#panel-title").textContent = isReview ? "AI Job Review" : "Capture this job";
  $("#panel-subtitle").textContent = isReview
    ? "Review jujur kecocokan CV kamu dengan lowongan ini."
    : "Review the details before saving to ApplyTrack.";
}

function showReviewStatus(message, tone = "") {
  const box = $("#review-status");
  box.className = "status" + (tone ? " " + tone : "");
  box.textContent = message;
}

function fillList(containerId, items) {
  const box = $(containerId);
  const ul = box.querySelector("ul");
  ul.replaceChildren();
  box.hidden = !items?.length;
  for (const text of items ?? []) {
    const li = document.createElement("li");
    li.textContent = text;
    ul.append(li);
  }
}

async function loadReviewConfig() {
  try {
    reviewConfig = await request("read-cv-review-config");
  } catch {
    reviewConfig = null;
  }
}

function showChatStatus(message, tone = "") {
  const box = $("#chat-status");
  box.className = "status" + (tone ? " " + tone : "");
  box.textContent = message;
}

function appendInlineFormatted(parent, text) {
  let last = 0;
  for (const match of text.matchAll(/\*\*([^*\n]+)\*\*/g)) {
    const idx = match.index ?? 0;
    if (idx > last) parent.append(document.createTextNode(text.slice(last, idx)));
    const strong = document.createElement("strong");
    strong.textContent = match[1];
    parent.append(strong);
    last = idx + match[0].length;
  }
  if (last < text.length) parent.append(document.createTextNode(text.slice(last)));
}

function appendChatBubble(role, text) {
  const log = $("#chat-log");
  const item = document.createElement("div");
  item.className = "chat-msg " + role;
  if (role === "user") {
    item.textContent = text;
  } else {
    let list = null;
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) {
        list = null;
        continue;
      }
      if (/^[-•*]\s+/.test(line)) {
        if (!list) {
          list = document.createElement("ul");
          item.append(list);
        }
        const li = document.createElement("li");
        appendInlineFormatted(li, line.replace(/^[-•*]\s+/, ""));
        list.append(li);
      } else {
        list = null;
        const p = document.createElement("p");
        appendInlineFormatted(p, line);
        item.append(p);
      }
    }
  }
  log.append(item);
  item.scrollIntoView({ behavior: "smooth", block: "end" });
}

function resetChat() {
  chatHistory = [];
  $("#chat-log").replaceChildren();
  $("#chat-input").value = "";
  showChatStatus("");
}

async function sendChat(event) {
  event.preventDefault();
  if (chatRunning || reviewRunning || !lastReview) return;
  const config = reviewConfig;
  if (!config?.configured) {
    showChatStatus("Atur AI Endpoint, Model, dan API Key dulu di Dashboard → AI Settings.", "err");
    return;
  }
  const input = $("#chat-input");
  const message = input.value.trim();
  if (!message) return;

  chatRunning = true;
  input.disabled = true;
  $("#chat-send").disabled = true;
  showChatStatus("AI sedang membalas…");
  appendChatBubble("user", message);
  input.value = "";

  try {
    const originPattern = new URL(config.endpoint).origin + "/*";
    const granted = await chrome.permissions.request({ origins: [originPattern] });
    if (!granted) throw new Error(`Izinkan ApplyTrack terhubung ke ${originPattern}.`);

    const result = await new Promise((resolve, reject) => {
      const port = chrome.runtime.connect({ name: "cv-review" });
      port.onDisconnect.addListener(() => {
        reject(new Error(chrome.runtime.lastError?.message ?? "Koneksi chat terputus sebelum selesai."));
      });
      port.onMessage.addListener((reply) => {
        port.disconnect();
        if (reply?.ok) resolve(reply.value);
        else reject(new Error(reply?.error ?? "Gagal membalas chat."));
      });
      port.postMessage({
        type: "job-match-chat",
        endpoint: config.endpoint,
        job: currentJob,
        review: lastReview,
        history: chatHistory,
        message,
      });
    });

    chatHistory.push({ role: "user", content: message }, { role: "assistant", content: result.reply });
    appendChatBubble("assistant", result.reply);
    showChatStatus("");
  } catch (error) {
    showChatStatus(error instanceof Error ? error.message : "Gagal membalas chat.", "err");
  } finally {
    chatRunning = false;
    input.disabled = false;
    $("#chat-send").disabled = false;
    input.focus();
  }
}

async function runJobReview() {
  if (reviewRunning || busy) return;
  const config = reviewConfig;
  const job = currentJob;
  if (!config?.configured) {
    $("#review-setup").hidden = false;
    showReviewStatus("Atur AI Endpoint, Model, dan API Key dulu di Dashboard → AI Settings.", "err");
    return;
  }
  reviewRunning = true;
  lastReview = null;
  resetChat();
  $("#run-review").disabled = true;
  $("#cancel-review").hidden = false;
  $("#review-setup").hidden = true;
  $("#review-result").hidden = true;
  showReviewStatus("Menganalisis kecocokan CV dengan lowongan ini…");

  const controller = new AbortController();
  reviewAbort = controller;
  try {
    const originPattern = new URL(config.endpoint).origin + "/*";
    const granted = await chrome.permissions.request({ origins: [originPattern] });
    if (!granted) {
      throw new Error(`Klik "Analisis kecocokan CV" untuk mengizinkan koneksi ke ${originPattern}.`);
    }
    controller.signal.throwIfAborted();

    const result = await new Promise((resolve, reject) => {
      const port = chrome.runtime.connect({ name: "cv-review" });
      const onAbort = () => {
        port.disconnect();
        reject(new Error("Review dibatalkan."));
      };
      controller.signal.addEventListener("abort", onAbort, { once: true });
      port.onDisconnect.addListener(() => {
        controller.signal.removeEventListener("abort", onAbort);
        reject(new Error(chrome.runtime.lastError?.message ?? "Koneksi review terputus sebelum selesai."));
      });
      port.onMessage.addListener((reply) => {
        controller.signal.removeEventListener("abort", onAbort);
        port.disconnect();
        if (reply?.ok) resolve(reply.value);
        else reject(new Error(reply?.error ?? "Gagal menjalankan AI review."));
      });
      port.postMessage({ type: "job-match", job, endpoint: config.endpoint });
    });

    const verdictMap = {
      GAS_APPLY: ["Gas Apply", "gas"],
      PERTIMBANGKAN: ["Pertimbangkan", "maybe"],
      SKIP: ["Skip Dulu", "skip"],
    };
    const [label, tone] = verdictMap[result.verdict] ?? ["Pertimbangkan", "maybe"];
    const badge = $("#review-verdict");
    badge.textContent = label;
    badge.className = "verdict-badge " + tone;
    $("#review-score").textContent = `${result.score}/100`;
    $("#review-summary").textContent = result.summary;
    fillList("#review-matches", result.matches);
    fillList("#review-gaps", result.gaps);
    fillList("#review-tips", result.tips);
    lastReview = result;
    $("#review-result").hidden = false;
    showReviewStatus("");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Gagal menjalankan AI review.";
    if (/CV Editor|AI Settings/i.test(message)) $("#review-setup").hidden = false;
    showReviewStatus(message, "err");
  } finally {
    if (reviewAbort === controller) reviewAbort = null;
    reviewRunning = false;
    $("#run-review").disabled = false;
    $("#cancel-review").hidden = true;
  }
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
    currentJob = result?.draft ?? {};
    assignDraft(currentJob);
    const hasJob = Boolean(currentJob.jobTitle || currentJob.companyName);
    $("#source-title").textContent = hasJob ? "Job details found" : "No job details found";
    $("#source-detail").textContent = result?.warning || (hasJob ? "Check the fields and make any needed edits." : "Enter the details below to save this job manually.");
    $("#review-meta").textContent = hasJob
      ? `${currentJob.jobTitle || "Lowongan"} · ${currentJob.companyName || currentJob.platform || ""}`
      : "Membaca teks halaman aktif untuk dibandingkan dengan CV kamu.";
  } catch (error) {
    currentJob = {};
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

$("#tab-capture").addEventListener("click", () => switchTab("capture"));
$("#tab-review").addEventListener("click", () => switchTab("review"));
$("#run-review").addEventListener("click", () => void runJobReview());
$("#cancel-review").addEventListener("click", () => reviewAbort?.abort());
$("#chat-form").addEventListener("submit", (event) => void sendChat(event));
$("#goto-capture").addEventListener("click", () => switchTab("capture"));
const openAiSettings = () => void chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html#/ai-settings") });
const openCvEditor = () => void chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html#/cv-editor") });
$("#open-ai-settings").addEventListener("click", openAiSettings);
$("#open-cv-editor").addEventListener("click", openCvEditor);
$("#open-cv-editor-2").addEventListener("click", openCvEditor);

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "vault-changed" && message.kind === "lock") location.reload();
  if (message?.type === "vault-changed" && message.kind === "data") void loadReviewConfig();
});

switchTab(initialMode);
void readPage();
void loadReviewConfig();
