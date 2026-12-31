/* `agentsnap-mcp setup`: register the MCP server, and optionally the wake-up hook. */
const fs = require("node:fs/promises");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ADD_COMMAND = "claude mcp add agentsnap -- npx -y agentsnap-mcp";
const HOOK_MATCHER = "mcp__agentsnap__.*";
const HOOK_COMMAND = "npx -y agentsnap-mcp hook";

function hookEntry() {
  return {
    matcher: HOOK_MATCHER,
    hooks: [{ type: "command", command: HOOK_COMMAND, asyncRewake: true, timeout: 3600 }]
  };
}

/* Adds the hook to a settings object without touching anything else in it. */
function addHook(settings) {
  const output = { ...settings, hooks: { ...(settings.hooks || {}) } };
  const list = [...(output.hooks.PostToolUse || [])];
  if (list.some((item) => (item.hooks || []).some((hook) => hook.command === HOOK_COMMAND))) return { settings, added: false };
  list.push(hookEntry());
  output.hooks.PostToolUse = list;
  return { settings: output, added: true };
}

async function installHook(projectDir) {
  const file = path.join(projectDir, ".claude", "settings.local.json");
  let current = {};
  const text = await fs.readFile(file, "utf8").catch(() => "");
  if (text.trim()) {
    try {
      current = JSON.parse(text);
    } catch (_error) {
      throw new Error(`${file} is not valid JSON, so it was left untouched`);
    }
  }
  const result = addHook(current);
  if (result.added) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, `${JSON.stringify(result.settings, null, 2)}\n`);
  }
  return { file, added: result.added };
}

async function runSetup(options = {}) {
  const lines = [];
  const added = spawnSync(ADD_COMMAND, { shell: true, stdio: "pipe", encoding: "utf8" });
  if (added.status === 0) lines.push("Added the agentsnap MCP server to Claude Code.");
  else lines.push("Add the MCP server to your agent with:", `  ${ADD_COMMAND}`, "Other clients: use the command `npx -y agentsnap-mcp` as a stdio MCP server.");
  if (options.hook) {
    const hook = await installHook(options.projectDir || process.cwd());
    lines.push(hook.added ? `Added the wake-up hook to ${hook.file}` : `The wake-up hook is already in ${hook.file}`);
    lines.push("In our tests it woke Claude Code in a terminal, but not in the Claude desktop app.");
  } else {
    lines.push("To let the browser wake an idle Claude Code session, run `npx agentsnap-mcp setup --hook` in your project (terminal sessions; it did not work in the desktop app in our tests).");
  }
  lines.push("Next: ask your agent to pair AgentSnap, then type the code in the extension's settings, under Agent.");
  return lines.join("\n");
}

module.exports = { ADD_COMMAND, addHook, installHook, runSetup };
