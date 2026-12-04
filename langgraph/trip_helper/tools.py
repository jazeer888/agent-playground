"""Tools the trip helper can call. Plain Python, mock data, no network.

@tool turns a function into something a model can call. The function name
becomes the tool name, the docstring becomes the description the model
reads, and the type hints become the input schema. So the docstring is
part of the prompt: write it for the model.
"""

from langchain_core.tools import tool

# Deterministic mock data, so runs and tests are repeatable.
_WEATHER = {
    "london": {"condition": "rain", "high_c": 9, "low_c": 4},
    "dubai": {"condition": "sunny", "high_c": 27, "low_c": 19},
    "mumbai": {"condition": "humid, clear", "high_c": 32, "low_c": 21},
    "lisbon": {"condition": "partly cloudy", "high_c": 15, "low_c": 9},
    "tokyo": {"condition": "clear, cold", "high_c": 12, "low_c": 4},
}

# Mock rates: units of each currency per 1 USD. Not real market rates.
_PER_USD = {"USD": 1.0, "EUR": 0.92, "GBP": 0.79, "INR": 84.0, "AED": 3.67, "JPY": 150.0}


@tool
def get_weather(city: str) -> str:
    """Get the current weather for a city. Returns condition and high/low in Celsius."""
    data = _WEATHER.get(city.strip().lower())
    if data is None:
        # Return the error as text: the model reads it and can explain it.
        known = ", ".join(c.title() for c in _WEATHER)
        return f"No weather data for {city!r}. Known cities: {known}."
    return f"{city.title()}: {data['condition']}, high {data['high_c']}°C, low {data['low_c']}°C."


@tool
def convert_currency(amount: float, from_currency: str, to_currency: str) -> str:
    """Convert an amount between currencies using fixed demo rates.

    Currencies are 3-letter codes: USD, EUR, GBP, INR, AED, JPY.
    """
    src, dst = from_currency.strip().upper(), to_currency.strip().upper()
    if src not in _PER_USD or dst not in _PER_USD:
        return f"Unsupported currency. Supported: {', '.join(_PER_USD)}."
    result = amount / _PER_USD[src] * _PER_USD[dst]
    return f"{amount:,.2f} {src} = {result:,.2f} {dst} (demo rate, not live)."


TOOLS = [get_weather, convert_currency]
