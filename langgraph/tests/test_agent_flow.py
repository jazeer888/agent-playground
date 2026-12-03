"""The full agent (steps 3-5) driven by a scripted model.

These tests check what the GRAPH does with model replies: routing, tool
execution, memory, pausing and resuming. They do not check that the real
model would choose the right tool; that needs live runs (the --demo modes).
"""

import uuid

import pytest
from langchain_core.messages import HumanMessage
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.errors import GraphRecursionError
from langgraph.types import Command

import booking
from agent import build_graph, run_turn
from fake_model import ScriptedChatModel, ask_tools, say


@pytest.fixture(autouse=True)
def empty_bookings():
    booking.BOOKINGS.clear()
    yield
    booking.BOOKINGS.clear()


def new_config(limit: int = 12) -> dict:
    return {"configurable": {"thread_id": str(uuid.uuid4())}, "recursion_limit": limit}


def user(text: str) -> dict:
    return {"messages": [HumanMessage(text)]}


def never_asked(payload):
    raise AssertionError(f"the person should not have been asked: {payload}")


# --- the loop (step 3) -------------------------------------------------------

def test_tool_call_runs_and_result_goes_back_to_the_model():
    model = ScriptedChatModel(replies=[ask_tools(("get_weather", {"city": "Dubai"})), say("Sunny.")])
    graph = build_graph(model, InMemorySaver())

    answer = run_turn(graph, new_config(), user("Weather in Dubai?"), never_asked)

    assert answer == "Sunny."
    assert len(model.seen) == 2  # agent -> tools -> agent -> END
    tool_result = model.seen[1][-1]  # the last thing the model saw on its 2nd call
    assert tool_result.type == "tool"
    assert "Dubai: sunny" in tool_result.content


def test_no_tool_calls_means_the_graph_ends_after_one_model_call():
    model = ScriptedChatModel(replies=[say("Hello!")])
    graph = build_graph(model, InMemorySaver())
    assert run_turn(graph, new_config(), user("hi"), never_asked) == "Hello!"
    assert len(model.seen) == 1


def test_recursion_limit_stops_a_model_that_never_stops_asking():
    looping = [ask_tools(("get_weather", {"city": "Lisbon"})) for _ in range(20)]
    graph = build_graph(ScriptedChatModel(replies=looping), InMemorySaver())
    with pytest.raises(GraphRecursionError):
        run_turn(graph, new_config(limit=6), user("loop"), never_asked)


# --- memory (step 4) ---------------------------------------------------------

def test_same_thread_remembers_new_thread_does_not():
    model = ScriptedChatModel(replies=[say("one"), say("two"), say("three")])
    graph = build_graph(model, InMemorySaver())
    config = new_config()

    run_turn(graph, config, user("I like Lisbon"), never_asked)
    run_turn(graph, config, user("Where do I like?"), never_asked)
    run_turn(graph, new_config(), user("Where do I like?"), never_asked)

    second_call = [m.text for m in model.seen[1]]
    third_call = [m.text for m in model.seen[2]]
    assert "I like Lisbon" in second_call   # same thread_id: history loaded
    assert "I like Lisbon" not in third_call  # new thread_id: empty


# --- approval (step 5) -------------------------------------------------------

BOOK_LISBON = ("book_hotel", {"city": "Lisbon", "nights": 3, "guest_name": "Asha"})


def test_booking_pauses_and_waits_with_the_details():
    graph = build_graph(ScriptedChatModel(replies=[ask_tools(BOOK_LISBON)]), InMemorySaver())
    config = new_config()

    updates = list(graph.stream(user("Book Lisbon"), config, stream_mode="updates"))

    pause = updates[-1]["__interrupt__"][0]
    assert pause.value == {
        "action": "book_hotel",
        "summary": "Book 3 nights in Lisbon for Asha, total 330 EUR",
        "details": {"city": "Lisbon", "nights": 3, "guest_name": "Asha", "total_eur": 330},
    }
    assert graph.get_state(config).next == ("tools",)  # resumes in the tools node
    assert booking.BOOKINGS == []                      # nothing booked while paused


def test_approved_booking_is_made_once():
    model = ScriptedChatModel(replies=[ask_tools(BOOK_LISBON), say("Booked.")])
    graph = build_graph(model, InMemorySaver())
    asked = []

    run_turn(graph, new_config(), user("Book Lisbon"), lambda p: asked.append(p) or "yes")

    assert len(asked) == 1
    assert [b["id"] for b in booking.BOOKINGS] == ["HTL-0001"]
    assert "Confirmation HTL-0001" in model.seen[1][-1].content


def test_declined_booking_is_not_made_and_the_model_is_told():
    model = ScriptedChatModel(replies=[ask_tools(BOOK_LISBON), say("Not booked.")])
    graph = build_graph(model, InMemorySaver())

    run_turn(graph, new_config(), user("Book Lisbon"), lambda p: "no")

    assert booking.BOOKINGS == []
    assert "declined" in model.seen[1][-1].content


def test_hard_rule_refuses_without_asking_the_person():
    too_long = ("book_hotel", {"city": "Dubai", "nights": 20, "guest_name": "Asha"})
    model = ScriptedChatModel(replies=[ask_tools(too_long), say("Can't do 20.")])
    graph = build_graph(model, InMemorySaver())

    run_turn(graph, new_config(), user("Book 20 nights"), never_asked)

    assert booking.BOOKINGS == []
    assert "refused by policy" in model.seen[1][-1].content


def test_two_bookings_in_one_turn_are_each_made_once():
    """Regression: the re-run trap.

    Before the fix, resuming for the 2nd booking re-ran the tools node and
    booked the 1st city a second time (HTL-0001 and HTL-0002 both Lisbon).
    Claude is now asked for one tool call per turn, but a fake (or a
    misbehaving model) can still send two, so the tool itself must hold.
    """
    two = ask_tools(BOOK_LISBON, ("book_hotel", {"city": "Tokyo", "nights": 2, "guest_name": "Asha"}))
    model = ScriptedChatModel(replies=[two, say("Both booked.")])
    graph = build_graph(model, InMemorySaver())

    run_turn(graph, new_config(), user("Book Lisbon and Tokyo"), lambda p: "yes")

    assert sorted(b["city"] for b in booking.BOOKINGS) == ["Lisbon", "Tokyo"]


def test_model_is_asked_for_one_tool_call_per_turn():
    from langchain_anthropic import ChatAnthropic
    from langchain_core.messages import HumanMessage as H

    from agent import ALL_TOOLS

    bound = ChatAnthropic(model="claude-opus-5-5", api_key="test").bind_tools(ALL_TOOLS, parallel_tool_calls=False)
    payload = bound.bound._get_request_payload([H("x")], **bound.kwargs)  # built locally, not sent
    assert payload["tool_choice"] == {"type": "auto", "disable_parallel_tool_use": True}


def test_resume_with_command_directly():
    """The same flow without run_turn, to show the two raw calls."""
    model = ScriptedChatModel(replies=[ask_tools(BOOK_LISBON), say("Booked.")])
    graph = build_graph(model, InMemorySaver())
    config = new_config()

    graph.invoke(user("Book Lisbon"), config)                    # pauses
    assert graph.get_state(config).interrupts                    # paused, waiting
    result = graph.invoke(Command(resume="yes"), config)         # resumes

    assert result["messages"][-1].text == "Booked."
    assert len(booking.BOOKINGS) == 1
