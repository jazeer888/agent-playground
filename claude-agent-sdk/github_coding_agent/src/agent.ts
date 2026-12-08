/**
 * Lesson 5: the finished agent, a multi-turn chat in the terminal.
 *
 * In lessons 1-4 the prompt was a string: one question, one session, and the
 * agent forgot everything afterwards. Here the prompt is an ASYNC GENERATOR
 * of user messages ("streaming input"). The session stays open, and the
 * agent answers each message as it is yielded:
 *
 *   async function* userTurns() {
 *     yield { type: "user", message: { role: "user", content: "..." }, ... };
 *     // wait for the answer, then yield the next one: same session, context kept
 *   }
 *   for await (const message of query({ prompt: userTurns(), options })) { ... }
 *
 * Everything else is reused: the fence from lesson 2, the git tools from
 * lesson 3, the approval policy from lesson 4 and, when a token is set,
 * GitHub's own MCP server from lesson 8.
 *
 * Run:
 *   npm start
 */

import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

import { repoDir, show } from "./step2_coding_tools.ts";
import { currentBranch, run } from "./step3_git_tools.ts";
import { buildOptions, githubMcpToken } from "./github_mcp.ts";
import { ask, closeInput } from "./step4_github_approval.ts";

const EXIT_WORDS = new Set(["quit", "exit", "q"]);

/** Lets the keyboard loop wait until the agent has finished its answer. */
class TurnGate {
  private finished = false;
  private wake: (() => void) | undefined;

  finish(): void {
    this.finished = true;
    this.wake?.();
  }

  async wait(): Promise<void> {
    if (!this.finished) await new Promise<void>((resolve) => (this.wake = resolve));
    this.finished = false;
  }
}

async function* userTurns(gate: TurnGate): AsyncGenerator<SDKUserMessage> {
  while (true) {
    const text = await ask("\nyou> ");
    if (text === null || EXIT_WORDS.has(text.toLowerCase())) return; // ends the session
    if (!text) continue;
    yield { type: "user", message: { role: "user", content: text }, parent_tool_use_id: null };
    // Do not read the next line until this turn's result has arrived.
    // (The approval question in lesson 4 uses the keyboard in between.)
    await gate.wait();
  }
}

/** Say where the agent is working and as whom, before the first question. */
async function banner(repo: string): Promise<void> {
  const account = await run("gh", ["api", "user", "--jq", ".login"], repo).catch(() => null);
  console.log(`GitHub coding agent. Type 'quit' to leave.`);
  console.log(`  repo:    ${repo}`);
  console.log(`  branch:  ${await currentBranch(repo)}`);
  console.log(`  github:  ${account ?? "not signed in (run: gh auth login). Push and pull requests will fail."}`);
  console.log(`  github mcp server: ${githubMcpToken() ? "token set, all toolsets (see the [mcp] github_api line)" : "off (set GITHUB_MCP_TOKEN in .env)"}`);
}

async function chat(): Promise<void> {
  const repo = repoDir();
  await banner(repo);

  const gate = new TurnGate();
  for await (const message of query({ prompt: userTurns(gate), options: buildOptions(repo) })) {
    show(message);
    // A result message closes every turn, whether it worked or not.
    if (message.type === "result") gate.finish();
  }
  closeInput();
  console.log("Bye.");
}

await chat();
