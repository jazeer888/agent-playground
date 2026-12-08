/**
 * Lesson 7 tests: the web layer, with a scripted agent in place of the model.
 *
 * `createApp()` takes the function that starts the agent as an argument. The
 * tests pass a fake one that answers from a script, so a whole chat, with an
 * approval click in the middle, runs over real HTTP in milliseconds.
 */

import assert from "node:assert/strict";
import { mkdirSync, symlinkSync } from "node:fs";
import { get } from "node:http";
import { homedir } from "node:os";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, test } from "node:test";

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";

import { createApp, listFolder, startFolder, toEvents, type StartAgent } from "../src/web.ts";
import { makeRepo } from "./helpers.ts";

const { repo } = makeRepo();
const parent = path.dirname(repo); // holds "repo" (a clone) and "origin.git" (bare, not a clone)
mkdirSync(path.join(parent, "notes/deeper"), { recursive: true }); // plain folders
mkdirSync(path.join(parent, ".cache")); // a hidden folder
symlinkSync(repo, path.join(parent, "link")); // a symlink to a clone

// Hand-built messages: only the fields toEvents() reads.
const says = (text: string) => ({ type: "assistant", message: { content: [{ type: "text", text }] } }) as SDKMessage;
const done = { type: "result", subtype: "success", num_turns: 1, total_cost_usd: 0.01 } as SDKMessage;

/** Echoes each message. If it mentions "push", asks for approval first. */
const scriptedAgent: StartAgent = async function* (repoPath, turns, approve) {
  for await (const turn of turns) {
    const text = String(turn.message.content);
    if (text.includes("push")) yield says((await approve("Push branch demo to origin")) ? "Pushed." : "Not pushed.");
    else yield says(`In ${path.basename(repoPath)} you said: ${text}`);
    yield done;
  }
};

const server = createApp(parent, scriptedAgent).listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

/** Read a chat reply: one JSON event per line. */
async function events(response: Response, onEvent?: (event: any) => Promise<unknown>) {
  const all: any[] = [];
  let buffer = "";
  for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    for (const line of lines.filter(Boolean)) {
      all.push(JSON.parse(line));
      await onEvent?.(all.at(-1));
    }
  }
  return all;
}

// --- pure functions ------------------------------------------------------------------

test("a folder is listed as git clones and other folders; hidden ones and symlinks are left out", () => {
  assert.deepEqual(listFolder(parent), { repos: ["repo"], folders: ["notes", "origin.git"] });
});

test("a wrong path in .env does not break the page: it starts in the home folder", () => {
  const saved = { ...process.env };
  try {
    delete process.env.REPOS_DIR;
    process.env.REPO_DIR = "/absolute/path/to/a/git/clone"; // the placeholder from .env.example
    assert.equal(startFolder(), homedir());
    process.env.REPO_DIR = repo;
    assert.equal(startFolder(), parent);
    process.env.REPOS_DIR = path.join(parent, "notes");
    assert.equal(startFolder(), path.join(parent, "notes"));
  } finally {
    process.env = saved;
  }
});

test("messages become page events", () => {
  const toolCall = { type: "assistant", message: { content: [{ type: "text", text: "hi" }, { type: "tool_use", name: "mcp__git__status", input: {} }] } };
  assert.deepEqual(toEvents(toolCall as unknown as SDKMessage), [
    { type: "text", text: "hi" },
    { type: "tool_call", name: "mcp__git__status", input: {} },
  ]);
  const toolResult = { type: "user", message: { content: [{ type: "tool_result", is_error: true, content: [{ type: "text", text: "boom" }] }] } };
  assert.deepEqual(toEvents(toolResult as unknown as SDKMessage), [{ type: "tool_result", ok: false, text: "boom" }]);
  assert.deepEqual(toEvents(done), [{ type: "done", status: "success", turns: 1, cost: 0.01 }]);
  assert.deepEqual(toEvents({ type: "user", message: { content: "hello" } } as unknown as SDKMessage), []);
  const init = { type: "system", subtype: "init", mcp_servers: [{ name: "git", status: "connected" }, { name: "github_api", status: "failed" }] };
  assert.deepEqual(toEvents(init as unknown as SDKMessage), [
    { type: "error", text: "MCP server github_api: failed. Its tools are not available." },
  ]);
});

