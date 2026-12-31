#!/usr/bin/env node

const fs = require("node:fs/promises");
const path = require("node:path");
const AgentSnapZip = require("../shared/zip.js");

const ROOT_DIR = path.resolve(__dirname, "..");
const RUNTIME_DIRECTORIES = ["background", "content", "popup", "options", "shared", "icons", "welcome"];
const RUNTIME_FILES = ["LICENSE"];
const EXCLUDED_RUNTIME_FILES = new Set(["icons/agentsnap-icon-source.png"]);
const SERVICE_WORKER_INPUTS = [
  "shared/platform.js",
  "shared/markdown.js",
  "shared/issues.js",
  "shared/zip.js",
  "shared/settings.js",
  "shared/annotate.js",
  "background/agent.js",
  "background/background.js"
];
const POLYFILL_SOURCE = path.join("node_modules", "webextension-polyfill", "dist", "browser-polyfill.min.js");
const POLYFILL_LICENSE = path.join("node_modules", "webextension-polyfill", "LICENSE");

async function pathExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch (_error) {
    return false;
  }
}

function packageSlug(value) {
  return String(value || "agentsnap").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "agentsnap";
}

function stripSourceMapReference(source) {
  return source.replace(/\n\/\/# sourceMappingURL=[^\n]+\n?/g, "\n");
}

function transformManifest(sourceManifest, options = {}) {
  const manifest = JSON.parse(JSON.stringify(sourceManifest));
  delete manifest.browser_specific_settings;
  manifest.background = {
    service_worker: "background/service-worker.js"
  };
  manifest.minimum_chrome_version = manifest.minimum_chrome_version || "111";

  for (const contentScript of manifest.content_scripts || []) {
    if (!Array.isArray(contentScript.js)) continue;
    if (!contentScript.js.includes("content/content.js")) continue;
    if (!contentScript.js.includes("vendor/browser-polyfill.js")) {
      contentScript.js.unshift("vendor/browser-polyfill.js");
    }
  }

  if (options.key) manifest.key = options.key;
  else delete manifest.key;
  return manifest;
}

function injectPolyfillIntoHtml(html, polyfillPath = "../vendor/browser-polyfill.js") {
  if (html.includes("vendor/browser-polyfill.js")) return html;
  const scriptLine = /^([ \t]*)<script\s+src=["'][^"']+\.js["']><\/script>/im;
  return html.replace(scriptLine, (line, indent) => (
    `${indent}<script src="${polyfillPath}"></script>\n${line}`
  ));
}

async function copyDirectory(source, destination, baseSource = source) {
  if (!(await pathExists(source))) return [];
  const copied = [];
  const entries = await fs.readdir(source, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  await fs.mkdir(destination, { recursive: true });
  for (const entry of entries) {
    if (entry.name === ".DS_Store" || entry.name === "Thumbs.db") continue;
    const sourcePath = path.join(source, entry.name);
    const destinationPath = path.join(destination, entry.name);
    if (entry.isDirectory()) {
      copied.push(...await copyDirectory(sourcePath, destinationPath, baseSource));
    } else if (entry.isFile()) {
      const relative = path.relative(path.dirname(baseSource), sourcePath).split(path.sep).join("/");
      if (EXCLUDED_RUNTIME_FILES.has(relative)) continue;
      await fs.copyFile(sourcePath, destinationPath);
      copied.push(destinationPath);
    }
  }
  return copied;
}

async function copyRuntimeFiles(rootDir, outputDir) {
  const copied = [];
  for (const directory of RUNTIME_DIRECTORIES) {
    copied.push(...await copyDirectory(path.join(rootDir, directory), path.join(outputDir, directory)));
  }
  for (const file of RUNTIME_FILES) {
    const source = path.join(rootDir, file);
    if (!(await pathExists(source))) continue;
    await fs.copyFile(source, path.join(outputDir, file));
    copied.push(path.join(outputDir, file));
  }
  return copied;
}

async function writeServiceWorker(rootDir, outputDir) {
  const parts = [];
  const polyfill = stripSourceMapReference(await fs.readFile(path.join(rootDir, POLYFILL_SOURCE), "utf8"));
  parts.push(polyfill);
  for (const relativePath of SERVICE_WORKER_INPUTS) {
    parts.push(await fs.readFile(path.join(rootDir, relativePath), "utf8"));
  }
  const output = parts.map((part) => part.trimEnd()).join("\n\n;\n\n");
  await fs.writeFile(path.join(outputDir, "background", "service-worker.js"), `${output}\n`, "utf8");
}

async function writePolyfill(rootDir, outputDir) {
  const vendorDir = path.join(outputDir, "vendor");
  await fs.mkdir(vendorDir, { recursive: true });
  const polyfill = stripSourceMapReference(await fs.readFile(path.join(rootDir, POLYFILL_SOURCE), "utf8"));
  await fs.writeFile(path.join(vendorDir, "browser-polyfill.js"), `${polyfill.trimEnd()}\n`, "utf8");
  await fs.copyFile(path.join(rootDir, POLYFILL_LICENSE), path.join(vendorDir, "browser-polyfill.LICENSE"));
}

async function injectPolyfillIntoExtensionPages(outputDir) {
  for (const directory of ["popup", "welcome"]) {
    const root = path.join(outputDir, directory);
    if (!(await pathExists(root))) continue;
    const entries = await fs.readdir(root, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".html")) continue;
      const filePath = path.join(root, entry.name);
      const html = await fs.readFile(filePath, "utf8");
      await fs.writeFile(filePath, injectPolyfillIntoHtml(html), "utf8");
    }
  }
}

