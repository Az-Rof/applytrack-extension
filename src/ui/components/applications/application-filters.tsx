import { useRouter, useSearchParams } from "@/ui/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";
import { Filter, Search, X } from "lucide-react";
import { PLATFORMS, STATUS_LABEL } from "@/applications/status";
import { cn } from "@/ui/utils";

export function ApplicationFilters() {
  const router = useRouter();
  const params = useSearchParams();
  const [isPending, startTransition] = useTransition();
  const [q, setQ] = useState(params.get("q") ?? "");
  const [showDates, setShowDates] = useState(
    Boolean(params.get("from") || params.get("to")),
  );

  useEffect(() => {
    setQ(params.get("q") ?? "");
  }, [params]);

  const update = useCallback(
    (patch: Record<string, string | null>) => {
      const next = new URLSearchParams(params.toString());
      for (const [key, value] of Object.entries(patch)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      // Reset to page 1 whenever filters change
      next.delete("page");
      startTransition(() => router.push(`/applications?${next.toString()}`));
    },
    [params, router],
  );

  const activePlatform = params.get("platform") ?? "";
  const activeStatus = params.get("status") ?? "";
  const activeFrom = params.get("from") ?? "";
  const activeTo = params.get("to") ?? "";
  const hasFilters = Boolean(
    params.get("q") || activePlatform || activeStatus || activeFrom || activeTo,
  );

  return (
    <div className="mb-4 space-y-2.5">
      <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center">
        {/* Search */}
        <form
          className="relative flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            update({ q: q.trim() || null });
          }}
        >
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400 dark:text-zinc-500" />
          <input
            className="input !pl-10 !pr-8"
            placeholder="Search job title, company, or location…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {q && (
            <button
              type="button"
              onClick={() => {
                setQ("");
                update({ q: null });
              }}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-600 dark:text-zinc-500 dark:hover:text-zinc-300"
              aria-label="Clear search"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </form>

        {/* Embedded Filter Chips */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-zinc-400">
            <Filter className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Filter:</span>
          </div>

          <select
            aria-label="Filter by platform"
            className={cn(
              "input !w-auto !py-1.5 !text-xs font-medium",
              activePlatform &&
                "!border-violet-400 !bg-violet-50/70 !text-violet-700 dark:!border-violet-500/40 dark:!bg-violet-500/15 dark:!text-violet-300",
            )}
            value={activePlatform}
            onChange={(e) => update({ platform: e.target.value || null })}
          >
            <option value="">All platforms</option>
            {PLATFORMS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by status"
            className={cn(
              "input !w-auto !py-1.5 !text-xs font-medium",
              activeStatus &&
                "!border-violet-400 !bg-violet-50/70 !text-violet-700 dark:!border-violet-500/40 dark:!bg-violet-500/15 dark:!text-violet-300",
            )}
            value={activeStatus}
            onChange={(e) => update({ status: e.target.value || null })}
          >
            <option value="">All statuses</option>
            {Object.entries(STATUS_LABEL).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setShowDates((v) => !v)}
            className={cn(
              "rounded-xl border px-3 py-1.5 text-xs font-medium transition",
              showDates || activeFrom || activeTo
                ? "border-violet-400 bg-violet-50/70 text-violet-700 dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-300"
                : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:bg-[#16171C] dark:text-zinc-300 dark:hover:bg-white/5",
            )}
          >
            + Date range
          </button>

          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setQ("");
                update({
                  q: null,
                  platform: null,
                  status: null,
                  from: null,
                  to: null,
                });
              }}
              className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:text-zinc-400 dark:hover:bg-white/5 dark:hover:text-zinc-200"
            >
              <X className="h-3.5 w-3.5" />
              Clear
            </button>
          )}

          {isPending && (
            <span className="text-xs text-slate-400 dark:text-zinc-500">
              Updating…
            </span>
          )}
        </div>
      </div>

      {showDates && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200/80 bg-white px-3 py-2 dark:border-white/10 dark:bg-[#16171C]">
          <span className="text-xs font-medium text-slate-500 dark:text-zinc-400">
            Applied between:
          </span>
          <input
            type="date"
            className="input !w-auto !py-1 !text-xs"
            value={activeFrom}
            onChange={(e) => update({ from: e.target.value || null })}
            aria-label="From date"
          />
          <span className="text-xs text-slate-400">→</span>
          <input
            type="date"
            className="input !w-auto !py-1 !text-xs"
            value={activeTo}
            onChange={(e) => update({ to: e.target.value || null })}
            aria-label="To date"
          />
        </div>
      )}
    </div>
  );
}
