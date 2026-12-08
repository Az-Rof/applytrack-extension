import Link from "@/ui/navigation";
import { BriefcaseBusiness } from "lucide-react";
import {
  listApplications,
  type ApplicationSortField,
  type SortDirection,
} from "@/ui/data";
import { ApplicationFilters } from "@/ui/components/applications/application-filters";
import {
  ApplicationsTable,
  type ApplicationTableRow,
} from "@/ui/components/applications/applications-table";
import { EmptyState, PageHeader } from "@/ui/components/ui/primitives";
import type { ApplicationStatus } from "@/applications/status";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const VALID_SORT_FIELDS = new Set<ApplicationSortField>([
  "appliedAt",
  "jobTitle",
  "companyName",
  "platform",
  "status",
  "lastStatusChangeAt",
  "progress",
]);

const PAGE_SIZE = 20;

export default async function ApplicationsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const sp = await searchParams;
  const get = (k: string) =>
    typeof sp[k] === "string" ? (sp[k] as string) : undefined;

  const rawPage = Number(get("page") ?? 1);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? Math.trunc(rawPage) : 1;
  const rawSortBy = get("sortBy") as ApplicationSortField | undefined;
  const sortBy: ApplicationSortField =
    rawSortBy && VALID_SORT_FIELDS.has(rawSortBy) ? rawSortBy : "appliedAt";
  const sortDir: SortDirection = get("sortDir") === "asc" ? "asc" : "desc";

  const { items, total } = await listApplications({
    q: get("q"),
    platform: get("platform"),
    status: get("status") as ApplicationStatus | undefined,
    from: get("from"),
    to: get("to"),
    sortBy,
    sortDir,
    take: PAGE_SIZE,
    skip: (page - 1) * PAGE_SIZE,
  });

  const serialized: ApplicationTableRow[] = items.map((app) => ({
    id: app.id,
    jobTitle: app.jobTitle,
    companyName: app.companyName,
    platform: app.platform,
    location: app.location,
    companyLocation: app.companyLocation,
    employmentType: app.employmentType,
    salary: app.salary,
    jobUrl: app.jobUrl,
    appliedAt: app.appliedAt.toISOString(),
    appliedAtUnknown: "appliedAtUnknown" in app && app.appliedAtUnknown === true,
    status: app.status as ApplicationStatus,
    source: app.source,
    jobClosed: app.jobClosed,
    jobFlag: app.jobFlag,
  }));

  return (
    <div>
      <PageHeader
        title="Applications"
        description={`${total} application${total === 1 ? "" : "s"} tracked`}
        actions={
          <Link href="/applications/new" className="btn-primary">
            Add Application
          </Link>
        }
      />

      <ApplicationFilters />

      {serialized.length === 0 ? (
        <EmptyState
          icon={<BriefcaseBusiness className="h-5 w-5" />}
          title="No applications found"
          description="Try adjusting your filters, or log a new application."
          action={
            <Link href="/applications/new" className="btn-primary">
              Add Application
            </Link>
          }
        />
      ) : (
        <ApplicationsTable
          initialItems={serialized}
          total={total}
          page={page}
          pageSize={PAGE_SIZE}
          sortBy={sortBy}
          sortDir={sortDir}
        />
      )}
    </div>
  );
}
