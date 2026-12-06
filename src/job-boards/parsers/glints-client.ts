/** Normalizes Glints responses collected in the signed-in browser session. */

import { createGlintsAggregator } from "./glints.ts";
import type { PlatformApplicationCandidate } from "./platform.ts";

/** Raw API responses captured by the extension inside the user's browser. */
export type GlintsRawPayloads = {
  /** Rows from GET /api/me/applications (paged list). */
  list: unknown[];
  /** Bodies of GET /api/me/applications/{id} (status timelines). */
  details: unknown[];
  /** Bodies of GET /api/companies (names/locations). */
  companies: unknown[];
  /** Data from GET /api/v2/job/{id}, which includes the posting location. */
  jobLocations?: unknown[];
};

/** Combines paged applications, timelines, and company details. */
export function aggregateGlintsPayloads(payloads: GlintsRawPayloads): {
  candidates: PlatformApplicationCandidate[];
  counts: { list: number; details: number; companies: number };
} {
  const agg = createGlintsAggregator();
  for (const company of payloads.companies) {
    if (company) agg.absorbCompanies(company);
  }
  agg.takeApplications(payloads.list);
  for (const detail of payloads.details) {
    const data = (detail as { data?: unknown })?.data;
    if (data) agg.takeApplications([data]);
  }
  if (payloads.jobLocations?.length) agg.absorbJobLocations(payloads.jobLocations);
  return {
    candidates: agg.candidates,
    counts: {
      list: payloads.list.length,
      details: payloads.details.length,
      companies: agg.companiesFound,
    },
  };
}
