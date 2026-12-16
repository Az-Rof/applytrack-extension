# ApplyTrack Local privacy policy

ApplyTrack Local helps you track job applications. The extension stores your application records, notes, status history, reminders, and preferences in your Chrome profile.

When you select **Capture this job**, the extension reads job details such as the title, company, location, platform, and job URL from the active page. You can edit captured details from the Applications dashboard.

When you grant access to a supported job board, the extension can read relevant job details, application confirmation signals, and application history displayed or returned by that site. The extension uses your browser's existing signed-in session for supported sync requests. You can enable or pause automatic capture and remove site access in the extension's Job boards settings. Automatic capture saves records only while your local vault is unlocked. Temporary details used to finish capture across navigation are encrypted and retained in the browser session.

If a sync started from the popup cannot read a job board, ApplyTrack keeps a pending request for that platform in the current browser session. It can retry when you return to the board with the vault unlocked. Chrome manages the platform's session cookies.

Application data is encrypted in the extension's local database. Your local password and recovery code are used on your device. ApplyTrack Local does not use an ApplyTrack account, cloud storage, analytics, or telemetry. It does not send application data or browsing activity to the developer.

You can export an encrypted backup, import data, delete individual records, or clear all local records. You control the files you export and where you save them. Keep your backup passphrase and recovery code in a safe place. Removing the extension can remove the local database.

CV Editor reads selected PDF, DOCX, and TXT files locally and keeps the extracted text and unsaved edits in the open dashboard. When you save a CV draft, the edited fields are stored in the encrypted vault and included in encrypted backups. PDF export uses the browser's print dialog.

CV Editor's optional AI review uses your OpenRouter API key. The key is stored in the encrypted local vault and excluded from backup and Excel exports. When you select **Generate suggestion**, ApplyTrack sends your key for authentication and sends the text shown in the review fields to OpenRouter and its model provider for processing. You can edit the prepared text before sending it. Applying a suggestion edits the CV in the dashboard. **Save draft** stores the resulting CV fields in the vault.
