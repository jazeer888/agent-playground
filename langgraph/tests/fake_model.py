"""A scripted stand-in for the LLM, so tests need no key, network or money.

Each call to the model returns the next AIMessage from `replies`, and the
messages the model was given are recorded in `seen`, so a test can check
both what the graph did with a reply and what the model was shown.
"""

from langchain_core.language_models import BaseChatModel
from langchain_core.messages import AIMessage, BaseMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from pydantic import Field


class ScriptedChatModel(BaseChatModel):
    replies: list[AIMessage]
    seen: list[list[BaseMessage]] = Field(default_factory=list)

    @property
    def _llm_type(self) -> str:
        return "scripted"

    def bind_tools(self, tools, **kwargs):
        # The real model sends tool schemas to the API. The script already
        # knows which tools it will "ask" for, so binding is a no-op.
        return self

    def _generate(self, messages, stop=None, run_manager=None, **kwargs) -> ChatResult:
        self.seen.append(list(messages))
        if not self.replies:
            raise AssertionError("the graph called the model more times than the script expected")
        return ChatResult(generations=[ChatGeneration(message=self.replies.pop(0))])


def ask_tools(*calls: tuple[str, dict]) -> AIMessage:
    """A model reply that requests tools: ask_tools(("get_weather", {"city": "Dubai"}))."""
    return AIMessage(
        content="",
        tool_calls=[{"name": name, "args": args, "id": f"call_{i}"} for i, (name, args) in enumerate(calls)],
    )


def say(text: str) -> AIMessage:
    """A final model reply with no tool calls: the graph ends after it."""
    return AIMessage(content=text)
