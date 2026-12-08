# ApplyTrack Local

ApplyTrack Local is a standalone Chrome extension for tracking job applications. Capture listings, sync application history from supported job boards, and track progress, reminders, and insights in the dashboard. ApplyTrack uses your existing job board sessions in Chrome and stores application data in an encrypted IndexedDB vault in your browser profile.

## Install the extension

### From a prebuilt ZIP

1. Extract `applytrack-local-<version>.zip` to a folder you can keep.
2. In Chrome 120 or later, open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the extracted folder that contains `manifest.json`.
4. Open ApplyTrack, create a local password of at least 8 characters, and save the recovery code somewhere you can access outside Chrome.

The prebuilt extension runs entirely in Chrome. Node.js is only needed to build from source.

### From source

1. Install Node.js 22.18 or later and run `npm ci`.
2. Run `npm run build`.
3. Follow the same Chrome setup steps, selecting the generated `dist/` folder in **Load unpacked**.

## Capture and sync

- **Capture this job** opens Chrome's side panel alongside the job listing. ApplyTrack fills the details it can read from the page. Review or edit the fields, then save the job as **Saved** or **Applied**.
- **Auto-capture** records supported apply flows while ApplyTrack is unlocked. In **Local settings → Job boards**, grant access and enable it for each site, then refresh the job board tab.
- **Sync** imports application history. Open a supported job board while signed in, unlock ApplyTrack, and click **Sync** in the popup.

| Job board | Where to sync |
| --- | --- |
| Glints | Any signed-in Glints tab |
| JobStreet Indonesia | Any signed-in JobStreet Indonesia tab |
| LinkedIn | Job Tracker on **Applied** or **Clicked Apply** |
| Indeed | Any signed-in Indeed tab for Applied. Open My Jobs **Interviews** or **Archived** to sync that list. |
| Kalibrr | Any signed-in candidate tab on Kalibrr |

Glints auto-capture supports native applications started from **For You** and **Explore**. If a submitted application is missing from the dashboard, use **Sync Glints** to import it from history. For LinkedIn external applications, **Clicked Apply** records the initial click. Confirm the application in LinkedIn Job Tracker to record it as applied.

## Find and review applications

- Search by job title, company name, or the location of the job. A separate company location can be viewed in the application details.
- Filter by platform, status, or date range. Use the **Progress** header to sort by percentage in either direction.
- Click **Expand**, then **Columns** beside **Exit** to show **Employment type**, **Salary**, **Company location**, or **Added via**.

## Backups and upgrades

In **Local settings → Excel import and export**, use **Export Excel** to download your application list or create an import template. **Import Excel** accepts `.xlsx` files with **Job Title**, **Company**, and **Platform** columns. You can preview the number of new applications and duplicates before saving. Existing applications are preserved. Excel files contain readable application details. Use an encrypted backup to preserve the complete vault, including history, reminders, and settings.

Export an encrypted backup from **Local settings** before moving to another Chrome profile or replacing an unpacked installation. Keep the backup passphrase separately. To move data from the earlier ApplyTrack web dashboard, import its `applytrack-legacy` JSON file from Local settings or during vault setup. That legacy file holds readable application data.

Chrome assigns unpacked extensions an ID based on their installation path when an extension key is absent. To upgrade an existing unpacked installation and retain its vault, export a backup first, replace the package files at the existing load path, and reload the extension. If you load from a new folder and Chrome shows a new setup screen, restore the backup into the new installation.

## Development and release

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
