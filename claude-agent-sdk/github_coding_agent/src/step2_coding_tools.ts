/**
 * Lesson 2: give the agent hands. Built-in file tools, fenced to ONE repository.
 *
 * Step 1's agent could only talk. Here it gets five of Claude Code's built-in
 * tools (Read, Glob, Grep, Edit, Write) and no shell.
 *
 * The fence is a PreToolUse HOOK, a function of ours that the SDK runs before
 * EVERY tool call:
 *
 *   Claude wants a file tool
 *       └─ PreToolUse hook -> fileProblem()
 *             ├─ path inside REPO_DIR, not .git/, not .env   -> allow
 *             └─ anything else                               -> deny, with the reason
 *
 * Why a hook and not `canUseTool`? canUseTool is only asked when Claude Code
 * would have asked a person. Reading a file inside the working directory
 * never asks, so a rule placed there ("do not open .env") would be skipped.
 *
 * `fileProblem()` is a plain function with no SDK or model in it, so the
 * tests can call it directly.
 *
 * Run (REPO_DIR in .env must point at a git clone you are happy to edit):
 *   npm run step2
 *   npm run step2 -- "Add a CONTRIBUTING.md with three short rules"
 */

import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { config } from "dotenv";
import {
  query,
  type HookCallback,
  type Options,
  type PermissionResult,
  type SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";

config({ path: new URL("../.env", import.meta.url), quiet: true });

// The only built-in tools this agent has. No Bash: git arrives in lesson 3 as
// a few narrow tools instead of a shell that can run anything.
export const FILE_TOOLS = ["Read", "Glob", "Grep", "Edit", "Write"];
const WRITE_TOOLS = new Set(["Edit", "Write"]);

export const RULES =
  "You are a coding agent working in one git repository, your current directory. " +
  "Read before you edit, keep changes small, and say what you changed. " +
  "You have no shell: do not ask to run commands.";

/** The repository the agent works in. Set REPO_DIR in .env. */
export function repoDir(): string {
  const dir = process.env.REPO_DIR;
  if (!dir) throw new Error("Set REPO_DIR in .env to the git repository the agent may edit.");
  const repo = path.resolve(dir);
  if (!statSync(path.join(repo, ".git"), { throwIfNoEntry: false })) {
    throw new Error(`REPO_DIR is not a git repository: ${repo}`);
  }
  return repo;
}

// --- the fence ----------------------------------------------------------------------

/** Follow symlinks even when the last parts of the path do not exist yet. */
function realPath(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    const parent = path.dirname(target);
    return parent === target ? target : path.join(realPath(parent), path.basename(target));
  }
}

/** Path relative to the repo ("" for the repo itself), or null when outside it. */
export function insideRepo(repo: string, target: string): string | null {
  const relative = path.relative(realPath(repo), realPath(path.resolve(repo, target)));
  return relative.startsWith("..") || path.isAbsolute(relative) ? null : relative;
}

/** .env, .env.local ... hold secrets. .env.example is a template and is fine. */
export function isSecretFile(file: string): boolean {
  const name = path.basename(file);
  return /^\.env(\..+)?$/.test(name) && name !== ".env.example";
}

/** The whole file policy: what is wrong with this call, or null when it is fine. */
export function fileProblem(repo: string, toolName: string, input: Record<string, unknown>): string | null {
  // Read/Edit/Write name a file; Glob/Grep name a folder (default: the repo).
  const target = String(input.file_path ?? input.path ?? ".");
  const relative = insideRepo(repo, target);
  if (relative === null) return `${target} is outside the repository.`;
  if (isSecretFile(relative)) return `${relative} may hold secrets; this agent does not open it.`;
  if (WRITE_TOOLS.has(toolName) && (relative === ".git" || relative.startsWith(`.git${path.sep}`))) {
    // A file in .git/hooks is a program git would run on the next commit.
    return "Files inside .git are changed only through the git tools.";
  }
  // A search pattern is a second way to name a place; keep it inside too.
  const pattern = String((toolName === "Glob" ? input.pattern : input.glob) ?? "");
  if (path.isAbsolute(pattern) || pattern.split(/[\\/]/).includes("..")) {
    return "Search patterns must stay inside the repository.";
  }
  return null;
}

