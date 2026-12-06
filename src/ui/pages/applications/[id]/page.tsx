import Link from "@/ui/navigation";
import { notFound } from "@/ui/navigation";
import { ArrowLeft, ExternalLink, Pencil } from "lucide-react";
import { getApplication } from "@/ui/data";
import { StatusBadge } from "@/ui/components/ui/status-badge";
import { JobFlagBadges } from "@/ui/components/ui/job-flag-badge";
import {
  DeleteButton,
  StatusChanger,
} from "@/ui/components/applications/status-changer";
import { formatAppliedDate, formatDateTime, daysAgo } from "@/ui/utils";
import {
  progressPercent,
  STATUS_LABEL,
  isTerminal,
  type ApplicationStatus,
} from "@/applications/status";

export default async function ApplicationDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const app = await getApplication(id);
  if (!app) return notFound();

  const percent = progressPercent(app.status as ApplicationStatus);
  const stale = daysAgo(app.lastStatusChangeAt);

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <Link
        href="/applications"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 transition hover:text-[#1C1C1C] dark:text-zinc-400 dark:hover:text-white"
      >
        <ArrowLeft className="h-3.5 w-3.5" /> Back to applications
      </Link>

      <div className="card p-5 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-bold tracking-tight text-[#1C1C1C] dark:text-white">
                {app.jobTitle}
              </h1>
              <StatusBadge status={app.status as ApplicationStatus} />
              <JobFlagBadges jobClosed={app.jobClosed} jobFlag={app.jobFlag} />
              {app.source !== "MANUAL" && (
                <span className="badge bg-indigo-50 text-indigo-700 ring-indigo-200/80 dark:bg-indigo-500/15 dark:text-indigo-300 dark:ring-indigo-500/30">
                  {app.source === "EXTENSION" ? "Auto-captured" : "Synced"}
                </span>
              )}
            </div>
            <p className="mt-1 text-sm text-slate-600 dark:text-zinc-300">
              {app.companyName} · {app.platform}
              {app.location ? ` · ${app.location}` : ""}
              {app.companyLocation ? ` · Company location: ${app.companyLocation}` : ""}
            </p>
            <p className="mt-1 text-xs text-slate-400 dark:text-zinc-500">
              {"appliedAtUnknown" in app && app.appliedAtUnknown === true
                ? "Applied date unavailable" : "Applied " + formatAppliedDate(app, true)}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/applications/${app.id}/edit`}
              className="btn-secondary !px-3.5 !py-2"
            >
              <Pencil className="h-3.5 w-3.5" /> Edit
            </Link>
            <DeleteButton applicationId={app.id} />
          </div>
        </div>

        {/* Progress */}
        <div className="mt-6">
          <div className="mb-1.5 flex items-center justify-between text-xs text-slate-500 dark:text-zinc-400">
            <span>Pipeline progress</span>
            <span className="font-semibold tabular-nums">{percent}%</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-white/10">
            <div
              className={`h-full rounded-full transition-all ${
                app.status === "REJECTED"
                  ? "bg-rose-400"
                  : app.status === "ACCEPTED" || app.status === "OFFER"
                    ? "bg-emerald-500"
                    : "bg-indigo-500"
              }`}
              style={{ width: `${percent}%` }}
            />
          </div>
          {!isTerminal(app.status as ApplicationStatus) && stale >= 14 && (
            <p className="mt-3 rounded-xl border border-amber-200/70 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-800 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-300">
              No status update for {stale} days — consider following up with the
              recruiter.
            </p>
          )}
        </div>

        {/* Meta grid */}
        <dl className="mt-6 grid grid-cols-2 gap-4 rounded-xl border border-slate-100 bg-slate-50/60 p-4 text-sm sm:grid-cols-4 dark:border-white/10 dark:bg-white/[0.03]">
          <Meta label="Employment" value={app.employmentType ?? "—"} />
          <Meta label="Salary" value={app.salary ?? "—"} />
          <Meta label="Last change" value={formatDateTime(app.lastStatusChangeAt)} />
          <Meta
            label="Job URL"
            value={
              app.jobUrl ? (
                <a
                  href={app.jobUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                >
                  Open posting <ExternalLink className="h-3.5 w-3.5" />
                </a>
              ) : (
                "—"
              )
            }
          />
        </dl>

        <div className="mt-6">
          <p className="label">Update status</p>
          <StatusChanger
            applicationId={app.id}
            current={app.status as ApplicationStatus}
          />
        </div>

        {app.notes && (
          <div className="mt-6">
            <p className="label">Notes</p>
            <p className="whitespace-pre-wrap rounded-xl border border-slate-100 bg-slate-50/70 p-3.5 text-sm leading-relaxed text-slate-700 dark:border-white/10 dark:bg-white/[0.03] dark:text-zinc-300">
              {app.notes}
            </p>
          </div>
        )}
      </div>

      {/* Timeline */}
      <div className="card p-5 sm:p-6">
        <h2 className="text-sm font-semibold text-[#1C1C1C] dark:text-white">
          Status history
        </h2>
        <ol className="mt-4 space-y-4">
          {app.statusHistory.map((h, idx) => (
            <li key={h.id} className="relative flex gap-3">
              <div className="flex flex-col items-center">
                <span
                  className={`mt-1 h-2.5 w-2.5 rounded-full ${
                    idx === 0
                      ? "bg-indigo-500 ring-4 ring-indigo-500/15"
                      : "bg-slate-300 dark:bg-zinc-600"
                  }`}
                />
                {idx < app.statusHistory.length - 1 && (
                  <span className="mt-1 w-px flex-1 bg-slate-200 dark:bg-white/10" />
                )}
              </div>
              <div className="pb-1">
                <p className="text-sm font-medium text-[#1C1C1C] dark:text-zinc-100">
                  {h.oldStatus
                    ? `${STATUS_LABEL[h.oldStatus as ApplicationStatus]} → ${
                        STATUS_LABEL[h.newStatus as ApplicationStatus]
                      }`
                    : STATUS_LABEL[h.newStatus as ApplicationStatus]}
                </p>
                <p className="text-xs text-slate-400 dark:text-zinc-500">
                  {formatDateTime(h.changedAt)}
                </p>
                {h.note && (
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
                    {h.note}
                  </p>
                )}
              </div>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

function Meta({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 dark:text-zinc-500">
        {label}
      </dt>
      <dd className="mt-0.5 text-sm font-medium text-[#1C1C1C] dark:text-zinc-200">
        {value}
      </dd>
    </div>
  );
}
