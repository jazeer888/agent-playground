"""Step 7: the trip helper in the browser, with MCP tools.

    python trip_helper/web.py        then open http://127.0.0.1:8004

The agent graph is the one from agent.py. Three things are new:

1. Async. MCP tools can only be called with await, so the server runs the
   graph with astream() instead of stream(). Same graph, same nodes.
2. MCP tools. load_mcp_tools() reads trip_helper/mcp_servers.json (if it
   exists) and adds those tools next to the local ones.
3. HTTP without held connections. An approval is an interrupt(): the graph
   stops and its state sits in the checkpointer. The page answers with a
   separate POST /api/resume, which continues the graph with
   Command(resume=...). Nothing waits in memory between the two requests,
   unlike the Claude Agent SDK web sample, which holds a Future open.

Each browser tab has its own thread_id, so one server holds many
conversations. State is in memory (InMemorySaver): a restart forgets them.
"""

import asyncio
import json
import os
import re
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import uvicorn
from langchain_core.messages import BaseMessage, HumanMessage
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.types import Command
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse, StreamingResponse
from starlette.routing import Route

from agent import ALL_TOOLS, SYSTEM_PROMPT, build_graph
from mcp_tools import load_mcp_tools
from model import DEFAULT_MODEL, make_model

HOST = "127.0.0.1"  # this machine only: the page has no login
PORT = int(os.getenv("TRIP_HELPER_PORT", "8004"))
ALLOWED_ORIGINS = {f"http://127.0.0.1:{PORT}", f"http://localhost:{PORT}"}
PAGE = Path(__file__).parent / "static" / "index.html"
WEB_PROMPT = SYSTEM_PROMPT + " Reply in plain text, without Markdown."
THREAD_ID = re.compile(r"^[A-Za-z0-9-]{8,64}$")
MAX_TEXT = 4000
LOCAL_APPROVAL = {"book_hotel"}

Builder = Callable[[], Awaitable[tuple[Any, dict]]]  # -> (compiled graph, info for /api/info)


# --- graph output -> events for the page (pure functions) --------------------------------

def to_events(message: BaseMessage) -> list[dict]:
    """One LangChain message -> the plain dicts the page draws."""
    if message.type == "human":
        return [{"type": "user", "text": message.text}]
    if message.type == "ai":
        events = [{"type": "text", "text": message.text}] if message.text.strip() else []
        events += [{"type": "tool_call", "id": c["id"], "name": c["name"], "args": c["args"]}
                   for c in message.tool_calls]
        return events
    if message.type == "tool":
        return [{"type": "tool_result", "id": message.tool_call_id, "name": message.name,
                 "ok": getattr(message, "status", "success") != "error", "text": message.text[:800]}]
    return []


def approval_event(pending) -> dict:
    """An Interrupt -> an approval card. Payload shape is set in approval.py."""
    return {"type": "approval", **pending.value}


def config_for(thread_id: str) -> dict:
    return {"configurable": {"thread_id": thread_id}, "recursion_limit": 16}


# --- the app ------------------------------------------------------------------------------

