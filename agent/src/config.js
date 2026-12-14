const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_ENV_FILE = path.join(__dirname, "..", ".env");
let fileValues;
let loadedPath;

function parseEnvText(text) {
  const values = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const equals = trimmed.indexOf("=");
    if (equals <= 0) continue;
    const key = trimmed.slice(0, equals).trim();
    let value = trimmed.slice(equals + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key && value) values[key] = value;
  }
  return values;
}

function envFilePath() {
  return process.env.AGENTSNAP_ENV_FILE && process.env.AGENTSNAP_ENV_FILE.trim()
    ? path.resolve(process.env.AGENTSNAP_ENV_FILE)
    : DEFAULT_ENV_FILE;
}

function loadEnvFile() {
  const currentPath = envFilePath();
  if (fileValues && loadedPath === currentPath) return fileValues;
  fileValues = {};
  loadedPath = currentPath;
  try {
    fileValues = parseEnvText(fs.readFileSync(currentPath, "utf8"));
  } catch (_error) {
    fileValues = {};
  }
  return fileValues;
}

function envValue(name) {
  const fromProcess = process.env[name];
  if (fromProcess && fromProcess.trim()) return fromProcess.trim();
  const fromFile = loadEnvFile()[name];
  return fromFile && fromFile.trim() ? fromFile.trim() : undefined;
}

module.exports = { DEFAULT_ENV_FILE, envFilePath, envValue, loadEnvFile, parseEnvText };
