# AgentSnap

AgentSnap is a Firefox extension for capturing browser QA issues into a clean, agent-readable bundle.

It is built for workflows where a person tests a web app visually, then hands structured evidence to a coding agent or developer. Instead of loosely annotated screenshots, AgentSnap produces one zip containing a markdown report and referenced screenshot assets.

![AgentSnap icon](icons/icon-128.png)

## Product tour

| Region capture | Element capture |
| --- | --- |
| ![AgentSnap region capture presentation](presentation_screenshots/01_agentsnap-custom-region.png) | ![AgentSnap element capture presentation](presentation_screenshots/02_agentsnap-dom-region.png) |

| Issue creation | Project management |
| --- | --- |
| ![AgentSnap issue creation presentation](presentation_screenshots/03_agentsnap-issue-creation.png) | ![AgentSnap project management presentation](presentation_screenshots/04_agentsnap-extension-menu.png) |

## Features

- Create separate capture projects for different testing passes or applications.
- Capture a DOM element with its selector, XPath, text, attributes, bounding box, parent path, viewport data, and truncated HTML.
- Capture an arbitrary visible page region when the problem is not a single clean DOM element.
- Attach multiple element and region captures to one issue.
- Edit issue notes and append more evidence later.
- Use a movable in-page shortcut dock for fast capture and export.
- Hide or restore the shortcut dock from the extension popup.
- Manage, edit, paginate, and delete issues from the popup.
- Export a zip containing `ISSUES.md` and all referenced PNG screenshots.
- Work locally only: no capture, page content, or screenshot is sent to a remote service by AgentSnap itself.

## Requirements

- Firefox 142 or newer
- A normal HTTP or HTTPS page; Firefox internal pages cannot be captured

## Installation

### From addons.mozilla.org

Once the public listing is available, install AgentSnap from its Firefox Add-ons page.

### From a signed xpi

If you received a signed `.xpi` directly, open it with Firefox or install it through the Firefox add-ons manager.

### Temporary development installation

For development:

1. Open `about:debugging#/runtime/this-firefox` in Firefox.
2. Click **Load Temporary Add-on...**.
3. Select this repository's `manifest.json`.
4. Open or reload the page you want to test.

Temporary installations disappear when Firefox restarts.

## Usage

1. Open the AgentSnap popup and create a project.
2. Use the floating dock on the page, or the popup fallback buttons.
3. Choose element capture or region capture.
4. Click the problematic element, or drag a rectangle around the visible issue.
5. Explain what is wrong in the note panel.
6. Optionally use **+ Element** or **+ Region** to attach more evidence to the same issue before saving.
7. Save the issue and repeat.
8. Use **Edit** in the popup to revise a note or append more captures.
9. Export the project zip from the dock or popup.
10. Give the zip to an agent or developer, or extract it and point them at `ISSUES.md`.

The dock can be dragged by its grip. Its position persists across pages. Use **Hide/Show floating shortcuts** in the popup to control whether it appears.

Keyboard behavior in the note panel:

- `Enter` saves.
- `Shift+Enter` inserts a newline.
- `Esc` cancels the capture.

## Export format

Exports are named like:

```text
<project-name>-agent-snap.zip
```

Inside the zip:

```text
<project-name>-agent-snap/
├── ISSUES.md
└── assets/
    ├── 001-01-first-issue-slug.png
    ├── 001-02-first-issue-slug.png
    └── 002-01-second-issue-slug.png
```

`ISSUES.md` contains a summary table followed by numbered issue sections. Issue headings intentionally remain bare numbered headings such as `## 1.`; AgentSnap does not invent issue titles from user notes.

Each capture can include:

- capture mode
- URL and page title
- timestamp
- bounding rectangle and viewport data
- generated CSS selector and XPath
- `data-testid`, `data-test`, or `data-cy`
- role and aria label
- visible text snippet
- parent breadcrumb
- truncated outer HTML
- screenshot reference

Selectors in dynamic applications can still become brittle, so XPath and surrounding context are stored as additional evidence.

## Privacy and permissions

AgentSnap is local-only. It does not include analytics, telemetry, remote capture upload, or a backend service.

The extension requests permissions needed for its core workflow:

- `storage` and `unlimitedStorage`: save projects, captures, settings, and screenshot data locally.
- `downloads`: save exported zip files.
- `tabs`: capture the visible tab and communicate with the active page.
- `scripting`: inject the capture interface when needed.
- `<all_urls>`: allow capture on the web pages the user chooses to test.

Exports are explicit. AgentSnap does not continuously write files to disk.

## Development

The extension itself is plain HTML, CSS, and JavaScript. No application build step is required.

Install development dependencies:

```powershell
npm install
```

Run syntax checks, unit tests, and Mozilla extension lint:

```powershell
npm run check
```

Run only unit tests:

```powershell
npm test
```

Run only extension lint:

```powershell
npm run lint
```

## Firefox end-to-end tests

The Selenium integration test installs the extension into a temporary Firefox profile and exercises the real workflow: project creation, multi-capture issues, note editing, capture appending, dock controls, deletion, export, markdown structure, and PNG assets.

Setup:

```powershell
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements-dev.txt
```

Run:

```powershell
.venv\Scripts\python tests\integration_firefox.py
```

Set `AGENTSNAP_HEADED=1` to run with a visible Firefox window instead of headless mode. Generated screenshots and sample exports are written to the gitignored `test-artifacts/` directory.

## Building and packaging

Build an unsigned package with:

```powershell
npm run build
```

The output is written to `dist/` and can be loaded temporarily through `about:debugging`. Permanent installation in standard Firefox requires a Mozilla-signed package.

## Contributing

Issues, bug reports, and pull requests are welcome. Please keep patches focused and include verification output where practical.

Before submitting a change:

```powershell
npm run check
```

If the change affects capture flow, popup behavior, export structure, or dock behavior, also run the Firefox integration test.

## License

AgentSnap source code is licensed under the Mozilla Public License 2.0. See [LICENSE](LICENSE).

The AgentSnap and Phypso names, logos, and brand assets are not licensed for use as branding for derivative products without permission.
