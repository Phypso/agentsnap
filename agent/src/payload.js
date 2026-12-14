const crypto = require("node:crypto");

const MAX_FILES = 200;
const MAX_TEXT_FILE_BYTES = 8 * 1024 * 1024;
const MAX_ASSET_FILE_BYTES = 8 * 1024 * 1024;
const MAX_PAYLOAD_BYTES = 24 * 1024 * 1024;
const MAX_PAYLOAD_DOCUMENT_BYTES = 12 * 1024 * 1024;
const MAX_BRIDGE_REQUEST_BYTES = 36 * 1024 * 1024;

const EVENT_TYPES = new Set([
  "agentsnap.project.sent",
  "agentsnap.issue.created",
  "agentsnap.payload.imported"
]);

function createId(prefix) {
  if (crypto.randomUUID) return `${prefix}_${crypto.randomUUID()}`;
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(12).toString("hex")}`;
}

function byteLength(value) {
  return Buffer.byteLength(String(value), "utf8");
}

function sanitizeRelativePath(value) {
  if (typeof value !== "string") throw new Error("Payload file path must be a string");
  const filePath = value.trim();
  if (!filePath) throw new Error("Payload file path is empty");
  if (filePath.length > 200) throw new Error("Payload file path is too long");
  if (/^[A-Za-z]:/.test(filePath) || filePath.startsWith("/") || filePath.startsWith("\\")) {
    throw new Error(`Unsafe absolute payload path: ${filePath}`);
  }
  if (filePath.includes("\\")) throw new Error(`Unsafe payload path separator: ${filePath}`);
  if (!/^[A-Za-z0-9._/-]+$/.test(filePath)) throw new Error(`Unsafe characters in payload path: ${filePath}`);
  const parts = filePath.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) {
    throw new Error(`Unsafe payload path: ${filePath}`);
  }
  return filePath;
}

function metadataObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const output = {};
  for (const [key, item] of Object.entries(value).slice(0, 40)) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(key)) continue;
    if (typeof item === "string") output[key] = item.slice(0, 500);
    else if (typeof item === "number" && Number.isFinite(item)) output[key] = item;
    else if (typeof item === "boolean" || item === null) output[key] = item;
  }
  return Object.keys(output).length > 0 ? output : undefined;
}

function normalizePayloadDocument(value) {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object") throw new Error("payload must be an object when provided");
  let text;
  try {
    text = JSON.stringify(value);
  } catch (_error) {
    throw new Error("payload must be JSON serializable");
  }
  if (byteLength(text) > MAX_PAYLOAD_DOCUMENT_BYTES) {
    throw new Error("payload document exceeds the 12 MiB limit");
  }
  return JSON.parse(text);
}

function pngSignatureValid(buffer) {
  return buffer.length >= 8
    && buffer[0] === 0x89
    && buffer[1] === 0x50
    && buffer[2] === 0x4e
    && buffer[3] === 0x47
    && buffer[4] === 0x0d
    && buffer[5] === 0x0a
    && buffer[6] === 0x1a
    && buffer[7] === 0x0a;
}

function normalizePayloadFile(file, index) {
  if (!file || typeof file !== "object") throw new Error(`Payload file ${index + 1} is missing`);
  const filePath = sanitizeRelativePath(file.path);
  const hasText = typeof file.text === "string";
  const hasDataUrl = typeof file.dataUrl === "string";
  if (hasText === hasDataUrl) throw new Error(`Payload file ${filePath} must contain exactly one of text or dataUrl`);

  let data;
  let mediaType;
  if (hasText) {
    data = Buffer.from(file.text, "utf8");
    mediaType = filePath.endsWith(".json") ? "application/json" : "text/markdown";
  } else {
    const match = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(file.dataUrl);
    if (!match) throw new Error(`Payload file ${filePath} must be a PNG data URL`);
    data = Buffer.from(match[1], "base64");
    mediaType = "image/png";
    if (!pngSignatureValid(data)) throw new Error(`Payload file ${filePath} is not a valid PNG`);
  }

  const isAsset = filePath.startsWith("assets/");
  const limit = isAsset ? MAX_ASSET_FILE_BYTES : MAX_TEXT_FILE_BYTES;
  if (data.length < 1) throw new Error(`Payload file ${filePath} is empty`);
  if (data.length > limit) throw new Error(`Payload file ${filePath} exceeds its size limit`);
  return {
    path: filePath,
    data,
    mediaType,
    byteLength: data.length,
    isAsset,
    index
  };
}

function preparePayloadFiles(inputFiles) {
  if (!Array.isArray(inputFiles) || inputFiles.length === 0) throw new Error("Payload must include at least one file");
  if (inputFiles.length > MAX_FILES) throw new Error(`Payload includes too many files (max ${MAX_FILES})`);
  const files = inputFiles.map(normalizePayloadFile);
  const seen = new Set();
  for (const file of files) {
    if (seen.has(file.path)) throw new Error(`Duplicate payload file path: ${file.path}`);
    seen.add(file.path);
  }

  const textBytes = files.filter((file) => !file.isAsset).reduce((total, file) => total + file.byteLength, 0);
  if (textBytes > MAX_PAYLOAD_BYTES) throw new Error("Payload text files exceed the total payload size cap");

  let totalBytes = textBytes;
  const keptIndexes = new Set(files.filter((file) => !file.isAsset).map((file) => file.index));
  const omittedAssets = [];
  for (const file of files.filter((item) => item.isAsset)) {
    if (totalBytes + file.byteLength <= MAX_PAYLOAD_BYTES) {
      keptIndexes.add(file.index);
      totalBytes += file.byteLength;
    } else {
      omittedAssets.push(file.path);
    }
  }

  const warnings = [];
  if (omittedAssets.length > 0) {
    warnings.push({
      code: "assetsOmitted",
      message: `${omittedAssets.length} screenshot asset${omittedAssets.length === 1 ? " was" : "s were"} omitted because the payload size cap was exceeded.`,
      omittedFiles: omittedAssets
    });
  }

  return {
    files: files.filter((file) => keptIndexes.has(file.index)).sort((a, b) => a.index - b.index),
    warnings,
    totalBytes
  };
}

function normalizeIngestBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Payload request body must be an object");
  if (!EVENT_TYPES.has(body.type)) throw new Error(`Unsupported AgentSnap event type: ${body.type || "missing"}`);
  const prepared = preparePayloadFiles(body.files);
  const project = metadataObject(body.project);
  const issue = metadataObject(body.issue);
  const capture = metadataObject(body.capture);
  const fallbackSummary = project && project.name
    ? `Project '${project.name}' sent to agent inbox`
    : "AgentSnap payload received";
  return {
    type: body.type,
    project,
    issue,
    capture,
    summary: typeof body.summary === "string" && body.summary.trim()
      ? body.summary.trim().slice(0, 500)
      : fallbackSummary,
    payload: normalizePayloadDocument(body.payload),
    files: prepared.files,
    warnings: prepared.warnings,
    totalBytes: prepared.totalBytes
  };
}

module.exports = {
  EVENT_TYPES,
  MAX_ASSET_FILE_BYTES,
  MAX_BRIDGE_REQUEST_BYTES,
  MAX_FILES,
  MAX_PAYLOAD_BYTES,
  MAX_TEXT_FILE_BYTES,
  createId,
  metadataObject,
  normalizeIngestBody,
  preparePayloadFiles,
  sanitizeRelativePath
};
