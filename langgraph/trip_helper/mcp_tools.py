"""Load extra tools from MCP servers listed in a JSON file.

Adding a server is a config change, not a code change:

    cp trip_helper/mcp_servers.example.json trip_helper/mcp_servers.json
    # edit it, then restart the web UI

File format (everything except "allow" and "require_approval" is passed
unchanged to langchain-mcp-adapters as the connection):

    {
      "servers": {
        "<name>": {
          "transport": "streamable_http",          # or "stdio", "sse", "websocket"
          "url": "http://localhost:8001/mcp",      # http transports
          "headers": {"Authorization": "Bearer ${TOKEN}"},   # ${VAR} read from env
          "command": "python", "args": ["server.py"],         # stdio transport
          "allow": ["list_books", "purchase_book"],           # optional allowlist
          "require_approval": ["purchase_book"]               # pause for a person
        }
      }
    }

Tool names get the server name as a prefix ("bookstore_purchase_book"), so
two servers can both have a "search" tool. MCP tools are async-only: run
the graph with astream()/ainvoke() when they are loaded.
"""

import json
import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from langchain_core.tools import BaseTool
from langchain_mcp_adapters.client import MultiServerMCPClient

from approval import ApprovalInterceptor

DEFAULT_CONFIG = Path(__file__).with_name("mcp_servers.json")
OUR_KEYS = {"allow", "require_approval"}


@dataclass
class McpLoadResult:
    tools: list[BaseTool] = field(default_factory=list)
    status: list[dict] = field(default_factory=list)  # one row per server, for the UI
    interceptor: ApprovalInterceptor | None = None


def load_config(path: Path | str | None = None) -> dict:
    """Read the config file. Missing file means "no MCP servers": not an error."""
    path = Path(path or os.getenv("MCP_SERVERS_FILE") or DEFAULT_CONFIG)
    if not path.exists():
        return {"servers": {}}
    config = json.loads(path.read_text())
    if not isinstance(config.get("servers"), dict):
        raise ValueError(f"{path}: expected an object with a 'servers' key")
    return config


def _expand(value: Any) -> Any:
    """Replace ${VAR} with environment values, so secrets stay in .env."""
    if isinstance(value, str):
        return os.path.expandvars(value)
    if isinstance(value, dict):
        return {k: _expand(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_expand(v) for v in value]
    return value


def connections_from(config: dict) -> dict[str, dict]:
    return {
        name: _expand({k: v for k, v in server.items() if k not in OUR_KEYS})
        for name, server in config["servers"].items()
    }


def approval_rules(config: dict) -> dict[str, set[str]]:
    return {name: set(s.get("require_approval", [])) for name, s in config["servers"].items()}


def _root_cause(error: BaseException) -> BaseException:
    """The MCP client raises ExceptionGroups; show the first real error."""
    while isinstance(error, BaseExceptionGroup) and error.exceptions:
        error = error.exceptions[0]
    return error


def filter_allowed(tools: list[BaseTool], server: str, allow: list[str] | None) -> list[BaseTool]:
    """Keep only allowlisted tools. No "allow" key means keep everything."""
    if allow is None:
        return tools
    wanted = {f"{server}_{name}" for name in allow}
    return [t for t in tools if t.name in wanted]


async def load_mcp_tools(path: Path | str | None = None) -> McpLoadResult:
    """Connect to every configured server and collect its tools.

    One server being down does not stop the others: its row in `status`
    says "failed" and the agent runs without its tools.
    """
    config = load_config(path)
    result = McpLoadResult()
    if not config["servers"]:
        return result

    result.interceptor = ApprovalInterceptor(approval_rules(config))
    client = MultiServerMCPClient(
        connections_from(config),
        tool_name_prefix=True,                  # "weather_get_forecast", not "get_forecast"
        tool_interceptors=[result.interceptor],  # approval for write tools
    )
    for name, server in config["servers"].items():
        try:
            tools = await client.get_tools(server_name=name)
        except Exception as error:  # noqa: BLE001 - report and carry on
            cause = _root_cause(error)
            result.status.append({"server": name, "ok": False, "error": f"{type(cause).__name__}: {cause}"[:200]})
            continue
        kept = filter_allowed(tools, name, server.get("allow"))
        result.tools.extend(kept)
        result.status.append({"server": name, "ok": True, "tools": [t.name for t in kept],
                              "hidden": len(tools) - len(kept)})
    return result
