(function initAgentSnapIssues(root, factory) {
  const api = factory();
  root.AgentSnapIssues = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof self !== "undefined" ? self : globalThis, function createIssuesApi() {
  const SCHEMA_VERSION = 1;
  const SENSITIVE_PARAM_PATTERN = /^(token|key|api[-_]?key|secret|password|passwd|pwd|session|sessionid|auth|authorization|access[-_]?token|refresh[-_]?token|credential|sig|signature|jwt|bearer)$/i;

  function redactUrl(value) {
    const text = typeof value === "string" ? value : "";
    if (!text) return "";
    let url;
    try {
      url = new URL(text);
    } catch (_error) {
      return text.slice(0, 2000);
    }
    try {
      for (const key of Array.from(url.searchParams.keys())) {
        if (SENSITIVE_PARAM_PATTERN.test(key)) url.searchParams.set(key, "[redacted]");
      }
      if (url.username) url.username = "[redacted]";
      if (url.password) url.password = "[redacted]";
      return url.toString().slice(0, 2000);
    } catch (_error) {
      return text.slice(0, 2000);
    }
  }

  function text(value, fallback = "") {
    return typeof value === "string" ? value : fallback;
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

  function serializeRect(rect) {
    if (!rect || typeof rect !== "object") return null;
    return {
      x: Number(rect.x) || 0,
      y: Number(rect.y) || 0,
      width: Number(rect.width) || 0,
      height: Number(rect.height) || 0
    };
  }

  function serializeViewport(viewport) {
    if (!viewport || typeof viewport !== "object") return null;
    return {
      width: Number(viewport.width) || 0,
      height: Number(viewport.height) || 0,
      scrollX: Number(viewport.scrollX) || 0,
      scrollY: Number(viewport.scrollY) || 0,
      devicePixelRatio: Number(viewport.devicePixelRatio) || 1
    };
  }

  function serializeComputedStyle(style) {
    if (!style || typeof style !== "object") return null;
    const output = {};
    for (const key of Object.keys(style).sort()) {
      const value = style[key];
      if (typeof value === "string" && value) output[key] = value;
    }
    return Object.keys(output).length > 0 ? output : null;
  }

  function serializeVisibility(visibility) {
    if (!visibility || typeof visibility !== "object") return null;
    return {
      state: text(visibility.state),
      intersectionRatio: Number(visibility.intersectionRatio) || 0,
      intersectionRect: serializeRect(visibility.intersectionRect),
      documentScroll: visibility.documentScroll && typeof visibility.documentScroll === "object"
        ? {
            x: Number(visibility.documentScroll.x) || 0,
            y: Number(visibility.documentScroll.y) || 0,
            width: Number(visibility.documentScroll.width) || 0,
            height: Number(visibility.documentScroll.height) || 0
          }
        : null,
      elementScroll: visibility.elementScroll && typeof visibility.elementScroll === "object"
        ? { ...visibility.elementScroll }
        : null,
      scrollableAncestor: visibility.scrollableAncestor && typeof visibility.scrollableAncestor === "object"
        ? { ...visibility.scrollableAncestor }
        : null
    };
  }

  function serializeElement(element) {
    if (!element || typeof element !== "object") return null;
    return {
      displayName: text(element.displayName),
      cssSelector: text(element.cssSelector),
      xpath: text(element.xpath),
      tagName: text(element.tagName),
      id: text(element.id),
      className: text(element.className),
      textSnippet: text(element.textSnippet),
      outerHtmlSnippet: text(element.outerHtmlSnippet),
      parentPath: text(element.parentPath),
      role: text(element.role),
      ariaLabel: text(element.ariaLabel),
      testId: text(element.testId),
      name: text(element.name),
      frameUrl: text(element.frameUrl),
      computedStyle: serializeComputedStyle(element.computedStyle),
      visibility: serializeVisibility(element.visibility)
    };
  }

  function serializeEnvironment(environment) {
    if (!environment || typeof environment !== "object") return null;
    return {
      browserName: text(environment.browserName),
      browserVersion: text(environment.browserVersion),
      userAgent: text(environment.userAgent),
      platform: text(environment.platform),
      language: text(environment.language),
      languages: Array.isArray(environment.languages) ? environment.languages.filter((item) => typeof item === "string") : [],
      timezone: text(environment.timezone),
      prefersColorScheme: text(environment.prefersColorScheme),
      online: typeof environment.online === "boolean" ? environment.online : null,
      viewport: serializeViewport(environment.viewport),
      capturedAt: text(environment.capturedAt)
    };
  }

  function serializeDiagnosticsList(list) {
    if (!Array.isArray(list)) return [];
    return list.map((entry) => ({ ...(entry && typeof entry === "object" ? entry : {}) }));
  }

  function serializeDiagnostics(diagnostics) {
    if (!diagnostics || typeof diagnostics !== "object") return null;
    return {
      errors: serializeDiagnosticsList(diagnostics.errors),
      rejections: serializeDiagnosticsList(diagnostics.rejections),
      consoleErrors: serializeDiagnosticsList(diagnostics.consoleErrors),
      consoleWarnings: serializeDiagnosticsList(diagnostics.consoleWarnings),
      resourceErrors: serializeDiagnosticsList(diagnostics.resourceErrors),
      network: serializeDiagnosticsList(diagnostics.network)
    };
  }

  function serializeCapture(capture) {
    return {
      id: text(capture.id),
      type: capture.type === "region" ? "region" : "element",
      url: text(capture.url),
      pageTitle: text(capture.pageTitle),
      capturedAt: text(capture.capturedAt),
      rect: serializeRect(capture.rect),
      viewport: serializeViewport(capture.viewport),
      element: serializeElement(capture.element),
      environment: serializeEnvironment(capture.environment),
      diagnostics: serializeDiagnostics(capture.diagnostics),
      assetPath: capture.assetPath ? text(capture.assetPath) : null,
      originalAssetPath: capture.originalAssetPath ? text(capture.originalAssetPath) : null,
      annotated: Boolean(capture.originalAssetPath),
      screenshotError: capture.screenshotError ? text(capture.screenshotError) : null
    };
  }

  function serializeEntry(entry) {
    const captures = capturesForEntry(entry).map(serializeCapture);
    return {
      id: text(entry.id),
      number: Number(entry.number) || 0,
      userNote: text(entry.note),
      omittedEvidence: Array.isArray(entry.omittedEvidence) ? [...entry.omittedEvidence] : [],
      capturedAt: text(entry.capturedAt) || (captures[0] ? captures[0].capturedAt : ""),
      updatedAt: text(entry.updatedAt) || text(entry.capturedAt),
      captures
    };
  }

  function buildIssuesJson(project, exportedAt) {
    const entries = [...(project.entries || [])].sort((a, b) => (a.number || 0) - (b.number || 0));
    return {
      schemaVersion: SCHEMA_VERSION,
      exportedAt: text(exportedAt) || new Date().toISOString(),
      project: {
        id: text(project.id),
        name: text(project.name),
        slug: text(project.slug),
        createdAt: text(project.createdAt),
        updatedAt: text(project.updatedAt)
      },
      issues: entries.map(serializeEntry)
    };
  }

  function serializeIssuesJson(project, exportedAt) {
    return `${JSON.stringify(buildIssuesJson(project, exportedAt), null, 2)}\n`;
  }

  return {
    SCHEMA_VERSION,
    redactUrl,
    buildIssuesJson,
    serializeIssuesJson
  };
});
