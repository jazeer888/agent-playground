"""The web server, driven by a scripted model. No browser, key or network."""

import json
import uuid

import pytest
from langchain_core.messages import AIMessage, ToolMessage
from langgraph.checkpoint.memory import InMemorySaver
from starlette.testclient import TestClient

import booking
from agent import build_graph
from fake_model import ScriptedChatModel, ask_tools, say
from web import ALLOWED_ORIGINS, create_app, to_events

ORIGIN = sorted(ALLOWED_ORIGINS)[0]
BOOK_LISBON = ("book_hotel", {"city": "Lisbon", "nights": 3, "guest_name": "Asha"})


@pytest.fixture(autouse=True)
def empty_bookings():
    booking.BOOKINGS.clear()
    yield
    booking.BOOKINGS.clear()


def client_for(*replies) -> TestClient:
    async def build():
        graph = build_graph(ScriptedChatModel(replies=list(replies)), InMemorySaver())
        return graph, {"model": "scripted", "tools": [], "mcp": []}
    return TestClient(create_app(build))


def post(client, path, body, **headers):
    headers = {"origin": ORIGIN, **headers}
    return client.post(path, json=body, headers=headers)


def events(response) -> list[dict]:
    assert response.status_code == 200, response.text
    return [json.loads(line) for line in response.text.splitlines() if line]


def thread() -> str:
    return str(uuid.uuid4())


def test_to_events_splits_text_and_tool_calls():
    ai = AIMessage(content="Checking.", tool_calls=[{"name": "get_weather", "args": {"city": "Lisbon"}, "id": "c1"}])
    assert to_events(ai) == [
        {"type": "text", "text": "Checking."},
        {"type": "tool_call", "id": "c1", "name": "get_weather", "args": {"city": "Lisbon"}},
    ]
    result = to_events(ToolMessage(content="sunny", tool_call_id="c1", name="get_weather"))
    assert result == [{"type": "tool_result", "id": "c1", "name": "get_weather", "ok": True, "text": "sunny"}]


def test_chat_streams_the_whole_loop():
    with client_for(ask_tools(("get_weather", {"city": "Dubai"})), say("Sunny in Dubai.")) as client:
        got = events(post(client, "/api/chat", {"thread_id": thread(), "text": "Weather in Dubai?"}))
    assert [e["type"] for e in got] == ["tool_call", "tool_result", "text", "done"]
    assert "Dubai: sunny" in got[1]["text"]
    assert got[2]["text"] == "Sunny in Dubai."


def test_approval_pauses_then_resume_books():
    tid = thread()
    with client_for(ask_tools(BOOK_LISBON), say("Booked.")) as client:
        first = events(post(client, "/api/chat", {"thread_id": tid, "text": "Book Lisbon"}))
        assert first[-2]["type"] == "approval"
        assert first[-2]["summary"] == "Book 3 nights in Lisbon for Asha, total 330 EUR"
        assert booking.BOOKINGS == []

        # While paused: no new messages, and history shows the pending card.
        assert post(client, "/api/chat", {"thread_id": tid, "text": "hello?"}).status_code == 409
        saved = client.get(f"/api/history?thread_id={tid}").json()["events"]
        assert saved[0] == {"type": "user", "text": "Book Lisbon"}
        assert saved[-1]["type"] == "approval"

        second = events(post(client, "/api/resume", {"thread_id": tid, "approve": True}))
    assert "Confirmation HTL-0001" in second[0]["text"]
    assert second[-2] == {"type": "text", "text": "Booked."}
    assert len(booking.BOOKINGS) == 1


def test_anything_but_true_is_a_decline():
    tid = thread()
    with client_for(ask_tools(BOOK_LISBON), say("Not booked.")) as client:
        events(post(client, "/api/chat", {"thread_id": tid, "text": "Book Lisbon"}))
        result = events(post(client, "/api/resume", {"thread_id": tid, "approve": "true"}))
    assert "declined" in result[0]["text"]
    assert booking.BOOKINGS == []


def test_threads_are_separate():
    with client_for(say("one"), say("two")) as client:
        a, b = thread(), thread()
        events(post(client, "/api/chat", {"thread_id": a, "text": "first"}))
        events(post(client, "/api/chat", {"thread_id": b, "text": "second"}))
        assert [e["text"] for e in client.get(f"/api/history?thread_id={a}").json()["events"]] == ["first", "one"]


@pytest.mark.parametrize(
    "path, body, headers, status",
    [
        ("/api/chat", {"thread_id": "t" * 12, "text": "hi"}, {"origin": "https://evil.example"}, 403),
        ("/api/chat", {"thread_id": "bad id!", "text": "hi"}, {}, 400),
        ("/api/chat", {"thread_id": "t" * 12, "text": ""}, {}, 400),
        ("/api/chat", {"thread_id": "t" * 12, "text": "x" * 4001}, {}, 400),
        ("/api/resume", {"thread_id": "t" * 12, "approve": True}, {}, 404),  # nothing pending
    ],
)
def test_guards(path, body, headers, status):
    with client_for() as client:
        assert post(client, path, body, **headers).status_code == status


def test_form_posts_are_refused():
    # A plain HTML form on another site can POST form data without a CORS
    # check; requiring JSON blocks that.
    with client_for() as client:
        r = client.post("/api/chat", data={"thread_id": "t" * 12, "text": "hi"})
    assert r.status_code == 415
