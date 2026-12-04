"""Step 4: memory across turns with a checkpointer.

The graph is EXACTLY the one from step 3. The only change is one argument:

    build_graph(model, checkpointer=InMemorySaver())

New ideas:

    checkpointer   saves the full state after every step of the graph
    thread_id      the key a conversation is saved under; same id = same
                   conversation, new id = fresh start
    get_state      read what is saved for a thread

    python trip_helper/step4_memory.py          # chat; /new, /history, /quit
    python trip_helper/step4_memory.py --demo   # scripted turns that show memory
"""

import sys
import uuid

from langchain_core.messages import HumanMessage
from langgraph.checkpoint.memory import InMemorySaver

from model import make_model
from step3_tools import build_graph, describe


def ask(graph, thread_id: str, text: str) -> str:
    """Send one user turn on a thread and return the final answer."""
    config = {"configurable": {"thread_id": thread_id}, "recursion_limit": 10}
    # Only the NEW message is passed in. The checkpointer loads the saved
    # history for this thread_id first, and add_messages appends to it.
    for update in graph.stream({"messages": [HumanMessage(text)]}, config, stream_mode="updates"):
        for node, change in update.items():
            for message in change["messages"]:
                if message.type == "tool" or message.tool_calls:
                    print(f"    · [{node}] {describe(message)}")
    return graph.get_state(config).values["messages"][-1].text


def show_history(graph, thread_id: str) -> None:
    config = {"configurable": {"thread_id": thread_id}}
    messages = graph.get_state(config).values.get("messages", [])
    steps = sum(1 for _ in graph.get_state_history(config))
    print(f"  thread {thread_id[:8]}: {len(messages)} messages saved, {steps} checkpoints")
    for m in messages:
        print(f"    [{m.type}] {describe(m).replace(chr(10), ' ')[:90]}")


def demo(graph) -> None:
    trip = str(uuid.uuid4())
    for text in [
        "What's the weather in Lisbon?",
        "And in Dubai? Which of the two is warmer?",  # needs turn 1 to make sense
        "Convert 300 of my home currency, euros, to dirhams.",
        "Remind me: which cities have I asked about?",  # answered from memory
    ]:
        print(f"\nYou ({trip[:8]}): {text}")
        print(f"Agent: {ask(graph, trip, text)}")

    print("\n--- what the checkpointer saved for that thread ---")
    show_history(graph, trip)

    other = str(uuid.uuid4())
    text = "Which cities have I asked about?"
    print(f"\nYou ({other[:8]}, NEW thread): {text}")
    print(f"Agent: {ask(graph, other, text)}")


def chat(graph) -> None:
    thread_id = str(uuid.uuid4())
    print("Trip helper with memory. Commands: /new  /history  /quit")
    while True:
        try:
            text = input("\nYou: ").strip()
        except (EOFError, KeyboardInterrupt):
            break
        if text in ("/quit", "/exit"):
            break
        if text == "/new":
            thread_id = str(uuid.uuid4())
            print(f"  started thread {thread_id[:8]} (the old one is still saved)")
            continue
        if text == "/history":
            show_history(graph, thread_id)
            continue
        if text:
            print(f"Agent: {ask(graph, thread_id, text)}")


def main() -> None:
    # InMemorySaver keeps checkpoints in this process only: they are gone
    # when the script exits. For real persistence swap in a database saver
    # (SQLite, Postgres); the graph code does not change.
    graph = build_graph(make_model(), checkpointer=InMemorySaver())
    demo(graph) if "--demo" in sys.argv else chat(graph)


if __name__ == "__main__":
    main()
