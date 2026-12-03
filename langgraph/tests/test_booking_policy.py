"""The hard rules are a pure function: test them directly, no graph needed."""

import pytest

from booking import MAX_NIGHTS, check_booking


@pytest.mark.parametrize(
    "city, nights, guest",
    [("Lisbon", 1, "Asha"), ("dubai", MAX_NIGHTS, "Meera"), ("  TOKYO ", 3, "Ravi")],
)
def test_valid_requests_may_go_to_a_human(city, nights, guest):
    assert check_booking(city, nights, guest) is None


@pytest.mark.parametrize(
    "city, nights, guest, reason",
    [
        ("Paris", 2, "Asha", "no hotels"),
        ("Lisbon", 0, "Asha", "between 1 and"),
        ("Lisbon", MAX_NIGHTS + 1, "Asha", "between 1 and"),
        ("Lisbon", 2, "   ", "guest name"),
    ],
)
def test_invalid_requests_are_refused_with_a_reason(city, nights, guest, reason):
    assert reason in check_booking(city, nights, guest)
