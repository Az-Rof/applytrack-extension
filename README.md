# ApplyTrack Local

ApplyTrack Local is a standalone Chrome extension for tracking job applications. Capture listings, sync application history from supported job boards, and track progress, reminders, and insights in the dashboard. ApplyTrack uses your existing job board sessions in Chrome and stores application data in an encrypted IndexedDB vault in your browser profile.

## Install the extension

### From a prebuilt ZIP

1. Download `applytrack-local-<version>.zip` from [GitHub Releases](https://github.com/Az-Rof/applytrack-extension/releases/latest) and extract it to a folder you can keep.
2. In Chrome 120 or later, open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the extracted folder that contains `manifest.json`.
4. Open ApplyTrack, create a local password of at least 8 characters, and save the recovery code somewhere you can access outside Chrome.

The prebuilt extension runs entirely in Chrome. Node.js is only needed to build from source.

### From source

1. Install Node.js 22.18 or later and run `npm ci`.
2. Run `npm run build`.
3. Follow the same Chrome setup steps, selecting the generated `dist/` folder in **Load unpacked**.

## Capture and sync

The screenshots below use fictional applications.

- **Capture this job** opens Chrome's side panel alongside the job listing. ApplyTrack fills the details it can read from the page. Review or edit the fields, then save the job as **Saved** or **Applied**.
- **Auto-capture** records supported apply flows while ApplyTrack is unlocked. See [Enable auto-capture in Local settings](#enable-auto-capture-in-local-settings).
- **Sync** imports application history. Open a supported job board while signed in, unlock ApplyTrack, and click **Sync** in the popup.

| Open the ApplyTrack popup on a job board | Review the job in the capture panel |
| --- | --- |
| ![ApplyTrack popup on Indeed with Sync Indeed and Capture this job buttons](docs/screenshots/indeed-popup.png) | ![Capture side panel with an editable job draft and the Save job button](docs/screenshots/capture-side-panel.png) |

| Job board | Where to sync |
| --- | --- |
| Glints | Any signed-in Glints tab |
| JobStreet Indonesia | Any signed-in JobStreet Indonesia tab |
| LinkedIn | Job Tracker on **Applied** or **Clicked Apply** |
| Indeed | Any signed-in Indeed tab for Applied. Open My Jobs **Interviews** or **Archived** to sync that list. |
| Kalibrr | Any signed-in candidate tab on Kalibrr |

Glints auto-capture supports native applications started from **For You** and **Explore**. If a submitted application is missing from the dashboard, use **Sync Glints** to import it from history. For LinkedIn external applications, **Clicked Apply** records the initial click. Confirm the application in LinkedIn Job Tracker to record it as applied.

## Local settings

Open **Dashboard → Local settings** from the sidebar. Use **Lock and notifications** to set the inactivity timer or enable follow-up notifications, and click **Save preferences**. Under **Password and recovery**, you can change your password or replace your recovery code. The same page has controls for encrypted backups and Excel files.

![Local settings showing the inactivity timer, notification setting, password and recovery controls, backup, and Excel options](docs/screenshots/local-settings.png)

### Enable auto-capture in Local settings

1. Scroll to **Job boards** at the bottom of **Local settings**.
2. Next to the site you use, click **Enable auto-capture**. If Chrome asks for site access, click **Allow**.
3. Look for **Auto-capture on** next to that site. Refresh its job board tab before applying and keep ApplyTrack unlocked while you submit the application.
4. Open **Applications** in ApplyTrack to check the result. To import applications already sent, open a signed-in job board tab and use **Sync** in the popup.

![Job boards settings showing Auto-capture on for Glints, Sync only for Indeed, and Enable auto-capture buttons for other boards](docs/screenshots/job-board-settings.png)

| Status | What it means |
| --- | --- |
| **No site access** | ApplyTrack has no permission for that board. Enable auto-capture from settings or start a manual sync from the popup to request access. |
| **Sync only** | Access is granted and auto-capture is off. Use **Sync** in the popup to import history when you choose. |
| **Auto-capture on** | ApplyTrack can record supported apply flows while unlocked. Use **Pause auto-capture** to switch back to **Sync only** or **Remove access** to revoke the site's permission. |

## Find and review applications

- Search by job title, company name, or the location of the job. A separate company location can be viewed in the application details.
- Filter by platform, status, or date range. Use the **Progress** header to sort by percentage in either direction.
- Click **Expand**, then **Columns** beside **Exit** to show **Employment type**, **Salary**, **Company location**, or **Added via**.

![Applications dashboard showing search, filters, progress, and application statuses](docs/screenshots/applications.png)

## Create an ATS-friendly CV

Open **Workspace → CV Editor** and choose **Classic** or **Compact**. Fill in your contact details, summary, experience, education, and skills. The single-column preview updates as you edit, and empty sections are left out of the PDF.

To start from an existing CV, click **Upload CV** and select a text-based PDF, DOCX, or UTF-8 TXT file up to 10 MB. Review the imported sections and edit them before saving. PDF imports support up to 20 pages with selectable text.

To review a CV section, open **Review with AI**, enter an [OpenRouter API key](https://openrouter.ai/settings/keys), and select **Save key**. The key stays in this browser's encrypted vault and can be replaced or removed from the same panel. Check the prepared text, optionally add a job description, and choose **Generate suggestion**. Allow the connection to OpenRouter if your browser asks. ApplyTrack sends the text to OpenRouter for GPT-4.1 Mini, and usage may consume your credits. Edit the suggestion before applying it to your CV, then select **Save draft**.

Use **Save draft** to keep your CV in the encrypted vault, or **Clear draft** to remove it. To export your CV, choose **Save as PDF** in the editor, then select **Save as PDF** as the destination in the browser print dialog.

## Backups and upgrades

In **Local settings → Excel import and export**, use **Export Excel** to download your application list or create an import template. **Import Excel** accepts `.xlsx` files with **Job Title**, **Company**, and **Platform** columns. You can preview the number of new applications and duplicates before saving. Existing applications are preserved. Excel files contain readable application details. Use an encrypted backup to preserve the complete vault, including history, reminders, and settings.

![Excel import and export section in Local settings](docs/screenshots/excel-settings.png)

Export an encrypted backup from **Local settings** before moving to another Chrome profile or replacing an unpacked installation. Keep the backup passphrase separately. To move data from the earlier ApplyTrack web dashboard, import its `applytrack-legacy` JSON file from Local settings or during vault setup. That legacy file holds readable application data.

Chrome assigns unpacked extensions an ID based on their installation path when an extension key is absent. To upgrade an existing unpacked installation and retain its vault, export a backup first, replace the package files at the existing load path, and reload the extension. If you load from a new folder and Chrome shows a new setup screen, restore the backup into the new installation.

## Development and release

Record user-facing changes under the new version in [CHANGELOG.md](CHANGELOG.md). Include the same summary in the GitHub release notes when publishing the ZIP.

| Command | Result |
| --- | --- |
| `npm run build` | Builds the standalone extension in `dist/` |
| `npm test` | Runs platform parsing, sync, and deduplication tests |
| `npm run lint` | Runs ESLint over the source and tests |
| `npm run typecheck` | Checks TypeScript |
| `npm run test:chromium -- "<path-to-chromium>" --platform-fixtures` | Tests the built extension and the five job boards with simulated pages and responses |
| `npm run package` | Builds and writes `out/applytrack-local-<version>.zip` with `manifest.json` at the root |

Use a Chromium build that supports loading unpacked extensions from the command line. Add `--upgrade-from="<older-extension-folder>"` to the Chromium test to seed a temporary browser profile with the older package and verify that the new package can open its vault.

Chrome entry points and assets live under `src/`. The service worker coordinates the vault and job board integrations. The popup, dashboard, and setup pages live under `src/ui/`. The build bundles the dashboard and platform parsers, copies the Chrome assets, and uses the version in `src/manifest.json` and `package.json`.

[Privacy policy](PRIVACY-LOCAL.md)

## License

ApplyTrack Local is licensed under the [MIT License](LICENSE).
