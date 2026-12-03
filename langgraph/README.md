# LangGraph samples (Python)

## trip_helper

A small travel assistant built with [LangGraph](https://github.com/langchain-ai/langgraph)
and Claude, in steps, one concept per file. Read the steps in order to
learn LangGraph; use the finished agent (`web.py`) as a template for your
own.

What the finished agent does:

- Chats in the browser and remembers each conversation (`thread_id`).
- Calls local Python tools (weather, currency, hotel booking; mock data).
- Calls tools on any **MCP server** you list in a JSON file. Two demo
  servers ship in [`../mcp-servers`](../mcp-servers/).
- Pauses for a person to **approve** anything that books or buys, and
  survives a page reload while it waits.
- Is covered by tests that use a scripted fake model: no key, no cost.

### Quick start (web UI)

```bash
cd agent-playground/langgraph
python3.12 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
cp trip_helper/.env.example trip_helper/.env      # then paste your Anthropic API key
python trip_helper/web.py                          # open http://127.0.0.1:8004
```

That runs with the local tools only. To add the demo MCP servers, see
[Step 8](#step-8-mcp-tools-from-any-server).

### The steps

| Step | File | Concept |
|---|---|---|
| 1 | `step1_graph_basics.py` | State, nodes, edges, conditional edges, reducers (no LLM) |
| 2 | `step2_chatbot.py` | `MessagesState`, one LLM node, the `add_messages` reducer |
| 3 | `step3_tools.py` + `tools.py` | Tools, `ToolNode`, the agent loop built by hand |
| 4 | `step4_memory.py` | Checkpointer + `thread_id`: multi-turn memory |
| 5 | `agent.py` + `booking.py` + `approval.py` | Human approval with `interrupt()` before booking |
| 6 | `tests/` | Test the graph with a scripted fake model |
| 7 | `web.py` + `static/index.html` | The agent in a browser: async graph, approval over HTTP |
| 8 | `mcp_tools.py` + `mcp_servers.example.json` | Tools from MCP servers, with allowlist and approval |

```
langgraph/
  trip_helper/
    step1_graph_basics.py      graph with no LLM
    step2_chatbot.py           one LLM node
    step3_tools.py             agent ⇄ tools loop (build_graph reused by step 4)
    step4_memory.py            + checkpointer
    agent.py                   the finished graph: tools, memory, approval (terminal)
    web.py                     the same graph behind a web page, plus MCP tools
    static/index.html          the page (plain HTML + JS, no build step)
    model.py                   make_model(): the only place that knows the LLM
    tools.py                   get_weather, convert_currency (local, mock data)
    booking.py                 book_hotel: hard rules + approval (local, mock)
    approval.py                one approval mechanism for local and MCP tools
    mcp_tools.py               load tools from the MCP servers in a JSON file
    mcp_servers.example.json   template; copy to mcp_servers.json (git-ignored)
    .env.example               template; copy to .env (git-ignored)
  tests/                       pytest, scripted fake model, no API calls
```

## LangGraph in 150 words

LangGraph models an agent as a **graph that runs over a shared state**.

- **State**: a typed dict every node can read. For chat agents it is mostly
  a list of messages.
- **Node**: a Python function. It gets the state and returns only the keys
  it wants to change.
- **Edge**: which node runs next. A normal edge is fixed; a **conditional
  edge** calls your function to choose.
- **Reducer**: how a node's update is merged. Default is overwrite; a
  reducer such as `add_messages` appends instead.
- **Compile**: `builder.compile()` checks the wiring and gives you a
  runnable with `invoke()` and `stream()`.
- **Checkpointer**: saves the state after every step, keyed by a
  `thread_id`. That gives memory, resume after a crash, and pausing for a
  human (`interrupt()`).

An "agent" is then just a loop in the graph: model node → tools node →
back to the model, until the model stops asking for tools.

## Links to learn from

All checked on 2026-12-03. LangGraph moves fast; if a page has moved,
start from the overview.

| What | Link |
|---|---|
| Overview (start here) | https://docs.langchain.com/oss/python/langgraph/overview |
| Thinking in LangGraph (how to design a graph) | https://docs.langchain.com/oss/python/langgraph/thinking-in-langgraph |
| Graph API: state, nodes, edges, reducers | https://docs.langchain.com/oss/python/langgraph/graph-api |
| How-to for the Graph API | https://docs.langchain.com/oss/python/langgraph/use-graph-api |
| Quickstart (calculator agent) | https://docs.langchain.com/oss/python/langgraph/quickstart |
| Workflows vs agents (patterns) | https://docs.langchain.com/oss/python/langgraph/workflows-agents |
| Persistence (checkpointers, threads) | https://docs.langchain.com/oss/python/langgraph/persistence |
| Interrupts (human in the loop) | https://docs.langchain.com/oss/python/langgraph/interrupts |
| Free course: Intro to LangGraph (LangChain Academy) | https://academy.langchain.com/courses/intro-to-langgraph |
| LangGraph source code | https://github.com/langchain-ai/langgraph |
| MCP adapters for LangChain/LangGraph (source) | https://github.com/langchain-ai/langchain-mcp-adapters |

## Setup

```bash
cd agent-playground/langgraph
python3.12 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt      # requirements.txt + pytest + httpx
cp trip_helper/.env.example trip_helper/.env
```

Put your Anthropic API key in `trip_helper/.env` (git-ignored). Steps 2
onward call Claude; step 1 and the tests need no key. The model defaults
to `claude-opus-5-5`; set `LANGGRAPH_MODEL` in `.env` to use another
Claude model. Versions are pinned in `requirements.txt` to what this
sample was run with (Python 3.12, `langgraph` 1.2.25).

---

## Step 1: a graph with no LLM

```bash
python trip_helper/step1_graph_basics.py              # London: rain branch
python trip_helper/step1_graph_basics.py Dubai 5      # sun branch
```

It prints the graph as Mermaid (paste into https://mermaid.live), then each
node's update as it runs, then the final state.

**What it teaches**

1. **A graph is a state machine you wire by hand.** `StateGraph(TripState)`
   says what the state looks like; `add_node` and `add_edge` say what runs
   and in what order. `START` and `END` are built-in markers.
2. **Nodes return updates, not the whole state.** `look_up_weather` returns
   `{"weather": "rain"}` and nothing else. LangGraph merges it in.
3. **Reducers decide how updates merge.** `weather` has no reducer, so it is
   overwritten. `packing_list` is `Annotated[list, operator.add]`, so each
   node's list is appended. This is the same idea `add_messages` uses for
   chat history in step 2.
4. **A conditional edge is your code choosing the path.** `route_on_weather`
   returns a node name. In step 3 the same mechanism lets the model's reply
   ("I want to call a tool") choose between the tools node and `END`.
5. **`stream()` shows the run, `invoke()` gives the result.**
   `stream_mode="updates"` yields one `{node: update}` per step, which is
   the easiest way to see what a graph is doing.

## Step 2: one LLM node

```bash
python trip_helper/step2_chatbot.py
python trip_helper/step2_chatbot.py "Three things to do in Lisbon in one day?"
```

It prints every message in the final state, the content block types of the
reply, the model name and the token counts.

**What it teaches**

1. **`MessagesState` is a ready-made state.** It is `{"messages": list}`
   with the `add_messages` reducer: the step 1 idea (append, don't
   overwrite) applied to chat history. A node returns
   `{"messages": [reply]}` and the reply is added to the end.
2. **An LLM node is just a node.** `chatbot()` reads the messages, calls
   `model.invoke(...)`, and returns the reply as an update. LangGraph does
   not care that a model is inside; to the graph it is a function.
3. **The model is behind one function.** `model.py` holds `make_model()`.
   `build_graph(model)` takes the model as an argument, so the tests can
   pass a scripted fake. Swapping Claude for another provider would touch
   only `model.py`.
4. **The system prompt is added at call time, not stored.** The state
   keeps only the real conversation. This matters once memory (step 4)
   saves the state: you do not want a copy of the system prompt saved
   on every turn.
5. **LangChain messages carry more than text.** Claude's reply arrives as
   a list of blocks, here `['thinking', 'text']` (the thinking block is
   empty by default). `.text` joins only the text; `.usage_metadata` gives
   token counts; `.type` is `human`, `ai`, `tool` or `system`.
6. **No memory yet.** Each run of the script starts with an empty state.
   The state lives only for one run until a checkpointer is added (step 4).

## Step 3: tools and the agent loop

```bash
python trip_helper/step3_tools.py
python trip_helper/step3_tools.py "Is it warmer in Paris or Tokyo right now?"
```

The first asks for London weather and a EUR→GBP conversion; the second
asks for a city the mock data does not have. Expect something like:

```
[agent] asks for tools: get_weather({'city': 'London'}), convert_currency({...})
[tools] get_weather returned: London: rain, high 9°C, low 4°C.
[tools] convert_currency returned: 400.00 EUR = 343.48 GBP (demo rate, not live).
[agent] London weather: rain ... 400 EUR is about £343.48 ...
Model was called 2 times.
```

**What it teaches**

1. **The model never runs a tool; it asks.** `bind_tools(TOOLS)` sends the
   tool names, descriptions and input schemas with each request. The reply
   is an `AIMessage` whose `.tool_calls` lists what the model wants run,
   with arguments. Your graph decides whether and how to run them.
2. **`@tool` makes the docstring part of the prompt.** The function name,
   docstring and type hints become the tool definition the model reads.
   A vague docstring gives vague tool use.
3. **`ToolNode` runs the calls.** It reads `tool_calls` from the last
   message, runs each tool (several in one turn if the model asked for
   several), and returns one `ToolMessage` per call.
4. **The agent is a loop drawn as edges.** `should_continue` sends the
   graph to `tools` when there are tool calls, otherwise to `END`; the
   fixed edge `tools → agent` brings the results back to the model. That
   cycle is the whole agent. `langgraph.prebuilt.tools_condition` is the
   same router, ready-made.
5. **Return errors as text, don't raise.** An unknown city returns a
   readable string. The model sees it as the tool result and explains it
   to the user instead of the run crashing.
6. **Set `recursion_limit` yourself.** Every node run is a step; past the
   limit LangGraph raises `GraphRecursionError`. In 1.2.25 the default is
   10007 (overridable with `LANGGRAPH_DEFAULT_RECURSION_LIMIT`), far too
   high to protect your API bill from a looping agent, so this sample
   passes 10-16. Older tutorials say the default is 25; that is out of date.
7. **Shortcut, once you understand this:** `from langchain.agents import
   create_agent` (the `langchain` package, not installed here) builds the
   same model/tools loop in one call, with middleware hooks. The older
   `langgraph.prebuilt.create_react_agent` still imports but is marked
   deprecated in favour of it.

## Step 4: memory with a checkpointer

```bash
python trip_helper/step4_memory.py --demo   # scripted: 4 turns, then a new thread
python trip_helper/step4_memory.py          # your own chat: /new  /history  /quit
```

In the demo, turn 2 ("And in Dubai? Which of the two is warmer?") only
makes sense with turn 1, and turn 4 ("which cities have I asked about?")
is answered from memory with no tool call. The same question on a new
`thread_id` gets "you haven't asked about any cities yet".

**What it teaches**

1. **Memory is a compile option, not a new graph.** `step4_memory.py`
   imports `build_graph` from step 3 and passes
   `checkpointer=InMemorySaver()`. Nodes, edges and tools are untouched.
2. **`thread_id` is the conversation key.** Every call passes
   `{"configurable": {"thread_id": ...}}`. Same id: the saved messages are
   loaded first and the new message is appended by `add_messages`. New id:
   empty state. One graph object serves many threads at once.
3. **You send only the new message.** The checkpointer, not your code,
   keeps the history.
4. **It saves after every step, not every turn.** The demo thread ends
   with 14 messages but 18 checkpoints. Per `invoke` there is one for the
   incoming input, one when `START` applies it, then one after each node.
   That fine grain is what lets a graph resume mid-run after a crash,
   pause for a human (step 5), or go back to an earlier checkpoint.
5. **`get_state` and `get_state_history` read what is saved.** `/history`
   in the chat uses both. It is also how you debug a bad answer: look at
   exactly what the model saw.
6. **`InMemorySaver` forgets when the process ends.** It is for learning
   and tests. For real persistence use a database checkpointer
   (`langgraph-checkpoint-sqlite`, `langgraph-checkpoint-postgres`); the
   graph code stays the same. Not tried in this sample.
7. **Memory grows every turn.** Each turn resends the whole thread to the
   model, so cost rises with conversation length. Long-running agents trim
   or summarise old messages; that is out of scope here.

## Step 5: human approval with `interrupt()`

```bash
python trip_helper/agent.py --demo   # approve, refused by rule, declined
python trip_helper/agent.py          # your own chat: /new  /bookings  /quit
```

The demo books 3 nights in Lisbon (approved, confirmation `HTL-0001`),
asks for 20 nights in Dubai (refused by the 14-night rule, **you are never
asked**), then 2 nights in Tokyo (you say no). Only one booking exists at
the end.

**What it teaches**

1. **`interrupt(payload)` pauses the graph from inside a tool.** The
   checkpointer saves the state, `stream()` yields an `"__interrupt__"`
   update carrying the payload, and the run stops. `get_state(config).next`
   shows `('tools',)`: where it will resume.
2. **`Command(resume=answer)` continues it.** Stream again on the same
   `thread_id` with `Command(resume="yes")`; inside the tool, `interrupt()`
   now returns `"yes"` instead of pausing. `run_turn()` loops until a run
   ends without a pause.
3. **On resume, the node re-runs from the top.** This is the trap that
   caused a real double booking while building this sample; see
   [The re-run trap](#the-re-run-trap) below for what happened and the
   three rules that fix it.
4. **One payload shape for every approval.** `approval.ask_approval()`
   sends `{"action", "summary", "details"}`, whether the tool is local
   (`book_hotel`) or on an MCP server (step 8). The terminal and the web
   page draw any approval the same way.
5. **Hard rules come before the human.** `check_booking()` is a pure
   function. If it refuses, `interrupt()` is never reached, so no "yes"
   can override it. Same principle as `decide()` in the Claude Agent SDK
   sample.
6. **A decline is a tool result, written for the model.** "The traveller
   declined... do not retry unless they ask again" is what Claude reads,
   and it then tells the user nothing was booked.
7. **The graph did not change shape.** Still `agent ⇄ tools`; this step
   uses the prebuilt `tools_condition` instead of step 3's hand-written
   router. Approval is a function call inside one tool, not a new node.

## The re-run trap

When the graph resumes after `interrupt()`, LangGraph runs the **whole
node** that paused again, from the top. Inside a `ToolNode` that means
every tool call of that turn runs again, not only the one that asked.

What happened here (reproduced with the fake model, then fixed): the model
asked to book Lisbon **and** Tokyo in one turn. Lisbon was approved and
booked. Tokyo then paused. On resume the tools node re-ran, Lisbon's tool
ran again and booked a second time: `HTL-0001` and `HTL-0002`, both Lisbon.
The same re-run hits MCP tools: a remote read tool in the same turn was
called twice.

The three rules this sample follows:

1. **Ask first.** In an approved tool, `interrupt()` is the first thing
   that can stop the run; before it, only pure checks. LangGraph matches
   resume answers to `interrupt()` calls by position within the node, so
   every re-run must reach the same `interrupt()` calls in the same order.
2. **Act at most once per tool call.** After approval, look up the tool
   call id; if this call already acted, return its first result.
   `book_hotel` gets the id through `InjectedToolCallId` (hidden from the
   model); the MCP interceptor reads it from `request.runtime`.
   `test_two_bookings_in_one_turn_are_each_made_once` fails without this.
3. **One tool call per model turn.** `build_graph` binds tools with
   `parallel_tool_calls=False`, which langchain-anthropic sends to Claude
   as `disable_parallel_tool_use`. A paused tools node then holds a single
   call, so nothing else re-runs. The cost: more model round trips.

## Step 6: tests without a model

```bash
pytest       # about 2 seconds, no key, no network, no cost
```

43 tests. One of them (`test_live_servers_load_with_allowlist`) talks to
the real MCP servers and is skipped when they are not running.

**What it teaches**

1. **Passing the model in is what makes testing possible.** Every
   `build_graph(model, ...)` takes the model as an argument, so tests pass
   `ScriptedChatModel` (`tests/fake_model.py`): it returns pre-written
   replies in order and records what it was shown in `.seen`.
2. **A fake LLM is a small `BaseChatModel` subclass.** Implement
   `_generate` and `_llm_type`, and make `bind_tools` return `self`.
   LangChain's built-in `GenericFakeChatModel` cannot be used here because
   its `bind_tools` raises `NotImplementedError` (langchain-core 1.8.5).
3. **Test each layer separately.**

   | File | What it covers |
   |---|---|
   | `test_graph_basics.py` | Step 1's plain graph: branches, reducer, wiring |
   | `test_booking_policy.py` | The pure `check_booking()` rules |
   | `test_agent_flow.py` | The whole agent: tool results reach the model, memory per thread, `recursion_limit`, pause / approve / decline / refuse, the re-run trap, one tool call per turn |
   | `test_web.py` | The HTTP API: streamed events, approval over `/api/resume`, history after reload, separate threads, origin and input guards |
   | `test_mcp_tools.py` | MCP config parsing, `${VAR}` expansion, allowlist, a server that is down, the approval interceptor inside a tiny graph, plus the live test |

4. **Assert on what the model was shown, not only on the answer.**
   `model.seen[1][-1]` is the last message on the model's second call,
   i.e. the tool result. That proves the loop fed the result back.
5. **Check the tests can fail.** Replacing `interrupt(...)` with an
   automatic "yes" in `booking.py` makes 4 tests fail; removing the
   "already booked" check makes the re-run test fail. A test that never
   fails proves nothing.
6. **Know what is not covered.** The fake decides which tool to call, so
   these tests do not show that Claude picks the right tool or writes a
   good answer. That is what the `--demo` runs and the web UI are for.

## Step 7: the web UI

```bash
python trip_helper/web.py      # open http://127.0.0.1:8004
```

Ask "What's the weather in Lisbon, and what's 300 EUR in GBP?", then
"Book 2 nights there for Meera". An approval card appears with the
details; Approve or Decline. Reload the page while the card is showing:
the conversation and the card come back. **New chat** starts a new
`thread_id`; the old one stays saved on the server. The **Tools** line
lists every tool the agent has, where it comes from, and which ones need
approval.

| Endpoint | What it does |
|---|---|
| `GET /` | The page |
| `GET /api/info` | Model name, every tool (source, needs approval), MCP server status |
| `GET /api/history?thread_id=…` | Everything saved for a thread, plus a pending approval |
| `POST /api/chat` `{thread_id, text}` | Runs a turn; streams events as JSON lines |
| `POST /api/resume` `{thread_id, approve}` | Answers a pending approval; streams the rest of the turn |

Events: `tool_call`, `tool_result`, `text`, `approval`, `done`, `error`.

**What it teaches**

1. **Same graph, run async.** `web.py` calls `agent.build_graph()` and
   runs it with `astream()`. MCP tools can only be awaited, so a graph that
   uses them must run with `astream()`/`ainvoke()`. The sync `agent` node
   and the sync local tools still work inside the async run, unchanged.
2. **Approval over HTTP needs nothing held in memory.** The pause is an
   `interrupt()`, saved by the checkpointer. The page answers with a
   separate request, and `Command(resume=...)` continues the graph. The
   Claude Agent SDK sample has to keep a `Future` open for the same thing.
3. **The checkpointer makes reload free.** `/api/history` is
   `aget_state(config)`: the saved messages plus `state.interrupts`. The
   page draws both. No session store was written.
4. **One run at a time per thread.** A per-thread lock refuses a second
   message while one is running (409), and a new message is refused while
   an approval is pending (409). Each run is its own asyncio task, so
   closing the tab mid-answer does not cancel a tool halfway.
5. **Local-only by design.** It listens on `127.0.0.1` with no login. It
   accepts only JSON POSTs from its own origin, so another website you
   visit cannot chat with your agent or approve bookings for it. Every
   string from the agent or a tool is drawn with `textContent`, never
   `innerHTML`, so a tool result cannot inject markup.
6. **Plain text replies.** The web system prompt adds "Reply in plain
   text, without Markdown", because the page does not render Markdown.

Limits, on purpose: `InMemorySaver`, so a restart forgets conversations;
the demo booking list and the approval interceptor's memory are per
process too; one server process, no auth.

## Step 8: MCP tools from any server

The agent can use tools from any [MCP](../mcp-servers/README.md) server.
Adding one is a config change, not a code change.

**Try it with the two demo servers**

```bash
# terminal 1: the demo servers (bookstore :8001, weather :8002)
cd agent-playground/mcp-servers
python3.12 -m venv .venv && .venv/bin/pip install -r bookstore-mcp/requirements.txt
./run-all.sh

# terminal 2: the agent
cd agent-playground/langgraph
cp trip_helper/mcp_servers.example.json trip_helper/mcp_servers.json
python trip_helper/web.py
```

The Tools line now shows 10 tools: 3 local, 3 from `weather`, 4 from
`bookstore`. Ask: "What's the 2-day forecast for Mumbai? Do you have Dune?
If so, buy 1 copy for Asha." The agent calls `weather_get_forecast`, then
`bookstore_search_books`, then `bookstore_purchase_book`, which waits for
your approval. Check the result in the bookstore itself:
`curl localhost:8001/api/orders`.

**Add your own server**

1. Add an entry to `trip_helper/mcp_servers.json`:

   ```json
   {
     "servers": {
       "github": {
         "transport": "streamable_http",
         "url": "https://example.com/mcp",
         "headers": {"Authorization": "Bearer ${GITHUB_MCP_TOKEN}"},
         "allow": ["search_issues", "create_issue"],
         "require_approval": ["create_issue"]
       },
       "files": {
         "transport": "stdio",
         "command": "python",
         "args": ["/path/to/my_server.py"]
       }
     }
   }
   ```

2. Put any secret in `trip_helper/.env` (`GITHUB_MCP_TOKEN=...`). `${VAR}`
   in the config is replaced from the environment, so the JSON file holds
   no secrets. `mcp_servers.json` is git-ignored anyway.
3. Restart `web.py`. The new tools appear in the Tools line as
   `<server>_<tool>`. If a server is down, it shows as unavailable and
   the agent runs without it.

| Key | Meaning |
|---|---|
| `transport` | `streamable_http`, `sse`, `websocket` or `stdio` |
| `url`, `headers` | For the HTTP transports |
| `command`, `args`, `env` | For `stdio`: the client starts the server as a child process |
| `allow` | Optional allowlist of tool names (as the server names them). Missing = all tools |
| `require_approval` | Tools that pause for a person before every call |

Any other key is passed unchanged to `langchain-mcp-adapters` as the
connection settings. A different config file can be chosen with
`MCP_SERVERS_FILE=/path/to/file.json`.

**What it teaches**

1. **MCP tools are ordinary LangChain tools.** `MultiServerMCPClient`
   lists a server's tools (`tools/list`) and wraps each as a `BaseTool`
   whose call does `tools/call`. They go into the same `ToolNode` as the
   local ones; the graph does not know the difference.
2. **Prefix names per server.** `tool_name_prefix=True` turns
   `get_forecast` into `weather_get_forecast`, so two servers can both
   offer `search` without a clash.
3. **Least privilege is a list.** `allow` hides tools the agent has no
   business calling. The bookstore's `list_orders` (everyone's orders) is
   left out of the example, so the model never even sees it.
4. **Approval for remote tools is an interceptor.** The adapter runs
   every `tool_interceptors` entry around every MCP call.
   `ApprovalInterceptor` (in `approval.py`) calls the same
   `ask_approval()` as `book_hotel` for the tools in `require_approval`,
   and passes the rest straight through. A decline never reaches the
   server.
5. **One server down is not the agent down.** `load_mcp_tools()` loads
   each server separately and reports failures in `/api/info` instead of
   crashing.
6. **Async only.** The adapter's tools raise `NotImplementedError` on a
   sync call, which is why MCP tools are wired into `web.py` (async) and
   not into the terminal `agent.py` (sync).

## Build it yourself: the recipe

To make your own LangGraph agent from this sample, in order:

1. **Model in one place.** A `make_model()` that returns a LangChain chat
   model with an explicit `max_tokens` (`model.py`).
2. **Tools.** `@tool` functions with docstrings written for the model.
   Return errors as text (`tools.py`).
3. **The graph.** `StateGraph(MessagesState)`; an `agent` node that calls
   `model.bind_tools(tools, parallel_tool_calls=False)`; a
   `ToolNode(tools)`; edges `START → agent`, `agent →(tools_condition)`,
   `tools → agent` (`agent.build_graph`).
4. **Memory.** `compile(checkpointer=...)` and a `thread_id` per
   conversation (`InMemorySaver` to learn, a database saver for real use).
5. **Hard rules.** Pure functions checked inside the tool before anything
   else (`booking.check_booking`).
6. **Approval.** `interrupt()` first, then act at most once per tool call
   id (`approval.py`, `booking.book_hotel`). Resume with
   `Command(resume=...)`.
7. **Limits.** `recursion_limit` in every run config.
8. **Tests.** A scripted fake model passed into `build_graph`; assert on
   what the model was shown (`tests/`).
9. **A front end.** Run the graph with `astream()`, turn updates into
   events, answer approvals with a separate request (`web.py`).
10. **More tools.** List MCP servers in a JSON file; allowlist, prefix and
    gate them (`mcp_tools.py`).

## Compared with the other samples

| | Google ADK (`adk/`) | Claude Agent SDK (`claude-agent-sdk/`) | LangGraph (this folder) |
|---|---|---|---|
| You write | An `LlmAgent` (instruction + tools) | Options for a ready-made agent loop | The loop itself, as a graph |
| The loop | Inside ADK's runner | Inside the bundled Claude Code binary | Your nodes and edges, visible and editable |
| Model | Gemini (others via adapters) | Claude only | Any LangChain chat model (Claude here) |
| Your tools | Python functions | MCP servers | `@tool` functions and MCP servers (via `langchain-mcp-adapters`) |
| Memory | Session service | `ClaudeSDKClient` session | Checkpointer + `thread_id` |
| Hard rules / approval | Model callbacks (guardrails) | `can_use_tool` callback | `interrupt()` + `Command(resume=...)`, MCP interceptor |
| Web approval | n/a | Open `Future` until the click | Saved pause, resumed by a second request |
| Tests without a model | Scripted fake LLM | Policy functions only | Scripted fake chat model, full graph and HTTP API |
| Choose it when | Google stack, quick agent | Coding/file agents, Claude-native | You need control over the flow: branches, pauses, multi-step workflows |

## Where to go next (not built here)

- `from langchain.agents import create_agent`: the one-call version of
  `agent.build_graph`, now that you know what it builds.
- A SQLite or Postgres checkpointer, so threads and pauses survive restarts.
- Authentication on the MCP servers (bearer tokens via `headers` and
  `${VAR}`), and in front of the web page if it ever leaves `127.0.0.1`.
- Streaming tokens (`stream_mode="messages"`) so answers appear word by word.
- LangGraph Studio / LangSmith to see runs as a picture; check their
  current pricing and data terms before sending traces there.
