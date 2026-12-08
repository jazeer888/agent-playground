/**
 * Lesson 8 tests: the policy for a server we did not write.
 *
 * No model, no GitHub, no token. The tool names below are examples of the
 * SHAPES GitHub's server uses; the policy never looks a name up in a list.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { API_PREFIX, buildOptions, decide, GITHUB_MCP_URL, isReadTool } from "../src/github_mcp.ts";
import { FILE_TOOLS } from "../src/step2_coding_tools.ts";
import { GIT_TOOLS } from "../src/step3_git_tools.ts";
import { PUSH_TOOL } from "../src/step4_github_approval.ts";
import { makeRepo } from "./helpers.ts";

const { repo } = makeRepo();
const api = (name: string) => `${API_PREFIX}${name}`;

function fakeDeveloper(answer: boolean) {
  const asked: string[] = [];
  const approve = async (summary: string) => (asked.push(summary), answer);
  return { asked, approve };
}

/** Run a test with GITHUB_MCP_TOKEN set (or unset), then put the environment back. */
function withToken<T>(token: string | undefined, work: () => T): T {
  const saved = process.env.GITHUB_MCP_TOKEN;
  if (token === undefined) delete process.env.GITHUB_MCP_TOKEN;
  else process.env.GITHUB_MCP_TOKEN = token;
  try {
    return work();
  } finally {
    if (saved === undefined) delete process.env.GITHUB_MCP_TOKEN;
    else process.env.GITHUB_MCP_TOKEN = saved;
  }
}

test("tools are sorted into reads and writes by the shape of the name", () => {
  for (const name of ["get_me", "get_file_contents", "list_issues", "search_code", "issue_read", "pull_request_read"]) {
    assert.ok(isReadTool(api(name)), name);
  }
  for (const name of ["issue_write", "create_pull_request", "merge_pull_request", "push_files", "delete_file",
    "add_issue_comment", "star_repository", "forget_everything", "a_tool_invented_next_year"]) {
    assert.ok(!isReadTool(api(name)), name);
  }
});

test("read tools run without asking", async () => {
  const developer = fakeDeveloper(false);
  for (const name of ["get_me", "list_pull_requests", "search_issues", "issue_read"]) {
    assert.equal((await decide(api(name), {}, { branch: "main", approve: developer.approve })).behavior, "allow");
  }
  assert.deepEqual(developer.asked, []);
});

test("every other github_api tool asks, and the developer sees the tool and its input", async () => {
  const developer = fakeDeveloper(true);
  const input = { owner: "me", repo: "demo", title: "Fix typo" };
  assert.equal((await decide(api("issue_write"), input, { branch: "main", approve: developer.approve })).behavior, "allow");
  assert.deepEqual(developer.asked, ['GitHub issue_write {"owner":"me","repo":"demo","title":"Fix typo"}']);

  const no = await decide(api("merge_pull_request"), { pullNumber: 4 }, { branch: "feature/x", approve: fakeDeveloper(false).approve });
  assert.equal(no.behavior, "deny");
});

test("a tool we cannot classify is asked about, never run silently", async () => {
  const developer = fakeDeveloper(false);
  const result = await decide(api("a_tool_invented_next_year"), {}, { branch: "feature/x", approve: developer.approve });
  assert.equal(result.behavior, "deny");
  assert.equal(developer.asked.length, 1);
});

test("nothing is written straight to a protected branch, even with a yes", async () => {
  for (const branch of ["main", "master"]) {
    const developer = fakeDeveloper(true);
    // The local clone is on a feature branch: what counts is the branch in the request.
    const result = await decide(api("push_files"), { branch, files: [] }, { branch: "feature/x", approve: developer.approve });
    assert.equal(result.behavior, "deny");
    assert.deepEqual(developer.asked, []);
  }
});

test("everything that is not github_api still follows lesson 4", async () => {
  const developer = fakeDeveloper(true);
  const on = (branch: string) => ({ branch, approve: developer.approve });
  assert.equal((await decide(GIT_TOOLS[0], {}, on("main"))).behavior, "allow");
  assert.equal((await decide(PUSH_TOOL, {}, on("main"))).behavior, "deny");
  assert.equal((await decide("Bash", { command: "ls" }, on("feature/x"))).behavior, "deny");
  assert.equal((await decide("mcp__other__get_me", {}, on("feature/x"))).behavior, "deny");
});

test("without a token the agent is exactly lesson 4's", () => {
  const options = withToken(undefined, () => buildOptions(repo));
  assert.deepEqual(Object.keys(options.mcpServers ?? {}), ["git", "github"]);
  assert.deepEqual(options.tools, FILE_TOOLS);
});

test("with a token GitHub's server is added, and the token travels only in a header", () => {
  const options = withToken("test-token-123", () => buildOptions(repo));
  assert.deepEqual(Object.keys(options.mcpServers ?? {}), ["git", "github", "github_api"]);
  assert.deepEqual(options.mcpServers?.github_api, {
    type: "http",
    url: GITHUB_MCP_URL,
    headers: { Authorization: "Bearer test-token-123" },
  });
  assert.ok(!JSON.stringify(options.systemPrompt).includes("test-token-123"));
  // Still nothing pre-approved, still no shell, and the fence is still there.
  assert.deepEqual(options.allowedTools, []);
  assert.deepEqual(options.tools, [...FILE_TOOLS, "ToolSearch"]);
  assert.equal(options.hooks?.PreToolUse?.length, 1);
  assert.equal(options.strictMcpConfig, true);
});
