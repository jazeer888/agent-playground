"""The MCP layer: config, allowlist and approval, mostly without a server.

The last test talks to the real servers in ../mcp-servers and is skipped
when they are not running.
"""

import asyncio
import json
import socket
from pathlib import Path
from types import SimpleNamespace
from typing import TypedDict

import pytest
from langchain_core.tools import StructuredTool
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import START, StateGraph
from langgraph.types import Command

from approval import DECLINED, ApprovalInterceptor
from mcp_tools import approval_rules, connections_from, filter_allowed, load_config, load_mcp_tools

EXAMPLE = Path(__file__).parents[1] / "trip_helper" / "mcp_servers.example.json"


# --- config ---------------------------------------------------------------------------------

def test_missing_config_means_no_servers(tmp_path):
    assert load_config(tmp_path / "nope.json") == {"servers": {}}


def test_config_without_servers_key_is_an_error(tmp_path):
    bad = tmp_path / "bad.json"
    bad.write_text(json.dumps({"weather": {}}))
    with pytest.raises(ValueError):
        load_config(bad)


def test_our_keys_are_removed_and_env_vars_expanded(monkeypatch):
    monkeypatch.setenv("BOOKSTORE_TOKEN", "s3cret")
    config = {"servers": {"bookstore": {
        "transport": "streamable_http", "url": "http://localhost:8001/mcp",
        "headers": {"Authorization": "Bearer ${BOOKSTORE_TOKEN}"},
        "allow": ["list_books"], "require_approval": ["purchase_book"],
    }}}
    assert connections_from(config) == {"bookstore": {
        "transport": "streamable_http", "url": "http://localhost:8001/mcp",
        "headers": {"Authorization": "Bearer s3cret"},
    }}
    assert approval_rules(config) == {"bookstore": {"purchase_book"}}


def test_example_config_is_valid_and_gates_the_purchase():
    config = load_config(EXAMPLE)
    assert approval_rules(config)["bookstore"] == {"purchase_book"}
    assert "list_orders" not in config["servers"]["bookstore"]["allow"]  # other people's orders


def test_allowlist_uses_prefixed_names():
    tools = [StructuredTool.from_function(lambda: "", name=n, description="d")
             for n in ("bookstore_list_books", "bookstore_list_orders")]
    assert [t.name for t in filter_allowed(tools, "bookstore", ["list_books"])] == ["bookstore_list_books"]
    assert len(filter_allowed(tools, "bookstore", None)) == 2  # no allowlist: keep all


# --- the approval interceptor, inside a real (tiny) graph ---------------------------------

class S(TypedDict):
    out: str


def run_interceptor(tool_name: str, answers: list[str]):
    """Call the interceptor from a graph node, answering each pause in turn."""
    calls = []

    async def handler(request):
        calls.append(request.args)
        return "done"

    interceptor = ApprovalInterceptor({"bookstore": {"purchase_book"}})
    request = SimpleNamespace(name=tool_name, server_name="bookstore", args={"book_id": "b09"},
                              runtime=SimpleNamespace(tool_call_id="call_1"))

    async def node(state: S) -> dict:
        result = await interceptor(request, handler)
        return {"out": result if isinstance(result, str) else result.content[0].text}

    builder = StateGraph(S)
    builder.add_node("tool", node)
    builder.add_edge(START, "tool")
    graph = builder.compile(checkpointer=InMemorySaver())
    config = {"configurable": {"thread_id": "t"}}

    async def go():
        result = await graph.ainvoke({"out": ""}, config)
        for answer in answers:
            result = await graph.ainvoke(Command(resume=answer), config)
        return result, (await graph.aget_state(config)).interrupts

    result, pending = asyncio.run(go())
    return result, pending, calls


def test_unlisted_tool_passes_straight_through():
    result, pending, calls = run_interceptor("list_books", answers=[])
    assert result["out"] == "done" and not pending and len(calls) == 1


def test_listed_tool_waits_for_a_person():
    _, pending, calls = run_interceptor("purchase_book", answers=[])
    assert pending[0].value["action"] == "bookstore_purchase_book"
    assert pending[0].value["details"] == {"book_id": "b09"}
    assert calls == []  # nothing sent to the server yet


def test_approved_runs_once_declined_never():
    result, _, calls = run_interceptor("purchase_book", answers=["yes"])
    assert result["out"] == "done" and len(calls) == 1
    result, _, calls = run_interceptor("purchase_book", answers=["no"])
    assert result["out"] == DECLINED and calls == []


def test_server_that_is_down_is_reported_not_fatal(tmp_path):
    config = tmp_path / "servers.json"
    config.write_text(json.dumps({"servers": {"down": {
        "transport": "streamable_http", "url": "http://127.0.0.1:9/mcp"}}}))  # port 9: nothing there
    result = asyncio.run(load_mcp_tools(config))
    assert result.tools == []
    assert result.status[0]["ok"] is False
    assert "ExceptionGroup" not in result.status[0]["error"]  # the real cause is shown


# --- live, only when ../mcp-servers is running ----------------------------------------------

def _listening(port: int) -> bool:
    with socket.socket() as s:
        s.settimeout(0.3)
        return s.connect_ex(("127.0.0.1", port)) == 0


@pytest.mark.skipif(not (_listening(8001) and _listening(8002)), reason="mcp-servers not running (./run-all.sh)")
def test_live_servers_load_with_allowlist():
    result = asyncio.run(load_mcp_tools(EXAMPLE))
    names = {t.name for t in result.tools}
    assert {"weather_get_current_weather", "bookstore_purchase_book"} <= names
    assert "bookstore_list_orders" not in names  # filtered by "allow"
    assert all(s["ok"] for s in result.status)
