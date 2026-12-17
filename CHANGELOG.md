# Changelog

This file records user-facing changes to ApplyTrack Local. Ready-to-install ZIP packages are available on [GitHub Releases](https://github.com/Az-Rof/applytrack-extension/releases).

## [1.3.5.4](https://github.com/Az-Rof/applytrack-extension/releases/tag/v1.3.5.4)

### Added

- Added a **CV Editor** in Workspace with two single-column templates, live preview, and PDF printing.
- Added local CV import for text-based PDF, DOCX, and TXT files so users can edit existing CVs in the ATS templates.
- Added an **AI CV Editor** in the right panel with section and full-CV review, editable suggestions, change previews, and follow-up chat.
- Added **AI Job Review** in the browser side panel to compare a posting with the saved CV and ask follow-up questions.
- Added shared **AI Settings** for OpenAI-compatible and Anthropic-compatible endpoints, model selection, and optional persona overrides. API keys are stored in the encrypted local vault.

### Fixed

- Improved CV import for Indonesian and English headings, contact fields, and dated education and experience entries. Updated hyperlink handling and the PDF print layout.
- Standardized AI Job Review labels, guidance, and error messages in English.
- Scoped saved API keys to their provider and origin. AI Job Review sends CV and job data on request, and the AI CV Editor lets users opt in to sending imported source text.
- Indeed Sync moves eligible applications from **Applied** to **HR Screening** when My Jobs reports that the application was viewed. It preserves manually set statuses and other existing stages.

## [1.3.5.3](https://github.com/Az-Rof/applytrack-extension/releases/tag/v1.3.5.3)

### Fixed

- Glints Auto Capture now formats IDR salary amounts consistently with Sync, including recognizable amounts from older captures.
- Indeed sync now shows the **Closed** label when My Jobs reports that the job listing has expired.
- Kalibrr sync now shows the **Closed** label after a job's application deadline has passed, even if the listing is still marked active.

Run **Sync Indeed** or **Sync Kalibrr** after upgrading to refresh the **Closed** labels on existing entries. The label describes the listing and is separate from the application status.

## [1.3.5.2](https://github.com/Az-Rof/applytrack-extension/releases/tag/v1.3.5.2)

### Fixed

- The **Others** platform filter includes custom platforms such as Gmail alongside entries labeled **Others**.

### Documentation

- Added screenshots for the popup, Capture side panel, Applications, and Local settings.
- Documented how to grant job board access, enable Auto-capture, and use manual Sync.

## [1.3.5.1](https://github.com/Az-Rof/applytrack-extension/releases/tag/v1.3.5.1)

### Fixed

- Kalibrr sync now maps **Rejected Candidates** to **Rejected**, including applications shown under **Inactive**. A closed job listing is tracked separately from an application rejection.
- Run **Sync Kalibrr** after upgrading to refresh existing application statuses.

## [1.3.5](https://github.com/Az-Rof/applytrack-extension/releases/tag/v1.3.5)

### Added

- **Capture this job** opens an editable draft in Chrome's side panel on the current job tab.
- The Applications table can sort by **Progress**, and the expanded view has a **Columns** menu for employment type, salary, company location, and source.
- The sidebar has a Trakteer support link.

### Changed

- Application search includes the job location alongside the title and company name. Company location is displayed separately.
- Local vault passwords require at least eight characters. Password fields include a show or hide button.

### Fixed

- Glints auto-capture handles confirmations from **For You** even when the selected recommendation changes. Glints employment type `CONTRACTOR` displays as **Contract**.
- JobStreet Indonesia auto-capture can follow applications into a new tab and fill job details when available.

## 1.3.4

### Added

- Excel import and export in **Local settings**, including an import preview.

### Fixed

- Improved job location, employment type, and salary capture across supported job boards where the data is available.
- Improved automatic capture and history sync across supported job boards.
