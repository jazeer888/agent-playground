"""Human approval for tools that change something, local or MCP.

One payload shape for every approval, so any UI (terminal, web) can draw it:

    {"action": "<tool name>", "summary": "<one line for a person>", "details": {...}}

Two rules every approved tool follows, learned the hard way (see README,
"The re-run trap"):

1. Call interrupt() FIRST, before checking or doing anything else. On
   resume the node re-runs from the top and LangGraph hands each
   interrupt() call its answer by position. Skipping an interrupt() on a
   re-run would give the NEXT approval this one's answer.
2. After approval, act at most once per tool call id. A re-run must return
   the first result, not do the thing again.
"""

from typing import Any

from langgraph.types import interrupt
from mcp.types import CallToolResult, TextContent

DECLINED = "The traveller declined this action. Do not retry unless they ask again."


def is_yes(answer: Any) -> bool:
    return str(answer).strip().lower() in ("y", "yes", "true", "approve", "approved")


def ask_approval(action: str, summary: str, details: dict) -> bool:
    """Pause the graph until a person answers. Returns True for yes."""
    return is_yes(interrupt({"action": action, "summary": summary, "details": details}))


class ApprovalInterceptor:
    """Wraps calls to selected MCP tools with ask_approval().

    langchain-mcp-adapters calls every interceptor around every MCP tool
    call (see tool_interceptors in MultiServerMCPClient). Tools not listed
    in `rules` pass straight through.

    rules: {"bookstore": {"purchase_book"}}  (server name -> tool names,
    as the server names them, without the prefix)
    """

    def __init__(self, rules: dict[str, set[str]]):
        self.rules = rules
        # tool_call_id -> first result. In memory: enough for one process.
        # A real system would make the remote API itself idempotent.
        self.results: dict[str, CallToolResult] = {}

    def needs_approval(self, server: str, tool: str) -> bool:
        return tool in self.rules.get(server, set())

    async def __call__(self, request, handler):
        if not self.needs_approval(request.server_name, request.name):
            return await handler(request)

        args = ", ".join(f"{k}={v!r}" for k, v in request.args.items())
        approved = ask_approval(
            action=f"{request.server_name}_{request.name}",
            summary=f"{request.server_name}: {request.name}({args})",
            details=dict(request.args),
        )
        if not approved:
            return CallToolResult(content=[TextContent(type="text", text=DECLINED)], isError=False)

        call_id = getattr(request.runtime, "tool_call_id", None)
        if call_id and call_id in self.results:
            return self.results[call_id]  # re-run after resume: don't act twice
        result = await handler(request)
        if call_id:
            self.results[call_id] = result
        return result
