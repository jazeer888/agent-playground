/**
 * Lesson 1: the smallest Claude Agent SDK program, in TypeScript.
 *
 * One question in, a stream of messages out. No tools yet, on purpose: this
 * step only proves that the SDK is installed and your API key works.
 *
 * Run:
 *   npm run step1
 *   npm run step1 -- "your own question"
 */

import { fileURLToPath } from "node:url";

import { config } from "dotenv";
import { query, type Options } from "@anthropic-ai/claude-agent-sdk";

// The SDK reads ANTHROPIC_API_KEY from the process environment and does NOT
// load .env files itself, so we do it here, before the first query() call.
config({ path: new URL("../.env", import.meta.url), quiet: true });

const SYSTEM_PROMPT =
  "You are a coding assistant. You have no tools yet, so you cannot read or " +
  "change files. Answer in two or three short sentences.";

export function buildOptions(): Options {
  return {
    // A plain string replaces the default prompt entirely.
    systemPrompt: SYSTEM_PROMPT,
    // tools = which BUILT-IN tools exist at all. []: none (no files, no shell).
    tools: [],
    // allowedTools = tools that run WITHOUT asking. Empty: nothing is pre-approved.
    allowedTools: [],
    // "dontAsk" = deny anything that would otherwise need a permission prompt.
    permissionMode: "dontAsk",
    // [] = ignore ~/.claude and project settings, so the script behaves the
    // same on every machine instead of inheriting your Claude Code setup.
    settingSources: [],
    // Safety net: stop after a few model turns even if something loops.
    maxTurns: 3,
  };
}

async function main(prompt: string): Promise<void> {
  // query() returns an async iterator. Each `message` is one event in the
  // agent loop. Messages are plain objects; `message.type` says which kind.
  for await (const message of query({ prompt, options: buildOptions() })) {
    if (message.type === "assistant") {
      // message.message is an Anthropic API message: a list of content blocks.
      for (const block of message.message.content) {
        if (block.type === "text") console.log(block.text);
      }
    } else if (message.type === "result") {
      // Always the last message: status, turn count and estimated cost.
      console.log(
        `\n[${message.subtype}] turns=${message.num_turns} ` +
          `cost~$${message.total_cost_usd.toFixed(4)} session=${message.session_id}`,
      );
    }
  }
}

// Run only when this file is the entry point, not when a later step imports it.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2).join(" ") || "What can a coding agent help me with?");
}
