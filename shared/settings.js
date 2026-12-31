(function initAgentSnapSettings(root, factory) {
  const api = factory();
  root.AgentSnapSettings = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof self !== "undefined" ? self : globalThis, function createSettingsApi() {
  const SETTINGS_KEY = "agentsnapSettings";
  const EVIDENCE_KINDS = ["css", "html", "console", "network", "environment"];
  const EVIDENCE_LABELS = { css: "CSS", html: "HTML", console: "Console", network: "Network", environment: "Env" };
  const AUTO_HIDE_KINDS = ["passwords", "emails", "cards", "tokens"];
  const CONSOLE_LISTS = ["errors", "rejections", "consoleErrors", "consoleWarnings", "resourceErrors"];

  function normalizeSettings(value) {
    const input = value && typeof value === "object" ? value : {};
    const evidence = {};
    for (const kind of EVIDENCE_KINDS) evidence[kind] = Boolean(input.evidence && input.evidence[kind]);
    const autoHide = {};
    for (const kind of AUTO_HIDE_KINDS) autoHide[kind] = !(input.autoHide && input.autoHide[kind] === false);
    return { evidence, autoHide, agentMayAsk: input.agentMayAsk !== false };
  }

  /* A project override is true, false, or absent (follow the global setting). */
  function normalizeOverrides(value) {
    const output = {};
    for (const key of [...EVIDENCE_KINDS, "agentMayAsk"]) {
      if (value && typeof value[key] === "boolean") output[key] = value[key];
    }
    return output;
  }

  function projectEvidence(settings, project) {
    const base = normalizeSettings(settings).evidence;
    return { ...base, ...pickEvidence(normalizeOverrides(project && project.overrides)) };
  }

  function pickEvidence(value) {
    const output = {};
    for (const kind of EVIDENCE_KINDS) {
      if (value && typeof value[kind] === "boolean") output[kind] = value[kind];
    }
    return output;
  }

  /* Choices made on the issue win over the project, which wins over the global default. */
  function entryEvidence(settings, project, entry) {
    return { ...projectEvidence(settings, project), ...pickEvidence(entry && entry.evidence) };
  }

  function agentMayAsk(settings, project) {
    const override = normalizeOverrides(project && project.overrides).agentMayAsk;
    return typeof override === "boolean" ? override : normalizeSettings(settings).agentMayAsk;
  }

  function evidenceCounts(captures) {
    const counts = { css: 0, html: 0, console: 0, network: 0, environment: 0 };
    for (const capture of captures || []) {
      const element = capture.element || {};
      if (element.computedStyle) counts.css += 1;
      if (element.outerHtmlSnippet) counts.html += 1;
      if (capture.environment) counts.environment += 1;
      const diagnostics = capture.diagnostics || {};
      for (const list of CONSOLE_LISTS) counts.console += (diagnostics[list] || []).length;
      counts.network += (diagnostics.network || []).length;
    }
    return counts;
  }

  function filterCapture(capture, evidence) {
    const output = { ...capture };
    if (output.element) {
      output.element = { ...output.element };
      if (!evidence.css) output.element.computedStyle = null;
      if (!evidence.html) output.element.outerHtmlSnippet = "";
    }
    if (!evidence.environment) output.environment = null;
    if (output.diagnostics) {
      const diagnostics = { ...output.diagnostics };
      if (!evidence.console) for (const list of CONSOLE_LISTS) diagnostics[list] = [];
      if (!evidence.network) diagnostics.network = [];
      output.diagnostics = evidence.console || evidence.network ? diagnostics : null;
    }
    return output;
  }

  /* Returns a copy of the project holding only what may leave the browser.
     Each entry lists the collected evidence that was left out. */
  function applyEvidence(project, settings) {
    return {
      ...project,
      entries: (project.entries || []).map((entry) => {
        const evidence = entryEvidence(settings, project, entry);
        const counts = evidenceCounts(entry.captures);
        return {
          ...entry,
          omittedEvidence: EVIDENCE_KINDS.filter((kind) => !evidence[kind] && counts[kind] > 0),
          captures: (entry.captures || []).map((capture) => filterCapture(capture, evidence))
        };
      })
    };
  }

  function siteOf(value) {
    const text = String(value || "").trim().toLowerCase();
    if (!text) return "";
    try {
      return new URL(text.includes("://") ? text : `http://${text}`).host;
    } catch (_error) {
      return "";
    }
  }

  function projectForUrl(projects, url) {
    if (!/^https?:/i.test(String(url || ""))) return null;
    const site = siteOf(url);
    return (projects || []).find((project) => project.website && siteOf(project.website) === site) || null;
  }

  function samePage(first, second) {
    try {
      const a = new URL(first);
      const b = new URL(second);
      return a.origin === b.origin && a.pathname === b.pathname;
    } catch (_error) {
      return false;
    }
  }

  return {
    SETTINGS_KEY,
    EVIDENCE_KINDS,
    EVIDENCE_LABELS,
    AUTO_HIDE_KINDS,
    normalizeSettings,
    normalizeOverrides,
    projectEvidence,
    entryEvidence,
    agentMayAsk,
    evidenceCounts,
    applyEvidence,
    siteOf,
    projectForUrl,
    samePage
  };
});
