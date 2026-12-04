"""Step 1: a graph with no LLM is ordinary code, so test it like code."""

from step1_graph_basics import build_graph


def run(city: str, days: int = 2) -> dict:
    return build_graph().invoke({"city": city, "days": days, "packing_list": []})


def test_rainy_city_takes_the_rain_branch():
    final = run("London")
    assert final["weather"] == "rain"
    assert "umbrella" in final["packing_list"]
    assert "sunscreen" not in final["packing_list"]


def test_sunny_city_takes_the_sun_branch():
    final = run("Dubai")
    assert "sunscreen" in final["packing_list"]
    assert "umbrella" not in final["packing_list"]


def test_reducer_appends_updates_from_both_nodes():
    # pack_basics and pack_rain_gear each return a list; operator.add joins them.
    final = run("London", days=4)
    assert final["packing_list"] == [
        "4 sets of clothes", "passport", "charger", "umbrella", "rain jacket",
    ]


def test_wiring_matches_the_design():
    edges = {(e.source, e.target) for e in build_graph().get_graph().edges}
    assert ("__start__", "look_up_weather") in edges
    assert ("pack_basics", "pack_rain_gear") in edges
    assert ("pack_basics", "pack_sun_gear") in edges
