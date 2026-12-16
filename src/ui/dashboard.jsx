import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import DashboardPage from "./pages/page.tsx";
import ApplicationsPage from "./pages/applications/page.tsx";
import ApplicationDetailPage from "./pages/applications/[id]/page.tsx";
import EditApplicationPage from "./pages/applications/[id]/edit/page.tsx";
import NewApplicationPage from "./pages/applications/new/page.tsx";
import AnalyticsPage from "./pages/analytics/page.tsx";
import RemindersPage from "./pages/reminders/page.tsx";
import InsightsPage from "./pages/insights/page.tsx";
import SyncPage from "./pages/sync/page.tsx";
import CvEditorPage from "./pages/cv-editor/page.tsx";
import AiSettingsPage from "./pages/ai-settings/page.tsx";
import NotFound from "./pages/not-found.tsx";
import { AppShell } from "./components/layout/app-shell.tsx";
import { ThemeProvider } from "./components/theme/theme-provider.tsx";
import { ToastProvider } from "./components/ui/toaster.tsx";
import { readData, request } from "./data.ts";
import { refresh, useRoute } from "./navigation.jsx";
import { LocalSettings } from "./settings.jsx";

if (localStorage.getItem("applytrack-theme") === "dark") document.documentElement.classList.add("dark");

async function resolvePage(route) {
  const url = new URL(route, location.href);
  const searchParams = Promise.resolve(Object.fromEntries(url.searchParams));
  switch (url.pathname) {
    case "/": return DashboardPage();
    case "/applications": return ApplicationsPage({ searchParams });
    case "/applications/new": return NewApplicationPage();
    case "/analytics": return AnalyticsPage({ searchParams });
    case "/reminders": return RemindersPage();
    case "/insights": return InsightsPage();
    case "/sync": return SyncPage();
    case "/ai-settings": return <AiSettingsPage />;
    case "/cv-editor": return <CvEditorPage />;
    case "/settings": return <LocalSettings settings={(await readData()).settings} />;
    default: {
      const match = url.pathname.match(/^\/applications\/([^/]+)(\/edit)?$/);
      if (!match) return <NotFound />;
      const params = Promise.resolve({ id: decodeURIComponent(match[1]) });
      return match[2] ? EditApplicationPage({ params }) : ApplicationDetailPage({ params });
    }
  }
}

function returnToVault(route) {
  location.replace("vault.html?next=" + encodeURIComponent(route));
}

function Dashboard() {
  const { route, revision } = useRoute();
  const [unlocked, setUnlocked] = useState(false);
  const [page, setPage] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    const listener = (message) => {
      if (message?.type !== "vault-changed") return;
      if (message.kind === "lock") {
        setUnlocked(false);
        setPage(null);
        returnToVault(route);
      } else if (message.kind === "data" || message.kind === "unlock") {
        refresh();
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, [route]);

  useEffect(() => {
    let current = true;
    async function load() {
      try {
        const state = await request("status");
        if (!current) return;
        if (!state.unlocked) {
          returnToVault(route);
          return;
        }
        const next = await resolvePage(route);
        if (current) {
          setPage(next);
          setUnlocked(true);
          setError(null);
        }
      } catch (failure) {
        if (!current) return;
        if (failure.message === "APPLYTRACK_NOT_FOUND") {
          setUnlocked(true);
          setPage(<NotFound />);
        } else if (failure.message === "Unlock ApplyTrack to continue.") {
          returnToVault(route);
        } else {
          setError(failure.message);
        }
      }
    }
    void load();
    return () => { current = false; };
  }, [route, revision]);

  useEffect(() => {
    if (!unlocked) return;
    let lastTouch = 0;
    function touch() {
      if (Date.now() - lastTouch < 15_000) return;
      lastTouch = Date.now();
      void request("touch").catch(refresh);
    }
    for (const event of ["pointerdown", "keydown", "input"]) document.addEventListener(event, touch);
    return () => {
      for (const event of ["pointerdown", "keydown", "input"]) document.removeEventListener(event, touch);
    };
  }, [unlocked]);

  if (error) return <main className="mx-auto max-w-md space-y-4 p-6">
    <h1 className="text-xl font-bold">ApplyTrack could not open</h1>
    <p role="alert">{error}</p>
    <button className="btn-secondary" onClick={refresh}>Try again</button>
  </main>;
  if (!unlocked) return <main className="p-6" aria-busy="true">Opening ApplyTrack…</main>;

  return <AppShell dataRevision={revision}>{page}</AppShell>;
}

createRoot(document.getElementById("dashboard")).render(
  <ThemeProvider><ToastProvider><Dashboard /></ToastProvider></ThemeProvider>,
);
