import { recoveryCode } from "../vault/crypto.mjs";
import { readBackupFile } from "../vault/backup-file.mjs";

const root = document.querySelector("#app");
const params = new URLSearchParams(location.search);
const nextRoute = params.has("settings") ? "/settings" : params.get("next");
const dashboardTarget = nextRoute?.startsWith("/") && !nextRoute.startsWith("//")
  ? "dashboard.html#" + nextRoute : "dashboard.html";
let notice;

function element(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else if (value !== undefined && value !== false) node.setAttribute(name, value === true ? "" : value);
  }
  node.append(...children.filter((child) => child != null && child !== false));
  return node;
}

function button(label, handler, style, submit = false) {
  return element("button", { type: submit ? "submit" : "button", class: style, onclick: handler }, label);
}

function action(label, handler, style) {
  return button(label, async (event) => {
    const target = event.currentTarget;
    target.disabled = true;
    try {
      await handler();
    } catch (error) {
      showError(error);
    } finally {
      target.disabled = false;
    }
  }, style);
}

async function request(action, input) {
  const response = await chrome.runtime.sendMessage({ type: "vault-request", action, input });
  if (!response?.ok) throw new Error(response?.error ?? "ApplyTrack could not complete the request. Try again.");
  return response.value;
}

function showError(error) {
  if (notice) notice.textContent = error.message ?? String(error);
}

function reportError(error, output) {
  output.className = "error";
  output.textContent = error.message ?? String(error);
}

function label(text, control, classes) {
  return element("label", { class: classes }, element("span", {}, text), control);
}

function input(name, attributes = {}) {
  const control = element("input", { name, ...attributes });
  if (attributes.value !== undefined) control.value = attributes.value;
  return control;
}

function eyeIcon(hidden) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [name, value] of Object.entries({ viewBox: "0 0 24 24", width: "18", height: "18", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "aria-hidden": "true" })) svg.setAttribute(name, value);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z");
  svg.append(path);
  if (hidden) {
    const slash = document.createElementNS("http://www.w3.org/2000/svg", "path");
    slash.setAttribute("d", "m3 3 18 18");
    svg.append(slash);
  } else {
    const pupil = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    pupil.setAttribute("cx", "12"); pupil.setAttribute("cy", "12"); pupil.setAttribute("r", "3");
    svg.append(pupil);
  }
  return svg;
}

function password(name, title, fresh = false) {
  const control = input(name, {
    id: `password-${name}`, type: "password", autocomplete: fresh ? "new-password" : "current-password",
    minlength: fresh ? 8 : undefined, maxlength: 256, required: true,
  });
  const toggle = button("", () => {
    const visible = control.type === "password";
    control.type = visible ? "text" : "password";
    toggle.replaceChildren(eyeIcon(visible));
    toggle.setAttribute("aria-label", `${visible ? "Hide" : "Show"} ${title.toLowerCase()}`);
    toggle.setAttribute("aria-pressed", String(visible));
  }, "password-toggle");
  toggle.setAttribute("aria-controls", control.id);
  toggle.setAttribute("aria-label", `Show ${title.toLowerCase()}`);
  toggle.setAttribute("aria-pressed", "false");
  toggle.replaceChildren(eyeIcon(false));
  return element("div", { class: "password-group" }, element("label", { for: control.id }, title),
    element("span", { class: "password-field" }, control, toggle));
}

function form(fields, submitLabel, onSubmit, cancel) {
  const errorBox = element("p", { class: "error", role: "alert" });
  const submit = button(submitLabel, undefined, "primary", true);
  const node = element("form", { class: "stack" }, ...fields, errorBox,
    element("div", { class: "row" }, submit, cancel && button("Cancel", cancel)));
  node.addEventListener("submit", async (event) => {
    event.preventDefault();
    submit.disabled = true;
    errorBox.textContent = "";
    try {
      await onSubmit(new FormData(node));
    } catch (error) {
      reportError(error, errorBox);
    } finally {
      submit.disabled = false;
    }
  });
  return node;
}

