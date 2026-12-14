(function initAgentSnapSelectors(root, factory) {
  const api = factory();
  root.AgentSnapSelectors = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof self !== "undefined" ? self : globalThis, function createSelectorsApi() {
  const GENERATED_ID_PATTERNS = [
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    /^(ember|radix|headlessui|mui|mat|ant|chakra|react-select)[-_]?[0-9a-z]*\d{2,}/i,
    /^:r[0-9a-z]+:$/i,
    /[0-9a-f]{16,}/i,
    /(?:^|[-_])\d{5,}(?:[-_]|$)/,
    /^(uuid|guid|generated|auto)[-_]/i
  ];

  const GENERATED_CLASS_PATTERNS = [
    /^css-[0-9a-z]{4,}$/i,
    /^sc-[0-9a-z]{4,}$/i,
    /^[a-z]+-(?=[0-9a-z]*\d)[0-9a-z]{5,}$/,
    /^_[0-9a-z]{5,}$/i,
    /[0-9a-f]{12,}/i,
    /^jss\d+$/,
    /^Mui[A-Z][a-zA-Z]+-(root|dense)$/,
    /^makeStyles-[a-z]+-\d+$/
  ];

  function isGeneratedId(value) {
    const text = String(value || "");
    if (!text) return false;
    return GENERATED_ID_PATTERNS.some((pattern) => pattern.test(text));
  }

  function isGeneratedClassName(value) {
    const text = String(value || "");
    if (!text) return false;
    return GENERATED_CLASS_PATTERNS.some((pattern) => pattern.test(text));
  }

  function stableClassNames(classAttribute, excludePrefixes) {
    const excluded = Array.isArray(excludePrefixes) ? excludePrefixes : ["agentsnap-"];
    return String(classAttribute || "")
      .split(/\s+/)
      .filter((className) => className.length >= 2 && className.length <= 48)
      .filter((className) => !excluded.some((prefix) => className.startsWith(prefix)))
      .filter((className) => !isGeneratedClassName(className))
      .slice(0, 3);
  }

  function clamp01(value) {
    return Math.min(1, Math.max(0, value));
  }

  function visibilityState(rect, viewport) {
    if (!rect || !viewport) return "unknown";
    const width = Number(rect.width) || 0;
    const height = Number(rect.height) || 0;
    const viewWidth = Number(viewport.width) || 0;
    const viewHeight = Number(viewport.height) || 0;
    if (width <= 0 || height <= 0) return "offscreen";
    const left = Math.max(0, Number(rect.x) || 0);
    const top = Math.max(0, Number(rect.y) || 0);
    const right = Math.min(viewWidth, (Number(rect.x) || 0) + width);
    const bottom = Math.min(viewHeight, (Number(rect.y) || 0) + height);
    const intersectionWidth = Math.max(0, right - left);
    const intersectionHeight = Math.max(0, bottom - top);
    const ratio = clamp01((intersectionWidth * intersectionHeight) / (width * height));
    if (ratio <= 0) return "offscreen";
    if (ratio >= 0.999) return "fully-visible";
    return "partially-visible";
  }

  function intersectionRect(rect, viewport) {
    if (!rect || !viewport) return null;
    const left = Math.max(0, Number(rect.x) || 0);
    const top = Math.max(0, Number(rect.y) || 0);
    const right = Math.min(Number(viewport.width) || 0, (Number(rect.x) || 0) + (Number(rect.width) || 0));
    const bottom = Math.min(Number(viewport.height) || 0, (Number(rect.y) || 0) + (Number(rect.height) || 0));
    return {
      x: Math.round(left * 100) / 100,
      y: Math.round(top * 100) / 100,
      width: Math.round(Math.max(0, right - left) * 100) / 100,
      height: Math.round(Math.max(0, bottom - top) * 100) / 100
    };
  }

  function intersectionRatio(rect, viewport) {
    if (!rect || !viewport) return 0;
    const area = (Number(rect.width) || 0) * (Number(rect.height) || 0);
    if (area <= 0) return 0;
    const visible = intersectionRect(rect, viewport);
    if (!visible) return 0;
    return clamp01((visible.width * visible.height) / area);
  }

  return {
    isGeneratedId,
    isGeneratedClassName,
    stableClassNames,
    visibilityState,
    intersectionRect,
    intersectionRatio
  };
});
