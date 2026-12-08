/**
 * Lesson 7: the same agent behind a small web page, with a repository picker.
 *
 * Nothing about the agent changes. Three things move from the terminal to HTTP:
 *
 *   terminal (agent.ts)                  browser (this file)
 *   ───────────────────                  ───────────────────
 *   REPO_DIR in .env            ->       choose a folder, then a git clone in it, on the page
 *   console.log(message)        ->       one JSON line per event, streamed to the page
 *   "Approve? [y/N]"            ->       an "approval" event, answered by POST /api/approve
 *
 * Nothing has to be set in .env for the page: it starts in your home folder
 * (or REPOS_DIR, when set) and you browse from there. Whichever clone you
 * choose becomes the fence. The fence and the approval policy are lessons 2
 * and 4, reused untouched.
 *
 * One server process holds ONE conversation at a time. That is right for a
 * local learning tool and wrong for a multi-user app.
 *
 * Run:
 *   npm run web          then open http://127.0.0.1:8005
 */

import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { query, type SDKMessage, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

import { preview } from "./step2_coding_tools.ts";
import { currentBranch, run } from "./step3_git_tools.ts";
import { buildOptions, githubMcpToken } from "./github_mcp.ts";

const HOST = "127.0.0.1"; // this machine only; there is no login on this page
const PORT = 8005;
const APPROVAL_TIMEOUT_MS = 120_000; // no answer in time counts as "no"
const PAGE = new URL("../static/index.html", import.meta.url);

// --- which repositories the page may offer -------------------------------------------

const isFolder = (dir: string) => statSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false;

/** A git clone is a folder with a .git inside. A folder we may not look into is not one. */
function isClone(dir: string): boolean {
  try {
    return statSync(path.join(dir, ".git"), { throwIfNoEntry: false }) !== undefined;
  } catch {
    return false;
  }
}

/** Where the page starts: REPOS_DIR, else the folder REPO_DIR is in, else your home folder. */
export function startFolder(): string {
  const wanted = process.env.REPOS_DIR ?? (process.env.REPO_DIR && path.dirname(process.env.REPO_DIR));
  if (wanted && isFolder(wanted)) return path.resolve(wanted);
  // A wrong path in .env (the placeholder, say) must not break the page.
  if (wanted) console.warn(`[web] ${wanted} is not a folder; starting in your home folder instead.`);
  return homedir();
}

/** What the page may show for one folder: the git clones in it, and its other subfolders. */
export function listFolder(folder: string): { repos: string[]; folders: string[] } {
  const names = readdirSync(folder, { withFileTypes: true })
    // Real folders only: no files, no hidden folders, no symlinks.
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
  const repos = names.filter((name) => isClone(path.join(folder, name)));
  return { repos, folders: names.filter((name) => !repos.includes(name)) };
}

// --- messages -> events --------------------------------------------------------------

export type PageEvent = { type: string; [key: string]: unknown };

/** Turn one SDK message into plain objects the page can draw. Pure function. */
export function toEvents(message: SDKMessage): PageEvent[] {
  const events: PageEvent[] = [];
  if (message.type === "system" && message.subtype === "init") {
    // Say so when a server did not connect (a wrong GitHub token, for example).
    for (const server of message.mcp_servers) {
      if (server.status === "failed" || server.status === "needs-auth") {
        events.push({ type: "error", text: `MCP server ${server.name}: ${server.status}. Its tools are not available.` });
      }
    }
  } else if (message.type === "assistant") {
    for (const block of message.message.content) {
      if (block.type === "text") events.push({ type: "text", text: block.text });
      else if (block.type === "tool_use") events.push({ type: "tool_call", name: block.name, input: block.input });
    }
  } else if (message.type === "user" && Array.isArray(message.message.content)) {
    for (const block of message.message.content) {
      if (block.type === "tool_result") {
        events.push({ type: "tool_result", ok: !block.is_error, text: preview(block.content, 600) });
      }
    }
  } else if (message.type === "result") {
    events.push({ type: "done", status: message.subtype, turns: message.num_turns, cost: message.total_cost_usd });
  }
  return events;
}

// --- the agent, as something a test can replace --------------------------------------

type Approve = (summary: string) => Promise<boolean>;

/** Start an agent in `repo`: user turns go in, SDK messages come out. */
export type StartAgent = (repo: string, turns: AsyncIterable<SDKUserMessage>, approve: Approve) => AsyncIterable<SDKMessage>;

const startRealAgent: StartAgent = (repo, turns, approve) =>
  // The page draws text as it is, so ask for text it can show.
  query({ prompt: turns, options: buildOptions(repo, approve, " Reply in plain text, without Markdown.") });

/** A waiting line: push() adds an item, take() waits for the next one. */
function createQueue<T>() {
  const items: T[] = [];
  let wake: (() => void) | undefined;
  return {
    push(item: T): void {
      items.push(item);
      wake?.();
    },
    async take(): Promise<T> {
      while (items.length === 0) await new Promise<void>((resolve) => (wake = resolve));
      return items.shift() as T;
    },
  };
}
type Queue<T> = ReturnType<typeof createQueue<T>>;

/** Everything the server remembers about the repository being worked on. */
type Conversation = {
  name: string;
  repo: string;
  inbox: Queue<string | null>; // user messages; null ends the session
  events: Queue<PageEvent | null> | null; // the current turn's stream; null when idle
};

// --- the server ------------------------------------------------------------------------

export function createApp(start: string, startAgent: StartAgent = startRealAgent): Server {
  let folder = start; // the folder the page is looking at
  let conversation: Conversation | null = null;
  const pending = new Map<string, (approve: boolean) => void>(); // approvals awaiting a click
  const github = run("gh", ["api", "user", "--jq", ".login"], start).catch(() => null);

  /** Show an approval card on the page and wait for Approve / Decline. */
  const askBrowser: Approve = (summary) => {
    const id = randomUUID();
    conversation?.events?.push({ type: "approval", id, summary });
    return new Promise((resolve) => {
      const answer = (approve: boolean) => {
        clearTimeout(timer);
        pending.delete(id);
        resolve(approve);
      };
      const timer = setTimeout(() => answer(false), APPROVAL_TIMEOUT_MS);
      pending.set(id, answer);
    });
  };

  function endTurn(chat: Conversation): void {
    chat.events?.push(null); // end of this turn's stream
    chat.events = null;
  }

  /** Open a session in one repository and keep reading what the agent does. */
  function open(name: string): Conversation {
    const chat: Conversation = { name, repo: path.join(folder, name), inbox: createQueue(), events: null };
    async function* turns(): AsyncGenerator<SDKUserMessage> {
      for (let text = await chat.inbox.take(); text !== null; text = await chat.inbox.take()) {
        yield { type: "user", message: { role: "user", content: text }, parent_tool_use_id: null };
      }
    }
    // This loop runs for the life of the session, whether or not a browser tab
    // is listening, so the SDK's answer is always read to the end.
    void (async () => {
      try {
        for await (const message of startAgent(chat.repo, turns(), askBrowser)) {
          for (const event of toEvents(message)) chat.events?.push(event);
          if (message.type === "result") endTurn(chat);
        }
      } catch (error) {
        chat.events?.push({ type: "error", text: error instanceof Error ? error.message : String(error) });
      }
      endTurn(chat);
      if (conversation === chat) conversation = null; // the session is over; pick a repo again
    })();
    return chat;
  }

  // --- HTTP ----------------------------------------------------------------------------

  const send = (res: ServerResponse, status: number, body: unknown) =>
    res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));

  /**
   * Refuse requests another website could make this browser send. Without
   * this, any site you visit could POST to localhost and chat with, or
   * approve a push for, your agent.
   */
  function rejected(req: IncomingMessage): [number, string] | null {
    const port = (server.address() as AddressInfo).port;
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    if (!hosts.includes(req.headers.host ?? "")) return [403, "wrong host"];
    if (req.method === "POST") {
      if (!req.headers["content-type"]?.startsWith("application/json")) return [415, "JSON only"];
      const origin = req.headers.origin;
      if (origin !== undefined && !hosts.some((host) => origin === `http://${host}`)) return [403, "wrong origin"];
    }
    return null;
  }

  async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
    let body = "";
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 100_000) throw new Error("request too large");
    }
    const value: unknown = JSON.parse(body || "{}");
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  }

  const routes: Record<string, (req: IncomingMessage, res: ServerResponse) => Promise<unknown>> = {
    "GET /": async (_req, res) => res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(readFileSync(PAGE)),

    "GET /api/state": async (_req, res) =>
      send(res, 200, {
        folder,
        up: path.dirname(folder) === folder ? null : path.dirname(folder),
        ...listFolder(folder),
        selected: conversation?.name ?? null,
        branch: conversation ? await currentBranch(conversation.repo).catch(() => null) : null,
        github: await github,
        githubMcp: Boolean(githubMcpToken()),
        busy: Boolean(conversation?.events),
      }),

    // Look at another folder. If the path IS a git clone, start working in it.
    "POST /api/folder": async (req, res) => {
      const typed = String((await readJson(req)).path ?? "").trim().replace(/^~(?=$|\/)/, homedir());
      if (!path.isAbsolute(typed)) return send(res, 400, { error: "Type a full path, for example ~/code" });
      const target = path.resolve(typed);
      if (!isFolder(target)) return send(res, 404, { error: `No such folder: ${target}` });
      if (conversation?.events) return send(res, 409, { error: "the agent is still working" });
      if (!isClone(target)) listFolder(target); // fails here, before anything changes, if we may not read it
      conversation?.inbox.push(null); // close the previous session
      conversation = null;
      folder = isClone(target) ? path.dirname(target) : target;
      if (isClone(target)) conversation = open(path.basename(target));
      return send(res, 200, { ok: true });
    },

    // Work in one of the clones of the folder on screen.
    "POST /api/repo": async (req, res) => {
      const name = String((await readJson(req)).name ?? "");
      // A name from OUR list, never a path: "../elsewhere" is simply not in it.
      if (!listFolder(folder).repos.includes(name)) return send(res, 404, { error: "no such repository" });
      if (conversation?.events) return send(res, 409, { error: "the agent is still working" });
      conversation?.inbox.push(null); // close the previous session
      conversation = open(name);
      return send(res, 200, { ok: true });
    },

    "POST /api/chat": async (req, res) => {
      const text = String((await readJson(req)).text ?? "").trim();
      if (!text) return send(res, 400, { error: "empty message" });
      if (!conversation) return send(res, 409, { error: "choose a repository first" });
      if (conversation.events) return send(res, 409, { error: "the agent is still working" });

      const events = createQueue<PageEvent | null>();
      conversation.events = events;
      conversation.inbox.push(text);
      res.writeHead(200, { "Content-Type": "application/x-ndjson" });
      for (let event = await events.take(); event !== null; event = await events.take()) {
        res.write(`${JSON.stringify(event)}\n`); // one JSON object per line
      }
      return res.end();
    },

    "POST /api/approve": async (req, res) => {
      const body = await readJson(req);
      const answer = pending.get(String(body.id));
      if (!answer) return send(res, 404, { error: "no such pending approval" });
      answer(body.approve === true); // anything but true means no
      return send(res, 200, { ok: true });
    },
  };

  const server = createServer((req, res) => {
    const problem = rejected(req);
    if (problem) return void send(res, ...problem);
    const route = routes[`${req.method} ${req.url}`];
    if (!route) return void send(res, 404, { error: "not found" });
    route(req, res).catch((error) => {
      if (!res.headersSent) send(res, 400, { error: error instanceof Error ? error.message : String(error) });
      else res.end();
    });
  });
  // Stopping the server also ends the agent session.
  server.on("close", () => conversation?.inbox.push(null));
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const start = startFolder();
  createApp(start).listen(PORT, HOST, () => {
    console.log(`Coding agent: http://${HOST}:${PORT}   (starting in ${start})`);
  });
}