const brand = () => element("div", { class: "brand" },
  element("img", { src: "icons/icon48.png", alt: "" }), "ApplyTrack Local");

function page(title, description, content) {
  notice = element("p", { class: "error", role: "alert" });
  root.replaceChildren(element("section", { class: "container panel auth stack" },
    brand(), element("h1", {}, title), element("p", { class: "muted" }, description), notice, ...content));
}

function checkPasswords(fields) {
  const value = fields.get("password");
  if (value !== fields.get("confirmation")) throw new Error("The passwords do not match.");
  return value;
}

function showCode(code) {
  return element("div", { class: "stack" },
    element("p", {}, "Save this recovery code somewhere separate from this Chrome profile."),
    element("code", { class: "code" }, code),
    action("Copy recovery code", () => navigator.clipboard.writeText(code)),
    element("label", { class: "check" }, input("saved", { type: "checkbox", required: true }), "I have saved my recovery code."));
}

function showSetup(restoring = false) {
  const code = recoveryCode();
  page(restoring ? "Restore your data" : "Create your password",
    "Your password protects the applications stored in this Chrome profile.", [
    form([
      ...(restoring ? [label("ApplyTrack backup or legacy export", input("file", { type: "file", accept: ".json", required: true })),
        password("passphrase", "Backup passphrase, if encrypted")] : []),
      password("password", "New password (8+ characters)", true),
      password("confirmation", "Confirm password", true),
      showCode(code),
    ], restoring ? "Restore and open" : "Create local vault", async (fields) => {
      const password = checkPasswords(fields);
      await request("setup", {
        password, code, ...(restoring && { backup: await readBackupFile(fields.get("file")), passphrase: fields.get("passphrase") }),
      });
      location.replace(dashboardTarget);
    }),
    button(restoring ? "Create an empty vault" : "Restore from backup", () => showSetup(!restoring)),
  ]);
  if (restoring) root.querySelector('input[name="passphrase"]').required = false;
}

function showUnlock() {
  page("Unlock ApplyTrack", "Enter the password for your local data.", [
    form([password("password", "Password")], "Unlock", async (fields) => {
      await request("unlock", { password: fields.get("password") });
      location.replace(dashboardTarget);
    }),
    button("Forgot password?", showRecovery),
  ]);
}

function showRecovery() {
  const code = recoveryCode();
  page("Recover access", "Use your saved recovery code to set a new password. Save the replacement code before continuing.", [
    form([
      label("Current recovery code", input("oldCode", { required: true, autocomplete: "off", maxlength: 70 })),
      password("password", "New password (8+ characters)", true),
      password("confirmation", "Confirm password", true),
      showCode(code),
    ], "Recover access", async (fields) => {
      await request("recover", { password: checkPasswords(fields), oldCode: fields.get("oldCode"), code });
      location.replace(dashboardTarget);
    }, showUnlock),
    button("Start over with an empty vault", showReset, "danger"),
  ]);
}

function showReset() {
  page("Delete your local data", "This permanently removes the database in this Chrome profile. A saved backup file is needed to restore your data.", [
    form([label("Type DELETE to confirm", input("confirmation", { required: true, autocomplete: "off" }))],
      "Delete local data", async (fields) => {
        await request("reset", { confirmation: fields.get("confirmation") });
        await render();
      }, () => void render()),
  ]);
}

async function render() {
  try {
    const state = await request("status");
    if (state.unlocked) location.replace(dashboardTarget);
    else if (!state.configured) showSetup();
    else if (params.has("recover")) {
      params.delete("recover");
      history.replaceState(null, "", "vault.html" + (params.size ? "?" + params : ""));
      showRecovery();
    } else showUnlock();
  } catch (error) {
    page("ApplyTrack could not open", error.message, [button("Try again", () => void render())]);
  } finally {
    root.removeAttribute("aria-busy");
  }
}

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "vault-changed" && message.kind === "unlock") void render();
});

void render();
