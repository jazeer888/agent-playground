/**
 * Lesson 6b: the git tools, run for real against a throwaway repository.
 *
 * The tools are plain functions, so they are tested like any other code. The
 * "origin" is a bare repository in a temp folder: push and pull work exactly
 * as they do against GitHub, with no network and no account.
 */

import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { commit, currentBranch, git, reply, switchBranch } from "../src/step3_git_tools.ts";
import { pullRequestArgs } from "../src/step4_github_approval.ts";
import { makeRepo } from "./helpers.ts";

const { repo, origin } = makeRepo();
const write = (file: string, text: string) => writeFileSync(path.join(repo, file), text);

test("switch_branch creates and switches", async () => {
  await switchBranch(repo, "feature/notes", true);
  assert.equal(await currentBranch(repo), "feature/notes");
});

test("a branch name cannot smuggle in a git option", async () => {
  for (const name of ["--orphan", "-c", "", "a b", "x;rm -rf ~"]) {
    await assert.rejects(switchBranch(repo, name, true), /Not a valid branch name/);
  }
});

test("commit stages only the files it was given", async () => {
  write("notes.md", "one\n");
  write("scratch.txt", "not for the commit\n");
  await commit(repo, "Add notes", ["notes.md"]);
  assert.match(await git(repo, "log", "--oneline", "-n", "1"), /Add notes/);
  assert.match(await git(repo, "status", "--short"), /\?\? scratch\.txt/);
});

test("secret files and files outside the repo are never committed", async () => {
  write(".env", "TOKEN=abc\n");
  await assert.rejects(commit(repo, "oops", [".env"]), /never committed/);
  await assert.rejects(commit(repo, "oops", ["notes.md", "../outside.txt"]), /outside the repository/);
  await assert.rejects(commit(repo, "oops", []), /at least one file/);
});

test("the agent's commits do not run repository hooks", async () => {
  const hook = path.join(repo, ".git/hooks/pre-commit");
  mkdirSync(path.dirname(hook), { recursive: true });
  writeFileSync(hook, "#!/bin/sh\necho hook ran >&2\nexit 1\n");
  chmodSync(hook, 0o755);
  write("notes.md", "two\n");
  await commit(repo, "Update notes", ["notes.md"]); // would fail if the hook ran
});

test("push publishes the branch to origin; pull is fast-forward only", async () => {
  await git(repo, "push", "--set-upstream", "origin", "feature/notes");
  assert.match(await git(origin, "branch", "--list", "feature/notes"), /feature\/notes/);
  assert.match(await git(repo, "pull", "--ff-only"), /up to date/i);
});

test("a failing tool reports the error to Claude instead of throwing", async () => {
  const result = await reply(git(repo, "switch", "no-such-branch"));
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /no-such-branch/);
});

test("pull request arguments are a list, never a command line", () => {
  const args = pullRequestArgs({ title: "Fix `quotes` && more", body: "why", head: "feature/notes", base: "main", draft: true });
  assert.deepEqual(args, [
    "pr", "create", "--title", "Fix `quotes` && more", "--body", "why", "--head", "feature/notes",
    "--base", "main", "--draft",
  ]);
  assert.ok(!pullRequestArgs({ title: "t", body: "b", head: "h" }).includes("--base"));
});
