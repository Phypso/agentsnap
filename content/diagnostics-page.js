/* AgentSnap page-world diagnostics collector.
   Runs in the page's main world at document_start so early runtime errors,
   unhandled rejections, console output, and resource failures are visible.
   Everything observed here is untrusted page-derived evidence; it is posted
   to the isolated world for validation, bounding, and redaction. */
(function initAgentSnapPageDiagnostics() {
  if (window.__agentSnapPageDiagnosticsLoaded) return;
  window.__agentSnapPageDiagnosticsLoaded = true;

  const MAX_TEXT = 500;
  const MAX_ENTRIES_PER_BATCH = 50;
  let postedCount = 0;
  const POSTED_LIMIT = 500;

  function truncate(value) {
    const text = String(value == null ? "" : value);
    return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
  }

  function post(kind, payload) {
    postedCount += 1;
    if (postedCount > POSTED_LIMIT) return;
    try {
      window.postMessage({
        agentsnapDiagnostics: true,
        kind,
        payload,
        timestamp: Date.now()
      }, window.location.origin === "null" ? "*" : window.location.origin);
    } catch (_error) {
    }
  }

  function describeError(error) {
    if (!error) return "";
    if (typeof error.message === "string") return truncate(error.message);
    return truncate(error);
  }

  window.addEventListener("error", (event) => {
    if (event.target && event.target !== window) {
      const target = event.target;
      post("resourceError", {
        message: `Resource failed to load: ${truncate(target.tagName || "element")}`,
        url: truncate(target.src || target.href || ""),
        source: truncate(window.location.href),
        line: 0,
        column: 0
      });
      return;
    }
    post("error", {
      message: truncate(event.message || describeError(event.error)),
      url: truncate(event.filename || window.location.href),
      source: truncate(event.filename || ""),
      line: Number(event.lineno) || 0,
      column: Number(event.colno) || 0
    });
  }, true);

  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    post("rejection", {
      message: truncate(reason && reason.message ? reason.message : reason),
      url: truncate(window.location.href),
      source: "",
      line: 0,
      column: 0
    });
  });

  function serializeConsoleArgs(args) {
    const parts = [];
    for (const arg of Array.from(args).slice(0, 6)) {
      if (typeof arg === "string") {
        parts.push(arg);
      } else if (arg instanceof Error) {
        parts.push(arg.message || String(arg));
      } else {
        try {
          parts.push(JSON.stringify(arg));
        } catch (_error) {
          parts.push(String(arg));
        }
      }
    }
    return truncate(parts.filter(Boolean).join(" "));
  }

  for (const [method, kind] of [["error", "consoleError"], ["warn", "consoleWarning"]]) {
    const original = console[method];
    if (typeof original !== "function") continue;
    let batchCount = 0;
    console[method] = function patchedConsoleMethod(...args) {
      batchCount += 1;
      if (batchCount <= MAX_ENTRIES_PER_BATCH) {
        post(kind, {
          message: serializeConsoleArgs(args),
          url: truncate(window.location.href),
          source: "",
          line: 0,
          column: 0
        });
      }
      return original.apply(this, args);
    };
  }
})();
