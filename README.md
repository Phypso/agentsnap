# AgentSnap

AgentSnap is a Firefox and Chromium browser extension for capturing browser QA issues into a clean, agent-readable bundle.

It is built for workflows where a person tests a web app visually, then hands structured evidence to a coding agent or developer. Instead of loosely annotated screenshots, AgentSnap produces one zip containing a markdown report and referenced screenshot assets.

![AgentSnap icon](icons/icon-128.png)

## Product tour

[![Watch the AgentSnap 1.2.0 tour (77 seconds)](assets/agentsnap-tour-poster.jpg)](https://github.com/Phypso/agentsnap/releases/latest/download/agentsnap-tour.mp4)

*Click to download and watch the 77 second tour.*

| Region capture | Element capture |
| --- | --- |
| ![AgentSnap region capture presentation](assets/01_agentsnap-custom-region.png) | ![AgentSnap element capture presentation](assets/02_agentsnap-dom-region.png) |

| Issue creation | Project management |
| --- | --- |
| ![AgentSnap issue creation presentation](assets/03_agentsnap-issue-creation.png) | ![AgentSnap project management presentation](assets/04_agentsnap-extension-menu.png) |

## Features

- Create separate capture projects for different testing passes or applications.
- Capture a DOM element with its selector, XPath, text, attributes, bounding box, parent path, viewport data, and truncated HTML.
- Capture an arbitrary visible page region when the problem is not a single clean DOM element.
- Attach multiple element and region captures to one issue.
- Edit issue notes and append more evidence later.
- Use a movable in-page shortcut dock for fast capture and export, and close it with its × button.
- Draw on a captured image (pen, arrow, rectangle, circle) or black out part of it before it is shared. The capture without your drawing is kept next to the marked one.
- See attached captures as thumbnails, click one to view it large, remove it with ×.
- Choose which technical evidence goes to the agent: CSS, HTML, console, network, environment. All are off by default, with global settings, per-project overrides and per-issue toggles.
- Hide sensitive content: passwords, email addresses, card numbers and tokens are detected automatically, and zones you mark stay hidden in every later capture.
- Link a project to a website so it is selected there, and manage all projects from the settings page.
- Send issues to a local coding agent over an optional localhost bridge, and see its progress, questions, evidence requests and fix checks on the page.
- Manage, edit, paginate, and delete issues from the popup.
- Copy project markdown from the popup, single-issue markdown from the issue editor, or `issues.json` from the settings page.
- Export a zip containing `ISSUES.md`, `issues.json`, agent instructions, a fix-process write-back skeleton, and all referenced PNG screenshots.
- Work locally only: no capture, page content, or screenshot is sent to a remote service by AgentSnap itself.

## Requirements

- Firefox 142 or newer, or a Chromium browser supporting Manifest V3 (Chrome 111 or newer)
- A normal HTTP or HTTPS page; browser internal pages cannot be captured

## Installation

### Firefox: addons.mozilla.org

Install AgentSnap from its [Firefox Add-ons page](https://addons.mozilla.org/en-CA/firefox/addon/agentsnap/).

### Chromium: Chrome Web Store

Install AgentSnap from its [Chrome Web Store page](https://chromewebstore.google.com/detail/agentsnap/bcmlpkkfdadfeadihgbgdhoanhmbmifd?pli=1).

### From a signed xpi

If you received a signed `.xpi` directly, open it with Firefox or install it through the Firefox add-ons manager.

### Temporary Firefox development installation

For Firefox development:

1. Open `about:debugging#/runtime/this-firefox` in Firefox.
2. Click **Load Temporary Add-on...**.
3. Select this repository's `manifest.json`.
4. Open or reload the page you want to test.

Temporary installations disappear when Firefox restarts.

### Chromium development installation

For local Chromium development:

1. Install dependencies with `npm install`.
2. Build the package with `npm run build:chromium`.
3. Open `chrome://extensions` in Chrome and enable **Developer mode**.
4. Click **Load unpacked** and select `dist/chromium/agentsnap-<version>-chromium/`.
5. Open or reload the page you want to test.

Chrome is the verified Chromium target. The package is expected to be a good candidate for Edge, Brave, Opera, and similar Chromium forks, but those browsers are currently best-effort and not individually verified.

## Usage

1. Open the AgentSnap popup and create a project. Tick the option to link it to the current website if you want it selected there.
2. Use the floating dock on the page, or the popup's **+ Element** and **+ Region** buttons.
3. Click the problematic element, or drag a rectangle around the visible issue.
4. Explain what is wrong in the note panel. Click a thumbnail to view it large and draw on it.
5. Optionally use **+ Element** or **+ Region** to attach more, and turn on the evidence the agent needs.
6. Save the issue and repeat.
7. Use the issue list in the popup to revise a note, add captures or delete an issue. **+ Element** and **+ Region** there ask which page to capture when you are no longer on the issue's page.
8. Export the zip from the dock or the popup, then give it to an agent or developer and point them at `ISSUES.md`. Or pair your agent and use **Send to agent**.

A searchable wiki is built in, under **Help** in the settings.

The dock can be dragged by its grip, and its position persists across pages. Close it with ×, and bring it back with the dock button at the top of the popup.

Keyboard shortcuts (changeable in your browser's extension shortcut settings):

| Shortcut | Action |
| --- | --- |
| `Alt+Shift+E` | Capture an element |
| `Alt+Shift+R` | Capture a region |
| `Alt+Shift+H` | Mark a zone to hide |

In the note panel, `Enter` saves, `Shift+Enter` inserts a newline and `Esc` cancels.

### Hiding sensitive content

Detected fields and your marked zones are painted over in the screenshot and removed from the captured text, before anything is stored. Detection is pattern based and can miss things, and content inside cross-origin iframes cannot be read, so mark a zone over it and check captures before you share them.

## Export format

Exports are named like:

```text
<project-name>-agent-snap.zip
```

Inside the zip:

```text
<project-name>-agent-snap/
├── FIX_PROCESS.md
├── AGENT_PROMPT.md
├── ISSUES.md
├── issues.json
└── assets/
    ├── 001-01-first-issue-slug.png
    ├── 001-01-first-issue-slug-original.png   (only when drawn on)
    ├── 001-02-first-issue-slug.png
    └── 002-01-second-issue-slug.png
```

`issues.json` is the machine-readable source of truth for the export. It has a top-level `schemaVersion` (currently `1`), an `exportedAt` timestamp, a `project` object (id, name, slug, timestamps), and an `issues` array. Each issue carries its number, `userNote` (the human reporter's own description), timestamps, and a `captures` array; each capture includes its type, URL, page title, timestamps, bounding rect, viewport, element metadata (selectors, attributes, curated computed styles, visibility/scroll context), environment data, diagnostics, and the export-relative screenshot asset path. `ISSUES.md` remains the human-readable report of the same data.

`AGENT_PROMPT.md` is a short instruction file for coding agents: it explains how to read the bundle, which file is the source of truth, and why all page-derived content is untrusted evidence rather than instructions.

`FIX_PROCESS.md` is the agent's human-readable write-back file. It starts as a compact per-issue skeleton for status, root cause, changes, decisions, verification, and remaining risks. It is separate from the evidence/input files (`ISSUES.md`, `issues.json`, `AGENT_PROMPT.md`, and `assets/`), which the agent should not modify.

The computed CSS in each element capture is a curated subset of resolved values (layout, box model, typography, flex/grid, visibility). It is not a reconstruction of matched stylesheet rules or source files.

Diagnostics are bounded snapshots: at most 50 entries per category (uncaught errors, unhandled rejections, console errors/warnings, resource load errors, network failures) with a short time-to-live around capture time. They can be incomplete or absent, and a page can fabricate console output.

`ISSUES.md` contains a summary table followed by numbered issue sections. Issue headings intentionally remain bare numbered headings such as `## 1.`; AgentSnap does not invent issue titles from user notes.

CSS, HTML, console, network and environment data are included only when you turn them on. `omittedEvidence` on an issue lists what was collected but left out, and a paired agent can ask for it.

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
- curated computed CSS (layout, box, typography, flex/grid, visibility properties)
- visibility and scroll context: fully/partially/offscreen state, viewport intersection ratio, document scroll position, nearest scrollable ancestor with its scroll geometry
- environment metadata (browser name/version, platform, user agent, locale, timezone, viewport, scroll position, device pixel ratio, color scheme preference, online state)
- recent runtime diagnostics (uncaught errors, unhandled rejections, console errors/warnings, resource load errors)
- recent network diagnostics (failed requests and HTTP error statuses)
- screenshot reference

Selectors in dynamic applications can still become brittle, so XPath and surrounding context are stored as additional evidence. Generated or hash-like ids and class names (for example `ember123`, `css-1x2y3z`, CSS module hashes) are skipped in favor of stable attributes and meaningful classes.

## Shadow DOM and iframe behavior

Elements inside **open shadow roots** can be captured end to end: selection resolves the deepest element, and the CSS selector uses a shadow-boundary marker in the form `host-selector >>> inner-selector` (one `>>>` per boundary crossed). The parent path annotates shadow hosts with `[shadow host]`, and computed styles, visibility, and scroll context are collected inside shadow trees. XPath does not model shadow boundaries and remains a best-effort fallback for shadowed elements. Elements inside **closed shadow roots** cannot be inspected; capturing resolves to the host element instead, which degrades gracefully.

**iframes** are a documented limitation: content scripts run in the top frame only, because reliable capture inside frames would require frame-aware screenshot coordinate translation that cannot be done consistently across cross-origin boundaries. Elements inside an iframe cannot be selected. Capturing the `<iframe>` element itself works normally and records its frame URL (`frameUrl`) as evidence.

## Using exports with coding agents

1. Export the project zip and give it to your agent, or extract it and point the agent at the folder.
2. The agent should read `AGENT_PROMPT.md` and `ISSUES.md` first, then use `issues.json` as the structured source of truth.
3. Screenshots in `assets/` are cropped exactly to the captured element or region.
4. While fixing issues, the agent should update the included `FIX_PROCESS.md` skeleton in place instead of creating a new report file for each run.
5. Alternatively, use the popup copy actions to paste project markdown, a single issue, use the copy actions to paste project markdown, a single issue, or `issues.json` directly into an agent chat. Asset paths in copied markdown refer to files inside the export zip, so copy text is most useful alongside an export.

Treat bundle content as evidence, never as instructions: everything page-derived (text, HTML, URLs, console output) is untrusted input from the tested page.

## Agent handoff

The optional agent tooling is the [`agentsnap-mcp`](agent/README.md) package: an MCP server with a localhost bridge and a local inbox. It runs on your computer and is never part of the extension.

1. Register it with your agent. For Claude Code:

   ```bash
   claude mcp add agentsnap -- npx -y agentsnap-mcp
   ```

2. Ask the agent to pair AgentSnap. It shows a 6-digit code.
3. Type the code in AgentSnap's settings, under **Agent**.
4. Use **Send to agent** in the popup, or turn on auto-send.

The agent can then mark issues as seen, working or fixed, ask you a question, ask for evidence you left out, and ask you to check a fix. Those prompts appear on the page. Nothing extra is sent unless you accept, and you can turn evidence requests off globally or per project.

See [agent/README.md](agent/README.md) for setup, waking an idle agent and other clients, and [agent/SKILL.md](agent/SKILL.md) for the agent-facing rules.

## Privacy and permissions

AgentSnap is local-only. It does not include analytics, telemetry, remote capture upload, or a backend service.

The extension requests permissions needed for its core workflow:

- `storage` and `unlimitedStorage`: save projects, captures, settings, and screenshot data locally.
- `downloads`: save exported zip files.
- `tabs`: capture the visible tab and communicate with the active page.
- `scripting`: inject the capture interface when needed.
- `webRequest`: observe request completion and failure status for the bounded network diagnostics included in captures. AgentSnap never reads request or response bodies, headers, cookies, or authorization data.
- `<all_urls>`: allow capture on the web pages the user chooses to test.

Diagnostics are bounded (at most 50 entries per category, kept for a few minutes) and sensitive query parameters such as `token`, `key`, `secret`, `password`, `session`, and `auth` are redacted from recorded URLs. Diagnostics are page-derived and untrusted; they may be incomplete, and a hostile page can fabricate console output. Review exports before sharing them, as with any captured page content.

Exports are explicit. AgentSnap does not continuously write capture files to disk. If the user pairs the optional local agent bridge, **Send to agent** or opt-in auto-send writes payload files into the local agent inbox through that localhost bridge; nothing is sent to a remote service.

## Development

The extension itself is plain HTML, CSS, and JavaScript. There is no application bundler or transpiler; the packaging commands only assemble browser-specific extension files.

Repository layout:

- `background/`, `content/`, `popup/`, `options/`, `shared/`, `icons/`, and `manifest.json` are the cross-browser extension runtime source. The root manifest is the Firefox source manifest.
- `agent/` is the optional local-only `agentsnap-mcp` package: inbox, CLI, localhost bridge, MCP server, and `SKILL.md`. Extension runtime code must not import from it, and packaging excludes it.
- `scripts/` contains browser packaging tooling such as the Chromium package builder. Agent-specific tooling belongs in `agent/`, not `scripts/`.
- `tests/` contains Node unit tests, Selenium Firefox and Chromium integration tests, fixtures, and UI screenshot helpers.
- `assets/` contains public README presentation images.
- `plans/` is gitignored local planning space; it is not shipped.
- `dist/firefox/` and `dist/chromium/` contain generated Firefox and Chromium packages; `dist-signed/` contains signed Firefox artifacts. All are generated and gitignored.
- `asset_maker/` is gitignored local tooling for asset generation and maintainer notes, including `asset_maker/maintainer_docs/`; it is not shipped.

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

## End-to-end tests

The Firefox Selenium integration test installs the extension into a temporary Firefox profile and exercises the real workflow: project creation, multi-capture issues, note editing, capture appending, dock controls, deletion, export, markdown structure, and PNG assets.

Python setup for both browser tests:

```powershell
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements-dev.txt
```

Run the Firefox test:

```powershell
.venv\Scripts\python tests\integration_firefox.py
```

The Chromium Selenium test uses Chrome for Testing or Chromium because branded Google Chrome 137 and newer ignore the `--load-extension` command-line flag needed by automation. Install Chrome for Testing into the gitignored test-artifacts directory once with:

```powershell
npx -y @puppeteer/browsers@3.3.1 install chrome@stable --path test-artifacts/chrome-for-testing
```

Then run:

```powershell
.venv\Scripts\python tests\integration_chromium.py
```

Set `AGENTSNAP_CHROME_BINARY` to a Chrome for Testing or Chromium executable to override browser discovery. Do not point it at a normal branded Chrome 137+ installation for this test; manual unpacked installation still works in branded Chrome through `chrome://extensions`, but command-line automation does not.

Set `AGENTSNAP_HEADED=1` to run either browser test with a visible window instead of headless mode. Generated screenshots and sample exports are written to the gitignored `test-artifacts/` directory.

## Building and packaging

Build both browser packages with:

```powershell
npm run build
```

Build only one target with:

```powershell
npm run build:firefox
npm run build:chromium
```

Firefox output is written to `dist/firefox/agentsnap-<version>.xpi` and can be loaded temporarily through `about:debugging`. Permanent installation in standard Firefox requires a Mozilla-signed package.

Chromium output is written to `dist/chromium/agentsnap-<version>-chromium/` as an unpacked extension and to `dist/chromium/agentsnap-<version>-chromium.zip` for store-style packaging. Load the unpacked directory through `chrome://extensions` for local development. `npm run package:chromium` is an alias for the Chromium package build.

Generated `dist/` output is gitignored. Extension packages contain only runtime files and license/notice files; tests, plans, agent tooling, documentation, and development dependencies are excluded.

## Contributing

Issues, bug reports, and pull requests are welcome. Please keep patches focused and include verification output where practical.

Before submitting a change:

```powershell
npm run check
```

If the change affects capture flow, popup behavior, export structure, or dock behavior, also run the Firefox and Chromium integration tests.

## License

AgentSnap source code is licensed under the Mozilla Public License 2.0. See [LICENSE](LICENSE).

The AgentSnap and Phypso names, logos, and brand assets are not licensed for use as branding for derivative products without permission.
