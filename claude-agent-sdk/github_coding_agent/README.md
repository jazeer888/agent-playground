# github_coding_agent (TypeScript)

A small coding agent, in the terminal or on a local web page. It reads and
edits files in **one** git repository, makes branches and commits, and, with
your approval each time, pushes the branch and opens a pull request on GitHub.

Built in small steps, one concept per file, so each step can be run and read
alone. Same idea as `../bookstore_assistant`, in TypeScript.

| Step | File | Concept |
|---|---|---|
| 1 | `src/step1_first_query.ts` | `query()`, `Options`, the message stream in TypeScript |
| 2 | `src/step2_coding_tools.ts` | Built-in file tools, fenced to one repo by a `PreToolUse` hook |
| 3 | `src/step3_git_tools.ts` | Your own tools in-process: `tool()` + `createSdkMcpServer()` |
| 4 | `src/step4_github_approval.ts` | Push and pull request behind a human approval, in `canUseTool` |
| 5 | `src/agent.ts` | Multi-turn chat with streaming input |
| 6 | `tests/` | The policies and the git tools, tested without a model |
| 7 | `src/web.ts` + `static/index.html` | The same agent behind a web page, with a repository picker |
| 8 | `src/github_mcp.ts` | Optional: GitHub's own MCP server, all tools, writes behind approval |

```
  you ──► agent.ts ──► Claude Agent SDK ──► Claude
                          │
                          ├─ Read / Glob / Grep / Edit / Write ──► fence hook ──► REPO_DIR only
                          ├─ mcp__git__*     status, diff, log, switch_branch, pull, commit   (local)
                          ├─ mcp__github__*  push, open_pull_request ──► you approve ──► GitHub
                          └─ mcp__github_api__*  GitHub's MCP server (optional, lesson 8)
                                reads run · everything else ──► you approve ──► GitHub
```

## Setup

```bash
cd agent-playground/claude-agent-sdk/github_coding_agent
npm install                 # Node 20 or newer
cp .env.example .env        # then fill in ANTHROPIC_API_KEY and REPO_DIR
```

`REPO_DIR` is the clone the terminal agent works in (steps 2 to 5). The web
page (step 7) does not need it: you choose the folder and the repository on
the page. Use a scratch repository of your own while you learn:

```bash
gh repo create agent-scratch --private --clone --add-readme
```

**GitHub sign-in** is done once, outside the agent, with the GitHub CLI:

```bash
gh auth login        # sign in to your GitHub account
gh auth setup-git    # let `git push` over HTTPS use the same sign-in
```

The agent never sees a token. `git push` and `gh pr create` run as the
account you signed in with, so the agent can do on GitHub only what that
account can, and only through the two tools in step 4.

## Run

```bash
npm run step1
npm run step2 -- "Add a CONTRIBUTING.md with three short rules"
npm run step3 -- "Create a branch docs/contributing and commit that file"
npm run step4 -- "Push this branch and open a pull request for it"
npm start            # the finished agent: a chat that does all of the above
npm run web          # the same agent on a web page: http://127.0.0.1:8005
npm test             # no model, no network, no GitHub
```

A session with the finished agent looks like this (shortened):

```
you> add a subtract function to math.ts on a new branch, then open a PR
[fence] Edit -> allow
[tool call] mcp__git__switch_branch {"name":"feature/subtract","create":true}
[tool call] mcp__git__commit {"message":"Add subtract function","files":["math.ts"]}
[tool call] mcp__github__push {}

[approval needed] Push branch feature/subtract to origin. Approve? [y/N] y
[permission] mcp__github__push -> allow
```

## What each step teaches

### Step 1: the stream

1. **`query()` returns an async iterator.** Read it with `for await`. Every
   message is a plain object; `message.type` says which kind (`assistant`,
   `user`, `system`, `result`). There are no classes to import, unlike Python.
2. **`tools` restricts, `allowedTools` approves.** `tools: []` removes every
   built-in tool. `allowedTools` only lists what may run without asking.
3. **The SDK does not read `.env`.** The script loads it with `dotenv` first.

### Step 2: file tools and the fence

1. **A coding agent is mostly built-in tools.** `tools: ["Read", "Glob",
   "Grep", "Edit", "Write"]` and `cwd` are enough to read and change code.
   There is no `Bash` in the list, so there is no shell.