// --- the guard -----------------------------------------------------------------------

test("requests another website could send are refused", async () => {
  assert.equal((await post("/api/chat", { text: "hi" }, { Origin: "https://evil.example" })).status, 403);
  assert.equal((await post("/api/chat", { text: "hi" }, { "Content-Type": "text/plain" })).status, 415);
  // A page on another domain that resolves to 127.0.0.1 still sends its own Host.
  // (fetch will not let us set Host, so this one request uses node:http.)
  const status = await new Promise((resolve) =>
    get(`${base}/api/state`, { headers: { Host: "evil.example" } }, (res) => resolve(res.statusCode)),
  );
  assert.equal(status, 403);
});

// --- choosing a repository -----------------------------------------------------------

test("chat needs a repository first", async () => {
  assert.equal((await post("/api/chat", { text: "hi" })).status, 409);
});

const state = async () => (await fetch(`${base}/api/state`)).json();

test("the folder on screen can be changed, and a bad path says why", async () => {
  assert.equal((await post("/api/folder", { path: "notes" })).status, 400); // not a full path
  const missing = await post("/api/folder", { path: path.join(parent, "nope") });
  assert.equal(missing.status, 404);
  assert.match((await missing.json()).error, /No such folder/);

  assert.equal((await post("/api/folder", { path: path.join(parent, "notes") })).status, 200);
  const { github, githubMcp, ...shown } = await state(); // those two depend on this machine
  assert.deepEqual(shown, {
    folder: path.join(parent, "notes"), up: parent, repos: [], folders: ["deeper"],
    selected: null, branch: null, busy: false,
  });
  assert.equal((await post("/api/folder", { path: parent })).status, 200);
});

test("opening a path that is a git clone starts a session in it", async () => {
  assert.equal((await post("/api/folder", { path: repo })).status, 200);
  const now = await state();
  assert.equal(now.folder, parent);
  assert.equal(now.selected, "repo");
  assert.equal((await post("/api/folder", { path: parent })).status, 200); // back to browsing: session closed
  assert.equal((await state()).selected, null);
});

test("a repository is chosen by a name from the server's own list", async () => {
  for (const name of ["../repo", repo, "notes", "link", "origin.git", ""]) {
    assert.equal((await post("/api/repo", { name })).status, 404, name);
  }
  assert.equal((await post("/api/repo", { name: "repo" })).status, 200);
  const now = await state();
  assert.equal(now.selected, "repo");
  assert.equal(now.branch, "main");
});

// --- a conversation ------------------------------------------------------------------

test("a turn is streamed as JSON lines and ends with done", async () => {
  const reply = await events(await post("/api/chat", { text: "hello" }));
  assert.deepEqual(reply.map((event) => event.type), ["text", "done"]);
  assert.equal(reply[0].text, "In repo you said: hello");
  assert.equal((await post("/api/chat", { text: "  " })).status, 400);
});

test("an approval card waits for the click, and only true means yes", async () => {
  for (const [click, expected] of [[true, "Pushed."], [false, "Not pushed."], ["yes", "Not pushed."]] as const) {
    const reply = await events(await post("/api/chat", { text: "push it" }), async (event) => {
      if (event.type !== "approval") return;
      assert.equal(event.summary, "Push branch demo to origin");
      assert.equal((await post("/api/chat", { text: "second message" })).status, 409); // one turn at a time
      assert.equal((await post("/api/approve", { id: event.id, approve: click })).status, 200);
      assert.equal((await post("/api/approve", { id: event.id, approve: true })).status, 404); // one answer only
    });
    assert.deepEqual(reply.map((event) => event.type), ["approval", "text", "done"]);
    assert.equal(reply[1].text, expected);
  }
});

test("an unknown approval id is refused", async () => {
  assert.equal((await post("/api/approve", { id: "nope", approve: true })).status, 404);
});
