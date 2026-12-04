"""Step 1: a LangGraph graph with no LLM at all.

Before adding a model, learn the five building blocks on plain Python:

    State   a TypedDict that every node reads and writes
    Node    a function: state in, partial update out
    Edge    "after node A, run node B"
    Conditional edge   a function that picks the next node from the state
    Reducer how an update is merged into the state (overwrite, or append)

The "trip packer" below looks up mock weather for a city, decides whether
an umbrella is needed, and builds a packing list.

    python trip_helper/step1_graph_basics.py
    python trip_helper/step1_graph_basics.py Mumbai 5
"""

import operator
import sys
from typing import Annotated, TypedDict

from langgraph.graph import END, START, StateGraph


# 1. STATE -------------------------------------------------------------------
# The shared "whiteboard" that flows through the graph. Plain keys are
# overwritten by updates. A key wrapped in Annotated[..., reducer] is merged
# with that reducer instead: operator.add on lists means "append".
class TripState(TypedDict):
    city: str
    days: int
    weather: str
    packing_list: Annotated[list[str], operator.add]


MOCK_WEATHER = {"mumbai": "rain", "dubai": "sunny", "london": "rain"}


# 2. NODES -------------------------------------------------------------------
# A node receives the whole state and returns ONLY the keys it changes.
# It never mutates the state in place; LangGraph applies the update.
def look_up_weather(state: TripState) -> dict:
    weather = MOCK_WEATHER.get(state["city"].lower(), "mild")
    return {"weather": weather}


def pack_basics(state: TripState) -> dict:
    return {"packing_list": [f"{state['days']} sets of clothes", "passport", "charger"]}


def pack_rain_gear(state: TripState) -> dict:
    return {"packing_list": ["umbrella", "rain jacket"]}  # appended, not replaced


def pack_sun_gear(state: TripState) -> dict:
    return {"packing_list": ["sunscreen", "sunglasses"]}


# 3. ROUTER (for the conditional edge) ---------------------------------------
# Returns the NAME of the next node. Pure Python: no model decides this.
def route_on_weather(state: TripState) -> str:
    return "pack_rain_gear" if state["weather"] == "rain" else "pack_sun_gear"


# 4. BUILD -------------------------------------------------------------------
def build_graph():
    builder = StateGraph(TripState)

    builder.add_node("look_up_weather", look_up_weather)
    builder.add_node("pack_basics", pack_basics)
    builder.add_node("pack_rain_gear", pack_rain_gear)
    builder.add_node("pack_sun_gear", pack_sun_gear)

    builder.add_edge(START, "look_up_weather")              # entry point
    builder.add_edge("look_up_weather", "pack_basics")      # always
    builder.add_conditional_edges(                          # sometimes
        "pack_basics",
        route_on_weather,
        ["pack_rain_gear", "pack_sun_gear"],  # possible targets, used for the diagram
    )
    builder.add_edge("pack_rain_gear", END)
    builder.add_edge("pack_sun_gear", END)

    # compile() checks the wiring (no dangling nodes, valid targets) and
    # returns a runnable graph with invoke / stream.
    return builder.compile()


# 5. RUN ---------------------------------------------------------------------
def main() -> None:
    city = sys.argv[1] if len(sys.argv) > 1 else "London"
    days = int(sys.argv[2]) if len(sys.argv) > 2 else 3
    graph = build_graph()

    print("Graph as Mermaid (paste into https://mermaid.live to see it):\n")
    print(graph.get_graph().draw_mermaid())

    start = {"city": city, "days": days, "packing_list": []}

    print("Step by step (stream_mode='updates' shows what each node returned):\n")
    for update in graph.stream(start, stream_mode="updates"):
        for node, change in update.items():
            print(f"  {node:<16} -> {change}")

    print("\nFinal state (invoke runs the same graph and returns the end state):\n")
    final = graph.invoke(start)
    for key, value in final.items():
        print(f"  {key:<13} {value}")


if __name__ == "__main__":
    main()
