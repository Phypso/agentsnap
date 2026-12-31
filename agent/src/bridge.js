const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { ensureInbox, ingestPayload, writeConnectionFile } = require("./inbox.js");
const { pendingUpdates, recordResponse, redeemPairingCode } = require("./replies.js");
const { MAX_BRIDGE_REQUEST_BYTES } = require("./payload.js");
const { envValue } = require("./config.js");

/* The first free one is used; the extension looks at the same list when pairing.
   Some machines reserve whole port blocks, so they are far apart. */
const BRIDGE_PORTS = [47821, 38123, 27183];
const MAX_SMALL_REQUEST_BYTES = 16 * 1024;
const EXTENSION_ORIGIN = /^(moz|chrome|safari-web)-extension:\/\//;

function generateToken() {
  return crypto.randomBytes(32).toString("base64url");
}

function sendJson(response, statusCode, value, extraHeaders = {}) {
  const body = `${JSON.stringify(value, null, 2)}\n`;
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    ...extraHeaders
  });
  response.end(body);
}

function bearerMatches(header, token) {
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
  const presented = Buffer.from(header.slice("Bearer ".length), "utf8");
  const expected = Buffer.from(token, "utf8");
  return presented.length === expected.length && crypto.timingSafeEqual(presented, expected);
}

function readJsonBody(request, maxBytes = MAX_BRIDGE_REQUEST_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    request.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        settled = true;
        reject(new Error("Payload request body exceeds the 36 MiB limit"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (settled) return;
      settled = true;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "null"));
      } catch (_error) {
        reject(new Error("Payload request body is not valid JSON"));
      }
    });
    request.on("error", (error) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
  });
}

function normalizeBridgeHost(value) {
  const host = String(value || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
    throw new Error("Bridge host must be a loopback address: 127.0.0.1, localhost, or ::1");
  }
  return host;
}

