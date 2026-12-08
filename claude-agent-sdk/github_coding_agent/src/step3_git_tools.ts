/**
 * Lesson 3: your own tools, written as TypeScript functions.
 *
 * The agent needs git, and the easy answer is the built-in Bash tool. But a
 * shell that can run `git status` can also run `curl ... | sh`. So we give it
 * six narrow tools instead, each one a function in this file:
 *
 *   tool(name, description, zod schema, handler)   one tool
 *   createSdkMcpServer({ name, tools })            a bundle of tools
 *
 * The bundle is an MCP server that lives INSIDE this process: no port, no
 * second program. Claude sees the tools as mcp__git__status, mcp__git__commit ...
 *
 * These six only touch your local clone, so `canUseTool` lets them run
 * without asking anyone. Nothing here can publish: push and pull requests
 * arrive in lesson 4.
 *
 * Run:
 *   npm run step3
 *   npm run step3 -- "Create a branch docs/readme-tip, add a tip to the README and commit it"
 */

import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { createSdkMcpServer, query, tool, type Options } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

// Reuse lesson 2's fence, options and printer. (Importing it also loads .env.)
import {
  allow,
  buildOptions as fileOptions,
  deny,
  insideRepo,
  isSecretFile,
  repoDir,
  RULES,
  show,
} from "./step2_coding_tools.ts";

const execFileAsync = promisify(execFile);
const MAX_OUTPUT = 6000; // characters of tool output sent back to the model

/**
 * Run one program with an argument LIST. There is no shell, so a branch name
 * like `x; rm -rf ~` is just a strange branch name, never a second command.
 */
export async function run(program: string, args: string[], cwd: string): Promise<string> {
  const { stdout, stderr } = await execFileAsync(program, args, {
    cwd,
    timeout: 60_000,
    // Never stop to ask for a password: fail instead, so the agent can report it.
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" },
  });
  const output = `${stdout}${stderr}`.trim() || "(no output)";
  return output.length > MAX_OUTPUT ? `${output.slice(0, MAX_OUTPUT)}\n… (truncated)` : output;
}

/** git, with repository hooks switched off: the agent's commits never run scripts. */
export const git = (repo: string, ...args: string[]) => run("git", ["-c", "core.hooksPath=/dev/null", ...args], repo);

export const currentBranch = (repo: string) => git(repo, "branch", "--show-current");

// --- what each tool does: plain functions, tested without a model --------------------

const BRANCH_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/; // must not start with "-" (would read as an option)

export async function switchBranch(repo: string, name: string, create: boolean): Promise<string> {
  if (!BRANCH_NAME.test(name)) throw new Error(`Not a valid branch name: ${name}`);
  return git(repo, "switch", ...(create ? ["-c"] : []), name);
}

export async function commit(repo: string, message: string, files: string[]): Promise<string> {
  // Files are named one by one. There is no "add everything", so a stray
  // secret or build folder is never swept into a commit.
  if (files.length === 0) throw new Error("Name at least one file to commit.");
  for (const file of files) {
    const relative = insideRepo(repo, file);
    if (relative === null) throw new Error(`${file} is outside the repository.`);
    if (isSecretFile(relative)) throw new Error(`${relative} may hold secrets and is never committed.`);
  }
  await git(repo, "add", "--", ...files);
  return git(repo, "commit", "-m", message, "--", ...files);
}

// --- the same functions, offered to Claude as tools ----------------------------------

/** Turn a result or an error into the shape every MCP tool returns. */
export async function reply(work: Promise<string>) {
  try {
    return { content: [{ type: "text" as const, text: await work }] };
  } catch (error) {
    // isError tells Claude the call failed; the text tells it why.
    const text = error instanceof Error ? error.message : String(error);
    return { content: [{ type: "text" as const, text }], isError: true };
  }
}

export function createGitServer(repo: string) {
  return createSdkMcpServer({
    name: "git",
    version: "0.1.0",
    tools: [
      tool("status", "Show the current branch and the files that changed.", {}, () =>
        reply(git(repo, "status", "--short", "--branch")),
      ),
      tool(
        "diff",
        "Show uncommitted changes as a patch.",
        { staged: z.boolean().default(false).describe("Show staged changes instead of unstaged ones") },
        ({ staged }) => reply(git(repo, "diff", ...(staged ? ["--staged"] : []))),
      ),
      tool(
        "log",
        "List recent commits on the current branch.",
        { count: z.number().int().min(1).max(50).default(10) },
        ({ count }) => reply(git(repo, "log", "--oneline", "-n", String(count))),
      ),
      tool(
        "switch_branch",
        "Switch to a branch. Set create=true to make a new branch from the current commit.",
        { name: z.string(), create: z.boolean().default(false) },
        ({ name, create }) => reply(switchBranch(repo, name, create)),
      ),
      tool("pull", "Fetch from origin and fast-forward the current branch. Never merges or rebases.", {}, () =>
        reply(git(repo, "pull", "--ff-only")),
      ),
      tool(
        "commit",
        "Stage the named files and commit them on the current branch.",
        { message: z.string().min(1), files: z.array(z.string()).min(1).describe("Paths relative to the repo") },
        ({ message, files }) => reply(commit(repo, message, files)),
      ),
    ],
  });
}

// The key "git" is OUR name for the server. It becomes the middle part of
// every tool name: mcp__<server key>__<tool name>.
export const GIT_TOOLS = ["status", "diff", "log", "switch_branch", "pull", "commit"].map(
  (name) => `mcp__git__${name}`,
);

export const GIT_RULES =
  `${RULES} Use the git tools for all version control. ` +
  "Never commit on main or master: create a branch first. Write short commit messages in the imperative.";

export function buildOptions(repo: string = repoDir()): Options {
  return {
    ...fileOptions(repo),
    systemPrompt: { type: "preset", preset: "claude_code", append: GIT_RULES },
    mcpServers: { git: createGitServer(repo) },
    // The fence hook from lesson 2 is inherited and still decides every
    // Read/Edit/Write. Everything else lands here: our six tools run, the
    // rest is refused.
    canUseTool: async (toolName, input) =>
      GIT_TOOLS.includes(toolName) ? allow(input) : deny(`${toolName} is not permitted for this agent.`),
  };
}

async function main(prompt: string): Promise<void> {
  for await (const message of query({ prompt, options: buildOptions() })) show(message);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2).join(" ") || "Which branch am I on, and what changed since the last commit?");
}
