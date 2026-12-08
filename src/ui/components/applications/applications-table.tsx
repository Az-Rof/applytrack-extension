import Link from "@/ui/navigation";
import { useRouter, useSearchParams } from "@/ui/navigation";
import { useEffect, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Maximize2,
  Minimize2,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import {
  STATUS_LABEL,
  STATUS_STYLE,
  progressPercent,
  type ApplicationStatus,
} from "@/applications/status";
import { JobFlagBadges } from "@/ui/components/ui/job-flag-badge";
import { ApplicationDrawer } from "@/ui/components/applications/application-drawer";
import { useToast } from "@/ui/components/ui/toaster";
import { cn, formatAppliedDate } from "@/ui/utils";
import {
  bulkApplications,
  changeApplicationStatus,
  type ApplicationSortField,
  type SortDirection,
} from "@/ui/data";

export type ApplicationTableRow = {
  id: string;
  jobTitle: string;
  companyName: string;
  platform: string;
  location: string | null;
  companyLocation?: string;
  employmentType?: string;
  salary?: string;
  jobUrl: string | null;
  appliedAt: string;
  appliedAtUnknown?: boolean;
  status: ApplicationStatus;
  source: "MANUAL" | "EXTENSION" | "IMPORT";
  jobClosed: boolean;
  jobFlag: string | null;
};

const SORTABLE_COLUMNS: {
  key: ApplicationSortField;
  label: string;
  className?: string;
}[] = [
  { key: "jobTitle", label: "Position" },
  { key: "platform", label: "Platform" },
  { key: "appliedAt", label: "Applied" },
  { key: "progress", label: "Progress" },
  { key: "status", label: "Status" },
];

const OPTIONAL_COLUMNS = [
  { key: "employmentType", label: "Employment type" },
  { key: "salary", label: "Salary" },
  { key: "companyLocation", label: "Company location" },
  { key: "source", label: "Added via" },
] as const;

function StageProgressBar({ status }: { status: ApplicationStatus }) {
  const pct = progressPercent(status);
  const segments = 4;
  const filled = Math.max(1, Math.round((pct / 100) * segments));
  const color =
    status === "REJECTED"
      ? "bg-rose-400"
      : status === "ACCEPTED" || status === "OFFER"
        ? "bg-emerald-500"
        : status === "WITHDRAWN"
          ? "bg-amber-400"
          : "bg-indigo-500";

  return (
    <div className="flex items-center gap-2" title={`${pct}% pipeline progress`}>
      <div className="flex w-20 gap-1">
        {Array.from({ length: segments }).map((_, i) => (
          <span
            key={i}
            className={cn(
              "h-1.5 flex-1 rounded-full",
              i < filled ? color : "bg-slate-200 dark:bg-white/10",
            )}
          />
        ))}
      </div>
      <span className="text-[11px] font-medium text-slate-400 tabular-nums dark:text-zinc-500">
        {pct}%
      </span>
    </div>
  );
}

export function ApplicationsTable({
  initialItems,
  total,
  page,
  pageSize,
  sortBy,
  sortDir,
}: {
  initialItems: ApplicationTableRow[];
  total: number;
  page: number;
  pageSize: number;
  sortBy: ApplicationSortField;
  sortDir: SortDirection;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const { toast } = useToast();

  const [rows, setRows] = useState<ApplicationTableRow[]>(initialItems);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [openSortMenu, setOpenSortMenu] = useState<ApplicationSortField | null>(
    null,
  );
  const [fullscreen, setFullscreen] = useState(false);
  const [showColumnChooser, setShowColumnChooser] = useState(false);
  const [visibleColumns, setVisibleColumns] = useState<string[]>([]);
  const [drawerId, setDrawerId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [rowBusyId, setRowBusyId] = useState<string | null>(null);

  useEffect(() => {
    setRows(initialItems);
    setSelectedIds(new Set());
  }, [initialItems]);

  useEffect(() => {
    if (!openSortMenu) return;
    const close = () => setOpenSortMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [openSortMenu]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const startIndex = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const endIndex = Math.min(total, (page - 1) * pageSize + rows.length);

  function setQuery(patch: Record<string, string | null>) {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    router.push(`/applications?${next.toString()}`);
  }

  function applySort(field: ApplicationSortField, dir: SortDirection) {
    setOpenSortMenu(null);
    setQuery({ sortBy: field, sortDir: dir, page: null });
  }

  function resetSort() {
    setOpenSortMenu(null);
    setQuery({ sortBy: null, sortDir: null, page: null });
  }

  function toggleAll() {
    if (selectedIds.size === rows.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(rows.map((r) => r.id)));
    }
  }

  function toggleOne(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function inlineStatusChange(id: string, nextStatus: ApplicationStatus) {
    const prevRow = rows.find((r) => r.id === id);
    if (!prevRow || prevRow.status === nextStatus) return;

    setRowBusyId(id);
    setRows((cur) =>
      cur.map((r) => (r.id === id ? { ...r, status: nextStatus } : r)),
    );
    try {
      await changeApplicationStatus(id, nextStatus);
      toast(`Status updated to ${STATUS_LABEL[nextStatus]}`);
      router.refresh();
    } catch {
      setRows((cur) =>
        cur.map((r) => (r.id === id ? { ...r, status: prevRow.status } : r)),
      );
      toast("Failed to update status", "error");
    } finally {
      setRowBusyId(null);
    }
  }

  async function handleBulkStatus(status: ApplicationStatus) {
    if (!selectedIds.size) return;
    setBulkBusy(true);
    try {
      const ids = [...selectedIds];
      const data = await bulkApplications({ action: "status", ids, status });
      setRows((cur) =>
        cur.map((r) => (selectedIds.has(r.id) ? { ...r, status } : r)),
      );
      setSelectedIds(new Set());
      toast(
        `Updated ${data.updated ?? ids.length} application${ids.length === 1 ? "" : "s"} to ${STATUS_LABEL[status]}`,
      );
      router.refresh();
    } catch {
      toast("Bulk status update failed", "error");
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleBulkDelete() {
    if (!selectedIds.size) return;
    const count = selectedIds.size;
    if (!confirm(`Delete ${count} selected application${count === 1 ? "" : "s"}?`)) {
      return;
    }
    setBulkBusy(true);
    try {
      const ids = [...selectedIds];
      await bulkApplications({ action: "delete", ids });
      setRows((cur) => cur.filter((r) => !selectedIds.has(r.id)));
      setSelectedIds(new Set());
      toast(`Deleted ${count} application${count === 1 ? "" : "s"}`);
      router.refresh();
    } catch {
      toast("Bulk delete failed", "error");
    } finally {
      setBulkBusy(false);
    }
  }

  const allSelected = rows.length > 0 && selectedIds.size === rows.length;

  return (
    <>
      <div
        className={cn(
          "card flex flex-col overflow-hidden transition-all",
          fullscreen &&
            "fixed inset-3 z-40 rounded-2xl shadow-2xl dark:bg-[#16171C]",
        )}
      >
        {/* Table Count & Controls Topbar (Data Table UI Kit style) */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 dark:border-white/10">
          <p className="text-xs text-slate-500 dark:text-zinc-400">
            Showing{" "}
            <span className="font-semibold text-[#1C1C1C] tabular-nums dark:text-white">
              {startIndex}–{endIndex}
            </span>{" "}
            from{" "}
            <span className="font-semibold text-[#1C1C1C] tabular-nums dark:text-white">
              {total}
            </span>{" "}
            results
          </p>

          <div className="flex items-center gap-2">
            {selectedIds.size > 0 && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-violet-200 bg-violet-50/80 px-2.5 py-1 text-xs dark:border-violet-500/30 dark:bg-violet-500/15">
                <span className="font-semibold text-violet-700 dark:text-violet-300">
                  {selectedIds.size} selected
                </span>
                <select
                  aria-label="Bulk change status"
                  disabled={bulkBusy}
                  defaultValue=""
                  onChange={(e) => {
                    if (e.target.value) {
                      void handleBulkStatus(e.target.value as ApplicationStatus);
                      e.target.value = "";
                    }
                  }}
                  className="rounded-lg border border-violet-200 bg-white px-2 py-0.5 text-xs font-medium text-slate-700 outline-none dark:border-white/10 dark:bg-[#16171C] dark:text-zinc-200"
                >
                  <option value="" disabled>
                    Set status…
                  </option>
                  {Object.entries(STATUS_LABEL).map(([val, label]) => (
                    <option key={val} value={val}>
                      {label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() => void handleBulkDelete()}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 font-semibold text-rose-600 hover:bg-rose-100/70 dark:text-rose-300 dark:hover:bg-rose-500/20"
                >
                  <Trash2 className="h-3 w-3" /> Delete
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="rounded p-0.5 text-slate-400 hover:text-slate-700 dark:text-zinc-400 dark:hover:text-zinc-200"
                  aria-label="Clear selection"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {fullscreen && (
              <div className="relative">
                <button
                  type="button"
                  aria-label="Choose table columns"
                  aria-expanded={showColumnChooser}
                  onClick={() => setShowColumnChooser((open) => !open)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 transition hover:bg-slate-50 dark:border-white/10 dark:bg-[#1E2028] dark:text-zinc-300 dark:hover:bg-white/10"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" /> Columns
                </button>
                {showColumnChooser && (
                  <div className="absolute right-0 top-full z-30 mt-2 w-52 rounded-xl border border-slate-200 bg-white p-2 shadow-xl dark:border-white/10 dark:bg-[#1C1E24]">
                    <p className="px-2 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400 dark:text-zinc-500">Show columns</p>
                    {OPTIONAL_COLUMNS.map((column) => (
                      <label key={column.key} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-slate-700 hover:bg-slate-50 dark:text-zinc-200 dark:hover:bg-white/5">
                        <input type="checkbox" checked={visibleColumns.includes(column.key)} onChange={(event) => setVisibleColumns((current) => event.target.checked ? [...current, column.key] : current.filter((key) => key !== column.key))} className="h-3.5 w-3.5 rounded accent-indigo-600" />
                        {column.label}
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}
            <button
              type="button"
              onClick={() => {
                setFullscreen((v) => !v);
                setShowColumnChooser(false);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 transition hover:bg-slate-50 dark:border-white/10 dark:bg-[#1E2028] dark:text-zinc-300 dark:hover:bg-white/10"
              title={fullscreen ? "Exit full screen" : "Full screen table"}
            >
              {fullscreen ? (
                <>
                  <Minimize2 className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Exit</span>
                </>
              ) : (
                <>
                  <Maximize2 className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Expand</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Table */}
        <div className="flex-1 overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/60 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:border-white/10 dark:bg-white/[0.02] dark:text-zinc-400">
                <th className="w-10 px-4 py-3">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={toggleAll}
                    aria-label="Select all rows"
                    className="h-3.5 w-3.5 rounded border-slate-300 accent-indigo-600 dark:border-white/20"
                  />
                </th>

                {SORTABLE_COLUMNS.slice(0, 3).map((col) => {
                  const isSorted = sortBy === col.key;
                  return (
                    <th
                      key={col.key}
                      className={cn(
                        "relative px-4 py-3 select-none",
                        isSorted &&
                          "border-t-2 border-t-violet-500 bg-[var(--table-sort-bg)] text-violet-700 dark:text-violet-300",
                      )}
                    >
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpenSortMenu((cur) =>
                            cur === col.key ? null : col.key,
                          );
                        }}
                        className="inline-flex items-center gap-1.5 font-semibold uppercase tracking-wider hover:text-[#1C1C1C] dark:hover:text-white"
                      >
                        <span>{col.label}</span>
                        {isSorted ? (
                          sortDir === "asc" ? (
                            <ArrowUp className="h-3.5 w-3.5" />
                          ) : (
                            <ArrowDown className="h-3.5 w-3.5" />
                          )
                        ) : (
                          <ArrowUpDown className="h-3 w-3 opacity-45" />
                        )}
                      </button>

                      {openSortMenu === col.key && (
                        <div
                          onClick={(e) => e.stopPropagation()}
                          className="absolute left-3 top-full z-20 mt-1 w-40 overflow-hidden rounded-xl border border-slate-200 bg-white p-1 text-xs font-medium normal-case tracking-normal text-slate-700 shadow-lg dark:border-white/10 dark:bg-[#1C1E24] dark:text-zinc-200"
                        >
                          <button
                            type="button"
                            onClick={() => applySort(col.key, "asc")}
                            className={cn(
                              "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-white/5",
                              isSorted &&
                                sortDir === "asc" &&
                                "bg-violet-50 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300",
                            )}
                          >
                            <ArrowUp className="h-3.5 w-3.5" /> Ascending
                          </button>
                          <button
                            type="button"
                            onClick={() => applySort(col.key, "desc")}
                            className={cn(
                              "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-white/5",
                              isSorted &&
                                sortDir === "desc" &&
                                "bg-violet-50 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300",
                            )}
                          >
                            <ArrowDown className="h-3.5 w-3.5" /> Descending
                          </button>
                          {isSorted && (
                            <button
                              type="button"
                              onClick={resetSort}
                              className="mt-0.5 flex w-full items-center gap-2 border-t border-slate-100 px-2.5 py-1.5 text-left text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:border-white/10 dark:text-zinc-500 dark:hover:bg-white/5"
                            >
                              Reset sort
                            </button>
                          )}
                        </div>
                      )}
                    </th>
                  );
                })}

                <th scope="col" className="px-4 py-3">Location</th>
                {fullscreen && visibleColumns.includes("employmentType") && <th className="px-4 py-3">Employment type</th>}
                {fullscreen && visibleColumns.includes("salary") && <th className="px-4 py-3">Salary</th>}
                {fullscreen && visibleColumns.includes("companyLocation") && <th className="px-4 py-3">Company location</th>}
                {fullscreen && visibleColumns.includes("source") && <th className="px-4 py-3">Added via</th>}
                {(() => {
                  const col = SORTABLE_COLUMNS.find((item) => item.key === "progress")!;
                  const isSorted = sortBy === col.key;
                  return (
                    <th className={cn("hidden relative px-4 py-3 select-none lg:table-cell", isSorted && "border-t-2 border-t-violet-500 bg-[var(--table-sort-bg)] text-violet-700 dark:text-violet-300")}>
                      <button type="button" onClick={(e) => { e.stopPropagation(); setOpenSortMenu((cur) => cur === col.key ? null : col.key); }} className="inline-flex items-center gap-1.5 font-semibold uppercase tracking-wider hover:text-[#1C1C1C] dark:hover:text-white">
                        Progress {isSorted ? (sortDir === "asc" ? <ArrowUp className="h-3.5 w-3.5" /> : <ArrowDown className="h-3.5 w-3.5" />) : <ArrowUpDown className="h-3 w-3 opacity-45" />}
                      </button>
                      {openSortMenu === col.key && <div onClick={(e) => e.stopPropagation()} className="absolute left-3 top-full z-20 mt-1 w-40 overflow-hidden rounded-xl border border-slate-200 bg-white p-1 text-xs font-medium normal-case tracking-normal text-slate-700 shadow-lg dark:border-white/10 dark:bg-[#1C1E24] dark:text-zinc-200">
                        <button type="button" onClick={() => applySort(col.key, "asc")} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-white/5"><ArrowUp className="h-3.5 w-3.5" /> Ascending</button>
                        <button type="button" onClick={() => applySort(col.key, "desc")} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-white/5"><ArrowDown className="h-3.5 w-3.5" /> Descending</button>
                        {isSorted && <button type="button" onClick={resetSort} className="mt-0.5 flex w-full items-center gap-2 border-t border-slate-100 px-2.5 py-1.5 text-left text-slate-400 hover:bg-slate-100 dark:border-white/10 dark:text-zinc-500 dark:hover:bg-white/5">Reset sort</button>}
                      </div>}
                    </th>
                  );
                })()}

                {/* Status Sortable Header */}
                {(() => {
                  const col = SORTABLE_COLUMNS.find((item) => item.key === "status")!;
                  const isSorted = sortBy === col.key;
                  return (
                    <th
                      className={cn(
                        "relative px-4 py-3 select-none",
                        isSorted &&
                          "border-t-2 border-t-violet-500 bg-[var(--table-sort-bg)] text-violet-700 dark:text-violet-300",
                      )}
                    >
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpenSortMenu((cur) =>
                            cur === col.key ? null : col.key,
                          );
                        }}
                        className="inline-flex items-center gap-1.5 font-semibold uppercase tracking-wider hover:text-[#1C1C1C] dark:hover:text-white"
                      >
                        <span>{col.label}</span>
                        {isSorted ? (
                          sortDir === "asc" ? (
                            <ArrowUp className="h-3.5 w-3.5" />
                          ) : (
                            <ArrowDown className="h-3.5 w-3.5" />
                          )
                        ) : (
                          <ArrowUpDown className="h-3 w-3 opacity-45" />
                        )}
                      </button>

                      {openSortMenu === col.key && (
                        <div
                          onClick={(e) => e.stopPropagation()}
                          className="absolute left-3 top-full z-20 mt-1 w-40 overflow-hidden rounded-xl border border-slate-200 bg-white p-1 text-xs font-medium normal-case tracking-normal text-slate-700 shadow-lg dark:border-white/10 dark:bg-[#1C1E24] dark:text-zinc-200"
                        >
                          <button
                            type="button"
                            onClick={() => applySort(col.key, "asc")}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-white/5"
                          >
                            <ArrowUp className="h-3.5 w-3.5" /> Ascending
                          </button>
                          <button
                            type="button"
                            onClick={() => applySort(col.key, "desc")}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-white/5"
                          >
                            <ArrowDown className="h-3.5 w-3.5" /> Descending
                          </button>
                          {isSorted && (
                            <button
                              type="button"
                              onClick={resetSort}
                              className="mt-0.5 flex w-full items-center gap-2 border-t border-slate-100 px-2.5 py-1.5 text-left text-slate-400 hover:bg-slate-100 dark:border-white/10 dark:text-zinc-500 dark:hover:bg-white/5"
                            >
                              Reset sort
                            </button>
                          )}
                        </div>
                      )}
                    </th>
                  );
                })()}

                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
              {rows.map((app) => {
                const isSelected = selectedIds.has(app.id);
                return (
                  <tr
                    key={app.id}
                    onClick={() => setDrawerId(app.id)}
                    className={cn(
                      "cursor-pointer transition hover:bg-slate-50/90 dark:hover:bg-white/[0.03]",
                      isSelected && "bg-violet-50/50 dark:bg-violet-500/10",
                    )}
                  >
                    <td
                      className="px-4 py-3"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleOne(app.id)}
                        aria-label={`Select ${app.jobTitle}`}
                        className="h-3.5 w-3.5 rounded border-slate-300 accent-indigo-600 dark:border-white/20"
                      />
                    </td>

                    <td
                      className={cn(
                        "max-w-[280px] px-4 py-3",
                        sortBy === "jobTitle" && "bg-[var(--table-sort-bg)]",
                      )}
                    >
                      <p className="truncate font-semibold text-[#1C1C1C] dark:text-zinc-100">
                        {app.jobTitle}
                      </p>
                      <p className="truncate text-xs text-slate-500 dark:text-zinc-400">
                        {app.companyName}
                        {app.source === "EXTENSION" && (
                          <span className="ml-1.5 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
                            AUTO
                          </span>
                        )}
                      </p>
                    </td>

                    <td
                      className={cn(
                        "px-4 py-3 text-xs font-medium text-slate-600 dark:text-zinc-300",
                        sortBy === "platform" && "bg-[var(--table-sort-bg)]",
                      )}
                    >
                      <span className="inline-flex rounded-lg bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:bg-white/10 dark:text-zinc-200">
                        {app.platform}
                      </span>
                    </td>

                    <td
                      className={cn(
                        "px-4 py-3 text-xs text-slate-500 tabular-nums dark:text-zinc-400",
                        sortBy === "appliedAt" && "bg-[var(--table-sort-bg)]",
                      )}
                    >
                      {formatAppliedDate(app)}
                    </td>

                    <td className="px-4 py-3 text-xs text-slate-600 dark:text-zinc-300">
                      {app.location || (app.companyLocation ? `Company: ${app.companyLocation}` : "—")}
                    </td>

                    {fullscreen && visibleColumns.includes("employmentType") && <td className="px-4 py-3 text-xs text-slate-600 dark:text-zinc-300">{app.employmentType || "—"}</td>}
                    {fullscreen && visibleColumns.includes("salary") && <td className="px-4 py-3 text-xs text-slate-600 dark:text-zinc-300">{app.salary || "—"}</td>}
                    {fullscreen && visibleColumns.includes("companyLocation") && <td className="px-4 py-3 text-xs text-slate-600 dark:text-zinc-300">{app.companyLocation || "—"}</td>}
                    {fullscreen && visibleColumns.includes("source") && <td className="px-4 py-3 text-xs text-slate-600 dark:text-zinc-300">{app.source}</td>}

                    <td className="hidden px-4 py-3 lg:table-cell">
                      <StageProgressBar status={app.status} />
                    </td>

                    <td
                      className={cn(
                        "px-4 py-3",
                        sortBy === "status" && "bg-[var(--table-sort-bg)]",
                      )}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <select
                          aria-label={`Status for ${app.jobTitle}`}
                          value={app.status}
                          disabled={rowBusyId === app.id}
                          onChange={(e) =>
                            void inlineStatusChange(
                              app.id,
                              e.target.value as ApplicationStatus,
                            )
                          }
                          className={cn(
                            "cursor-pointer rounded-full border-0 px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset outline-none transition",
                            STATUS_STYLE[app.status],
                          )}
                        >
                          {Object.entries(STATUS_LABEL).map(([val, label]) => (
                            <option
                              key={val}
                              value={val}
                              className="bg-white text-slate-900 dark:bg-[#1C1E24] dark:text-zinc-100"
                            >
                              {label}
                            </option>
                          ))}
                        </select>
                        <JobFlagBadges
                          jobClosed={app.jobClosed}
                          jobFlag={app.jobFlag}
                        />
                      </div>
                    </td>

                    <td
                      className="px-4 py-3 text-right"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-1">
                        <Link
                          href={`/applications/${app.id}`}
                          className="rounded-lg px-2 py-1 text-xs font-medium text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-500/10"
                        >
                          Detail
                        </Link>
                        {app.jobUrl && (
                          <a
                            href={app.jobUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Open job posting for ${app.jobTitle}`}
                            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-indigo-600 dark:text-zinc-500 dark:hover:bg-white/10 dark:hover:text-indigo-400"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-xs dark:border-white/10">
            <span className="text-slate-500 dark:text-zinc-400">
              Page {page} of {totalPages}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setQuery({ page: String(page - 1) })}
                className="btn-secondary !px-2.5 !py-1 !text-xs"
              >
                <ChevronLeft className="h-3.5 w-3.5" /> Prev
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setQuery({ page: String(page + 1) })}
                className="btn-secondary !px-2.5 !py-1 !text-xs"
              >
                Next <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      <ApplicationDrawer
        applicationId={drawerId}
        onClose={() => setDrawerId(null)}
        onStatusChanged={(id, status) => {
          setRows((cur) =>
            cur.map((r) => (r.id === id ? { ...r, status } : r)),
          );
          router.refresh();
        }}
        onDeleted={(id) => {
          setRows((cur) => cur.filter((r) => r.id !== id));
          router.refresh();
        }}
      />
    </>
  );
}
