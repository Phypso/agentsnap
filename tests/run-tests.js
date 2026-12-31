const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const markdown = require("../shared/markdown.js");
const zip = require("../shared/zip.js");
const issues = require("../shared/issues.js");
const selectors = require("../shared/selectors.js");
const screenshot = require("../shared/screenshot.js");
const platform = require("../shared/platform.js");
const inbox = require("../agent/src/inbox.js");
const payloadTools = require("../agent/src/payload.js");
const agentConfig = require("../agent/src/config.js");
const chromiumBuilder = require("../scripts/build-chromium.js");
const {
  resolveBridgeEndpoint,
  resolveBridgeToken,
  startBridge
} = require("../agent/src/bridge.js");

const TEST_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function testMarkdown() {
  const project = {
    id: "project-test",
    name: "Checkout pass",
    slug: "checkout-pass",
    createdAt: "2026-12-07T10:00:00.000Z",
    updatedAt: "2026-12-07T10:05:00.000Z",
    entries: [
      {
        id: "entry-test",
        number: 1,
        type: "element",
        severity: "major",
        category: "layout",
        note: "The submit button is clipped.",
        url: "https://example.test/checkout",
        pageTitle: "Checkout",
        capturedAt: "2026-12-07T10:01:00.000Z",
        rect: { x: 10, y: 20, width: 120, height: 40 },
        viewport: { width: 1200, height: 800, scrollX: 0, scrollY: 100, devicePixelRatio: 1 },
        assetPath: "assets/001-the-submit-button-is-clipped.png",
        element: {
          displayName: "button#submit.primary",
          cssSelector: "#submit",
          xpath: "//*[@id=\"submit\"]",
          textSnippet: "Submit payment",
          role: "",
          ariaLabel: "Submit payment",
          testId: "submit-payment",
          parentPath: "main > form",
          outerHtmlSnippet: "<button id=\"submit\">Submit payment</button>"
        }
      }
    ]
  };

  const report = markdown.buildIssueReport(project);
  assert.match(report, /# AgentSnap Issue Report/);
  assert.match(report, /Checkout pass/);
  assert.match(report, /The submit button is clipped\./);
  assert.match(report, /assets\/001-the-submit-button-is-clipped\.png/);
  assert.match(report, /```html/);
  assert.equal(markdown.slugify("Héllo, Agent Snap!"), "hello-agent-snap");

  const multiCaptureProject = {
    ...project,
    entries: [{
      id: "entry-multi",
      number: 2,
      note: "One issue with two views.",
      capturedAt: "2026-12-07T10:02:00.000Z",
      updatedAt: "2026-12-07T10:03:00.000Z",
      captures: [
        {
          id: "capture-one",
          type: "element",
          url: "https://example.test/checkout",
          pageTitle: "Checkout",
          capturedAt: "2026-12-07T10:02:00.000Z",
          assetPath: "assets/002-01-one-issue.png",
          element: project.entries[0].element
        },
        {
          id: "capture-two",
          type: "region",
          url: "https://example.test/checkout",
          pageTitle: "Checkout",
          capturedAt: "2026-12-07T10:02:30.000Z",
          assetPath: "assets/002-02-one-issue.png"
        }
      ]
    }]
  };
  const multiReport = markdown.buildIssueReport(multiCaptureProject);
  assert.match(multiReport, /### Capture 1: element/);
  assert.match(multiReport, /### Capture 2: region/);
  assert.match(multiReport, /\| 2 \| 2 \|/);
  assert.doesNotMatch(multiReport, /Severity/);
  assert.doesNotMatch(multiReport, /Category/);
}

async function testZip() {
  assert.equal(zip.crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  const bytes = await zip.createZipBytes([
    { name: "bundle/ISSUES.md", data: "# hello\n" },
    { name: "bundle/assets/one.txt", data: "one" }
  ]);
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);
  assert.equal(bytes[2], 0x03);
  assert.equal(bytes[3], 0x04);

  const endSignatureIndex = bytes.length - 22;
  assert.equal(bytes[endSignatureIndex], 0x50);
  assert.equal(bytes[endSignatureIndex + 1], 0x4b);
  assert.equal(bytes[endSignatureIndex + 2], 0x05);
  assert.equal(bytes[endSignatureIndex + 3], 0x06);

  const text = new TextDecoder("latin1").decode(bytes);
  assert.ok(text.includes("bundle/ISSUES.md"));
  assert.ok(text.includes("bundle/assets/one.txt"));

  const pngLike = zip.dataUrlToBytes("data:image/png;base64,aGVsbG8=");
  assert.deepEqual(Array.from(pngLike), Array.from(new TextEncoder().encode("hello")));
}

async function testChromiumBuilder() {
  const rootDir = path.join(__dirname, "..");
  const sourceManifest = JSON.parse(await fs.readFile(path.join(rootDir, "manifest.json"), "utf8"));
  const transformed = chromiumBuilder.transformManifest(sourceManifest);
  assert.equal(transformed.background.service_worker, "background/service-worker.js");
  assert.equal(transformed.background.scripts, undefined);
  assert.equal(transformed.browser_specific_settings, undefined);
  assert.equal(transformed.minimum_chrome_version, "111");
  assert.equal(transformed.key, undefined);

  const captureScripts = transformed.content_scripts.filter((entry) => (entry.js || []).includes("content/content.js"));
  assert.equal(captureScripts.length, 1);
  assert.equal(captureScripts[0].js[0], "vendor/browser-polyfill.js");
  assert.ok(captureScripts[0].js.indexOf("vendor/browser-polyfill.js") < captureScripts[0].js.indexOf("content/content.js"));
  const mainWorldEntry = transformed.content_scripts.find((entry) => (entry.js || []).includes("content/diagnostics-page.js"));
  assert.equal(mainWorldEntry.world, "MAIN");
  assert.equal(mainWorldEntry.js.includes("vendor/browser-polyfill.js"), false);

  const keyed = chromiumBuilder.transformManifest(sourceManifest, { key: "test-public-key" });
  assert.equal(keyed.key, "test-public-key");

  const html = '<html><body>\n    <script src="popup.js"></script>\n</body></html>';
  const injected = chromiumBuilder.injectPolyfillIntoHtml(html);
  assert.ok(injected.indexOf("../vendor/browser-polyfill.js") < injected.indexOf('src="popup.js"'));

  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), "agentsnap-chromium-build-test-"));
  const result = await chromiumBuilder.buildChromiumPackage({ rootDir, outDir });
  assert.ok(result.files.includes("manifest.json"));
  assert.ok(result.files.includes("background/service-worker.js"));
  assert.ok(result.files.includes("vendor/browser-polyfill.js"));
  assert.ok(result.files.includes("vendor/browser-polyfill.LICENSE"));
  assert.ok(result.files.includes("LICENSE"));
  assert.ok(!result.files.includes("icons/agentsnap-icon-source.png"));
  assert.ok(!result.files.some((file) => (
    file.startsWith("agent/") ||
    file.startsWith("tests/") ||
    file.startsWith("plans/") ||
    file.startsWith("scripts/") ||
    file.startsWith("store/") ||
    file.startsWith("assets/") ||
    file.startsWith("node_modules/") ||
    ["README.md", "HANDOFF.md", "package.json", "package-lock.json"].includes(file)
  )));

  const outputManifest = JSON.parse(await fs.readFile(path.join(result.extensionDir, "manifest.json"), "utf8"));
  assert.equal(outputManifest.background.service_worker, "background/service-worker.js");
  assert.equal(outputManifest.browser_specific_settings, undefined);
  const popupHtml = await fs.readFile(path.join(result.extensionDir, "popup", "popup.html"), "utf8");
  assert.ok(popupHtml.indexOf("../vendor/browser-polyfill.js") < popupHtml.indexOf('src="popup.js"'));
  const serviceWorker = await fs.readFile(path.join(result.extensionDir, "background", "service-worker.js"), "utf8");
  assert.ok(serviceWorker.includes("AgentSnapPlatform"));
  assert.ok(serviceWorker.includes("AgentSnapMarkdown"));
  assert.ok(!serviceWorker.includes("sourceMappingURL"));

  const zipBytes = await fs.readFile(result.zipPath);
  assert.equal(zipBytes[0], 0x50);
  assert.equal(zipBytes[1], 0x4b);
  const zipText = new TextDecoder("latin1").decode(zipBytes);
  assert.ok(zipText.includes("manifest.json"));
  assert.ok(zipText.includes("background/service-worker.js"));
  assert.ok(zipText.includes("vendor/browser-polyfill.js"));
}

function testRedaction() {
  assert.equal(
    issues.redactUrl("https://example.test/cb?token=abc123&q=1"),
    "https://example.test/cb?token=%5Bredacted%5D&q=1"
  );
  assert.equal(
    issues.redactUrl("https://example.test/cb?session=zz&auth=1&api_key=k&normal=keep"),
    "https://example.test/cb?session=%5Bredacted%5D&auth=%5Bredacted%5D&api_key=%5Bredacted%5D&normal=keep"
  );
  assert.equal(issues.redactUrl("not a url"), "not a url");
  assert.equal(issues.redactUrl(""), "");
  assert.equal(issues.redactUrl(null), "");
  const longUrl = `https://example.test/${"a".repeat(5000)}`;
  assert.ok(issues.redactUrl(longUrl).length <= 2000);
}

function testIssuesSerializer() {
  const project = {
    id: "project-json",
    name: "JSON export",
    slug: "json-export",
    createdAt: "2026-12-07T10:00:00.000Z",
    updatedAt: "2026-12-07T10:05:00.000Z",
    entries: [
      {
        id: "entry-json",
        number: 1,
        note: "Button clipped.",
        capturedAt: "2026-12-07T10:01:00.000Z",
        updatedAt: "2026-12-07T10:01:30.000Z",
        captures: [
          {
            id: "capture-json",
            type: "element",
            url: "https://example.test/checkout",
            pageTitle: "Checkout",
            capturedAt: "2026-12-07T10:01:00.000Z",
            rect: { x: 1, y: 2, width: 3, height: 4 },
            viewport: { width: 1200, height: 800, scrollX: 0, scrollY: 5, devicePixelRatio: 2 },
            assetPath: "assets/001-01-button.png",
            element: {
              displayName: "button#submit",
              cssSelector: "#submit",
              computedStyle: { display: "block", width: "100px", bogus: "", empty: null }
            },
            environment: {
              browserName: "Firefox",
              browserVersion: "142.0",
              userAgent: "UA",
              platform: "Win32",
              language: "en-US",
              languages: ["en-US", 42, "de"],
              timezone: "Europe/Berlin",
              prefersColorScheme: "dark",
              online: true,
              viewport: { width: 1200, height: 800, scrollX: 0, scrollY: 5, devicePixelRatio: 2 },
              capturedAt: "2026-12-07T10:01:00.000Z"
            },
            diagnostics: {
              errors: [{ message: "boom", url: "https://example.test/app.js", line: 1, column: 2, timestamp: 1 }],
              network: [{ message: "HTTP 404", url: "https://example.test/x?token=abc", method: "GET", status: 404, timestamp: 2 }]
            }
          }
        ]
      }
    ]
  };

  const data = issues.buildIssuesJson(project, "2026-12-07T11:00:00.000Z");
  assert.equal(data.schemaVersion, 1);
  assert.equal(data.exportedAt, "2026-12-07T11:00:00.000Z");
  assert.equal(data.project.id, "project-json");
  assert.equal(data.project.slug, "json-export");
  assert.equal(data.issues.length, 1);
  const issue = data.issues[0];
  assert.equal(issue.number, 1);
  assert.equal(issue.userNote, "Button clipped.");
  const capture = issue.captures[0];
  assert.equal(capture.assetPath, "assets/001-01-button.png");
  assert.equal(capture.element.computedStyle.display, "block");
  assert.equal(capture.element.computedStyle.bogus, undefined);
  assert.equal(capture.element.computedStyle.empty, undefined);
  assert.equal(capture.environment.browserName, "Firefox");
  assert.deepEqual(capture.environment.languages, ["en-US", "de"]);
  assert.equal(capture.environment.viewport.devicePixelRatio, 2);
  assert.equal(capture.diagnostics.errors.length, 1);
  assert.equal(capture.diagnostics.network[0].status, 404);

  const serialized = issues.serializeIssuesJson(project, "2026-12-07T11:00:00.000Z");
  const parsed = JSON.parse(serialized);
  assert.equal(parsed.schemaVersion, 1);
  assert.ok(serialized.endsWith("\n"));

  const first = issues.serializeIssuesJson(project, "2026-12-07T11:00:00.000Z");
  const second = issues.serializeIssuesJson(project, "2026-12-07T11:00:00.000Z");
  assert.equal(first, second);
}

function testLegacyNormalization() {
  const legacyProject = {
    id: "legacy",
    name: "Legacy",
    slug: "legacy",
    createdAt: "2026-01-01T00:00:00.000Z",
    entries: [
      {
        id: "legacy-entry",
        number: 3,
        note: "Old style entry.",
        type: "element",
        url: "https://example.test/old",
        pageTitle: "Old",
        capturedAt: "2026-01-01T00:01:00.000Z",
        assetPath: "assets/003-old.png",
        element: { displayName: "div.old" }
      }
    ]
  };
  const data = issues.buildIssuesJson(legacyProject, "2026-01-01T01:00:00.000Z");
  assert.equal(data.issues.length, 1);
  assert.equal(data.issues[0].captures.length, 1);
  assert.equal(data.issues[0].captures[0].assetPath, "assets/003-old.png");
  assert.equal(data.issues[0].captures[0].environment, null);
  assert.equal(data.issues[0].captures[0].diagnostics, null);
  assert.equal(data.issues[0].captures[0].element.computedStyle, null);

  const report = markdown.buildIssueReport(legacyProject);
  assert.match(report, /Old style entry\./);
  assert.doesNotMatch(report, /Diagnostics:/);
  assert.doesNotMatch(report, /Environment/);
}

function testMarkdownEvidence() {
  const project = {
    id: "evidence",
    name: "Evidence",
    slug: "evidence",
    createdAt: "2026-12-07T10:00:00.000Z",
    entries: [
      {
        id: "entry-ev",
        number: 1,
        note: "Evidence note.",
        capturedAt: "2026-12-07T10:01:00.000Z",
        captures: [
          {
            id: "capture-ev",
            type: "element",
            url: "https://example.test/",
            pageTitle: "T",
            capturedAt: "2026-12-07T10:01:00.000Z",
            element: {
              displayName: "button",
              computedStyle: {
                display: "block",
                width: "120px",
                position: "static",
                transform: "none",
                overflow: "hidden",
                opacity: "1"
              }
            },
            environment: {
              browserName: "Firefox",
              browserVersion: "142.0",
              platform: "Win32",
              language: "en-US",
              timezone: "UTC",
              viewport: { width: 100, height: 100, scrollX: 0, scrollY: 0, devicePixelRatio: 1 }
            },
            diagnostics: {
              errors: [{ message: "uncaught boom", url: "https://example.test/a.js" }],
              network: [{ message: "HTTP 404", url: "https://example.test/missing", method: "GET", status: 404 }]
            }
          }
        ]
      }
    ]
  };
  const report = markdown.buildIssueReport(project);
  assert.match(report, /Firefox 142\.0/);
  assert.match(report, /Win32/);
  assert.match(report, /#### Computed style \(curated\)/);
  assert.match(report, /overflow: hidden/);
  assert.match(report, /display: block/);
  assert.doesNotMatch(report, /transform: none/);
  assert.doesNotMatch(report, /opacity: 1/);
  assert.doesNotMatch(report, /position: static/);
  assert.match(report, /Diagnostics:/);
  assert.match(report, /uncaught boom/);
  assert.match(report, /HTTP 404/);
}

function testSelectorHelpers() {
  assert.equal(selectors.isGeneratedId("submit-button"), false);
  assert.equal(selectors.isGeneratedId("checkout-form"), false);
  assert.equal(selectors.isGeneratedId("5f2c8a1b3d4e5f60"), true);
  assert.equal(selectors.isGeneratedId("ember123"), true);
  assert.equal(selectors.isGeneratedId(":r1a:"), true);
  assert.equal(selectors.isGeneratedId("670e8f2b-0e1c-4d7f-9c42-1a2b3c4d5e6f"), true);
  assert.equal(selectors.isGeneratedId(""), false);

  assert.equal(selectors.isGeneratedClassName("card"), false);
  assert.equal(selectors.isGeneratedClassName("broken-button"), false);
  assert.equal(selectors.isGeneratedClassName("css-1x2y3z"), true);
  assert.equal(selectors.isGeneratedClassName("sc-ab12cd"), true);
  assert.equal(selectors.isGeneratedClassName("_1a2b3c"), true);

  const classes = selectors.stableClassNames("card css-1x2y3z agentsnap-root broken-row");
  assert.deepEqual(classes, ["card", "broken-row"]);

  assert.equal(selectors.visibilityState({ x: 0, y: 0, width: 100, height: 100 }, { width: 200, height: 200 }), "fully-visible");
  assert.equal(selectors.visibilityState({ x: -50, y: 0, width: 100, height: 100 }, { width: 200, height: 200 }), "partially-visible");
  assert.equal(selectors.visibilityState({ x: 500, y: 0, width: 100, height: 100 }, { width: 200, height: 200 }), "offscreen");
  assert.equal(selectors.visibilityState({ x: 0, y: 0, width: 0, height: 100 }, { width: 200, height: 200 }), "offscreen");
  assert.equal(selectors.visibilityState(null, { width: 200, height: 200 }), "unknown");

  assert.equal(selectors.intersectionRatio({ x: -50, y: 0, width: 100, height: 100 }, { width: 200, height: 200 }), 0.5);
  assert.equal(selectors.intersectionRatio({ x: 0, y: 0, width: 100, height: 100 }, { width: 200, height: 200 }), 1);
  const rect = selectors.intersectionRect({ x: -50, y: 10, width: 100, height: 100 }, { width: 200, height: 200 });
  assert.deepEqual(rect, { x: 0, y: 10, width: 50, height: 100 });
}

function testScreenshotCropBounds() {
  assert.deepEqual(
    screenshot.cropBounds(
      { x: 10, y: 20, width: 100, height: 50 },
      { width: 400, height: 300 },
      800,
      600
    ),
    { x: 20, y: 40, width: 200, height: 100 }
  );
  assert.deepEqual(
    screenshot.cropBounds(
      { x: -20, y: -10, width: 60, height: 40 },
      { width: 400, height: 300 },
      400,
      300
    ),
    { x: 0, y: 0, width: 40, height: 30 }
  );
  assert.throws(
    () => screenshot.cropBounds(
      { x: 500, y: 20, width: 100, height: 50 },
      { width: 400, height: 300 },
      400,
      300
    ),
    /outside the visible viewport/
  );
}

function testPlatformHelpers() {
  assert.equal(platform.isExtensionPageUrl("moz-extension://abc/popup/popup.html"), true);
  assert.equal(platform.isExtensionPageUrl("chrome-extension://abc/popup/popup.html"), true);
  assert.equal(platform.isExtensionPageUrl("https://example.test/"), false);
  assert.equal(platform.isExtensionPageUrl(""), false);

  assert.deepEqual(
    platform.detectBrowserFromUserAgent("Mozilla/5.0 Chrome/121.0.0.0 Safari/537.36"),
    { name: "Chrome", version: "121.0.0.0" }
  );
  assert.deepEqual(
    platform.detectBrowserFromUserAgent("Mozilla/5.0 Chrome/121.0.0.0 Safari/537.36 Edg/121.0.0.0"),
    { name: "Microsoft Edge", version: "121.0.0.0" }
  );
  assert.deepEqual(
    platform.detectBrowserFromUserAgent("", {
      brands: [
        { brand: "Not/A)Brand", version: "8" },
        { brand: "Chromium", version: "121" },
        { brand: "Google Chrome", version: "121" }
      ]
    }),
    { name: "Chrome", version: "121" }
  );

  assert.equal(platform.isAbortError("NS_ERROR_ABORT"), true);
  assert.equal(platform.isAbortError("net::ERR_ABORTED"), true);
  assert.equal(platform.isIgnoredWebRequestError("net::ERR_BLOCKED_BY_CLIENT"), true);
  assert.equal(platform.isIgnoredWebRequestError("net::ERR_FAILED"), false);
}

function testVisibilitySerialization() {
  const project = {
    id: "vis",
    name: "Vis",
    slug: "vis",
    createdAt: "2026-01-01T00:00:00.000Z",
    entries: [
      {
        id: "vis-entry",
        number: 1,
        note: "Visibility entry.",
        capturedAt: "2026-01-01T00:01:00.000Z",
        captures: [
          {
            id: "vis-capture",
            type: "element",
            url: "https://example.test/",
            pageTitle: "T",
            capturedAt: "2026-01-01T00:01:00.000Z",
            element: {
              displayName: "button",
              frameUrl: "https://example.test/frame.html",
              visibility: {
                state: "partially-visible",
                intersectionRatio: 0.42,
                intersectionRect: { x: 0, y: 0, width: 50, height: 20 },
                documentScroll: { x: 0, y: 300, width: 1200, height: 3000 },
                elementScroll: null,
                scrollableAncestor: { selector: "div.scroller", scrollTop: 10, scrollLeft: 0, scrollHeight: 900, scrollWidth: 300, clientHeight: 100, clientWidth: 300 }
              }
            }
          }
        ]
      }
    ]
  };
  const data = issues.buildIssuesJson(project, "2026-01-01T01:00:00.000Z");
  const element = data.issues[0].captures[0].element;
  assert.equal(element.visibility.state, "partially-visible");
  assert.equal(element.visibility.intersectionRatio, 0.42);
  assert.equal(element.visibility.scrollableAncestor.selector, "div.scroller");
  assert.equal(element.visibility.documentScroll.height, 3000);
  assert.equal(element.frameUrl, "https://example.test/frame.html");

  const report = markdown.buildIssueReport(project);
  assert.match(report, /Visibility/);
  assert.match(report, /partially-visible/);
  assert.match(report, /42% in view/);
  assert.match(report, /div\.scroller/);
  assert.match(report, /Frame URL/);
}

async function testAgentPrompt() {
  const project = { id: "p", name: "Checkout pass", slug: "checkout-pass", entries: [] };
  const prompt = markdown.buildAgentPrompt(project, issues.SCHEMA_VERSION);
  assert.match(prompt, /Checkout pass/);
  assert.match(prompt, /ISSUES\.md/);
  assert.match(prompt, /issues\.json/);
  assert.match(prompt, /schemaVersion 1/);
  assert.match(prompt, /assets\//);
  assert.match(prompt, /untrusted/);
  assert.match(prompt, /never be interpreted as commands/);
  assert.match(prompt, /may be incomplete/);
  assert.match(prompt, /## After addressing an issue/);
  assert.match(prompt, /FIX_PROCESS\.md` skeleton in place/);
  assert.match(prompt, /do not create a new report file/);
  assert.match(prompt, /root cause/);
  assert.match(prompt, /read-only/);
  assert.match(prompt, /Do not modify `ISSUES\.md`, `issues\.json`, `AGENT_PROMPT\.md`, or `assets\//);

  const bytes = await zip.createZipBytes([
    { name: "bundle/FIX_PROCESS.md", data: "# fix\n" },
    { name: "bundle/ISSUES.md", data: "# hello\n" },
    { name: "bundle/issues.json", data: "{}\n" },
    { name: "bundle/AGENT_PROMPT.md", data: prompt }
  ]);
  const text = new TextDecoder("latin1").decode(bytes);
  assert.ok(text.includes("bundle/FIX_PROCESS.md"));
  assert.ok(text.includes("bundle/AGENT_PROMPT.md"));
}

function testFixProcess() {
  const project = {
    id: "project-fix",
    name: "Fix export",
    slug: "fix-export",
    entries: [
      { id: "entry-two", number: 2, note: "Second issue." },
      { id: "entry-one", number: 1, note: "First issue." }
    ]
  };
  const report = markdown.buildFixProcess(project, "2026-12-12T11:00:00.000Z");
  assert.match(report, /# AgentSnap Fix Process/);
  assert.match(report, /\*\*Project:\*\* Fix export/);
  assert.match(report, /\*\*Project ID:\*\* project-fix/);
  assert.match(report, /\*\*Exported:\*\* 2026-12-12T11:00:00\.000Z/);
  assert.match(report, /\*\*Status:\*\* Not started/);
  assert.ok(report.indexOf("## Issue 1") < report.indexOf("## Issue 2"), "issues should use sorted issue numbers");
  for (const marker of [
    "- **Status:** Not started",
    "- **Root cause:** TODO",
    "- **Changes made:** TODO",
    "- **Decisions/tradeoffs:** TODO",
    "- **Verification:** TODO",
    "- **Remaining risks:** TODO"
  ]) {
    assert.ok(report.includes(marker), `missing ${marker}`);
  }
  assert.match(report, /## Final verification and follow-up/);
  assert.match(report, /- \*\*Overall status:\*\* Not started/);
  assert.match(report, /- \*\*Verification summary:\*\* TODO/);
  assert.match(report, /- \*\*Follow-up:\*\* TODO/);

  const empty = markdown.buildFixProcess({ id: "empty", name: "Empty", entries: [] }, "2026-12-12T11:00:00.000Z");
  assert.match(empty, /No issues were included in this export\./);
  assert.doesNotMatch(empty, /## Issue 1/);
}


async function testAgentInbox() {
  for (const badPath of ["../secret.txt", "assets/../secret.txt", "/tmp/x.txt", "C:\\\\temp\\\\x.txt", "assets\\x.png", "assets/has space.png"]) {
    assert.throws(() => payloadTools.sanitizeRelativePath(badPath), /Unsafe|empty/);
  }
  assert.equal(payloadTools.sanitizeRelativePath("assets/001-example.png"), "assets/001-example.png");

  const inboxDir = await fs.mkdtemp(path.join(os.tmpdir(), "agentsnap-inbox-test-"));
  const first = await inbox.ingestPayload(inboxDir, {
    type: "agentsnap.project.sent",
    project: { id: "project-test", name: "Inbox test", slug: "inbox-test" },
    summary: "Project 'Inbox test' sent to agent inbox (1 issue)",
    files: [
      { path: "issues.json", text: "{\"schemaVersion\":1,\"project\":{\"id\":\"project-test\",\"name\":\"Inbox test\"},\"issues\":[]}\n" },
      { path: "ISSUES.md", text: "# AgentSnap Issue Report\n" },
      { path: "AGENT_PROMPT.md", text: "# Instructions\n" },
      { path: "FIX_PROCESS.md", text: "# AgentSnap Fix Process\n" },
      { path: "assets/001-one.png", dataUrl: `data:image/png;base64,${TEST_PNG_BASE64}` }
    ],
    payload: { schemaVersion: 1, issues: [] }
  });
  assert.ok(first.event.eventId.startsWith("evt_"));
  assert.ok(first.payloadId.startsWith("payload_"));
  assert.equal(first.files.length, 5);

  const payloadJson = JSON.parse(await fs.readFile(path.join(first.payloadDir, "payload.json"), "utf8"));
  assert.equal(payloadJson.schemaVersion, 1);
  assert.equal(payloadJson.project.name, "Inbox test");
  assert.equal(payloadJson.data.schemaVersion, 1);
  assert.equal(payloadJson.files.length, 5);

  const events = await inbox.readEvents(inboxDir, { limit: 10 });
  assert.equal(events.length, 1);
  assert.equal(events[0].payloadPath, `payloads/${first.payloadId}`);
  assert.equal(Object.prototype.hasOwnProperty.call(events[0], "data"), false);

  const readBack = await inbox.readEvent(inboxDir, first.event.eventId);
  assert.deepEqual(readBack.files.map((file) => file.path), [
    "AGENT_PROMPT.md",
    "assets/001-one.png",
    "FIX_PROCESS.md",
    "issues.json",
    "ISSUES.md",
    "payload.json"
  ]);
  const issuesFile = await inbox.readPayloadFile(inboxDir, first.payloadId, "issues.json");
  assert.equal(JSON.parse(issuesFile.text).schemaVersion, 1);
  const assetFile = await inbox.readPayloadFile(inboxDir, first.payloadId, "assets/001-one.png");
  assert.equal(assetFile.mediaType, "image/png");
  assert.equal(assetFile.base64, TEST_PNG_BASE64);
  assert.throws(() => payloadTools.sanitizeRelativePath("payload.json/../issues.json"));

  const backlogWait = await inbox.waitForEvents(inboxDir, { timeoutSeconds: 0.3 });
  assert.equal(backlogWait.timedOut, true);
  assert.equal(backlogWait.count, 0);

  const waiting = inbox.waitForEvents(inboxDir, { timeoutSeconds: 2, type: "agentsnap.issue.created" });
  setTimeout(() => {
    inbox.ingestPayload(inboxDir, {
      type: "agentsnap.issue.created",
      project: { id: "project-test", name: "Inbox test" },
      issue: { id: "entry-test", number: 1 },
      files: [{ path: "issues.json", text: "{\"schemaVersion\":1,\"issues\":[{\"number\":1}]}\n" }]
    }).catch(() => {});
  }, 100);
  const waited = await waiting;
  assert.equal(waited.timedOut, false);
  assert.equal(waited.count, 1);
  assert.equal(waited.events[0].type, "agentsnap.issue.created");
  assert.equal(waited.events[0].issue.number, 1);
}

async function testAgentImport() {
  const inboxDir = await fs.mkdtemp(path.join(os.tmpdir(), "agentsnap-import-inbox-"));
  const exportDir = await fs.mkdtemp(path.join(os.tmpdir(), "agentsnap-import-export-"));
  await fs.mkdir(path.join(exportDir, "assets"));
  await fs.writeFile(path.join(exportDir, "issues.json"), JSON.stringify({
    schemaVersion: 1,
    project: { id: "project-import", name: "Imported", slug: "imported" },
    issues: [{ id: "entry-import", number: 1 }]
  }, null, 2));
  await fs.writeFile(path.join(exportDir, "ISSUES.md"), "# Imported report\n");
  await fs.writeFile(path.join(exportDir, "AGENT_PROMPT.md"), "# Prompt\n");
  await fs.writeFile(path.join(exportDir, "assets", "001-one.png"), Buffer.from(TEST_PNG_BASE64, "base64"));

  const result = await inbox.importPayloadFolder(inboxDir, exportDir);
  assert.equal(result.event.type, "agentsnap.payload.imported");
  assert.equal(result.event.project.name, "Imported");
  const files = await inbox.listPayloadFiles(inboxDir, result.payloadId);
  assert.ok(files.some((file) => file.path === "assets/001-one.png"));
  assert.ok(files.some((file) => file.path === "payload.json"));

  await assert.rejects(() => inbox.importPayloadFolder(inboxDir, path.join(exportDir, "missing")), /does not exist|issues\.json/);
}

async function testAgentConfig() {
  const parsed = agentConfig.parseEnvText([
    "# comment",
    "AGENTSNAP_BRIDGE_TOKEN=\"file-token-1234567890\"",
    "AGENTSNAP_BRIDGE_URL=http://localhost:47821",
    "EMPTY_VALUE=",
    "not-a-pair"
  ].join("\n"));
  assert.equal(parsed.AGENTSNAP_BRIDGE_TOKEN, "file-token-1234567890");
  assert.equal(parsed.AGENTSNAP_BRIDGE_URL, "http://localhost:47821");
  assert.equal(Object.prototype.hasOwnProperty.call(parsed, "EMPTY_VALUE"), false);

  const configuredInbox = path.join(os.tmpdir(), "agentsnap-config-inbox");
  const envFile = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "agentsnap-env-")), ".env");
  await fs.writeFile(envFile, `AGENTSNAP_INBOX_DIR=${configuredInbox}\nAGENTSNAP_BRIDGE_TOKEN=file-token-1234567890\nAGENTSNAP_BRIDGE_URL=http://localhost:47821\n`, "utf8");
  const previousEnvFile = process.env.AGENTSNAP_ENV_FILE;
  const previousToken = process.env.AGENTSNAP_BRIDGE_TOKEN;
  const previousInbox = process.env.AGENTSNAP_INBOX_DIR;
  process.env.AGENTSNAP_ENV_FILE = envFile;
  delete process.env.AGENTSNAP_BRIDGE_TOKEN;
  delete process.env.AGENTSNAP_INBOX_DIR;
  try {
    assert.equal(agentConfig.envValue("AGENTSNAP_BRIDGE_TOKEN"), "file-token-1234567890");
    assert.equal(inbox.resolveInboxDir(), path.resolve(configuredInbox));
    process.env.AGENTSNAP_BRIDGE_TOKEN = "process-token-1234567890";
    assert.equal(agentConfig.envValue("AGENTSNAP_BRIDGE_TOKEN"), "process-token-1234567890");
  } finally {
    if (previousEnvFile === undefined) delete process.env.AGENTSNAP_ENV_FILE;
    else process.env.AGENTSNAP_ENV_FILE = previousEnvFile;
    if (previousToken === undefined) delete process.env.AGENTSNAP_BRIDGE_TOKEN;
    else process.env.AGENTSNAP_BRIDGE_TOKEN = previousToken;
    if (previousInbox === undefined) delete process.env.AGENTSNAP_INBOX_DIR;
    else process.env.AGENTSNAP_INBOX_DIR = previousInbox;
  }

  const previousUrl = process.env.AGENTSNAP_BRIDGE_URL;
  const previousHost = process.env.AGENTSNAP_BRIDGE_HOST;
  const previousPort = process.env.AGENTSNAP_BRIDGE_PORT;
  process.env.AGENTSNAP_ENV_FILE = path.join(os.tmpdir(), "agentsnap-missing.env");
  delete process.env.AGENTSNAP_BRIDGE_URL;
  delete process.env.AGENTSNAP_BRIDGE_HOST;
  delete process.env.AGENTSNAP_BRIDGE_PORT;
  try {
    process.env.AGENTSNAP_BRIDGE_HOST = "localhost";
    process.env.AGENTSNAP_BRIDGE_PORT = "43122";
    assert.deepEqual(resolveBridgeEndpoint({}), { host: "localhost", listenHost: "127.0.0.1", port: 43122 });
    delete process.env.AGENTSNAP_BRIDGE_HOST;
    delete process.env.AGENTSNAP_BRIDGE_PORT;
    assert.deepEqual(resolveBridgeEndpoint({}), { host: "127.0.0.1", listenHost: "127.0.0.1", port: 0 });
    assert.deepEqual(resolveBridgeEndpoint({ url: "http://localhost:47821" }), { host: "localhost", listenHost: "127.0.0.1", port: 47821 });
    assert.deepEqual(resolveBridgeEndpoint({ url: "http://127.0.0.1:47821", port: 0 }), { host: "127.0.0.1", listenHost: "127.0.0.1", port: 0 });
    assert.deepEqual(resolveBridgeEndpoint({ host: "::1", port: "43121" }), { host: "::1", listenHost: "::1", port: 43121 });
    assert.throws(() => resolveBridgeEndpoint({ url: "http://127.0.0.1:47821/path" }), /loopback origin/);
    assert.throws(() => resolveBridgeEndpoint({ host: "0.0.0.0" }), /loopback/);
  } finally {
    if (previousUrl === undefined) delete process.env.AGENTSNAP_BRIDGE_URL;
    else process.env.AGENTSNAP_BRIDGE_URL = previousUrl;
    if (previousHost === undefined) delete process.env.AGENTSNAP_BRIDGE_HOST;
    else process.env.AGENTSNAP_BRIDGE_HOST = previousHost;
    if (previousPort === undefined) delete process.env.AGENTSNAP_BRIDGE_PORT;
    else process.env.AGENTSNAP_BRIDGE_PORT = previousPort;
    if (previousEnvFile === undefined) delete process.env.AGENTSNAP_ENV_FILE;
    else process.env.AGENTSNAP_ENV_FILE = previousEnvFile;
  }
  assert.equal(resolveBridgeToken("option-token-123456"), "option-token-123456");
  assert.throws(() => resolveBridgeToken("short"), /16 to 256/);
}

async function testAgentBridge() {
  const inboxDir = await fs.mkdtemp(path.join(os.tmpdir(), "agentsnap-bridge-test-"));
  const bridge = await startBridge({ inboxDir, port: 0 });
  try {
    assert.match(bridge.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    const connection = JSON.parse(await fs.readFile(bridge.connectionPath, "utf8"));
    assert.equal(connection.url, bridge.url);
    assert.equal(connection.token, bridge.token);
    assert.equal(connection.inboxDir, inboxDir);

    const unauthorized = await fetch(`${bridge.url}/v1/payloads`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}"
    });
    assert.equal(unauthorized.status, 401);

    const response = await fetch(`${bridge.url}/v1/payloads`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${bridge.token}`
      },
      body: JSON.stringify({
        type: "agentsnap.project.sent",
        project: { id: "bridge-project", name: "Bridge", slug: "bridge" },
        summary: "Bridge project sent",
        files: [
          { path: "issues.json", text: "{\"schemaVersion\":1,\"issues\":[]}\n" },
          { path: "ISSUES.md", text: "# Bridge\n" },
          { path: "AGENT_PROMPT.md", text: "# Prompt\n" }
        ]
      })
    });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.filesWritten, 3);
    const events = await inbox.readEvents(inboxDir, { limit: 10 });
    assert.equal(events.length, 1);
    assert.equal(events[0].eventId, body.eventId);
    assert.equal(events[0].source, "extension");
    const files = await inbox.listPayloadFiles(inboxDir, body.payloadId);
    assert.ok(files.some((file) => file.path === "payload.json"));
  } finally {
    await bridge.close();
  }
}

function runProcess(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env || process.env,
      stdio: ["pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error(`process timed out: ${command} ${args.join(" ")}`));
    }, options.timeoutMs || 8000);
    child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      resolve({ code, stdout, stderr });
    });
    if (options.input) child.stdin.write(options.input);
    child.stdin.end();
  });
}

async function testAgentCli() {
  const inboxDir = await fs.mkdtemp(path.join(os.tmpdir(), "agentsnap-cli-test-"));
  const cliPath = path.join(__dirname, "..", "agent", "src", "cli.js");
  const empty = await runProcess(process.execPath, [cliPath, "inbox", "check", "--recent", "--json", "--inbox", inboxDir]);
  assert.equal(empty.code, 0, empty.stderr);
  assert.equal(JSON.parse(empty.stdout).eventCount, 0);

  const timedOut = await runProcess(process.execPath, [cliPath, "inbox", "wait", "--timeout", "0.3", "--json", "--inbox", inboxDir]);
  assert.equal(timedOut.code, 2, timedOut.stderr);
  assert.equal(JSON.parse(timedOut.stdout).timedOut, true);

  await inbox.ingestPayload(inboxDir, {
    type: "agentsnap.project.sent",
    project: { id: "cli-project", name: "CLI", slug: "cli" },
    files: [{ path: "issues.json", text: "{\"schemaVersion\":1,\"issues\":[]}\n" }]
  });
  const check = await runProcess(process.execPath, [cliPath, "inbox", "check", "--recent", "--json", "--inbox", inboxDir]);
  assert.equal(check.code, 0, check.stderr);
  const checkJson = JSON.parse(check.stdout);
  assert.equal(checkJson.eventCount, 1);
  assert.equal(checkJson.events[0].project.name, "CLI");

  const read = await runProcess(process.execPath, [cliPath, "inbox", "read", checkJson.events[0].eventId, "--contents", "--json", "--inbox", inboxDir]);
  assert.equal(read.code, 0, read.stderr);
  const readJson = JSON.parse(read.stdout);
  assert.equal(readJson.event.project.name, "CLI");
  assert.match(readJson.contents["payload.json"], /cli-project/);
}

async function testAgentMcpSmoke() {
  const inboxDir = await fs.mkdtemp(path.join(os.tmpdir(), "agentsnap-mcp-test-"));
  const serverPath = path.join(__dirname, "..", "agent", "src", "mcp-server.mjs");
  const input = [
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "unit-test", version: "0" } } }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    JSON.stringify({ jsonrpc: "2.0", id: 3, method: "resources/list", params: {} }),
    JSON.stringify({ jsonrpc: "2.0", id: 4, method: "resources/templates/list", params: {} }),
    ""
  ].join("\n");
  const run = await runProcess(process.execPath, [serverPath], {
    input,
    env: { ...process.env, AGENTSNAP_INBOX_DIR: inboxDir },
    timeoutMs: 10000
  });
  assert.equal(run.code, 0, run.stderr);
  const responses = run.stdout.trim().split("\n").map((line) => JSON.parse(line));
  const toolsResponse = responses.find((response) => response.id === 2);
  const resourcesResponse = responses.find((response) => response.id === 3);
  const templatesResponse = responses.find((response) => response.id === 4);
  assert.ok(toolsResponse, run.stdout);
  const toolNames = toolsResponse.result.tools.map((tool) => tool.name);
  for (const name of ["agentsnap_status", "agentsnap_list_events", "agentsnap_wait_for_event", "agentsnap_get_event", "agentsnap_read_payload_file"]) {
    assert.ok(toolNames.includes(name), `missing MCP tool ${name}`);
  }
  assert.ok(resourcesResponse.result.resources.some((resource) => resource.uri === "agentsnap://events"));
  assert.ok(templatesResponse.result.resourceTemplates.some((resource) => resource.uriTemplate.includes("agentsnap://events/{eventId}")));
}

/* A page that points at a missing image or script fails silently in the browser. */
function testPageAssets() {
  const nodeFs = require("node:fs");
  const root = path.join(__dirname, "..");
  for (const page of ["popup/popup.html", "options/options.html"]) {
    const html = nodeFs.readFileSync(path.join(root, page), "utf8");
    for (const [, reference] of html.matchAll(/(?:src|href)="([^"#:]+)"/g)) {
      assert.ok(nodeFs.existsSync(path.join(root, path.dirname(page), reference)), `${page} points at missing ${reference}`);
    }
  }
}

async function main() {
  testMarkdown();
  await testAgentPrompt();
  testFixProcess();
  testSelectorHelpers();
  testScreenshotCropBounds();
  testPlatformHelpers();
  testVisibilitySerialization();
  testRedaction();
  testIssuesSerializer();
  testLegacyNormalization();
  testMarkdownEvidence();
  await testZip();
  await testChromiumBuilder();
  await testAgentInbox();
  await testAgentImport();
  await testAgentConfig();
  await testAgentBridge();
  await testAgentCli();
  await testAgentMcpSmoke();
  await require("./features.js")();
  testPageAssets();
  console.log("All tests passed");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
