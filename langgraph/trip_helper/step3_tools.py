"""Step 3: tools and the agent loop, built by hand.

                    ┌──────────────┐
    START ───────►  │    agent     │ ──(no tool calls)──► END
                    └──────────────┘
                       ▲        │
                       │   (tool calls)
                       │        ▼
                    ┌──────────────┐
                    │    tools     │
                    └──────────────┘

New ideas compared with step 2:

    bind_tools      tell the model which tools exist (name, description, schema)
    tool_calls      the model does not run tools; it ASKS for them in its reply
    ToolNode        a prebuilt node that runs the requested tools and returns
                    one ToolMessage per call
    the loop        a conditional edge: tool calls -> tools, else -> END,
                    and a normal edge tools -> agent

    python trip_helper/step3_tools.py
    python trip_helper/step3_tools.py "I have 500 GBP. How much is that in AED, and what's Dubai like?"
"""

import sys

from langchain_core.messages import HumanMessage, SystemMessage
from langgraph.graph import END, START, MessagesState, StateGraph
from langgraph.prebuilt import ToolNode

from model import make_model
from tools import TOOLS

SYSTEM_PROMPT = (
    "You are a travel helper. Use the tools for weather and currency; never "
    "guess those numbers. Answer in at most six short lines."
)


def should_continue(state: MessagesState) -> str:
    """The router: did the model's last reply ask for any tools?"""
    last = state["messages"][-1]
    return "tools" if last.tool_calls else END
    # LangGraph ships the same function as langgraph.prebuilt.tools_condition.
    # It is written out here so you can see there is no magic.


def build_graph(model, checkpointer=None):
    # checkpointer is unused in this step; step 4 passes one to add memory
    # to this exact graph.
    # bind_tools returns a NEW model object that sends the tool schemas with
    # every request. The original model is unchanged.
    model_with_tools = model.bind_tools(TOOLS)

    def agent(state: MessagesState) -> dict:
        reply = model_with_tools.invoke([SystemMessage(SYSTEM_PROMPT)] + state["messages"])
        return {"messages": [reply]}

    builder = StateGraph(MessagesState)
    builder.add_node("agent", agent)
    builder.add_node("tools", ToolNode(TOOLS))  # runs the calls, returns ToolMessages

    builder.add_edge(START, "agent")
    builder.add_conditional_edges("agent", should_continue, ["tools", END])
    builder.add_edge("tools", "agent")  # this edge is what makes it a loop
    return builder.compile(checkpointer=checkpointer)


def describe(message) -> str:
    """One readable line per message."""
    if message.type == "ai" and message.tool_calls:
        calls = ", ".join(f"{c['name']}({c['args']})" for c in message.tool_calls)
        return f"asks for tools: {calls}"
    if message.type == "tool":
        return f"{message.name} returned: {message.content}"
    return message.text


def main() -> None:
    question = " ".join(sys.argv[1:]) or (
        "I'm going to London for 3 days with 400 euros. "
        "What's the weather, and how much is my budget in pounds?"
    )
    graph = build_graph(make_model())

    print(f"Q: {question}\n")
    print("The loop, one node at a time:\n")
    final_messages = []
    for update in graph.stream(
        {"messages": [HumanMessage(question)]},
        stream_mode="updates",
        # Max node runs before LangGraph stops a runaway loop. The library
        # default (10007 in 1.2.25) is far too high for an LLM loop.
        config={"recursion_limit": 10},
    ):
        for node, change in update.items():
            for message in change["messages"]:
                print(f"  [{node}] {describe(message)}\n")
                final_messages.append(message)

    model_turns = sum(1 for m in final_messages if m.type == "ai")
    print(f"Model was called {model_turns} times.")


if __name__ == "__main__":
    main()
