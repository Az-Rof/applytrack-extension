import { useEffect, useState } from "react";
import { PageHeader } from "@/ui/components/ui/primitives";
import { useToast } from "@/ui/components/ui/toaster";
import { readBackupFile } from "../vault/backup-file.mjs";
import { normalizeCode, recoveryCode } from "../vault/crypto.mjs";
import { lockDurations } from "../applications/model.mjs";
import { boards } from "../job-boards/platforms.mjs";
import { readData, request } from "./data.ts";

function Panel({ title, children, wide = false }) {
  return <section className={"card space-y-4 p-5" + (wide ? " lg:col-span-2" : "")}>
    <h2 className="text-sm font-semibold">{title}</h2>
    {children}
  </section>;
}

function Password({ name, label, optional = false, minLength }) {
  const [visible, setVisible] = useState(false);
  const id = `password-${name}`;
  return <div className="password-group">
    <label className="label" htmlFor={id}>{label}</label>
    <span className="password-field">
      <input id={id} className="input" name={name} type={visible ? "text" : "password"} required={!optional}
        minLength={minLength} maxLength={256}
        autoComplete={minLength ? "new-password" : "current-password"} />
      <button type="button" className="password-toggle" aria-controls={id} aria-pressed={visible}
        aria-label={`${visible ? "Hide" : "Show"} ${label.toLowerCase()}`} onClick={() => setVisible(!visible)}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
          {visible ? <path d="m3 3 18 18" /> : <circle cx="12" cy="12" r="3" />}
        </svg>
      </button>
    </span>
  </div>;
}

function matching(fields, name) {
  const value = fields.get(name);
  if (value !== fields.get("confirmation")) throw new Error("The passwords do not match.");
  return value;
}

function Form({ children, title, onSubmit, danger = false, disabled = false }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <form className="space-y-3" onSubmit={async (event) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      await onSubmit(fields);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }}>
    {children}
    {error && <p className="text-sm text-rose-600 dark:text-rose-300" role="alert">{error}</p>}
    <button className={danger ? "btn-danger" : "btn-primary"} disabled={busy || disabled} type="submit">
      {busy ? "Working…" : title}
    </button>
  </form>;
}

