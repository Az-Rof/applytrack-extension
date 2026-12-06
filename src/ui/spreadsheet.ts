import readWorkbook, { type CellValue, type Sheet } from "read-excel-file/universal";
import writeWorkbook, { type SheetData } from "write-excel-file/universal";
import { STATUS_LABEL, type ApplicationStatus } from "../applications/status.ts";
import type { ApplicationRecord } from "../applications/types.ts";

const columns = [
  { key: "jobTitle", header: "Job Title", width: 30 },
  { key: "companyName", header: "Company", width: 25 },
  { key: "platform", header: "Platform", width: 15 },
  { key: "status", header: "Status", width: 18 },
  { key: "appliedAt", header: "Applied Date", width: 22 },
  { key: "location", header: "Location", width: 24 },
  { key: "companyLocation", header: "Company Location", width: 24 },
  { key: "employmentType", header: "Employment Type", width: 20 },
  { key: "salary", header: "Salary", width: 28 },
  { key: "jobUrl", header: "Job URL", width: 38 },
  { key: "notes", header: "Notes", width: 38 },
  { key: "jobClosed", header: "Job Closed", width: 14 },
  { key: "jobFlag", header: "Job Flag", width: 22 },
  { key: "archived", header: "Archived", width: 12 },
  { key: "appliedAtApproximate", header: "Date Approximate", width: 19 },
  { key: "id", header: "Application ID", width: 38 },
] as const;

type Column = typeof columns[number]["key"];
const keyFor = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
const headers = new Map<string, Column>(columns.flatMap(({ key, header }) => [[keyFor(key), key], [keyFor(header), key]]));
const statusNames = new Map<string, ApplicationStatus>(
  Object.entries(STATUS_LABEL).flatMap(([key, label]) =>
    [[keyFor(key), key as ApplicationStatus], [keyFor(label), key as ApplicationStatus]]),
);

export function writeApplicationsWorkbook(applications: ApplicationRecord[]) {
  const rows: SheetData = [columns.map(({ header }) => ({ value: header, fontWeight: "bold" }))];
  for (const application of applications) {
    rows.push(columns.map(({ key }) => {
      if (key === "status") return STATUS_LABEL[application.status];
      // Store the UTC timestamp as text so an Excel serial date cannot round it.
      if (key === "appliedAt") return application.appliedAtUnknown ? null : application.appliedAt;
      return application[key];
    }));
  }
  return writeWorkbook(rows, {
    sheet: "Applications", stickyRowsCount: 1,
    columns: columns.map(({ width }) => ({ width })),
  }).toBlob();
}

function asText(value: CellValue | null, key: Column) {
  if (value == null) return "";
  if (typeof value === "string" || typeof value === "number") return String(value).trim();
  throw new Error("Enter a plain value for " + columns.find((column) => column.key === key)?.header + ".");
}

function asDate(value: CellValue | null) {
  if (value == null || value === "") return undefined;
  const text = typeof value === "string" ? value.trim() : "";
  if (typeof value === "string" && !text) return undefined;
  const date = value instanceof Date ? value : /^\d{4}-\d{2}-\d{2}(?:T.+)?$/.test(text) ? new Date(text) : null;
  if (!date || !Number.isFinite(date.getTime()) ||
    (text.length === 10 && !date.toISOString().startsWith(text))) {
    throw new Error("Use an Excel date or YYYY-MM-DD for Applied Date.");
  }
  return date.toISOString();
}

function asFlag(value: CellValue | null) {
  if (value === true || value === 1) return true;
  return typeof value === "string" && /^(yes|true|1)$/i.test(value.trim());
}

export async function readApplicationsWorkbook(buffer: ArrayBuffer) {
  let sheets: Sheet[];
  try {
    sheets = await readWorkbook(buffer);
  } catch {
    throw new Error("Could not read the workbook. Choose a valid .xlsx file.");
  }
  const sheet = sheets.find(({ sheet }) => sheet === "Applications") ?? sheets[0];
  const [header, ...data] = sheet?.data ?? [];
  const indexes = new Map<Column, number>();
  header?.forEach((cell, index) => {
    const key = typeof cell === "string" ? headers.get(keyFor(cell)) : undefined;
    if (!key) return;
    if (indexes.has(key)) throw new Error("The workbook contains a duplicate column: " + cell);
    indexes.set(key, index);
  });
  if (!sheet || !indexes.has("jobTitle") || !indexes.has("companyName") || !indexes.has("platform")) {
    throw new Error("Row 1 must contain Job Title, Company, and Platform columns. Use an ApplyTrack export as a template.");
  }
  if (data.length > 20000) throw new Error("Choose a workbook with up to 20,000 applications.");

  return data.flatMap((row, index) => {
    const rowNumber = index + 2;
    const read = (key: Column) => {
      const column = indexes.get(key);
      return column === undefined ? null : row[column] ?? null;
    };
    if ([...indexes.values()].every((index) => {
      const value = row[index];
      return value == null || (typeof value === "string" && !value.trim());
    })) return [];
    const text = (key: Column) => asText(read(key), key);
    try {
      const rawStatus = text("status");
      const status = rawStatus ? statusNames.get(keyFor(rawStatus)) : "APPLIED";
      if (!status) throw new Error("Choose a valid application status.");
      return [{
        rowNumber, id: text("id"), jobTitle: text("jobTitle"), companyName: text("companyName"),
        platform: text("platform"), status, appliedAt: asDate(read("appliedAt")),
        location: text("location"), companyLocation: text("companyLocation"),
        employmentType: text("employmentType"), salary: text("salary"),
        jobUrl: text("jobUrl"), notes: text("notes"), jobFlag: text("jobFlag"),
        jobClosed: asFlag(read("jobClosed")), archived: asFlag(read("archived")),
        appliedAtApproximate: asFlag(read("appliedAtApproximate")),
      }];
    } catch (error) {
      throw new Error("Row " + rowNumber + ": " + (error instanceof Error ? error.message : "Invalid cell."));
    }
  });
}
