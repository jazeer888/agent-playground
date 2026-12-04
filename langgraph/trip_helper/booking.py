"""The one local tool that changes something: booking a hotel (mock).

Two layers protect it, both in code, neither in the prompt:

1. check_booking()  hard rules. Pure function, no I/O. If it says no, the
                    human is never asked, and no "yes" can override it.
2. ask_approval()   calls interrupt(): pauses the whole graph and waits for
                    a person. The checkpointer saves the state, so the
                    pause can last seconds or days.

Plus one safety net: a booking is made at most once per tool call id
(see "The re-run trap" in the README).
"""

from typing import Annotated

from langchain_core.tools import InjectedToolCallId, tool

from approval import DECLINED, ask_approval

MAX_NIGHTS = 14
PRICE_PER_NIGHT_EUR = {"london": 180, "dubai": 150, "mumbai": 90, "lisbon": 110, "tokyo": 160}

# Mock "hotel system". A real one would be an API with idempotency keys.
BOOKINGS: list[dict] = []


def check_booking(city: str, nights: int, guest_name: str) -> str | None:
    """Return a reason to refuse, or None if the request may go to a human."""
    if city.strip().lower() not in PRICE_PER_NIGHT_EUR:
        return f"we have no hotels in {city!r}"
    if not 1 <= nights <= MAX_NIGHTS:
        return f"nights must be between 1 and {MAX_NIGHTS}, got {nights}"
    if not guest_name.strip():
        return "a guest name is required"
    return None


def _confirmation(b: dict) -> str:
    return (f"Booked: {b['nights']} nights in {b['city']} for {b['guest_name']}, "
            f"{b['total_eur']} EUR. Confirmation {b['id']}.")


@tool
def book_hotel(
    city: str,
    nights: int,
    guest_name: str,
    tool_call_id: Annotated[str, InjectedToolCallId],
) -> str:
    """Book a hotel room. A person must approve every booking before it is made.

    Only call this when the traveller has clearly asked to book.
    """
    # tool_call_id is filled in by LangGraph's ToolNode, not by the model:
    # InjectedToolCallId hides it from the schema the model sees.

    # When the graph resumes after interrupt(), this function runs again
    # FROM THE TOP. So: only pure checks before the approval question.
    problem = check_booking(city, nights, guest_name)
    if problem:
        return f"Booking refused by policy: {problem}."

    total = PRICE_PER_NIGHT_EUR[city.strip().lower()] * nights
    approved = ask_approval(
        action="book_hotel",
        summary=f"Book {nights} nights in {city.title()} for {guest_name}, total {total} EUR",
        details={"city": city.title(), "nights": nights, "guest_name": guest_name, "total_eur": total},
    )
    if not approved:
        return DECLINED

    for existing in BOOKINGS:  # re-run after resume: return the first result
        if existing["tool_call_id"] == tool_call_id:
            return _confirmation(existing)

    booking = {"id": f"HTL-{len(BOOKINGS) + 1:04d}", "city": city.title(), "nights": nights,
               "guest_name": guest_name, "total_eur": total, "tool_call_id": tool_call_id}
    BOOKINGS.append(booking)
    return _confirmation(booking)
