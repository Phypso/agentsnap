(function initAgentSnapPlatform(root, factory) {
  const api = factory();
  root.AgentSnapPlatform = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof self !== "undefined" ? self : globalThis, function createPlatformApi() {
  const EXTENSION_SCHEMES = [
    "moz-extension://",
    "chrome-extension://",
    "extension://",
    "safari-web-extension://"
  ];

  function isExtensionPageUrl(value) {
    const url = String(value || "").toLowerCase();
    return EXTENSION_SCHEMES.some((scheme) => url.startsWith(scheme));
  }

  function brandBrowser(userAgentData) {
    const brands = userAgentData && Array.isArray(userAgentData.brands) ? userAgentData.brands : [];
    const normalized = brands
      .map((brand) => ({ brand: String(brand && brand.brand || ""), version: String(brand && brand.version || "") }))
      .filter((brand) => brand.brand && !/not.?a.?brand/i.test(brand.brand));
    const preferred = [
      [/microsoft edge/i, "Microsoft Edge"],
      [/opera/i, "Opera"],
      [/brave/i, "Brave"],
      [/google chrome/i, "Chrome"],
      [/^chromium$/i, "Chromium"],
      [/firefox/i, "Firefox"]
    ];
    for (const [pattern, name] of preferred) {
      const match = normalized.find((brand) => pattern.test(brand.brand));
      if (match) return { name, version: match.version };
    }
    return null;
  }

  function userAgentBrowser(userAgent) {
    const text = String(userAgent || "");
    const matchers = [
      [/(?:Edg|Edge|EdgA|EdgiOS)\/([\d.]+)/i, "Microsoft Edge"],
      [/(?:OPR|Opera)\/([\d.]+)/i, "Opera"],
      [/Brave\/([\d.]+)/i, "Brave"],
      [/Firefox\/([\d.]+)/i, "Firefox"],
      [/Chrome\/([\d.]+)/i, "Chrome"],
      [/Chromium\/([\d.]+)/i, "Chromium"],
      [/Version\/([\d.]+).*Safari\//i, "Safari"]
    ];
    for (const [pattern, name] of matchers) {
      const match = pattern.exec(text);
      if (match) return { name, version: match[1] };
    }
    return null;
  }

  function detectBrowserFromUserAgent(userAgent, userAgentData) {
    return brandBrowser(userAgentData) || userAgentBrowser(userAgent);
  }

  function errorName(error) {
    if (error && typeof error.message === "string") return error.message;
    return String(error || "");
  }

  function isAbortError(error) {
    const text = errorName(error);
    return text === "NS_ERROR_ABORT" || text === "net::ERR_ABORTED";
  }

  function isIgnoredWebRequestError(error) {
    const text = errorName(error);
    return isAbortError(text) || text === "net::ERR_BLOCKED_BY_CLIENT";
  }

  return {
    isExtensionPageUrl,
    detectBrowserFromUserAgent,
    isAbortError,
    isIgnoredWebRequestError
  };
});
