"""The one place that knows which LLM the trip helper uses.

Every step imports make_model() from here, so switching provider or model
is a one-line change, and tests can pass in a fake instead.
"""

import os
from pathlib import Path

from dotenv import load_dotenv
from langchain_anthropic import ChatAnthropic

# Load trip_helper/.env no matter which folder the script is started from.
load_dotenv(Path(__file__).with_name(".env"))

DEFAULT_MODEL = "claude-opus-5-5"


def make_model() -> ChatAnthropic:
    # ChatAnthropic is LangChain's wrapper around the Anthropic API. It reads
    # ANTHROPIC_API_KEY from the environment. max_tokens is set on purpose:
    # the wrapper's own default is the model maximum, far more than needed.
    return ChatAnthropic(
        model=os.getenv("LANGGRAPH_MODEL", DEFAULT_MODEL),
        max_tokens=16000,
    )