/** fileProblem() as a PreToolUse hook: it decides every file-tool call. */
export function fenceHook(repo: string): HookCallback {
  return async (input) => {
    // No opinion on other tools: {} leaves them to allowedTools and canUseTool.
    if (input.hook_event_name !== "PreToolUse" || !FILE_TOOLS.includes(input.tool_name)) return {};
    const problem = fileProblem(repo, input.tool_name, input.tool_input as Record<string, unknown>);
    console.log(`[fence] ${input.tool_name} -> ${problem ? "deny" : "allow"}`);
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: problem ? "deny" : "allow",
        // On deny, Claude reads this as the tool result, so it can explain.
        permissionDecisionReason: problem ?? "Inside the repository.",
      },
    };
  };
}

// The two answers canUseTool can give. A deny message goes back to Claude as the tool result.
export const allow = (input: Record<string, unknown>): PermissionResult => ({ behavior: "allow", updatedInput: input });
export const deny = (message: string): PermissionResult => ({ behavior: "deny", message });

// --- options ------------------------------------------------------------------------

export function buildOptions(repo: string = repoDir()): Options {
  return {
    // Keep Claude Code's own system prompt (it is written for coding) and add ours.
    systemPrompt: { type: "preset", preset: "claude_code", append: RULES },
    cwd: repo,
    tools: FILE_TOOLS,
    // onFailure "block": if the fence itself crashes, the tool call is refused.
    hooks: { PreToolUse: [{ hooks: [fenceHook(repo)], onFailure: "block" }] },
    // allowedTools would pre-approve tools and SKIP canUseTool; keep it empty.
    // "default" mode sends every remaining permission question to canUseTool,
    // which refuses: anything we did not plan for does not run.
    allowedTools: [],
    permissionMode: "default",
    canUseTool: async (toolName) => deny(`${toolName} is not permitted for this agent.`),
    // Ignore ~/.claude, the repo's own .claude/ and CLAUDE.md, and any .mcp.json:
    // files in a repository you cloned must not be able to reconfigure the agent.
    settingSources: [],
    strictMcpConfig: true,
    maxTurns: 30,
  };
}

// --- printing -----------------------------------------------------------------------

/** Print one event from the agent loop in a readable form. */
export function show(message: SDKMessage): void {
  if (message.type === "system" && message.subtype === "init") {
    // First message of every run. Lists the MCP servers that loaded.
    for (const server of message.mcp_servers) console.log(`[mcp] ${server.name}: ${server.status}`);
  } else if (message.type === "assistant") {
    for (const block of message.message.content) {
      if (block.type === "text") console.log(block.text);
      // Claude decided to call a tool. The SDK runs it for us.
      else if (block.type === "tool_use") console.log(`[tool call] ${block.name} ${preview(block.input)}`);
    }
  } else if (message.type === "user" && Array.isArray(message.message.content)) {
    // Tool results travel back to Claude as a "user" message.
    for (const block of message.message.content) {
      if (block.type === "tool_result") {
        console.log(`[tool result] ${block.is_error ? "error" : "ok"}: ${preview(block.content)}`);
      }
    }
  } else if (message.type === "result") {
    console.log(`\n[${message.subtype}] turns=${message.num_turns} cost~$${message.total_cost_usd.toFixed(4)}`);
  }
}

export function preview(value: unknown, limit = 200): string {
  // Built-in tools answer with a string, MCP tools with a list of text blocks.
  const blocks = Array.isArray(value) ? value.map((block) => block?.text ?? "") : null;
  const text = typeof value === "string" ? value : (blocks?.join("\n") ?? JSON.stringify(value));
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

async function main(prompt: string): Promise<void> {
  for await (const message of query({ prompt, options: buildOptions() })) show(message);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2).join(" ") || "What is this repository? Read the README and answer in three lines.");
}
