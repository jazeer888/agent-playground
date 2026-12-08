/**
 * Lesson 6c: the agent's configuration, tested as data.
 *
 * `Options` is a plain object. The safety of this agent is mostly what is in
 * it, so a careless edit ("just add Bash", "just pre-approve push") should
 * fail a test, not be discovered after a bad push.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Options } from "@anthropic-ai/claude-agent-sdk";

import * as step1 from "../src/step1_first_query.ts";
import * as step2 from "../src/step2_coding_tools.ts";
import * as step3 from "../src/step3_git_tools.ts";
import * as step4 from "../src/step4_github_approval.ts";
import { makeRepo } from "./helpers.ts";

const { repo } = makeRepo();
const steps = [step2.buildOptions(repo), step3.buildOptions(repo), step4.buildOptions(repo)];
// The third argument the SDK passes to canUseTool; our callbacks do not read it.
const extra = { signal: new AbortController().signal } as Parameters<NonNullable<Options["canUseTool"]>>[2];

test("step 1 can only talk", () => {
  const options = step1.buildOptions();
  assert.deepEqual(options.tools, []);
  assert.equal(options.permissionMode, "dontAsk");
});

test("there is no shell and no web tool in any step", () => {
  for (const options of steps) {
    assert.deepEqual(options.tools, ["Read", "Glob", "Grep", "Edit", "Write"]);
    assert.equal(options.cwd, repo);
  }
});

test("every step keeps the fence, and it fails closed", () => {
  for (const options of steps) {
    const [fence] = options.hooks?.PreToolUse ?? [];
    assert.equal(fence?.hooks.length, 1);
    assert.equal(fence?.matcher, undefined); // no matcher = it sees every tool call
    assert.equal(fence?.onFailure, "block");
    assert.equal(options.permissionMode, "default");
    assert.equal(typeof options.canUseTool, "function");
  }
});

test("nothing is pre-approved, so canUseTool sees every call the fence leaves alone", () => {
  // A tool in allowedTools skips canUseTool. Add push there and nobody is asked.
  for (const options of steps) assert.deepEqual(options.allowedTools, []);
});

test("step 3 runs the local git tools and nothing else", async () => {
  const { canUseTool } = step3.buildOptions(repo);
  for (const tool of step3.GIT_TOOLS) assert.equal((await canUseTool!(tool, {}, extra))?.behavior, "allow");
  for (const tool of ["Bash", step4.PUSH_TOOL, step4.PR_TOOL]) {
    assert.equal((await canUseTool!(tool, {}, extra))?.behavior, "deny");
  }
});

test("only our own MCP servers are loaded", () => {
  assert.equal(step2.buildOptions(repo).mcpServers, undefined);
  assert.deepEqual(Object.keys(step3.buildOptions(repo).mcpServers ?? {}), ["git"]);
  assert.deepEqual(Object.keys(step4.buildOptions(repo).mcpServers ?? {}), ["git", "github"]);
});

test("settings files and stray MCP config in the repo are ignored", () => {
  for (const options of [step1.buildOptions(), ...steps]) assert.deepEqual(options.settingSources, []);
  for (const options of steps) assert.equal(options.strictMcpConfig, true);
});

test("tool names match the server keys", () => {
  // mcp__<server key>__<tool>: rename a key and every name must follow.
  assert.ok(step3.GIT_TOOLS.every((name) => name.startsWith("mcp__git__")));
  assert.ok(step4.PUSH_TOOL.startsWith("mcp__github__") && step4.PR_TOOL.startsWith("mcp__github__"));
});

test("the SDK callback uses the same policy", async () => {
  const asked: string[] = [];
  const options = step4.buildOptions(repo, async (summary) => (asked.push(summary), true));

  const shell = await options.canUseTool!("Bash", { command: "ls" }, extra);
  const push = await options.canUseTool!(step4.PUSH_TOOL, {}, extra); // the test repo is on main
  assert.equal(shell?.behavior, "deny");
  assert.equal(push?.behavior, "deny");
  assert.deepEqual(asked, []);
});