2. **`canUseTool` does not see every call.** It is asked only when Claude
   Code would have asked a person. Reading a file inside `cwd` never asks.
   An earlier version of this step kept the ".env is off limits" rule in
   `canUseTool`, and the agent read `.env` anyway.
3. **A `PreToolUse` hook does.** It runs before every tool call and can
   answer `allow` or `deny`. That is where the fence lives:
   inside `REPO_DIR` only, symlinks followed, no `.env`, no writes to `.git/`.
4. **Fail closed.** `onFailure: "block"` refuses the tool call if the hook
   itself throws.
5. **A cloned repo is untrusted input.** `settingSources: []` and
   `strictMcpConfig: true` mean its `CLAUDE.md`, `.claude/` and `.mcp.json`
   cannot reconfigure the agent.

### Step 3: your own tools

1. **A tool is a function plus a schema.** `tool(name, description, zod
   shape, handler)`. The handler returns `{ content: [{ type: "text", text }] }`,
   with `isError: true` when it failed.
2. **`createSdkMcpServer` bundles tools into an MCP server inside this
   process.** No port, no second program. Names follow the usual pattern:
   `mcp__<server key>__<tool name>`.
3. **Narrow tools instead of a shell.** `commit` takes a message and a list
   of files. It cannot `add -A`, cannot amend, cannot commit a `.env`.
   What a tool cannot express, the model cannot do.
4. **`execFile`, never a shell string.** Arguments are a list, so a branch
   called `x; rm -rf ~` is a strange branch name and nothing more.
5. **Repository hooks are off** for the agent's git commands
   (`core.hooksPath=/dev/null`), so a commit never runs a script from the repo.

### Step 4: approval at the boundary

1. **Local work is cheap to undo; published work is not.** So local git
   tools run freely, and the two `github` tools stop for a `y/N`.
2. **Hard rules come before the human.** `decide()` refuses to publish from
   `main` or `master` without even asking: a tired "y" cannot override it.
3. **`allowedTools` skips `canUseTool`.** A tool listed there runs without
   the callback being asked (the SDK prints a warning about it). The list
   stays empty here, so `decide()` sees every non-file call.
4. **Authentication is not the agent's job.** There is no token in the code
   or in `.env`. The tools call `git` and `gh`, which use your sign-in.

### Step 5: a conversation

1. **A string prompt is one question.** An async generator of user messages
   keeps one session open, with memory between turns.
2. **Wait for the `result` message** before reading the next line, or the
   chat prompt and the approval question fight over the keyboard.

### Step 6: tests without a model

1. **Policies are plain functions.** `fileProblem()` and `decide()` are
   called directly, with a fake developer in place of the keyboard.
2. **Tools are plain functions too.** They run against a throwaway repo with
   a local bare `origin`, so push and pull are real but touch no network.
3. **Configuration is data.** A test fails if someone adds `Bash`, removes
   the hook, or pre-approves a tool.
4. **Know what is not covered.** The agent loop runs inside the bundled
   Claude Code binary and is not exercised here: these tests do not prove the
   model picks the right tool. `gh pr create` is covered only as an argument
   list; it has not been run against GitHub from this sample yet.

### Step 7: a web page and a repository picker