def create_app(build: Builder) -> Starlette:
    """build() is awaited at startup. Tests pass one that returns a fake graph."""
    app_state: dict[str, Any] = {}
    locks: dict[str, asyncio.Lock] = {}  # one run at a time per thread

    async def run(thread_id: str, graph_input: Any, events: asyncio.Queue) -> None:
        """Run the graph to the end or to a pause, putting events on the queue.

        Runs as its own task, so a closed browser tab cannot cancel the graph
        halfway through a tool call.
        """
        graph = app_state["graph"]
        async with locks.setdefault(thread_id, asyncio.Lock()):
            try:
                async for update in graph.astream(graph_input, config_for(thread_id), stream_mode="updates"):
                    for node, change in update.items():
                        if node == "__interrupt__":
                            for pending in change:
                                await events.put(approval_event(pending))
                            continue
                        for message in change["messages"]:
                            for event in to_events(message):
                                await events.put(event)
                await events.put({"type": "done"})
            except Exception as error:  # show it on the page instead of a dead stream
                await events.put({"type": "error", "text": f"{type(error).__name__}: {error}"[:400]})
            finally:
                await events.put(None)

    def stream(thread_id: str, graph_input: Any) -> StreamingResponse:
        events: asyncio.Queue = asyncio.Queue()
        task = asyncio.create_task(run(thread_id, graph_input, events))

        async def lines() -> AsyncIterator[str]:
            while (event := await events.get()) is not None:
                yield json.dumps(event) + "\n"  # one JSON object per line (NDJSON)
            await task

        return StreamingResponse(lines(), media_type="application/x-ndjson")

    def rejected(request: Request) -> JSONResponse | None:
        """Refuse requests another website could make this browser send.

        Without this, any page you visit could POST to 127.0.0.1 and chat
        with, or approve bookings for, your agent.
        """
        if not request.headers.get("content-type", "").startswith("application/json"):
            return JSONResponse({"error": "JSON only"}, status_code=415)
        origin = request.headers.get("origin")
        if origin is not None and origin not in ALLOWED_ORIGINS:
            return JSONResponse({"error": "wrong origin"}, status_code=403)
        return None

    async def read_body(request: Request) -> tuple[dict, str] | JSONResponse:
        if (problem := rejected(request)) is not None:
            return problem
        try:
            body = await request.json()
        except json.JSONDecodeError:
            return JSONResponse({"error": "bad JSON"}, status_code=400)
        thread_id = str(body.get("thread_id", ""))
        if not THREAD_ID.match(thread_id):
            return JSONResponse({"error": "bad thread_id"}, status_code=400)
        if locks.get(thread_id) and locks[thread_id].locked():
            return JSONResponse({"error": "the assistant is still answering"}, status_code=409)
        return body, thread_id

    async def index(request: Request) -> FileResponse:
        return FileResponse(PAGE)

    async def info(request: Request) -> JSONResponse:
        return JSONResponse(app_state["info"])

    async def history(request: Request) -> JSONResponse:
        """Everything saved for a thread, so a reloaded page can redraw it."""
        thread_id = request.query_params.get("thread_id", "")
        if not THREAD_ID.match(thread_id):
            return JSONResponse({"error": "bad thread_id"}, status_code=400)
        state = await app_state["graph"].aget_state(config_for(thread_id))
        events = [e for m in state.values.get("messages", []) for e in to_events(m)]
        events += [approval_event(p) for p in state.interrupts]
        return JSONResponse({"events": events})

    async def chat(request: Request):
        parsed = await read_body(request)
        if isinstance(parsed, JSONResponse):
            return parsed
        body, thread_id = parsed
        text = str(body.get("text", "")).strip()
        if not text or len(text) > MAX_TEXT:
            return JSONResponse({"error": f"message must be 1-{MAX_TEXT} characters"}, status_code=400)
        state = await app_state["graph"].aget_state(config_for(thread_id))
        if state.interrupts:
            return JSONResponse({"error": "approve or decline the pending action first"}, status_code=409)
        return stream(thread_id, {"messages": [HumanMessage(text)]})

    async def resume(request: Request):
        parsed = await read_body(request)
        if isinstance(parsed, JSONResponse):
            return parsed
        body, thread_id = parsed
        state = await app_state["graph"].aget_state(config_for(thread_id))
        if not state.interrupts:
            return JSONResponse({"error": "nothing is waiting for approval"}, status_code=404)
        answer = "yes" if body.get("approve") is True else "no"  # anything but true means no
        return stream(thread_id, Command(resume=answer))

    @asynccontextmanager
    async def lifespan(app: Starlette):
        app_state["graph"], app_state["info"] = await build()
        yield

    return Starlette(
        lifespan=lifespan,
        routes=[
            Route("/", index),
            Route("/api/info", info),
            Route("/api/history", history),
            Route("/api/chat", chat, methods=["POST"]),
            Route("/api/resume", resume, methods=["POST"]),
        ],
    )


# --- the real build: Claude + local tools + MCP tools ---------------------------------------

def describe_tools(local, mcp) -> list[dict]:
    rows = [{"name": t.name, "source": "local", "approval": t.name in LOCAL_APPROVAL,
             "description": t.description.strip().splitlines()[0]} for t in local]
    owner = {name: s["server"] for s in mcp.status if s["ok"] for name in s["tools"]}
    for t in mcp.tools:
        server = owner[t.name]
        bare = t.name.removeprefix(f"{server}_")
        rows.append({"name": t.name, "source": f"mcp:{server}",
                     "approval": mcp.interceptor.needs_approval(server, bare),
                     "description": (t.description or "").strip().splitlines()[0] if t.description else ""})
    return rows


async def build_real() -> tuple[Any, dict]:
    mcp = await load_mcp_tools()
    graph = build_graph(make_model(), InMemorySaver(), extra_tools=mcp.tools, system_prompt=WEB_PROMPT)
    info = {"model": os.getenv("LANGGRAPH_MODEL", DEFAULT_MODEL),
            "tools": describe_tools(ALL_TOOLS, mcp), "mcp": mcp.status}
    for s in mcp.status:
        print(f"  MCP {s['server']}: " + (f"{len(s['tools'])} tools" if s["ok"] else f"FAILED {s['error']}"))
    print(f"  {len(info['tools'])} tools in total. Open http://{HOST}:{PORT}")
    return graph, info


app = create_app(build_real)

if __name__ == "__main__":
    uvicorn.run(app, host=HOST, port=PORT, log_level="warning")
