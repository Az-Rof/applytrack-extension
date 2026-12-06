export function readJobPage() {
  const compact = (value) => typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  const meta = (name) => compact(document.querySelector('meta[property="' + name + '"]')?.content);
  const text = (selector) => compact(document.querySelector(selector)?.textContent);

  function findPosting(nodes) {
    for (const node of nodes) {
      if (!node || typeof node !== "object") continue;
      if (Array.isArray(node)) {
        const found = findPosting(node);
        if (found) return found;
      } else {
        if ([node["@type"]].flat().includes("JobPosting")) return node;
        if (Array.isArray(node["@graph"])) {
          const found = findPosting(node["@graph"]);
          if (found) return found;
        }
      }
    }
    return undefined;
  }

  let posting;
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      posting = findPosting([JSON.parse(script.textContent)]);
      if (posting) break;
    } catch {
      // Some pages contain a malformed structured-data block.
    }
  }

  const addresses = [posting?.jobLocation].flat().map((place) => {
    const address = place?.address;
    if (typeof address === "string") return compact(address);
    const parts = [address?.addressLocality, address?.addressRegion].map(compact).filter(Boolean);
    return [...new Set(parts)].join(", ") || compact(address?.addressCountry?.name ?? address?.addressCountry);
  }).filter(Boolean);
  const host = location.hostname;
  const platforms = [
    [/(^|\.)linkedin\.com$/, "LinkedIn", ".job-details-jobs-unified-top-card__company-name"],
    [/(^|\.)indeed\.com$/, "Indeed", '[data-testid="inlineHeader-companyName"]'],
    [/(^|\.)jobstreet\.com$/, "JobStreet", '[data-automation="advertiser-name"]'],
    [/(^|\.)glints\.com$/, "Glints", ""],
    [/(^|\.)kalibrr\.(com|id)$/, "Kalibrr", ""],
  ];
  const [, platform, companySelector] = platforms.find(([match]) => match.test(host)) ?? [];
  const salary = posting?.baseSalary;
  const pay = salary?.value;
  const amount = typeof pay === "number" ? pay : pay?.value;
  const range = [pay?.minValue, pay?.maxValue].filter((number) => Number.isFinite(number) && number > 0);
  const structuredSalary = typeof amount === "number" && amount > 0 ? String(amount) : range.join(" – ");
  const employmentType = [posting?.employmentType].flat().map(compact).filter(Boolean).join(", ") ||
    text('[data-automation="job-detail-work-type"], [data-testid="jobsearch-JobDescriptionSection-sectionItem-job-type"]');
  return {
    jobTitle: (compact(posting?.title) || text("h1") || meta("og:title")).slice(0, 200),
    companyName: (compact(posting?.hiringOrganization?.name) || (companySelector ? text(companySelector) : "")).slice(0, 200),
    location: ([...new Set(addresses)].join(" · ") ||
      text('[data-automation="job-detail-location"], [data-testid="job-location"], [data-test-job-location], .topcard__flavor--bullet, [data-testid="jobsearch-JobInfoHeader-companyLocation"]') ||
      (posting?.jobLocationType === "TELECOMMUTE" ? "Remote" : "")).slice(0, 200),
    platform: platform ?? host.slice(0, 100),
    employmentType: employmentType.slice(0, 100),
    salary: ([compact(salary?.currency), structuredSalary, compact(pay?.unitText)].filter(Boolean).join(" ") ||
      text('[data-automation="job-detail-salary"], [data-testid="jobsearch-JobDescriptionSection-sectionItem-salary"]')).slice(0, 100),
    jobUrl: location.href.slice(0, 2000),
    status: "SAVED",
  };
}
