import { changeApplicationStatus, deleteApplication, getApplication } from "@/ui/data";
import type { Application } from "@/applications/types";
import Link from "@/ui/navigation";
import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  ExternalLink,
  Pencil,
  Trash2,
  X,
} from "lucide-react";
import { StatusBadge } from "@/ui/components/ui/status-badge";
import { JobFlagBadges } from "@/ui/components/ui/job-flag-badge";
import {
  STATUS_LABEL,
  progressPercent,
  type ApplicationStatus,
} from "@/applications/status";
import { formatAppliedDate, formatDateTime } from "@/ui/utils";
import { useToast } from "@/ui/components/ui/toaster";

export function ApplicationDrawer({
  applicationId,
  onClose,
  onStatusChanged,
  onDeleted,
}: {
  applicationId: string | null;
  onClose: () => void;
  onStatusChanged: (id: string, status: ApplicationStatus) => void;
  onDeleted: (id: string) => void;
}) {
  const { toast } = useToast();
  const [detail, setDetail] = useState<Application | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!applicationId) {
      setDetail(null);
      return;
    }
    let active = true;
    setLoading(true);
    (async () => {
      try {
        const data = await getApplication(applicationId);
        if (!data) throw new Error("Application not found.");
        if (active) setDetail(data);
      } catch {
        if (active) toast("Could not load application details", "error");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [applicationId, toast]);

  useEffect(() => {
    if (!applicationId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [applicationId, onClose]);

  if (!applicationId) return null;

  async function handleStatusChange(nextStatus: ApplicationStatus) {
    if (!detail || nextStatus === detail.status) return;
    setBusy(true);
    try {
      await changeApplicationStatus(detail.id, nextStatus);
      toast(`Status updated to ${STATUS_LABEL[nextStatus]}`);
      onStatusChanged(detail.id, nextStatus);
      setDetail(await getApplication(detail.id));
    } catch {
      toast("Failed to update status", "error");
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete() {
    if (!detail || !confirm("Delete this application and its history?")) return;
    setBusy(true);
    try {
      await deleteApplication(detail.id);
      toast("Application deleted");
      onDeleted(detail.id);
      onClose();
    } catch {
      toast("Failed to delete application", "error");
    } finally {
      setBusy(false);
    }
  }

  const percent = detail ? progressPercent(detail.status) : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label="Application preview"
    >
      <div
        className="fixed inset-0 bg-black/35 backdrop-blur-[1px]"
        onClick={onClose}
      />

      <aside className="relative z-10 flex h-full w-full max-w-md flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-white/10 dark:bg-[#16171C]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4 dark:border-white/10">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-400 dark:text-zinc-500">
            Application Preview
          </span>
          <div className="flex items-center gap-1">
            {detail && (
              <Link
                href={`/applications/${detail.id}`}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-500/10"
              >
                Full page <ArrowUpRight className="h-3.5 w-3.5" />
              </Link>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:text-zinc-400 dark:hover:bg-white/5"
              aria-label="Close preview"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {loading || !detail ? (
            <div className="space-y-4">
              <div className="h-6 w-3/4 animate-pulse rounded-lg bg-slate-100 dark:bg-white/5" />
              <div className="h-4 w-1/2 animate-pulse rounded-lg bg-slate-100 dark:bg-white/5" />
              <div className="h-24 animate-pulse rounded-xl bg-slate-100 dark:bg-white/5" />
            </div>
          ) : (
            <div className="space-y-5">
              <div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <StatusBadge status={detail.status} />
                  <JobFlagBadges
                    jobClosed={detail.jobClosed}
                    jobFlag={detail.jobFlag}
                  />
                  {detail.source !== "MANUAL" && (
                    <span className="badge bg-indigo-50 text-indigo-700 ring-indigo-200/80 dark:bg-indigo-500/15 dark:text-indigo-300 dark:ring-indigo-500/30">
                      {detail.source === "EXTENSION" ? "Auto-captured" : "Synced"}
                    </span>
                  )}
                </div>
                <h2 className="mt-2.5 text-lg font-bold tracking-tight text-[#1C1C1C] dark:text-white">
                  {detail.jobTitle}
                </h2>
                <p className="mt-0.5 text-sm text-slate-600 dark:text-zinc-300">
                  {detail.companyName} · {detail.platform}
                  {detail.location ? ` · ${detail.location}` : ""}
                  {detail.companyLocation ? ` · Company location: ${detail.companyLocation}` : ""}
                </p>
                <p className="mt-1 text-xs text-slate-400 dark:text-zinc-500">
                  {detail.appliedAtUnknown ? "Applied date unavailable" : "Applied " + formatAppliedDate(detail, true)}
                </p>
              </div>

              {/* Progress */}
              <div>
                <div className="mb-1.5 flex items-center justify-between text-xs text-slate-500 dark:text-zinc-400">
                  <span>Pipeline progress</span>
                  <span className="font-semibold tabular-nums">{percent}%</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-white/10">
                  <div
                    className={`h-full rounded-full transition-all ${
                      detail.status === "REJECTED"
                        ? "bg-rose-400"
                        : detail.status === "ACCEPTED"
                          ? "bg-emerald-500"
                          : "bg-indigo-500"
                    }`}
                    style={{ width: `${percent}%` }}
                  />
                </div>
              </div>

              {/* Status quick change */}
              <div>
                <label className="label" htmlFor="drawer-status">
                  Update status
                </label>
                <select
                  id="drawer-status"
                  className="input"
                  value={detail.status}
                  disabled={busy}
                  onChange={(e) =>
                    void handleStatusChange(e.target.value as ApplicationStatus)
                  }
                >
                  {Object.entries(STATUS_LABEL).map(([val, label]) => (
                    <option key={val} value={val}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Metadata */}
              <dl className="grid grid-cols-2 gap-3 rounded-xl border border-slate-100 bg-slate-50/70 p-3.5 text-xs dark:border-white/10 dark:bg-white/[0.03]">
                <div>
                  <dt className="font-semibold text-slate-400 dark:text-zinc-500">
                    Employment
                  </dt>
                  <dd className="mt-0.5 font-medium text-[#1C1C1C] dark:text-zinc-200">
                    {detail.employmentType || "—"}
                  </dd>
                </div>
                <div>
                  <dt className="font-semibold text-slate-400 dark:text-zinc-500">
                    Salary
                  </dt>
                  <dd className="mt-0.5 font-medium text-[#1C1C1C] dark:text-zinc-200">
                    {detail.salary || "—"}
                  </dd>
                </div>
                <div>
                  <dt className="font-semibold text-slate-400 dark:text-zinc-500">
                    Last update
                  </dt>
                  <dd className="mt-0.5 font-medium text-[#1C1C1C] dark:text-zinc-200">
                    {formatDateTime(detail.lastStatusChangeAt)}
                  </dd>
                </div>
                <div>
                  <dt className="font-semibold text-slate-400 dark:text-zinc-500">
                    Posting
                  </dt>
                  <dd className="mt-0.5">
                    {detail.jobUrl ? (
                      <a
                        href={detail.jobUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                      >
                        Open link <ExternalLink className="h-3 w-3" />
                      </a>
                    ) : (
                      "—"
                    )}
                  </dd>
                </div>
              </dl>

              {detail.notes && (
                <div>
                  <p className="label">Notes</p>
                  <p className="whitespace-pre-wrap rounded-xl border border-slate-100 bg-slate-50/70 p-3 text-xs leading-relaxed text-slate-700 dark:border-white/10 dark:bg-white/[0.03] dark:text-zinc-300">
                    {detail.notes}
                  </p>
                </div>
              )}

              {/* History */}
              <div>
                <p className="label">Status timeline</p>
                <ol className="mt-2 space-y-3">
                  {detail.statusHistory.map((h, idx) => (
                    <li key={h.id} className="relative flex gap-2.5">
                      <div className="flex flex-col items-center">
                        <span
                          className={`mt-1 h-2 w-2 rounded-full ${
                            idx === 0
                              ? "bg-indigo-500 ring-4 ring-indigo-500/15"
                              : "bg-slate-300 dark:bg-zinc-600"
                          }`}
                        />
                        {idx < detail.statusHistory.length - 1 && (
                          <span className="mt-1 w-px flex-1 bg-slate-200 dark:bg-white/10" />
                        )}
                      </div>
                      <div className="pb-1">
                        <p className="text-xs font-semibold text-[#1C1C1C] dark:text-zinc-200">
                          {h.oldStatus
                            ? `${STATUS_LABEL[h.oldStatus]} → ${STATUS_LABEL[h.newStatus]}`
                            : STATUS_LABEL[h.newStatus]}
                        </p>
                        <p className="text-[11px] text-slate-400 dark:text-zinc-500">
                          {formatDateTime(h.changedAt)}
                        </p>
                        {h.note && (
                          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-zinc-400">
                            {h.note}
                          </p>
                        )}
                      </div>
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        {detail && (
          <div className="flex items-center justify-between gap-2 border-t border-slate-100 px-5 py-3.5 dark:border-white/10">
            <Link
              href={`/applications/${detail.id}/edit`}
              className="btn-secondary !px-3 !py-1.5 !text-xs"
            >
              <Pencil className="h-3.5 w-3.5" /> Edit
            </Link>
            <button
              type="button"
              onClick={() => void handleDelete()}
              disabled={busy}
              className="btn-danger !px-3 !py-1.5 !text-xs"
            >
              <Trash2 className="h-3.5 w-3.5" /> Delete
            </button>
          </div>
        )}
      </aside>
    </div>
  );
}
