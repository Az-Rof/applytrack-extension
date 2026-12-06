window.addEventListener("message", (event) => {
  if (event.source !== window || event.origin !== location.origin || event.data?.type !== "applytrack:indeed-details") return;
  sendIndeedDetails(event.data);
});

function sendIndeedDetails({ jobKey, employmentType, salary, location }) {
  void chrome.runtime.sendMessage({ type: "APPLYTRACK_INDEED_DETAILS", jobKey, employmentType, salary, location }).catch(() => {});
}

document.addEventListener("click", (event) => {
  if (!event.isTrusted || !(event.target instanceof Element)) return;
  const button = event.target.closest("button, a, [role='button']");
  if (!button || !/^(?:apply with indeed|lamar (?:dengan|via|melalui) indeed)$/i.test(button.innerText.trim())) return;

  const params = new URLSearchParams(location.search);
  const jobKey = location.pathname === "/viewjob" ? params.get("jk") : params.get("vjk");
  if (!jobKey) return;

  const headings = "h2, h3, h4, [role='heading']";
  let panel = button.parentElement;
  while (panel && panel !== document.body) {
    const details = [...panel.querySelectorAll(headings)].filter((heading) =>
      heading.getClientRects().length && /^(?:job details|detail pekerjaan|rincian pekerjaan)$/i.test(heading.innerText.trim()));
    if (details.length > 1) return;
    if (details.length === 1) {
      const detailsHeading = details[0];
      const section = detailsHeading.closest("section");
      const panelText = panel.innerText;
      const detailsText = section && panel.contains(section) && !section.contains(button)
        ? section.innerText : panelText.slice(panelText.indexOf(detailsHeading.innerText));
      const fields = detailsText.split(/\n/).map((line) => line.trim());
      const description = fields.findIndex((line) => /^(?:full job description|deskripsi pekerjaan(?: lengkap)?)$/i.test(line));
      const rows = description < 0 ? fields : fields.slice(0, description);
      const salary = rows.find((line) => /^(?:(?:Rp\.?|IDR)\s*\d|[$€£]\s*\d)/i.test(line));
      const employmentType = rows.find((line) => /^(?:full[ -]?time|part[ -]?time|contract|temporary|permanent|internship|freelance|penuh waktu|paruh waktu|kontrak|sementara|tetap|magang)$/i.test(line));
      if (salary || employmentType) sendIndeedDetails({ jobKey, salary, employmentType });
      return;
    }
    panel = panel.parentElement;
  }
}, { capture: true });
