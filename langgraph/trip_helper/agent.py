"""Step 5: the finished trip helper, with human approval for bookings.

Everything from steps 2-4 in one file, plus interrupt():

    START -> agent <-> tools -> END      (same loop as step 3)
             memory: InMemorySaver        (same as step 4)
             book_hotel pauses for a yes/no before it books

New ideas:

    interrupt(payload)       called inside a tool (or any node): saves the
                             graph and stops; the caller receives payload
    "__interrupt__"          how the pause shows up in stream() output
    Command(resume=answer)   continue the paused graph; interrupt() returns answer

    python trip_helper/agent.py          # chat; /new  /bookings  /quit
    python trip_helper/agent.py --demo   # scripted: approve, refuse by rule, decline
"""

import sys
import uuid

from langchain_core.messages import HumanMessage, SystemMessage
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import START, MessagesState, StateGraph
from langgraph.prebuilt import ToolNode, tools_condition
from langgraph.types import Command

from booking import BOOKINGS, book_hotel
from model import make_model
from tools import TOOLS

ALL_TOOLS = TOOLS + [book_hotel]

SYSTEM_PROMPT = (
    "You are a travel helper. Use your tools for facts such as weather, "
    "prices, currency and bookings; never guess those. Only book or buy when "
    "the traveller asks to. Answer in at most six short lines."
)


def build_graph(model, checkpointer, extra_tools=(), system_prompt=SYSTEM_PROMPT):
    """The agent graph. extra_tools: e.g. MCP tools from mcp_tools.load_mcp_tools()."""
    tools = ALL_TOOLS + list(extra_tools)
    # parallel_tool_calls=False: at most one tool call per model turn
    # (sent to Claude as disable_parallel_tool_use). With an approval
    # pause inside the tools node, one call per turn means a resume never
    # re-runs a different, already finished tool. See "The re-run trap".
    model_with_tools = model.bind_tools(tools, parallel_tool_calls=False)

    def agent(state: MessagesState) -> dict:
        reply = model_with_tools.invoke([SystemMessage(system_prompt)] + state["messages"])
        return {"messages": [reply]}

    builder = StateGraph(MessagesState)
    builder.add_node("agent", agent)
    builder.add_node("tools", ToolNode(tools))
    builder.add_edge(START, "agent")
    builder.add_conditional_edges("agent", tools_condition)  # step 3's router, prebuilt
    builder.add_edge("tools", "agent")
    # interrupt() needs a checkpointer: the paused state has to live somewhere.
    return builder.compile(checkpointer=checkpointer)


def run_turn(graph, config, graph_input, approve) -> str:
    """Run until the graph finishes, asking `approve(payload)` at each pause."""
    while True:
        paused = None
        for update in graph.stream(graph_input, config, stream_mode="updates"):
            if "__interrupt__" in update:
                paused = update["__interrupt__"][0]  # an Interrupt(value=payload, id=...)
                continue
            for node, change in update.items():
                for m in change["messages"]:
                    if m.type == "tool":
                        print(f"    · [tools] {m.name}: {m.content}")
                    elif m.tool_calls:
                        names = ", ".join(c["name"] for c in m.tool_calls)
                        print(f"    · [agent] asks for: {names}")
        if paused is None:
            return graph.get_state(config).values["messages"][-1].text
        # The graph is now stopped and saved. graph.get_state(config).next
        # would show ('tools',): it resumes in the tools node.
        answer = approve(paused.value)
        graph_input = Command(resume=answer)  # loop: stream again from the pause


def ask_person(payload: dict) -> str:
    # Every approval uses the same payload shape (see approval.py).
    print(f"\n  APPROVAL NEEDED: {payload['summary']}")
    return input("  Approve? [y/N] ")


def demo(graph) -> None:
    config = {"configurable": {"thread_id": str(uuid.uuid4())}, "recursion_limit": 12}
    script = [
        ("Book 3 nights in Lisbon for Asha.", "yes"),
        ("Now book 20 nights in Dubai for Asha.", None),   # hard rule: never asks
        ("OK, book 2 nights in Tokyo for Asha.", "no"),   # person declines
    ]
    for text, scripted in script:
        print(f"\nYou: {text}")

        def approve(payload, scripted=scripted):
            print(f"  APPROVAL NEEDED: {payload['summary']}")
            print(f"  (demo answers {scripted!r})")
            return scripted

        print(f"Agent: {run_turn(graph, config, {'messages': [HumanMessage(text)]}, approve)}")
    print(f"\nBookings made: {[(b['id'], b['city'], b['nights']) for b in BOOKINGS]}")


def chat(graph) -> None:
    config = {"configurable": {"thread_id": str(uuid.uuid4())}, "recursion_limit": 12}
    print("Trip helper. Try: 'weather in Dubai', then 'book 2 nights there for Meera'.")
    print("Commands: /new  /bookings  /quit")
    while True:
        try:
            text = input("\nYou: ").strip()
        except (EOFError, KeyboardInterrupt):
            break
        if text in ("/quit", "/exit"):
            break
        if text == "/new":
            config["configurable"]["thread_id"] = str(uuid.uuid4())
            print("  new conversation")
            continue
        if text == "/bookings":
            print(f"  {BOOKINGS or 'none yet'}")
            continue
        if text:
            print(f"Agent: {run_turn(graph, config, {'messages': [HumanMessage(text)]}, ask_person)}")


def main() -> None:
    graph = build_graph(make_model(), InMemorySaver())
    demo(graph) if "--demo" in sys.argv else chat(graph)


if __name__ == "__main__":
    main()