function parseBridgeUrl(value) {
  let url;
  try {
    url = new URL(String(value || "").trim());
  } catch (_error) {
    throw new Error("AGENTSNAP_BRIDGE_URL is not a valid URL");
  }
  const host = normalizeBridgeHost(url.hostname);
  if (url.protocol !== "http:" || url.username || url.password || (url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) {
    throw new Error("AGENTSNAP_BRIDGE_URL must be an http loopback origin with no credentials, path, query, or fragment");
  }
  return { host, port: url.port ? Number(url.port) : 0 };
}

function normalizeBridgePort(value) {
  const port = Number(value === undefined ? 0 : value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error("Bridge port must be an integer from 0 to 65535");
  }
  return port;
}

function resolveBridgeEndpoint(options = {}) {
  const configuredUrl = options.url || envValue("AGENTSNAP_BRIDGE_URL");
  const configuredPort = envValue("AGENTSNAP_BRIDGE_PORT");
  let host = options.host !== undefined ? options.host : envValue("AGENTSNAP_BRIDGE_HOST");
  let port = options.port !== undefined ? options.port : configuredPort;
  if (configuredUrl) {
    const endpoint = parseBridgeUrl(configuredUrl);
    if (host === undefined) host = endpoint.host;
    if (port === undefined) port = endpoint.port;
  }
  host = normalizeBridgeHost(host || "127.0.0.1");
  return {
    host,
    listenHost: host === "localhost" ? "127.0.0.1" : host,
    port: normalizeBridgePort(port)
  };
}

function bridgeUrlFor(host, port) {
  return `http://${host === "::1" ? "[::1]" : host}:${port}`;
}

function resolveBridgeToken(optionValue) {
  const requested = optionValue !== undefined ? optionValue : envValue("AGENTSNAP_BRIDGE_TOKEN");
  if (requested === undefined) return generateToken();
  const token = String(requested).trim();
  if (token.length < 16 || token.length > 256 || /\s/.test(token)) {
    throw new Error("Bridge token must be 16 to 256 characters with no whitespace");
  }
  return token;
}

/* The token survives restarts, so a paired browser stays paired. */
async function persistentToken(inboxDir) {
  await ensureInbox(inboxDir);
  const file = path.join(inboxDir, "bridge-token");
  const read = async () => (await fs.readFile(file, "utf8").catch(() => "")).trim();
  const stored = await read();
  if (stored.length >= 16) return stored;
  const token = generateToken();
  await fs.writeFile(file, token, { mode: 0o600, flag: "wx" }).catch((error) => {
    if (error.code !== "EEXIST") throw error;
  });
  const saved = await read();
  if (saved.length >= 16) return saved;
  await fs.writeFile(file, token, { mode: 0o600 });
  return token;
}

async function isAgentSnapBridge(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/v1/health`, { signal: AbortSignal.timeout(1500) });
    return (await response.json()).service === "agentsnap-bridge";
  } catch (_error) {
    return false;
  }
}

async function startBridge(options = {}) {
  const inboxDir = options.inboxDir;
  if (!inboxDir) throw new Error("startBridge requires an inboxDir");
  const endpoint = resolveBridgeEndpoint(options);
  const configured = options.token !== undefined || envValue("AGENTSNAP_BRIDGE_TOKEN") !== undefined;
  const token = configured ? resolveBridgeToken(options.token) : await persistentToken(inboxDir);
  const startedAt = new Date().toISOString();

  const server = http.createServer(async (request, response) => {
    const corsHeaders = {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "authorization, content-type"
    };
    let pathname;
    try {
      pathname = new URL(request.url || "/", "http://127.0.0.1").pathname;
    } catch (_error) {
      sendJson(response, 400, { ok: false, error: "Invalid request URL" }, corsHeaders);
      return;
    }

    const known = ["/v1/payloads", "/v1/health", "/v1/pair", "/v1/updates", "/v1/responses"];
    if (request.method === "OPTIONS" && known.includes(pathname)) {
      response.writeHead(204, corsHeaders);
      response.end();
      return;
    }

    /* Pairing has no token yet. Web pages cannot fake an extension origin. */
    if (request.method === "POST" && pathname === "/v1/pair") {
      try {
        if (!EXTENSION_ORIGIN.test(String(request.headers.origin || ""))) {
          sendJson(response, 403, { ok: false, error: "Pairing is only open to the AgentSnap extension" }, corsHeaders);
          return;
        }
        const body = await readJsonBody(request, MAX_SMALL_REQUEST_BYTES);
        if (await redeemPairingCode(inboxDir, body && body.code)) sendJson(response, 200, { ok: true, token }, corsHeaders);
        else sendJson(response, 403, { ok: false, error: "Wrong or expired pairing code. Ask your agent for a new one." }, corsHeaders);
      } catch (error) {
        sendJson(response, 400, { ok: false, error: String(error.message || error).slice(0, 300) }, corsHeaders);
      }
      return;
    }

    if (!bearerMatches(request.headers.authorization, token)) {
      sendJson(response, 401, { ok: false, service: "agentsnap-bridge", error: "Missing or invalid bearer token" }, corsHeaders);
      return;
    }

    if (request.method === "GET" && pathname === "/v1/health") {
      sendJson(response, 200, { ok: true, service: "agentsnap-bridge", inboxDir }, corsHeaders);
      return;
    }

    if (request.method === "GET" && pathname === "/v1/updates") {
      try {
        sendJson(response, 200, { ok: true, ...(await pendingUpdates(inboxDir)) }, corsHeaders);
      } catch (error) {
        sendJson(response, 500, { ok: false, error: String(error.message || error).slice(0, 300) }, corsHeaders);
      }
      return;
    }

    if (request.method === "POST" && pathname === "/v1/responses") {
      try {
        await recordResponse(inboxDir, await readJsonBody(request, MAX_SMALL_REQUEST_BYTES));
        sendJson(response, 200, { ok: true }, corsHeaders);
      } catch (error) {
        sendJson(response, 400, { ok: false, error: String(error.message || error).slice(0, 300) }, corsHeaders);
      }
      return;
    }

    if (request.method !== "POST" || pathname !== "/v1/payloads") {
      sendJson(response, 404, { ok: false, error: "Unknown AgentSnap bridge endpoint" }, corsHeaders);
      return;
    }

    try {
      const body = await readJsonBody(request);
      const result = await ingestPayload(inboxDir, body, "extension");
      sendJson(response, 201, {
        ok: true,
        eventId: result.event.eventId,
        payloadId: result.payloadId,
        payloadPath: result.payloadPath,
        filesWritten: result.files.length,
        warnings: result.warnings
      }, corsHeaders);
    } catch (error) {
      const message = error && error.message ? error.message : "Payload ingest failed";
      sendJson(response, 400, { ok: false, error: message.slice(0, 300) }, corsHeaders);
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint.port, endpoint.listenHost, resolve);
  });

  const address = server.address();
  const port = typeof address === "object" && address ? address.port : endpoint.port;
  const url = bridgeUrlFor(endpoint.host, port);
  const connectionPath = await writeConnectionFile(inboxDir, {
    url,
    token,
    inboxDir,
    pid: process.pid,
    startedAt
  });

  return {
    server,
    url,
    token,
    port,
    inboxDir,
    connectionPath,
    close: () => new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    })
  };
}

module.exports = {
  BRIDGE_PORTS,
  bearerMatches,
  bridgeUrlFor,
  generateToken,
  isAgentSnapBridge,
  normalizeBridgeHost,
  parseBridgeUrl,
  persistentToken,
  resolveBridgeEndpoint,
  resolveBridgeToken,
  startBridge
};