function downloadFile(blob, name) {
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

function Backup({ lastBackupAt }) {
  const [mode, setMode] = useState("");
  const [preview, setPreview] = useState(null);
  const { toast } = useToast();
  function choose(next) {
    setPreview(null);
    setMode(next);
  }
  return <Panel title="Backup and restore">
    <p className="text-sm text-slate-500 dark:text-zinc-400">
      {lastBackupAt ? "Last backup prepared " + new Date(lastBackupAt).toLocaleDateString() : "No backup prepared yet."}
    </p>
    <div className="flex flex-wrap gap-2">
      <button className="btn-secondary" onClick={() => choose(mode === "export" ? "" : "export")}>Export backup</button>
      <button className="btn-secondary" onClick={() => choose(mode === "import" ? "" : "import")}>Import data</button>
    </div>
    {mode === "export" && <Form title="Download encrypted backup" onSubmit={async (fields) => {
      const backup = await request("export", { passphrase: matching(fields, "passphrase") });
      const blob = new Blob([JSON.stringify(backup)], { type: "application/json" });
      downloadFile(blob, "applytrack-backup-" + new Date().toISOString().slice(0, 10) + ".json");
      choose("");
      toast("Encrypted backup prepared");
    }}>
      <p className="text-sm text-slate-500 dark:text-zinc-400">Save your backup passphrase separately from the file.</p>
      <Password name="passphrase" label="Backup passphrase (12+ characters)" minLength={12} />
      <Password name="confirmation" label="Confirm backup passphrase" minLength={12} />
    </Form>}
    {mode === "import" && !preview && <Form title="Preview import" onSubmit={async (fields) => {
      const input = { backup: await readBackupFile(fields.get("file")), passphrase: fields.get("passphrase") };
      setPreview({ input, summary: await request("preview-import", input) });
    }}>
      <label className="block"><span className="label">ApplyTrack backup or legacy export</span>
        <input className="input" type="file" accept=".json" name="file" required />
      </label>
      <Password name="passphrase" label="Backup passphrase, if encrypted" optional />
    </Form>}
    {mode === "import" && preview && <Form title="Import data" onSubmit={async (fields) => {
      await request("import", { ...preview.input, mode: fields.get("mode"), revision: preview.summary.revision });
      choose("");
      toast("Import complete");
    }}>
      <p className="text-sm">
        {preview.summary.applications} applications and {preview.summary.totalReminders} reminders in this file.
        Merge adds {preview.summary.added} applications and preserves local details for {preview.summary.conflicts} differing matches.
      </p>
      <label className="block"><span className="label">Import method</span>
        <select className="input" name="mode">
          <option value="merge">Merge into current data</option>
          <option value="replace">Replace all local records</option>
        </select>
      </label>
      <p className="text-sm text-slate-500 dark:text-zinc-400">Replace overwrites local records and preferences.</p>
      <button className="btn-secondary" type="button" onClick={() => setPreview(null)}>Choose another file</button>
    </Form>}
  </Panel>;
}

function ExcelTransfer() {
  const [importOpen, setImportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [preview, setPreview] = useState(null);
  const { toast } = useToast();

  async function exportExcel() {
    setExporting(true);
    try {
      const { writeApplicationsWorkbook } = await import("./spreadsheet.ts");
      const { applications } = await readData();
      const workbook = await writeApplicationsWorkbook(applications);
      downloadFile(workbook,
        "applytrack-applications-" + new Date().toISOString().slice(0, 10) + ".xlsx");
      toast("Excel workbook prepared");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      setExporting(false);
    }
  }

  return <Panel title="Excel import and export">
    <p className="text-sm text-slate-500 dark:text-zinc-400">
      Export your applications as an unencrypted Excel file. The workbook can also serve as an import template.
    </p>
    <div className="flex flex-wrap gap-2">
      <button className="btn-secondary" type="button" disabled={exporting} onClick={exportExcel}>
        {exporting ? "Preparing Excel…" : "Export Excel"}
      </button>
      <button className="btn-secondary" type="button" aria-expanded={importOpen} onClick={() => {
        setImportOpen(!importOpen);
        setPreview(null);
      }}>Import Excel</button>
    </div>
    {importOpen && !preview && <Form title="Preview Excel import" onSubmit={async (fields) => {
      const file = fields.get("excelFile");
      if (!file?.size || file.size > 10_000_000 || !/\.xlsx$/i.test(file.name)) {
        throw new Error("Choose an .xlsx workbook up to 10 MB.");
      }
      const { readApplicationsWorkbook } = await import("./spreadsheet.ts");
      const rows = await readApplicationsWorkbook(await file.arrayBuffer());
      if (!rows.length) throw new Error("The workbook has no applications to import.");
      setPreview({ rows, ...await request("preview-excel-import", { rows }) });
    }}>
      <label className="block"><span className="label">Excel workbook</span>
        <input className="input" type="file" name="excelFile" accept=".xlsx" required />
      </label>
      <p className="text-sm text-slate-500 dark:text-zinc-400">
        Include Job Title, Company, and Platform in the first row. Dates can be Excel dates or YYYY-MM-DD.
      </p>
    </Form>}
    {importOpen && preview && <Form key="confirm-excel" title="Import applications" disabled={!preview.added} onSubmit={async () => {
      const { added } = await request("import-excel", { rows: preview.rows, revision: preview.revision });
      setImportOpen(false);
      setPreview(null);
      toast("Imported " + added + (added === 1 ? " application" : " applications"));
    }}>
      <p className="text-sm" role="status">
        {preview.added} new · {preview.duplicates} {preview.duplicates === 1 ? "duplicate" : "duplicates"} to skip
      </p>
      <button className="btn-secondary" type="button" onClick={() => setPreview(null)}>Choose another file</button>
    </Form>}
  </Panel>;
}

function Security() {
  const { toast } = useToast();
  const [mode, setMode] = useState("");
  const [code, setCode] = useState("");
  function choose(next) {
    const selected = mode === next ? "" : next;
    setMode(selected);
    setCode(selected === "recovery" ? recoveryCode() : "");
  }
  return <Panel title="Password and recovery">
    <div className="flex flex-wrap gap-2">
      <button className="btn-secondary" onClick={() => choose("password")}>Change password</button>
      <button className="btn-secondary" onClick={() => choose("recovery")}>Replace recovery code</button>
    </div>
    {mode && <Form key={mode} title="Save changes" onSubmit={async (fields) => {
      const currentPassword = fields.get("currentPassword");
      if (mode === "password") {
        await request("change-password", { currentPassword, password: matching(fields, "password") });
        toast("Password changed");
      } else {
        await request("rotate-code", { currentPassword, code: normalizeCode(code) });
        toast("Recovery code replaced");
      }
      choose("");
    }}>
      <Password name="currentPassword" label="Current password" />
      {mode === "password" ? <>
        <Password name="password" label="New password (8+ characters)" minLength={8} />
        <Password name="confirmation" label="Confirm password" minLength={8} />
      </> : <>
        <p className="text-sm">Keep this recovery code somewhere separate from your Chrome profile.</p>
        <code className="block break-all rounded-xl bg-slate-100 p-3 dark:bg-white/10">{code}</code>
        <button type="button" className="btn-secondary" onClick={() => {
          void navigator.clipboard.writeText(code).then(() => toast("Code copied"), () => toast("Could not copy recovery code", "error"));
        }}>Copy recovery code</button>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" required /> I have saved my recovery code.</label>
      </>}
    </Form>}
  </Panel>;
}

function Board({ platform, origins, enabled }) {
  const [granted, setGranted] = useState(false);
  const [busy, setBusy] = useState(false);
  const { toast } = useToast();
  useEffect(() => {
    let active = true;
    const refresh = () => chrome.permissions.contains({ origins }).then((access) => {
      if (active) setGranted(access);
    }).catch(() => {});
    void refresh();
    chrome.permissions.onAdded.addListener(refresh);
    chrome.permissions.onRemoved.addListener(refresh);
    return () => {
      active = false;
      chrome.permissions.onAdded.removeListener(refresh);
      chrome.permissions.onRemoved.removeListener(refresh);
    };
  }, [origins]);

  const capturing = granted && enabled;
  async function change(remove) {
    setBusy(true);
    try {
      if (!remove && !granted && !await chrome.permissions.request({ origins })) throw new Error("Site access was not granted.");
      await request("auto-capture", { platform, enabled: !remove && !capturing });
      if (remove) await chrome.permissions.remove({ origins });
      await request("register-boards");
      toast(remove ? "Site access removed" : capturing ? "Auto-capture paused" : "Auto-capture enabled. Refresh the job board tab.");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      setBusy(false);
    }
  }
  return <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200/80 pt-3 dark:border-white/10">
    <span className="text-sm font-semibold">{platform}</span>
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-slate-500 dark:text-zinc-400">{!granted ? "No site access" : capturing ? "Auto-capture on" : "Sync only"}</span>
      <button className="btn-secondary" disabled={busy} onClick={() => void change(false)}>
        {capturing ? "Pause auto-capture" : "Enable auto-capture"}
      </button>
      {granted && <button className="btn-ghost" disabled={busy} onClick={() => void change(true)}>Remove access</button>}
    </div>
  </div>;
}

export function LocalSettings({ settings }) {
  const { toast } = useToast();
  const [reset, setReset] = useState(false);
  return <div className="space-y-6">
    <PageHeader title="Local settings" description="Manage your password, backups, and job board permissions." />
    <div className="grid gap-4 lg:grid-cols-2">
      <Panel title="Lock and notifications">
        <Form title="Save preferences" onSubmit={async (fields) => {
          const duration = fields.get("lockMinutes");
          await request("settings", { lockMinutes: duration === "never" ? null : Number(duration), notifications: fields.has("notifications") });
          toast("Preferences saved");
        }}>
          <label className="block"><span className="label">Lock after inactivity</span>
            <select className="input" name="lockMinutes" key={settings.lockMinutes ?? "never"} defaultValue={settings.lockMinutes ?? "never"}>
              {lockDurations.map((value) => value === null
                ? <option key="never" value="never">No time limit</option>
                : <option key={value} value={value}>{value} minutes</option>)}
            </select>
          </label>
          <p className="text-xs text-slate-500 dark:text-zinc-400">
            No time limit disables inactivity locking. Closing Chrome still locks ApplyTrack, and you can lock it manually anytime.
          </p>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="notifications" key={String(settings.notifications)} defaultChecked={settings.notifications} />
            Show generic follow-up notifications while unlocked
          </label>
        </Form>
      </Panel>
      <Security />
      <Backup lastBackupAt={settings.lastBackupAt} />
      <ExcelTransfer />
      <Panel title="Delete local data">
        <p className="text-sm text-slate-500 dark:text-zinc-400">This permanently removes the data in this Chrome profile.</p>
        {reset ? <Form title="Delete local data" danger onSubmit={(fields) => request("reset", { confirmation: fields.get("confirmation") })}>
          <label className="block"><span className="label">Type DELETE to confirm</span>
            <input className="input" name="confirmation" required autoComplete="off" />
          </label>
          <button className="btn-ghost" type="button" onClick={() => setReset(false)}>Cancel</button>
        </Form> : <button className="btn-danger" onClick={() => setReset(true)}>Delete all local data</button>}
      </Panel>
      <Panel title="Job boards" wide>
        <p className="text-sm text-slate-500 dark:text-zinc-400">
          Allow access per site. To sync history, open a signed-in job board tab and use the popup. Auto-capture pauses while ApplyTrack is locked.
        </p>
        {Object.entries(boards).map(([platform, origins]) =>
          <Board key={platform} platform={platform} origins={origins} enabled={settings.autoCapture?.[platform] === true} />)}
      </Panel>
    </div>
  </div>;
}
