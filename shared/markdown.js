(function initAgentSnapMarkdown(root, factory) {
  const api = factory();
  root.AgentSnapMarkdown = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof self !== "undefined" ? self : globalThis, function createMarkdownApi() {
  function slugify(value, fallback = "capture") {
    const slug = String(value || "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64)
      .replace(/^-+|-+$/g, "");
    return slug || fallback;
  }

  function formatDate(value) {
    if (!value) return "unknown";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toISOString();
  }

  function mdInline(value) {
    return String(value ?? "").replace(/\r?\n/g, " ").trim();
  }

  function mdCode(value) {
    return `\`${String(value ?? "").replace(/`/g, "\\`")}\``;
  }

  function round(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return 0;
    return Math.round(number * 100) / 100;
  }

  function rectText(rect) {
    if (!rect) return "unknown";
    return ["x", "y", "width", "height"].map((key) => `${key}=${round(rect[key])}`).join(", ");
  }

  function pushField(lines, label, value, code = false) {
    if (value === undefined || value === null || value === "") return;
    lines.push(`**${label}:** ${code ? mdCode(value) : mdInline(value)}  `);
  }

  function codeFenceFor(text) {
    const source = String(text || "");
    let longest = 2;
    const matches = source.match(/`+/g) || [];
    for (const match of matches) longest = Math.max(longest, match.length);
    return "`".repeat(longest + 1);
  }

  function tableCell(value) {
    return mdInline(value).replace(/\|/g, "\\|");
  }

  function capturesForEntry(entry) {
    if (Array.isArray(entry.captures) && entry.captures.length > 0) return entry.captures;
    return [{
      id: entry.id,
      type: entry.type,
      url: entry.url,
      pageTitle: entry.pageTitle,
      capturedAt: entry.capturedAt,
      rect: entry.rect,
      viewport: entry.viewport,
      element: entry.element,
      assetPath: entry.assetPath,
      screenshotError: entry.screenshotError
    }];
  }

  function buildCaptureSection(capture, entryNumber, captureIndex) {
    const lines = [];
    const label = `Capture ${captureIndex + 1}`;
    lines.push(`### ${label}: ${capture.type || "unknown"}`, "");
    pushField(lines, "URL", capture.url);
    pushField(lines, "Page title", capture.pageTitle);
    pushField(lines, "Captured", formatDate(capture.capturedAt));

    if (capture.type === "element" && capture.element) {
      const element = capture.element;
      pushField(lines, "Element", element.displayName, true);
      pushField(lines, "CSS selector", element.cssSelector, true);
      pushField(lines, "XPath", element.xpath, true);
      pushField(lines, "Visible text", element.textSnippet);
      pushField(lines, "Role", element.role, true);
      pushField(lines, "ARIA label", element.ariaLabel, true);
      pushField(lines, "Test id", element.testId, true);
      pushField(lines, "Parent path", element.parentPath, true);
    }

    if (capture.rect) pushField(lines, "Bounding rect", rectText(capture.rect));
    if (capture.viewport) {
      pushField(
        lines,
        "Viewport",
        `width=${round(capture.viewport.width)}, height=${round(capture.viewport.height)}, scrollX=${round(capture.viewport.scrollX)}, scrollY=${round(capture.viewport.scrollY)}, devicePixelRatio=${round(capture.viewport.devicePixelRatio)}`
      );
    }
    if (capture.screenshotError) {
      pushField(lines, "Screenshot status", `capture failed: ${capture.screenshotError}`);
    }

    if (capture.assetPath) {
      lines.push("", `![Issue ${entryNumber} ${label}](${capture.assetPath})`, "");
    }

    if (capture.element && capture.element.outerHtmlSnippet) {
      const html = capture.element.outerHtmlSnippet;
      const fence = codeFenceFor(html);
      lines.push(`#### ${label} DOM context`, "", `${fence}html`, html, fence, "");
    }

    return lines.join("\n");
  }

  function buildEntry(entry) {
    const lines = [];
    const captures = capturesForEntry(entry);
    const number = String(entry.number || 0).padStart(1, "0");
    lines.push(`## ${number}.`, "");
    pushField(lines, "Captured", formatDate(entry.capturedAt || (captures[0] && captures[0].capturedAt)));
    pushField(lines, "Updated", formatDate(entry.updatedAt));
    pushField(lines, "Capture count", captures.length);
    lines.push("", "### User note", "", String(entry.note || "(none)").trim() || "(none)", "");
    captures.forEach((capture, index) => {
      lines.push(buildCaptureSection(capture, entry.number || 0, index), "");
    });
    return lines.join("\n");
  }

  function buildIssueReport(project) {
    const entries = [...(project.entries || [])].sort((a, b) => (a.number || 0) - (b.number || 0));
    const lines = [
      "# AgentSnap Issue Report",
      "",
      `**Project:** ${mdInline(project.name || "Untitled project")}  `,
      `**Project ID:** ${mdInline(project.id || "unknown")}  `,
      `**Created:** ${formatDate(project.createdAt)}  `,
      `**Exported:** ${formatDate(new Date().toISOString())}  `,
      `**Issue count:** ${entries.length}`,
      "",
      "## Summary",
      ""
    ];

    if (entries.length === 0) {
      lines.push("No issues captured.", "");
    } else {
      lines.push("| # | Captures | URL |", "| --- | --- | --- |");
      for (const entry of entries) {
        const captures = capturesForEntry(entry);
        const cells = [
          entry.number || "",
          captures.length,
          tableCell((captures[0] && captures[0].url) || "")
        ];
        lines.push(`| ${cells.join(" | ")} |`);
      }
      lines.push("");
    }

    lines.push("## Issues", "");
    for (const entry of entries) lines.push(buildEntry(entry));
    return `${lines.join("\n").replace(/\n{3,}/g, "\n\n")}\n`;
  }

  return {
    slugify,
    formatDate,
    buildIssueReport
  };
});
