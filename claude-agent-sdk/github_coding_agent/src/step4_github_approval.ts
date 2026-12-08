/**
 * Lesson 4: GitHub. A human approves everything that leaves this machine.
 *
 * Lessons 2 and 3 only changed your local clone, and a local mistake is cheap:
 * `git restore`, `git reset`. A push or a pull request is on GitHub, in front
 * of other people, the moment it lands. So two more tools arrive in a second
 * server, "github", and a person must say yes to each call:
 *
 *   Claude wants a tool
 *       ├─ Read / Edit / Write ...   -> lesson 2's fence (the hook)
 *       └─ anything else             -> canUseTool -> decide()
 *             ├─ mcp__git__*                           -> allow (local only)
 *             ├─ mcp__github__push / open_pull_request -> hard rules, then a human y/N
 *             └─ whatever is left                      -> deny
 *
 * The rule lives in `decide()`, a plain function, so the tests cover it
 * without a model, without GitHub and without a person at the keyboard.
 *
 * GitHub sign-in is not in this file at all: `git push` and `gh` use the
 * account you signed in with (`gh auth login`, see the README).
 *
 * Run:
 *   npm run step4
 *   npm run step4 -- "Push this branch and open a pull request for it"
 */

import { createInterface, type Interface } from "node:readline";
import { fileURLToPath } from "node:url";

import {
  createSdkMcpServer,
  query,
  tool,
  type Options,
  type PermissionResult,
} from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

import { allow, deny, repoDir, show } from "./step2_coding_tools.ts";
import {
  buildOptions as gitOptions,
  createGitServer,
  currentBranch,
  git,
  GIT_RULES,
  GIT_TOOLS,
  reply,
  run,
} from "./step3_git_tools.ts";

export const PUSH_TOOL = "mcp__github__push";
export const PR_TOOL = "mcp__github__open_pull_request";
// A hard limit no prompt and no human "yes" can lift.
export const PROTECTED_BRANCHES = ["main", "master"];

export const GITHUB_RULES =
  `${GIT_RULES} To publish work, push the branch and then open a pull request; ` +
  "the developer approves each one. If a push or pull request is refused, say why and do not retry.";

// --- the two tools that leave the machine --------------------------------------------

/** Arguments for `gh pr create`. A pure function, so a test can read them. */
export function pullRequestArgs(pr: { title: string; body: string; head: string; base?: string; draft?: boolean }): string[] {
  return [
    "pr", "create", "--title", pr.title, "--body", pr.body, "--head", pr.head,
    ...(pr.base ? ["--base", pr.base] : []),
    ...(pr.draft ? ["--draft"] : []),
  ];
}

export function createGithubServer(repo: string) {
  return createSdkMcpServer({
    name: "github",
    version: "0.1.0",
    tools: [
      // No arguments on purpose: it can only push the branch you are on, to
      // origin, without --force. What a tool cannot express, Claude cannot do.
      tool("push", "Push the current branch to origin on GitHub.", {}, () =>
        reply(currentBranch(repo).then((branch) => git(repo, "push", "--set-upstream", "origin", branch))),
      ),
      tool(
        "open_pull_request",
        "Open a GitHub pull request from the current branch. Push the branch first.",
        {
          title: z.string().min(1),
          body: z.string().describe("What changed and why, in Markdown"),
          base: z.string().optional().describe("Branch to merge into. Default: the repository's default branch"),
          draft: z.boolean().default(false),
        },
        (pr) => reply(currentBranch(repo).then((head) => run("gh", pullRequestArgs({ ...pr, head }), repo))),
      ),
    ],
  });
}

// --- the policy ----------------------------------------------------------------------

export type Situation = {
  branch: string; // the branch checked out right now
  approve: (summary: string) => Promise<boolean>; // asks a human
};

/** The whole policy for tools that are not file tools. */
export async function decide(
  toolName: string,
  input: Record<string, unknown>,
  now: Situation,
): Promise<PermissionResult> {
  // Local git: changes only your clone, and is easy to undo.
  if (GIT_TOOLS.includes(toolName)) return allow(input);
  if (toolName !== PUSH_TOOL && toolName !== PR_TOOL) {
    // Default deny: anything we did not plan for is refused.
    return deny(`${toolName} is not permitted for this agent.`);
  }
  if (PROTECTED_BRANCHES.includes(now.branch)) {
    // Checked BEFORE asking the human: a hard rule should not depend on a tired developer.
    return deny(`Nothing is published from ${now.branch}. Create a branch and commit there first.`);
  }
  const summary =
    toolName === PUSH_TOOL
      ? `Push branch ${now.branch} to origin`
      : `Open pull request "${String(input.title)}" from ${now.branch}`;
  if (await now.approve(summary)) return allow(input);
  // The message goes back to Claude as the tool result, so it can explain.
  return deny("The developer declined this.");
}

// --- asking a human in the terminal --------------------------------------------------

let lineReader: Interface | undefined;
let lines: AsyncIterator<string> | undefined;

/** Print a prompt and read one line. null means end of input. */
export async function ask(prompt: string): Promise<string | null> {
  lineReader ??= createInterface({ input: process.stdin });
  lines ??= lineReader[Symbol.asyncIterator]();
  process.stdout.write(prompt);
  const next = await lines.next();
  return next.done ? null : next.value.trim();
}

/** Stop listening to the keyboard so the program can exit. */
export function closeInput(): void {
  lineReader?.close();
}

export async function askInTerminal(summary: string): Promise<boolean> {
  const answer = await ask(`\n[approval needed] ${summary}. Approve? [y/N] `);
  return answer !== null && ["y", "yes"].includes(answer.toLowerCase());
}

// --- options -------------------------------------------------------------------------

export function buildOptions(repo: string = repoDir(), approve = askInTerminal): Options {
  return {
    ...gitOptions(repo),
    systemPrompt: { type: "preset", preset: "claude_code", append: GITHUB_RULES },
    mcpServers: { git: createGitServer(repo), github: createGithubServer(repo) },
    // The fence hook is inherited from lesson 2. allowedTools stays empty,
    // so decide() sees every call that is not a file tool.
    canUseTool: async (toolName, input) => {
      const result = await decide(toolName, input, { branch: await currentBranch(repo), approve });
      console.log(`[permission] ${toolName} -> ${result.behavior}`);
      return result;
    },
    maxTurns: 40,
  };
}

async function main(prompt: string): Promise<void> {
  for await (const message of query({ prompt, options: buildOptions() })) show(message);
  closeInput();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2).join(" ") || "Push the current branch and open a pull request that describes it.");
}
