# ApplyTrack Local

ApplyTrack is a Chrome extension for tracking job applications. The popup captures jobs and syncs supported job boards. The dashboard shows applications, status history, analytics, reminders, and rule-based Insights. The extension uses the browser's signed-in job board sessions and stores application data in an encrypted IndexedDB vault.

## Install from source

1. Install Node.js 22.18 or later and run `npm ci`.
2. Run `npm run build`.
3. Open `chrome://extensions` in Chrome 120 or later, enable **Developer mode**, select **Load unpacked**, and choose the **dist** folder.
4. Open ApplyTrack and set up a local password. Save the recovery code somewhere you can access outside Chrome.

Use **Local settings → Job boards** to grant access and enable auto-capture per site, then refresh the job board tab. To import history, unlock ApplyTrack and click **Sync** in the popup from a supported tab.

| Job board | Where to sync |
| --- | --- |
| Glints | Any signed-in Glints tab |
| JobStreet Indonesia | Any signed-in JobStreet Indonesia tab |
| LinkedIn | Job Tracker on **Applied** or **Clicked Apply** |
| Indeed | Any signed-in Indeed tab for Applied. Open My Jobs **Interviews** or **Archived** to sync that list. |
| Kalibrr | Any signed-in candidate tab on Kalibrr |

Auto-capture pauses while the vault is locked. A LinkedIn **Clicked Apply** entry records an external click until you confirm that the application was sent.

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