async function listFilesRecursively(rootDir) {
  const output = [];
  async function visit(directory) {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const filePath = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(filePath);
      else if (entry.isFile()) output.push(filePath);
    }
  }
  await visit(rootDir);
  return output;
}

async function zipExtensionDirectory(extensionDir, zipPath) {
  const files = await listFilesRecursively(extensionDir);
  const entries = [];
  for (const filePath of files) {
    const relative = path.relative(extensionDir, filePath).split(path.sep).join("/");
    entries.push({
      name: relative,
      data: await fs.readFile(filePath),
      modified: (await fs.stat(filePath)).mtime
    });
  }
  const bytes = await AgentSnapZip.createZipBytes(entries);
  await fs.writeFile(zipPath, bytes);
}

function parseArgs(argv) {
  const options = {
    rootDir: ROOT_DIR,
    outDir: null,
    keyFile: null,
    zip: true,
    help: false
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--zip") options.zip = true;
    else if (arg === "--no-zip") options.zip = false;
    else if (arg === "--key-file") options.keyFile = argv[++index];
    else if (arg.startsWith("--key-file=")) options.keyFile = arg.slice("--key-file=".length);
    else if (arg === "--out-dir") options.outDir = argv[++index];
    else if (arg.startsWith("--out-dir=")) options.outDir = arg.slice("--out-dir=".length);
    else throw new Error(`Unknown option: ${arg}`);
  }
  return options;
}

async function buildChromiumPackage(options = {}) {
  const rootDir = path.resolve(options.rootDir || ROOT_DIR);
  const manifest = JSON.parse(await fs.readFile(path.join(rootDir, "manifest.json"), "utf8"));
  const packageJson = JSON.parse(await fs.readFile(path.join(rootDir, "package.json"), "utf8"));
  const slug = packageSlug(packageJson.name || manifest.name);
  const version = manifest.version || packageJson.version;
  const baseName = `${slug}-${version}-chromium`;
  const distDir = path.resolve(options.outDir || path.join(rootDir, "dist", "chromium"));
  const extensionDir = path.join(distDir, baseName);
  const zipPath = path.join(distDir, `${baseName}.zip`);

  let key = null;
  if (options.keyFile) {
    key = (await fs.readFile(path.resolve(rootDir, options.keyFile), "utf8")).replace(/\s+/g, "");
    if (!key) throw new Error(`Chromium key file is empty: ${options.keyFile}`);
  }

  await fs.mkdir(distDir, { recursive: true });
  await fs.rm(extensionDir, { recursive: true, force: true });
  await fs.mkdir(extensionDir, { recursive: true });
  if (options.zip !== false) await fs.rm(zipPath, { force: true });

  await copyRuntimeFiles(rootDir, extensionDir);
  const chromiumManifest = transformManifest(manifest, { key });
  await fs.writeFile(path.join(extensionDir, "manifest.json"), `${JSON.stringify(chromiumManifest, null, 2)}\n`, "utf8");
  await writePolyfill(rootDir, extensionDir);
  await writeServiceWorker(rootDir, extensionDir);
  await injectPolyfillIntoExtensionPages(extensionDir);
  if (options.zip !== false) await zipExtensionDirectory(extensionDir, zipPath);

  return {
    extensionDir,
    zipPath: options.zip === false ? null : zipPath,
    manifest: chromiumManifest,
    files: (await listFilesRecursively(extensionDir)).map((filePath) => path.relative(extensionDir, filePath).split(path.sep).join("/"))
  };
}

function printHelp() {
  console.log(`Usage: node scripts/build-chromium.js [--out-dir <dir>] [--key-file <path>] [--no-zip]\n\nBuilds the Chromium unpacked extension and zip package in dist/chromium by default.`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  const result = await buildChromiumPackage(options);
  console.log(`Chromium extension: ${result.extensionDir}`);
  if (result.zipPath) console.log(`Chromium zip: ${result.zipPath}`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error && error.message ? error.message : error);
    process.exitCode = 1;
  });
}

module.exports = {
  buildChromiumPackage,
  injectPolyfillIntoHtml,
  transformManifest
};
