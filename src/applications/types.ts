import type { ApplicationStatus } from "./status";

export type ApplicationSortField = "appliedAt" | "jobTitle" | "companyName" | "platform" | "status" | "lastStatusChangeAt" | "progress";
export type SortDirection = "asc" | "desc";

export type ApplicationRecord = {
  id: string;
  jobTitle: string;
  companyName: string;
  platform: string;
  location: string;
  companyLocation?: string;
  jobUrl: string;
  employmentType: string;
  salary: string;
  notes: string;
  jobFlag: string;
  jobClosed: boolean;
  jobClosedAt?: string;
  applicationViewedAt?: string;
  source: "MANUAL" | "EXTENSION" | "IMPORT";
  status: ApplicationStatus;
  appliedAt: string;
  appliedAtUnknown?: boolean;
  appliedAtApproximate?: boolean;
  createdAt?: string;
  updatedAt: string;
  lastStatusChangeAt?: string;
  archived: boolean;
  history: {
    id: string;
    oldStatus: ApplicationStatus | null;
    newStatus: ApplicationStatus;
    changedAt: string;
    note?: string;
  }[];
};

export type Application = Omit<ApplicationRecord, "history" | "appliedAt" | "createdAt" | "updatedAt" | "lastStatusChangeAt" | "jobUrl" | "jobFlag"> & {
  appliedAt: Date;
  createdAt: Date;
  updatedAt: Date;
  lastStatusChangeAt: Date;
  jobUrl: string | null;
  jobFlag: string | null;
  statusHistory: ApplicationRecord["history"];
};
