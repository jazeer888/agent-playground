/** A throwaway git repository with a local "origin", so no test touches GitHub. */

import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export function makeRepo(): { repo: string; origin: string } {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "coding-agent-")));
  const origin = path.join(base, "origin.git");
  const repo = path.join(base, "repo");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" });

  git(base, "init", "--bare", "--initial-branch=main", origin);
  git(base, "clone", origin, repo);
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "symbolic-ref", "HEAD", "refs/heads/main");
  writeFileSync(path.join(repo, "README.md"), "# demo\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-m", "Initial commit");
  git(repo, "push", "-u", "origin", "main");
  return { repo, origin };
}