Open the page and choose where to work. The **Repository** dropdown lists the
git clones in the current folder and, below them, its subfolders (and "up one
level") to browse with. Or paste a path into **Folder** and press Open: a
folder is listed, a git clone is opened straight away. The page starts in
your home folder, or in `REPOS_DIR` when that is set. Then chat. Tool calls
show as small expandable rows; a push or a pull request shows a card with
Approve and Decline buttons.

1. **The agent did not change, only its edges did.** `console.log` became a
   stream of JSON lines (one event per line) and the `y/N` question became an
   approval card. `buildOptions(repo, approve)` is reused; only the function
   that asks the human is different.
2. **A browser cannot give a page a folder path.** Its own folder picker
   hides real paths, so the browsing is done by the server: it lists a
   folder, the page shows the list.
3. **You choose the fence; the agent cannot move it.** Whichever clone you
   pick becomes `cwd` and the fence of lesson 2 for that session. A clone in
   the dropdown is chosen by name from the server's own list, never by a
   path the page made up.
4. **Choosing a repository starts a new session.** The old one is closed, so
   the agent never carries one repository's files into another.
5. **A local page still needs a guard, now more than before.** The page can
   point the agent at any clone on this machine, and any website you visit
   can make your browser send requests to `localhost`. The server answers
   only its own `Host`, accepts POSTs only as JSON from its own origin, and
   listens on `127.0.0.1`, so only this page can choose.
6. **Treat tool output as data.** The page draws everything with
   `textContent`, so file contents with HTML in them cannot become markup.
7. **The agent is an argument.** `createApp(folder, startAgent)` takes the
   function that starts the agent, so `tests/web.test.ts` runs a whole chat,
   approval click included, against a scripted fake over real HTTP.
8. **Show the server's own error.** The first version of the page assumed
   every answer was a list of repositories. With a wrong path in `.env` the
   server said "no such folder" and the page said "cannot read properties of
   undefined". Now a wrong path in `.env` falls back to the home folder, and
   the page prints whatever the server refused, in the server's words.

Limits of the page, on purpose: one server process is one conversation at a
time, there is no login, and an approval left unanswered for two minutes
counts as "no".

### Step 8: GitHub's own MCP server (optional)

Add a token to `.env` and restart; `npm start` and `npm run web` then load
GitHub's hosted MCP server with every toolset:

```
GITHUB_MCP_TOKEN=github_pat_...
```

Create the token at github.com → Settings → Developer settings → Personal
access tokens. A fine-grained token limited to the repositories you want the
agent to reach is the safer choice. Without the variable nothing changes.

1. **Connecting a server is three lines.** `{ type: "http", url, headers }`
   in `mcpServers`. The URL ends in `/x/all` to ask for every toolset, not
   only GitHub's default few.
2. **You cannot list tools you did not write.** There are many, and the set
   changes. The policy sorts them by the shape of the name: `get_*`,
   `list_*`, `search_*` and `*_read` run; everything else asks you first,
   showing the tool and its input.
3. **Unknown means ask, not allow.** A tool the pattern does not recognise
   gets a question. A wrong guess costs one click, not one surprise.
4. **API writes skip your clone.** These tools commit and merge on GitHub
   directly, so the "not on `main`" rule checks the `branch` in the request,
   not the branch checked out locally. A tool that does not name its target
   in a `branch` field (merging a pull request, say) is covered by the
   approval only.
5. **Many tools need `ToolSearch`.** With that built-in tool enabled, tool
   definitions load on demand. Without it they are all sent with every
   request: in a test with 221 tools, one short question cost about $0.96
   instead of $0.04.
6. **The token is a header, not a prompt.** It goes to GitHub with each
   request; the model never sees it. What the agent can do on GitHub is now
   bounded by that token, so scope it.
7. **A dead server does not stop the agent.** With a wrong token the server
   shows as `failed` and the rest keeps working.

Not verified here: the tools of the real server. This step was run with an
invalid token (the server reports `failed`) and with a stand-in server of
221 tools; it has not been run with a working GitHub token.

## Limits, on purpose

- **One repository, one branch at a time, one person.** No clone tool, no
  merge, no rebase, no force push, no branch delete.
- **`Grep` is fenced by folder, not by file.** The fence stops `Read` on
  `.env`. In a test run, `Grep` did not show the contents of a git-ignored
  `.env`; a secret file that is *not* git-ignored is not protected from search.
- **It cannot run your tests.** No shell means no `npm test`. Running code
  safely is its own lesson (a sandbox), not a flag to flip here.
- **Approval is per call.** There is no "always allow".
- **Cost is a running total.** In the chat, the figure after each turn is the
  session total so far, an estimate.

## Compared with `bookstore_assistant` (Python)

| | `bookstore_assistant` | `github_coding_agent` |
|---|---|---|
| Language | Python | TypeScript |
| Tools come from | A remote MCP server over HTTP | Built-in file tools + an in-process MCP server |
| Messages | Dataclasses (`AssistantMessage`) | Plain objects (`message.type === "assistant"`) |
| Multi-turn | `ClaudeSDKClient` | `query()` with an async generator prompt |
| Hard rules | `can_use_tool` | `PreToolUse` hook (every call) + `canUseTool` (approvals) |
| Human approves | A purchase | A push or a pull request |
| Web page | One fixed bookstore | A picker for the repository to work in |
