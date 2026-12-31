(function initAgentSnapRedact(root, factory) {
  const api = factory();
  root.AgentSnapRedact = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof self !== "undefined" ? self : globalThis, function createRedactApi() {
  const HIDDEN = "[hidden]";

  const PATTERNS = {
    emails: [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g],
    tokens: [
      /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g,
      /\b(?:sk|pk|rk)[-_](?:live|test|proj|ant)?[-_]?[A-Za-z0-9_-]{16,}/g,
      /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
      /\bAKIA[0-9A-Z]{16}\b/g,
      /\bxox[abpr]-[A-Za-z0-9-]{10,}/g,
      /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/g,
      /\b[a-f0-9]{40,}\b/gi
    ],
    cards: [/\b\d(?:[ -]?\d){12,18}\b/g]
  };

  function luhn(value) {
    const digits = value.replace(/\D/g, "");
    if (digits.length < 13 || digits.length > 19) return false;
    let sum = 0;
    for (let index = 0; index < digits.length; index += 1) {
      let digit = Number(digits[digits.length - 1 - index]);
      if (index % 2 === 1) {
        digit *= 2;
        if (digit > 9) digit -= 9;
      }
      sum += digit;
    }
    return sum % 10 === 0;
  }

  /* Positions of sensitive text in a string, for the enabled kinds. */
  function findMatches(text, autoHide) {
    const matches = [];
    for (const [kind, patterns] of Object.entries(PATTERNS)) {
      if (!autoHide || !autoHide[kind]) continue;
      for (const pattern of patterns) {
        for (const match of String(text || "").matchAll(pattern)) {
          if (kind === "cards" && !luhn(match[0])) continue;
          matches.push({ index: match.index, length: match[0].length, value: match[0], kind });
        }
      }
    }
    return matches.sort((a, b) => a.index - b.index);
  }

  /* secrets: exact strings taken from hidden fields and zones. */
  function redactText(text, autoHide, secrets) {
    let output = String(text || "");
    const exact = [...(secrets || [])].filter((item) => item && item.length >= 3).sort((a, b) => b.length - a.length);
    for (const secret of exact) output = output.split(secret).join(HIDDEN);
    for (const match of findMatches(output, autoHide).reverse()) {
      output = output.slice(0, match.index) + HIDDEN + output.slice(match.index + match.length);
    }
    return output;
  }

  /* Redacts every string inside a capture's page-derived data. */
  function redactValue(value, autoHide, secrets) {
    if (typeof value === "string") return redactText(value, autoHide, secrets);
    if (Array.isArray(value)) return value.map((item) => redactValue(item, autoHide, secrets));
    if (value && typeof value === "object") {
      const output = {};
      for (const [key, item] of Object.entries(value)) output[key] = redactValue(item, autoHide, secrets);
      return output;
    }
    return value;
  }

  return { HIDDEN, luhn, findMatches, redactText, redactValue };
});
