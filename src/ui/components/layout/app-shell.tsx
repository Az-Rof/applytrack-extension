import { applyAutoStatusRule, generateFollowUpReminders, listApplications, listReminders } from "@/ui/data";
import Link from "@/ui/navigation";
import { usePathname } from "@/ui/navigation";
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import {
  Bell,
  CalendarClock,
  ChevronRight,
  Menu,
  Moon,
  PanelLeft,
  PanelRight,
  Plus,
  Search,
  Sun,
  X,
} from "lucide-react";
import { useTheme } from "@/ui/components/theme/theme-provider";
import {
  MobileSidebarDrawer,
  Sidebar,
} from "@/ui/components/layout/sidebar";
import { QuickSearchModal } from "@/ui/components/layout/quick-search";
import { STATUS_LABEL, type ApplicationStatus } from "@/applications/status";
import { cn, formatDate } from "@/ui/utils";

type RailReminder = {
  id: string;
  dueAt: string;
  status: string;
  application: {
    id: string;
    jobTitle: string;
    companyName: string;
    platform: string;
  };
};

type RailActivity = {
  id: string;
  jobTitle: string;
  companyName: string;
  platform: string;
  status: ApplicationStatus;
  lastStatusChangeAt: Date;
};

const SIDEBAR_STORAGE_KEY = "applytrack-sidebar-collapsed";

const ROUTE_LABELS: Record<string, string> = {
  "/": "Overview",
  "/applications": "Applications",
  "/applications/new": "New Application",
  "/cv-editor": "CV Editor",
  "/analytics": "Analytics",
  "/insights": "Insights",
  "/reminders": "Reminders",
  "/sync": "Sync Hub",
  "/ai-settings": "AI Settings",
  "/settings": "Local settings",
};

type RightRailContextValue = {
  setRightRailContent: (node: ReactNode | null) => void;
};

const RightRailContext = createContext<RightRailContextValue>({
  setRightRailContent: () => {},
});

export function useRightRail() {
  return useContext(RightRailContext);
}

function getBreadcrumb(pathname: string): { label: string; sub?: string } {
  if (ROUTE_LABELS[pathname]) return { label: ROUTE_LABELS[pathname] };
  if (/^\/applications\/[^/]+\/edit$/.test(pathname)) {
    return { label: "Applications", sub: "Edit" };
  }
  if (/^\/applications\/[^/]+$/.test(pathname)) {
    return { label: "Applications", sub: "Detail" };
  }
  return { label: "Overview" };
}

const DOT_COLOR: Partial<Record<ApplicationStatus, string>> = {
  CLICKED_APPLY: "bg-amber-400",
  APPLIED: "bg-slate-400",
  HR_SCREENING: "bg-sky-400",
  INTERVIEW: "bg-indigo-500",
  TECHNICAL_TEST: "bg-violet-500",
  USER_INTERVIEW: "bg-fuchsia-500",
  OFFER: "bg-emerald-500",
  ACCEPTED: "bg-green-500",
  REJECTED: "bg-rose-500",
  WITHDRAWN: "bg-amber-500",
  NO_INFO: "bg-zinc-500",
};

