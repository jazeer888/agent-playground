/**
 * Lesson 6a: the two policies, tested as plain functions.
 *
 * No model, no GitHub. `fileProblem()` is the fence from lesson 2. `decide()`
 * is the publishing rule from lesson 4; it takes the "ask a human" step as an
 * argument, so each test passes in a fake developer who answers at once and
 * records what they were asked.
 */

import assert from "node:assert/strict";
import { mkdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { HookInput } from "@anthropic-ai/claude-agent-sdk";

import { fenceHook, fileProblem, insideRepo, isSecretFile } from "../src/step2_coding_tools.ts";
import { GIT_TOOLS } from "../src/step3_git_tools.ts";
import { decide, PR_TOOL, PROTECTED_BRANCHES, PUSH_TOOL } from "../src/step4_github_approval.ts";
import { makeRepo } from "./helpers.ts";

const { repo } = makeRepo();
const allowed = (tool: string, input: Record<string, unknown>) => fileProblem(repo, tool, input) === null;

/** Stands in for the person at the terminal. */
function fakeDeveloper(answer: boolean) {
  const asked: string[] = [];
  const approve = async (summary: string) => (asked.push(summary), answer);
  return { asked, approve };
}

// --- the fence (lesson 2) -----------------------------------------------------------

test("files inside the repo may be read and edited", () => {
  for (const tool of ["Read", "Edit", "Write"]) {
    assert.ok(allowed(tool, { file_path: path.join(repo, "src/app.ts") }));
    assert.ok(allowed(tool, { file_path: "README.md" }));
  }
  assert.ok(allowed("Grep", { pattern: "TODO" })); // no path = the repo
  assert.ok(allowed("Glob", { pattern: "src/**/*.ts" }));
});

test("paths outside the repo are denied, however they are spelled", () => {
  const outside = ["/etc/hosts", "../secrets.txt", path.join(repo, "../other/file"), `${repo}-evil/file`];
  for (const file_path of outside) {
    assert.match(fileProblem(repo, "Read", { file_path }) ?? "", /outside the repository/, file_path);
    assert.ok(!allowed("Write", { file_path }), file_path);
  }
  assert.ok(!allowed("Glob", { pattern: "*", path: "/etc" }));
  assert.ok(!allowed("Glob", { pattern: "/etc/*" }));
  assert.ok(!allowed("Grep", { pattern: "key", glob: "../../**" }));
});

test("a symlink that points out of the repo does not open a door", () => {
  symlinkSync(tmpdir(), path.join(repo, "door"));
  assert.equal(insideRepo(repo, "door/anything.txt"), null);
  assert.ok(!allowed("Write", { file_path: "door/new.txt" }));
});

test(".git can be read but never written", () => {
  mkdirSync(path.join(repo, ".git/hooks"), { recursive: true });
  assert.ok(allowed("Read", { file_path: ".git/HEAD" }));
  assert.ok(!allowed("Write", { file_path: ".git/hooks/pre-commit" }));
  assert.ok(!allowed("Edit", { file_path: ".git/config" }));
  assert.ok(allowed("Write", { file_path: ".github/workflows/ci.yml" }));
});

test("secret files are not opened; the example template is", () => {
  assert.ok(isSecretFile(".env") && isSecretFile("api/.env.local"));
  assert.ok(!isSecretFile(".env.example") && !isSecretFile("env.ts"));
  assert.match(fileProblem(repo, "Read", { file_path: ".env" }) ?? "", /secrets/);
  assert.ok(allowed("Read", { file_path: ".env.example" }));
});

test("the hook turns the fence into an allow or deny for file tools only", async () => {
  const hook = fenceHook(repo);
  const call = (tool_name: string, tool_input: unknown) =>
    hook({ hook_event_name: "PreToolUse", tool_name, tool_input } as HookInput, "t1", {
      signal: new AbortController().signal,
    });
  const decision = (output: Awaited<ReturnType<typeof call>>) =>
    "hookSpecificOutput" in output && output.hookSpecificOutput?.hookEventName === "PreToolUse"
      ? output.hookSpecificOutput.permissionDecision
      : undefined;

  assert.equal(decision(await call("Read", { file_path: "README.md" })), "allow");
  assert.equal(decision(await call("Read", { file_path: ".env" })), "deny");
  assert.equal(decision(await call("Edit", { file_path: "/etc/hosts" })), "deny");
  // No opinion on anything else: those go on to allowedTools and canUseTool.
  assert.deepEqual(await call("mcp__git__status", {}), {});
  assert.deepEqual(await call(PUSH_TOOL, {}), {});
});

// --- push and pull requests (lesson 4) ----------------------------------------------

test("local git tools run without asking, even on main", async () => {
  const developer = fakeDeveloper(false);
  for (const tool of GIT_TOOLS) {
    assert.equal((await decide(tool, {}, { branch: "main", approve: developer.approve })).behavior, "allow");
  }
  assert.deepEqual(developer.asked, []);
});

test("developer says yes: the push is allowed, and they saw what they approved", async () => {
  const developer = fakeDeveloper(true);
  const result = await decide(PUSH_TOOL, {}, { branch: "feature/login", approve: developer.approve });
  assert.equal(result.behavior, "allow");
  assert.deepEqual(developer.asked, ["Push branch feature/login to origin"]);
});

test("developer says no: denied, with a reason Claude can repeat", async () => {
  const result = await decide(PR_TOOL, { title: "Add login" }, { branch: "feature/login", approve: fakeDeveloper(false).approve });
  assert.equal(result.behavior, "deny");
  assert.match(result.behavior === "deny" ? result.message : "", /declined/);
});

test("the pull request summary shows the title", async () => {
  const developer = fakeDeveloper(true);
  await decide(PR_TOOL, { title: "Add login", body: "..." }, { branch: "feature/login", approve: developer.approve });
  assert.deepEqual(developer.asked, ['Open pull request "Add login" from feature/login']);
});

test("nothing is published from a protected branch, and the developer is not even asked", async () => {
  for (const branch of PROTECTED_BRANCHES) {
    for (const tool of [PUSH_TOOL, PR_TOOL]) {
      // The developer would say yes, to prove the hard rule wins over a human "yes".
      const developer = fakeDeveloper(true);
      const result = await decide(tool, { title: "x" }, { branch, approve: developer.approve });
      assert.equal(result.behavior, "deny");
      assert.deepEqual(developer.asked, []);
    }
  }
});

test("any other tool is denied by default", async () => {
  for (const tool of ["Bash", "WebFetch", "Agent", "mcp__github__delete_repo", "mcp__other__push"]) {
    const developer = fakeDeveloper(true);
    const result = await decide(tool, {}, { branch: "feature/login", approve: developer.approve });
    assert.equal(result.behavior, "deny");
    assert.match(result.behavior === "deny" ? result.message : "", new RegExp(tool));
    assert.deepEqual(developer.asked, []);
  }
});
