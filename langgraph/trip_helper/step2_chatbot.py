"""Step 2: the smallest graph that calls an LLM.

    START -> chatbot -> END

New ideas compared with step 1:

    MessagesState   a ready-made state: {"messages": [...]} with the
                    add_messages reducer, so new messages are appended
    LLM node        a node that sends the messages to the model and returns
                    the reply as an update

There are no tools and no memory yet: each run starts from nothing.

    python trip_helper/step2_chatbot.py
    python trip_helper/step2_chatbot.py "Three things to do in Lisbon in one day?"
"""

import sys

from langchain_core.messages import HumanMessage, SystemMessage
from langgraph.graph import END, START, MessagesState, StateGraph

from model import make_model

SYSTEM_PROMPT = (
    "You are a friendly travel helper. Answer in at most five short lines. "
    "If you are not sure about a fact, say so."
)


def build_graph(model):
    # The node is a closure over the model, so a test can pass a fake one.
    def chatbot(state: MessagesState) -> dict:
        # The system prompt is added at call time, not stored in the state,
        # so the state holds only the real conversation.
        reply = model.invoke([SystemMessage(SYSTEM_PROMPT)] + state["messages"])
        # Return a LIST with one message. add_messages appends it to the
        # existing list; it does not replace the history.
        return {"messages": [reply]}

    builder = StateGraph(MessagesState)
    builder.add_node("chatbot", chatbot)
    builder.add_edge(START, "chatbot")
    builder.add_edge("chatbot", END)
    return builder.compile()


def main() -> None:
    question = " ".join(sys.argv[1:]) or "What should I pack for 3 days in London in December?"
    graph = build_graph(make_model())

    result = graph.invoke({"messages": [HumanMessage(question)]})

    print("Messages in the final state:\n")
    for message in result["messages"]:
        # .type is "human", "ai", "tool" or "system".
        print(f"[{message.type}]")
        # .content can be a plain string or a list of blocks (Claude may
        # send a thinking block before the text). .text joins the text only.
        print(message.text, "\n")

    reply = result["messages"][-1]
    blocks = [b["type"] for b in reply.content] if isinstance(reply.content, list) else ["str"]
    print("Reply content blocks:", blocks)
    print("Model:", reply.response_metadata.get("model_name"))
    print("Tokens:", reply.usage_metadata)


if __name__ == "__main__":
    main()
