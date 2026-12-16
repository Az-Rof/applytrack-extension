import { request } from "@/ui/data";
import Link from "@/ui/navigation";
import { usePathname } from "@/ui/navigation";
import {
  BarChart3,
  Bell,
  BriefcaseBusiness,
  FileText,
  HeartHandshake,
  LayoutDashboard,
  Lightbulb,
  LogOut,
  RefreshCw,
  Settings,
  Sparkles,
  X,
} from "lucide-react";
import { cn } from "@/ui/utils";

const NAV_GROUPS = [
  {
    label: "Overview",
    items: [
      { href: "/", label: "Dashboard", icon: LayoutDashboard, exact: true },
      { href: "/analytics", label: "Analytics", icon: BarChart3 },
      { href: "/insights", label: "Insights", icon: Lightbulb },
    ],
  },
  {
    label: "Workspace",
    items: [
      { href: "/applications", label: "Applications", icon: BriefcaseBusiness },
      { href: "/cv-editor", label: "CV Editor", icon: FileText },
      { href: "/reminders", label: "Reminders", icon: Bell },
      { href: "/sync", label: "Sync Hub", icon: RefreshCw },
      { href: "/ai-settings", label: "AI Settings", icon: Sparkles },
    ],
  },
];

export function SidebarContent({
  collapsed = false,
  pendingReminders = 0,
  onNavigate,
}: {
  collapsed?: boolean;
  pendingReminders?: number;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();

  async function lock() {
    await request("lock");
    onNavigate?.();
  }

  return (
    <div className="flex h-full flex-col">
      {/* Brand */}
      <Link
        href="/"
        onClick={onNavigate}
        className={cn(
          "mb-6 flex items-center gap-2.5 px-2 pt-1",
          collapsed && "justify-center px-0",
        )}
      >
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#1C1C1C] text-xs font-bold text-white dark:bg-indigo-500">
          AT
        </span>
        {!collapsed && (
          <span className="text-[15px] font-bold tracking-tight text-[#1C1C1C] dark:text-white">
            ApplyTrack
          </span>
        )}
      </Link>

      {/* Navigation groups */}
      <nav className="flex flex-1 flex-col gap-5 overflow-y-auto">
        {NAV_GROUPS.map((group) => (
          <div key={group.label}>
            {!collapsed && (
              <p className="mb-1.5 px-2.5 text-[11px] font-medium text-slate-400 dark:text-zinc-500">
                {group.label}
              </p>
            )}
            <div className="flex flex-col gap-0.5">
              {group.items.map((item) => {
                const active = item.exact
                  ? pathname === item.href
                  : pathname.startsWith(item.href);
                const Icon = item.icon;
                const showBadge = item.href === "/reminders" && pendingReminders > 0;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={onNavigate}
                    title={collapsed ? item.label : undefined}
                    className={cn(
                      "group relative flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-[13px] font-medium transition",
                      collapsed && "justify-center px-2",
                      active
                        ? "bg-slate-100 text-[#1C1C1C] dark:bg-white/10 dark:text-white"
                        : "text-slate-600 hover:bg-slate-100/70 hover:text-[#1C1C1C] dark:text-zinc-400 dark:hover:bg-white/5 dark:hover:text-zinc-100",
                    )}
                  >
                    {active && !collapsed && (
                      <span className="absolute left-0 top-1/2 h-4 w-1 -translate-y-1/2 rounded-r-full bg-[#1C1C1C] dark:bg-indigo-400" />
                    )}
                    <Icon className="h-[17px] w-[17px] shrink-0" />
                    {!collapsed && (
                      <span className="flex-1 truncate">{item.label}</span>
                    )}
                    {showBadge && !collapsed && (
                      <span className="rounded-full bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-rose-600 dark:text-rose-300">
                        {pendingReminders}
                      </span>
                    )}
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* Local settings and lock */}
      {/*Don't Modify this, because I'm still unemployed..... I need money hehe.... */}
      <a
        href="https://trakteer.id/rovuid"
        target="_blank"
        rel="noopener noreferrer"
        title={collapsed ? "Support on Trakteer" : undefined}
        className={cn(
          "flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-[13px] font-medium text-[#432DD7] transition hover:bg-[#432DD7]/5 dark:text-violet-300 dark:hover:bg-[#432DD7]/15",
          collapsed && "justify-center px-2",
        )}
      >
        <HeartHandshake className="h-[17px] w-[17px] shrink-0" aria-hidden="true" />
        {!collapsed && <span>Support / Donation</span>}
      </a>

      <div className="mt-4 border-t border-slate-200/70 pt-3 dark:border-white/10">
          <Link href="/settings" onClick={onNavigate} title={collapsed ? "Local settings" : undefined}
            aria-current={pathname === "/settings" ? "page" : undefined}
            className={cn(
              "flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-[13px] font-medium text-slate-500 hover:bg-slate-100 dark:text-zinc-400 dark:hover:bg-white/5",
              collapsed && "justify-center px-2",
              pathname === "/settings" && "bg-slate-100 text-[#1C1C1C] dark:bg-white/10 dark:text-white",
            )}>
            <Settings className="h-[17px] w-[17px] shrink-0" aria-hidden="true" />
            {!collapsed && <span>Local settings</span>}
          </Link>
        <button
          type="button"
          onClick={() => void lock()}
          title={collapsed ? ("Lock ApplyTrack") : undefined}
          className={cn(
            "flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-[13px] font-medium text-slate-500 transition hover:bg-slate-100 hover:text-[#1C1C1C] dark:text-zinc-400 dark:hover:bg-white/5 dark:hover:text-zinc-100",
            collapsed && "justify-center px-2",
          )}
        >
          <LogOut className="h-[17px] w-[17px] shrink-0" />
          {!collapsed && <span>Lock ApplyTrack</span>}
        </button>
      </div>
    </div>
  );
}

export function Sidebar({
  collapsed,
  pendingReminders,
}: {
  collapsed: boolean;
  pendingReminders: number;
}) {
  return (
    <aside
      className={cn(
        "sticky top-0 hidden h-screen shrink-0 flex-col border-r border-slate-200/80 bg-white px-3 py-4 transition-[width] duration-200 md:flex dark:border-white/10 dark:bg-[#111216]",
        collapsed ? "w-[72px]" : "w-60",
      )}
    >
      <SidebarContent
        collapsed={collapsed}
        pendingReminders={pendingReminders}
      />
    </aside>
  );
}

export function MobileSidebarDrawer({
  open,
  onClose,
  pendingReminders,
}: {
  open: boolean;
  onClose: () => void;
  pendingReminders: number;
}) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex md:hidden"
      role="dialog"
      aria-modal="true"
      aria-label="Navigation menu"
    >
      <div
        className="fixed inset-0 bg-black/40 backdrop-blur-[1px]"
        onClick={onClose}
      />
      <div className="relative z-10 flex h-full w-64 flex-col border-r border-slate-200 bg-white px-3 py-4 shadow-xl dark:border-white/10 dark:bg-[#111216]">
        <button
          type="button"
          onClick={onClose}
          className="absolute right-3 top-4 rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:text-zinc-400 dark:hover:bg-white/5"
          aria-label="Close menu"
        >
          <X className="h-4 w-4" />
        </button>
        <SidebarContent
          pendingReminders={pendingReminders}
          onNavigate={onClose}
        />
      </div>
    </div>
  );
}