function RightRailBody({
  reminders,
  activities,
  onNavigate,
}: {
  reminders: RailReminder[];
  activities: RailActivity[];
  onNavigate?: () => void;
}) {
  return (
    <div className="space-y-6">
      <div>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-xs font-semibold text-[#1C1C1C] dark:text-white">
            Reminders
          </h2>
          <Link
            href="/reminders"
            onClick={onNavigate}
            className="text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
          >
            View all
          </Link>
        </div>
        {reminders.length === 0 ? (
          <p className="rounded-xl bg-slate-50 px-3 py-3 text-xs text-slate-500 dark:bg-white/5 dark:text-zinc-400">
            No pending follow-ups. You&apos;re all caught up.
          </p>
        ) : (
          <ul className="space-y-2">
            {reminders.slice(0, 4).map((r) => (
              <li key={r.id}>
                <Link
                  href={`/applications/${r.application.id}`}
                  onClick={onNavigate}
                  className="flex items-start gap-2.5 rounded-xl p-2 transition hover:bg-slate-50 dark:hover:bg-white/5"
                >
                  <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-sky-50 text-sky-600 dark:bg-sky-500/15 dark:text-sky-300">
                    <CalendarClock className="h-3.5 w-3.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-medium text-[#1C1C1C] dark:text-zinc-100">
                      {r.application.jobTitle}
                    </p>
                    <p className="truncate text-[11px] text-slate-500 dark:text-zinc-400">
                      {r.application.companyName} · Due {formatDate(r.dueAt)}
                    </p>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-xs font-semibold text-[#1C1C1C] dark:text-white">
            Recent Activities
          </h2>
          <Link
            href="/applications"
            onClick={onNavigate}
            className="text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
          >
            All jobs
          </Link>
        </div>
        {activities.length === 0 ? (
          <p className="rounded-xl bg-slate-50 px-3 py-3 text-xs text-slate-500 dark:bg-white/5 dark:text-zinc-400">
            No recent activity yet.
          </p>
        ) : (
          <ul className="space-y-2">
            {activities.slice(0, 5).map((a) => (
              <li key={a.id}>
                <Link
                  href={`/applications/${a.id}`}
                  onClick={onNavigate}
                  className="flex items-start gap-2.5 rounded-xl p-2 transition hover:bg-slate-50 dark:hover:bg-white/5"
                >
                  <span
                    className={cn(
                      "mt-1.5 h-2 w-2 shrink-0 rounded-full",
                      DOT_COLOR[a.status] ?? "bg-slate-400",
                    )}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-medium text-[#1C1C1C] dark:text-zinc-100">
                      {a.jobTitle}
                    </p>
                    <p className="truncate text-[11px] text-slate-500 dark:text-zinc-400">
                      {STATUS_LABEL[a.status]} · {a.companyName}
                    </p>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export function AppShell({
  children,
  dataRevision,
}: {
  children: React.ReactNode;
  dataRevision?: number;
}) {
  const pathname = usePathname();
  const { theme, toggleTheme } = useTheme();

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [rightRailOpen, setRightRailOpen] = useState(pathname === "/");
  const [rightRailContent, setRightRailContent] = useState<ReactNode | null>(null);
  const [reminders, setReminders] = useState<RailReminder[]>([]);
  const [activities, setActivities] = useState<RailActivity[]>([]);

  // Restore persisted sidebar collapse preference
  useEffect(() => {
    try {
      const saved = localStorage.getItem(SIDEBAR_STORAGE_KEY);
      if (saved === "1") setSidebarCollapsed(true);
    } catch {
      /* ignore */
    }
  }, []);

  // Auto-adapt right rail default visibility per route: open on Dashboard, closed elsewhere
  useEffect(() => {
    setRightRailContent(null);
    setRightRailOpen(pathname === "/");
  }, [pathname]);

  const showRightRail = rightRailOpen || Boolean(rightRailContent);

  // Global Cmd+K / Ctrl+K shortcut for Quick Search
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Load reminder and application activity from the local vault
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        await generateFollowUpReminders();
        await applyAutoStatusRule();
        const [items, { items: recent }] = await Promise.all([listReminders(), listApplications({ take: 5 })]);
        if (!active) return;
        setReminders(items.filter((item) => item.status === "PENDING"));
        setActivities(recent);
      } catch {
        // The dashboard handles locking and refreshes once the vault opens.
      }
    })();
    return () => {
      active = false;
    };
  }, [pathname, dataRevision]);

  const toggleSidebar = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const breadcrumb = getBreadcrumb(pathname);

  const railValue = useMemo(() => ({ setRightRailContent }), []);

  return (
    <RightRailContext.Provider value={railValue}>
    <div className="flex min-h-screen">
      <Sidebar
        collapsed={sidebarCollapsed}
        pendingReminders={reminders.length}
      />

      <MobileSidebarDrawer
        open={mobileMenuOpen}
        onClose={() => setMobileMenuOpen(false)}
        pendingReminders={reminders.length}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Sticky Snow Top Header */}
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-slate-200/80 bg-white/90 px-4 backdrop-blur-md lg:px-6 dark:border-white/10 dark:bg-[#111216]/90">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-[#1C1C1C] md:hidden dark:text-zinc-400 dark:hover:bg-white/5 dark:hover:text-white"
              aria-label="Open navigation menu"
            >
              <Menu className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={toggleSidebar}
              className="hidden rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-[#1C1C1C] md:inline-flex dark:text-zinc-400 dark:hover:bg-white/5 dark:hover:text-white"
              aria-label="Toggle sidebar"
              title="Toggle sidebar"
            >
              <PanelLeft className="h-4 w-4" />
            </button>

            <nav
              aria-label="Breadcrumb"
              className="flex min-w-0 items-center gap-1.5 text-xs"
            >
              <Link
                href="/"
                className="hidden text-slate-400 hover:text-slate-700 sm:inline dark:text-zinc-500 dark:hover:text-zinc-300"
              >
                ApplyTrack
              </Link>
              <ChevronRight className="hidden h-3.5 w-3.5 text-slate-300 sm:inline dark:text-zinc-600" />
              <span className="truncate font-medium text-[#1C1C1C] dark:text-zinc-100">
                {breadcrumb.label}
              </span>
              {breadcrumb.sub && (
                <>
                  <ChevronRight className="h-3.5 w-3.5 text-slate-300 dark:text-zinc-600" />
                  <span className="truncate text-slate-500 dark:text-zinc-400">
                    {breadcrumb.sub}
                  </span>
                </>
              )}
            </nav>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              className="flex items-center gap-2 rounded-xl border border-slate-200/90 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-500 transition hover:border-slate-300 hover:bg-slate-100 dark:border-white/10 dark:bg-white/5 dark:text-zinc-400 dark:hover:border-white/20 dark:hover:bg-white/10"
              aria-label="Quick search"
            >
              <Search className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Search</span>
              <kbd className="hidden rounded bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-400 ring-1 ring-slate-200/80 sm:inline dark:bg-[#16171C] dark:text-zinc-500 dark:ring-white/10">
                ⌘K
              </kbd>
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              className="rounded-xl p-2 text-slate-500 transition hover:bg-slate-100 hover:text-[#1C1C1C] dark:text-zinc-400 dark:hover:bg-white/5 dark:hover:text-white"
              aria-label="Toggle color theme"
              title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            >
              {theme === "dark" ? (
                <Sun className="h-4 w-4 text-amber-400" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setRightRailOpen((v) => !v)}
              className={cn(
                "relative rounded-xl p-2 transition",
                rightRailOpen
                  ? "bg-slate-100 text-[#1C1C1C] dark:bg-white/10 dark:text-white"
                  : "text-slate-500 hover:bg-slate-100 hover:text-[#1C1C1C] dark:text-zinc-400 dark:hover:bg-white/5 dark:hover:text-white",
              )}
              aria-label="Toggle notifications and activity panel"
              title="Notifications & activity"
            >
              <Bell className="h-4 w-4" />
              {reminders.length > 0 && (
                <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-rose-500 ring-2 ring-white dark:ring-[#111216]" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setRightRailOpen((v) => !v)}
              className="hidden rounded-xl p-2 text-slate-500 transition hover:bg-slate-100 hover:text-[#1C1C1C] xl:inline-flex dark:text-zinc-400 dark:hover:bg-white/5 dark:hover:text-white"
              aria-label="Toggle right rail"
              title="Toggle right panel"
            >
              <PanelRight className="h-4 w-4" />
            </button>

            <Link
              href="/applications/new"
              className="btn-primary !px-3 !py-1.5 !text-xs"
            >
              <Plus className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Add Application</span>
              <span className="sm:hidden">Add</span>
            </Link>
          </div>
        </header>

        <div className="flex min-w-0 flex-1">
          <main className="min-w-0 flex-1 overflow-x-hidden">
            <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
              {children}
            </div>
          </main>

          {/* Desktop Adaptive Right Rail */}
          {showRightRail && (
            <aside className={cn(
              "sticky top-14 hidden h-[calc(100vh-3.5rem)] shrink-0 overflow-y-auto border-l border-slate-200/80 bg-white px-4 py-5 xl:block dark:border-white/10 dark:bg-[#111216]",
              rightRailContent ? "w-96" : "w-72",
            )}>
              {rightRailContent ?? <RightRailBody reminders={reminders} activities={activities} />}
            </aside>
          )}
        </div>
      </div>

      {/* Mobile / Tablet Slide-over Right Rail */}
      {showRightRail && (
        <div
          className="fixed inset-0 z-50 flex justify-end xl:hidden"
          role="dialog"
          aria-modal="true"
          aria-label={rightRailContent ? "AI CV Editor" : "Reminders and recent activity"}
        >
          <div
            className="fixed inset-0 bg-black/40 backdrop-blur-[1px]"
            onClick={() => { setRightRailOpen(false); setRightRailContent(null); }}
          />
          <aside className="relative z-10 h-full w-96 max-w-[90vw] overflow-y-auto border-l border-slate-200 bg-white px-4 py-5 shadow-xl dark:border-white/10 dark:bg-[#111216]">
            {!rightRailContent && (
              <div className="mb-4 flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-400 dark:text-zinc-500">
                  Activity Feed
                </span>
                <button
                  type="button"
                  onClick={() => setRightRailOpen(false)}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:text-zinc-400 dark:hover:bg-white/5"
                  aria-label="Close activity panel"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}
            {rightRailContent ?? (
              <RightRailBody
                reminders={reminders}
                activities={activities}
                onNavigate={() => setRightRailOpen(false)}
              />
            )}
          </aside>
        </div>
      )}

      <QuickSearchModal open={searchOpen} onClose={() => setSearchOpen(false)} />
    </div>
    </RightRailContext.Provider>
  );
}
