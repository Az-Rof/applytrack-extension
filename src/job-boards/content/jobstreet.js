import { readJobPage as applyTrackReadJobPage } from "../capture.mjs";

(() => {
  const postingId = () => location.pathname.match(/^\/(?:id\/)?job\/(\d+)\/?$/)?.[1];
  const formId = () => location.pathname.match(/^\/(?:id\/)?job\/(\d+)\/apply(?:\/|$)/)?.[1];
  const success = /^(?:(?:your )?application (?:has been |was )?(?:successfully )?(?:submitted|sent)|you(?: have|'ve) (?:successfully )?applied|successfully applied|thanks? (?:you )?for applying|lamaran(?: kamu| anda|mu)? (?:(?:telah|sudah) )?(?:berhasil )?(?:dikirim(?:kan)?|terkirim)|berhasil melamar)(?: (?:to|ke) .+)?[.!]?$/i;
  let pending;
  let details;
  let checking = false;
  let armedHere;
  const message = (type, details) => chrome.runtime.sendMessage({ type, ...details }).catch(() => undefined);
  const loaded = message("APPLYTRACK_FLOW_READ").then(({ payload } = {}) => {
    if (payload?.expiresAt > Date.now()) pending ??= payload;
  });

  function successVisible() {
    const elements = document.querySelectorAll("main h1, main h2, [role='alert'], [role='status'], [role='dialog'] h1, [role='dialog'] h2");
    return [...elements].some((element) => element.getClientRects().length &&
      element.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) !== false &&
      success.test((element.innerText || "").trim().replace(/\s+/g, " ")));
  }

  function arm(payload) {
    pending = payload;
    void message("APPLYTRACK_FLOW_WRITE", { payload });
  }

  function markAttempt() {
    const id = formId() || postingId() || armedHere;
    if (!id) return;
    const mark = () => {
      if (pending?.jobUrl.endsWith("/" + id) && !pending.attempted) arm({ ...pending, attempted: true });
    };
    if (pending) mark();
    else void loaded.then(mark);
  }

  document.addEventListener("click", (event) => {
    if (!event.isTrusted) return;
    const control = event.target instanceof Element ? event.target.closest("a, button, [role='button'], input[type='submit']") : null;
    const label = (control?.getAttribute("aria-label") || control?.innerText || control?.value || "").trim();
    if (/^(?:kirim(?: lamaran)?|ajukan lamaran|submit(?: application)?|send application)$/i.test(label) && (formId() || pending)) {
      markAttempt();
      return;
    }
    if (control?.getAttribute("data-automation") !== "job-detail-apply" &&
      !/^(?:lamar(?: sekarang| pekerjaan ini| cepat)?|lamaran cepat|kirim lamaran|quick apply|apply(?: now| for this job)?)$/i.test(label)) return;
    if (successVisible() || (control instanceof HTMLAnchorElement && control.origin !== location.origin)) return;
    const formTarget = control instanceof HTMLAnchorElement
      ? control.pathname.match(/^\/(?:id\/)?job\/(\d+)\/apply(?:\/|$)/)?.[1] : undefined;
    const snapshot = applyTrackReadJobPage();
    const snapshotId = snapshot.jobUrl?.match(/\/job\/(\d+)(?:[/?#]|$)/)?.[1];
    const id = postingId() || snapshotId || formTarget;
    if (!id || (formTarget && formTarget !== id) || !snapshot.jobTitle || !snapshot.companyName) return;
    armedHere = id;
    arm({
      ...snapshot, jobUrl: "https://id.jobstreet.com/id/job/" + id,
      employmentType: (details?.jobId === id && details.employmentType) || snapshot.employmentType,
      salary: details?.jobId === id && details.salary || snapshot.salary,
      location: details?.jobId === id && details.location || snapshot.location,
      attempted: false, handoff: true, expiresAt: Date.now() + 30 * 60_000,
    });
  }, true);
  document.addEventListener("submit", (event) => { if (event.isTrusted) markAttempt(); }, true);

  async function captureConfirmed(confirmedId) {
    await loaded;
    if (checking) return;
    const url = confirmedId && "https://id.jobstreet.com/id/job/" + confirmedId;
    const current = pending?.expiresAt > Date.now() ? pending : undefined;
    const id = formId() || postingId();
    if (!confirmedId && (!current?.attempted || !successVisible() || (id && !current.jobUrl.endsWith("/" + id)))) return;
    const snapshot = confirmedId && current?.jobUrl !== url
      ? (formId() === confirmedId ? { ...globalThis.applyTrackJobStreetFormDetails(), jobUrl: url } : undefined) : current;
    if (!snapshot?.jobTitle || !snapshot.companyName) return;
    checking = true;
    pending = undefined;
    const reply = await message("APPLYTRACK_CAPTURE", {
      payload: { ...snapshot, appliedAt: new Date().toISOString() }, reason: "jobstreet-confirmed",
    });
    if (!reply?.ok && !reply?.skipped) pending ??= current;
    else if (!pending) void message("APPLYTRACK_FLOW_WRITE", { payload: null });
    checking = false;
  }
  const observer = new MutationObserver(() => { if (pending?.attempted) void captureConfirmed(); });
  observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class", "hidden", "style"] });
  void loaded.then(() => captureConfirmed());

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const payload = event.data;
    if (payload?.type === "applytrack:jobstreet-details" && payload.jobId === postingId()) {
      details = payload;
      if (pending?.jobUrl.endsWith("/" + payload.jobId)) arm({
        ...pending, employmentType: payload.employmentType || pending.employmentType, salary: payload.salary || pending.salary,
        location: payload.location || pending.location,
      });
      return;
    }
    if (payload?.type === "applytrack:jobstreet-submitted" && /^\d{1,24}$/.test(payload.jobId ?? "")) {
      void loaded.then(() => {
        if (payload.jobId === formId() || pending?.jobUrl === "https://id.jobstreet.com/id/job/" + payload.jobId) {
          return captureConfirmed(payload.jobId);
        }
      });
      return;
    }
    if (payload?.type !== "applytrack:jobstreet-applied-jobs" ||
      !/^\/(?:id\/)?my-activity\/applied-jobs\/?$/.test(location.pathname) ||
      !Array.isArray(event.data.jobs)) return;
    void message("APPLYTRACK_SYNC_JOBSTREET", { jobs: event.data.jobs });
  });
})();
