const assert = require("node:assert/strict");
const markdown = require("../shared/markdown.js");
const zip = require("../shared/zip.js");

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

async function main() {
  testMarkdown();
  await testZip();
  console.log("All tests passed");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
