/**
 * Lesson 8: connect someone else's MCP server. Here: GitHub's own.
 *
 * Lessons 3 and 4 wrote every tool by hand, so each one could do exactly one
 * thing. GitHub publishes an MCP server with far more: issues, pull request
 * reviews, code search, Actions, releases. Connecting it is three lines:
 *
 *   mcpServers: { github_api: { type: "http", url, headers: { Authorization: "Bearer <token>" } } }
 *
 * The cost: we did not write those tools, there are many of them, and the
 * list can change. So the policy cannot name each tool. It sorts them by
 * the SHAPE of the name instead:
 *
 *   mcp__github_api__get_* / list_* / search_* / *_read   -> allow (reads)
 *   anything else from that server                         -> a human y/N
 *                                                             (never onto main or master)
 *
 * A tool we cannot classify lands in "ask", not in "allow". The worst case
 * of a wrong guess is one extra question.
 *
 * Off by default. It switches on when GITHUB_MCP_TOKEN is set in .env.
 *
 * Run (uses the agent from lesson 5):
 *   npm start
 *   npm run web
 */

import type { Options, PermissionResult } from "@anthropic-ai/claude-agent-sdk";

import { allow, deny, FILE_TOOLS, preview, repoDir } from "./step2_coding_tools.ts";
import { currentBranch } from "./step3_git_tools.ts";
import {
  askInTerminal,
  buildOptions as localOptions,
  decide as decideLocal,
  GITHUB_RULES,
  PROTECTED_BRANCHES,
  type Situation,
} from "./step4_github_approval.ts";

// GitHub's hosted server. "/x/all" asks for every toolset, not only the default few.
export const GITHUB_MCP_URL = "https://api.githubcopilot.com/mcp/x/all";
// "github_api" is OUR key for it. ("github" is already our own push / pull request server.)
export const API_PREFIX = "mcp__github_api__";

const API_RULES =
  " You also have GitHub's own tools (github_api) for issues, pull request reviews, comments, search " +
  "and repositories that are not cloned here. To publish local commits, still use push and " +
  "open_pull_request. Every github_api tool that changes something asks the developer first.";

/** The token for GitHub's server, or undefined when the feature is off. */
export const githubMcpToken = () => process.env.GITHUB_MCP_TOKEN?.trim() || undefined;

/** Does this github_api tool only read? Judged by its name, so new tools sort themselves. */
export function isReadTool(toolName: string): boolean {
  const name = toolName.slice(API_PREFIX.length);
  return /^(get|list|search)_/.test(name) || /_read$/.test(name);
}

/** The policy of the finished agent: lesson 4's rules, plus GitHub's server. */
export async function decide(
  toolName: string,
  input: Record<string, unknown>,
  now: Situation,
): Promise<PermissionResult> {
  if (!toolName.startsWith(API_PREFIX)) return decideLocal(toolName, input, now);
  if (isReadTool(toolName)) return allow(input);

  // These tools write through GitHub's API, not through your clone, so the
  // branch that matters is the one in the request, not the one checked out.
  if (typeof input.branch === "string" && PROTECTED_BRANCHES.includes(input.branch)) {
    return deny(`Nothing is written directly to ${input.branch}. Use a branch and a pull request.`);
  }
  // The developer sees the tool and exactly what it was asked to do.
  const summary = `GitHub ${toolName.slice(API_PREFIX.length)} ${preview(input, 300)}`;
  if (await now.approve(summary)) return allow(input);
  return deny("The developer declined this.");
}

/**
 * Options for the finished agent. `style` is appended to the system prompt
 * (the web page asks for plain text).
 */
export function buildOptions(repo: string = repoDir(), approve = askInTerminal, style = ""): Options {
  const base = localOptions(repo, approve);
  const token = githubMcpToken();
  const rules = `${GITHUB_RULES}${token ? API_RULES : ""}${style}`;
  const options: Options = { ...base, systemPrompt: { type: "preset", preset: "claude_code", append: rules } };
  if (!token) return options; // no token: exactly the agent of lesson 4

  return {
    ...options,
    // With the built-in ToolSearch tool, a big server's tools are loaded on
    // demand: Claude searches for the one it needs. Without it, every tool
    // definition is sent with every request. In a test with 221 tools, one
    // short question cost about $0.96 without ToolSearch and $0.04 with it.
    tools: [...FILE_TOOLS, "ToolSearch"],
    mcpServers: {
      ...base.mcpServers,
      // The token goes to GitHub in a header. It is never in the prompt and
      // never in a tool's input, so the model does not see it.
      github_api: { type: "http", url: GITHUB_MCP_URL, headers: { Authorization: `Bearer ${token}` } },
    },
    canUseTool: async (toolName, input) => {
      const result = await decide(toolName, input, { branch: await currentBranch(repo), approve });
      console.log(`[permission] ${toolName} -> ${result.behavior}`);
      return result;
    },
  };
}
