/* AgentSnap isolated-world diagnostics buffer.
   Receives untrusted page-world posts, validates and bounds them, and exposes
   a snapshot for the capture flow. Entries expire after a short TTL. */
(function initAgentSnapDiagnostics() {
  if (window.__agentSnapDiagnostics) return;

  const TTL_MS = 5 * 60 * 1000;
  const MAX_PER_CATEGORY = 50;
  const MAX_TEXT = 500;
  const MAX_URL = 2000;
  const VALID_KINDS = new Set(["error", "rejection", "consoleError", "consoleWarning", "resourceError"]);
  const SENSITIVE_PARAM_PATTERN = /^(token|key|api[-_]?key|secret|password|passwd|pwd|session|sessionid|auth|authorization|access[-_]?token|refresh[-_]?token|credential|sig|signature|jwt|bearer)$/i;

  const buffers = {
    errors: [],
    rejections: [],
    consoleErrors: [],
    consoleWarnings: [],
    resourceErrors: []
  };

  const CATEGORY_BY_KIND = {
    error: "errors",
    rejection: "rejections",
    consoleError: "consoleErrors",
    consoleWarning: "consoleWarnings",
    resourceError: "resourceErrors"
  };

  function truncate(value, maximum = MAX_TEXT) {
    const text = String(value == null ? "" : value);
    return text.length > maximum ? `${text.slice(0, maximum)}…` : text;
  }

  function redactUrl(value) {
    const text = truncate(value, MAX_URL);
    if (!text) return "";
    let url;
    try {
      url = new URL(text);
    } catch (_error) {
      return text;
    }
    try {
      for (const key of Array.from(url.searchParams.keys())) {
        if (SENSITIVE_PARAM_PATTERN.test(key)) url.searchParams.set(key, "[redacted]");
      }
      return url.toString();
    } catch (_error) {
      return text;
    }
  }

  function prune(list, now) {
    while (list.length > 0 && now - list[0].timestamp > TTL_MS) list.shift();
  }

  function sanitizeEntry(payload, timestamp) {
    if (!payload || typeof payload !== "object") return null;
    const message = truncate(payload.message);
    if (!message) return null;
    return {
      message,
      url: redactUrl(payload.url),
      source: redactUrl(payload.source),
      line: Math.max(0, Math.min(100000, Number(payload.line) || 0)),
      column: Math.max(0, Math.min(100000, Number(payload.column) || 0)),
      timestamp: Number.isFinite(timestamp) ? timestamp : Date.now()
    };
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || typeof data !== "object" || data.agentsnapDiagnostics !== true) return;
    if (!VALID_KINDS.has(data.kind)) return;
    const entry = sanitizeEntry(data.payload, data.timestamp);
    if (!entry) return;
    const category = CATEGORY_BY_KIND[data.kind];
    const list = buffers[category];
    list.push(entry);
    if (list.length > MAX_PER_CATEGORY) list.splice(0, list.length - MAX_PER_CATEGORY);
  });

  function collect() {
    const now = Date.now();
    const snapshot = {};
    for (const [category, list] of Object.entries(buffers)) {
      prune(list, now);
      snapshot[category] = list.map((entry) => ({ ...entry }));
    }
    return snapshot;
  }

  window.__agentSnapDiagnostics = { collect };
})();
