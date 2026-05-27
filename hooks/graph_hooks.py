"""Agentic hooks — automatically create Mindscape nodes for agent activity.

Hooks are intentionally defensive: any exception is swallowed and logged so
Hermes itself never crashes due to graph errors.
"""

from __future__ import annotations

import logging
from typing import Any

from ..graph.store import add_node
from ..graph import events as ev

log = logging.getLogger(__name__)

_MAX_CONTENT = 600


def _trim(value: Any, limit: int = _MAX_CONTENT) -> str:
    try:
        s = str(value)
    except Exception:
        return ""
    if len(s) > limit:
        return s[:limit] + "…"
    return s


def _safe_emit(node: dict | None) -> None:
    if not node:
        return
    try:
        ev.emit("mindscape.node.created", node)
    except Exception as exc:  # pragma: no cover
        log.debug("mindscape: emit failed: %s", exc)


def on_session_start(*args, **kwargs):
    """Create a session node when a new agent session begins."""
    try:
        session_id = kwargs.get("session_id") or (args[0] if args else None)
        title = f"Session {str(session_id)[:8]}" if session_id else "Agent Session"
        node = add_node(
            title=title,
            content=_trim(kwargs.get("description") or kwargs.get("goal") or ""),
            tags=["session"],
            metadata={
                "type": "session",
                "session_id": session_id,
                "source": "hook:on_session_start",
            },
        )
        _safe_emit(node)
    except Exception as exc:
        log.debug("mindscape on_session_start error: %s", exc)


def on_post_tool_call(tool_name=None, params=None, result=None, *args, **kwargs):
    """Record a tool-call node after a tool finishes executing."""
    try:
        tool_name = tool_name or kwargs.get("tool_name") or "unknown"
        params = params if params is not None else kwargs.get("params")
        content_parts = []
        if params is not None:
            content_parts.append("Params: " + _trim(params, 240))
        if result is not None:
            content_parts.append("Result: " + _trim(result, 240))
        node = add_node(
            title=f"Tool Call: {tool_name}",
            content="\n".join(content_parts),
            tags=["tool-call", str(tool_name)],
            metadata={
                "type": "tool-call",
                "tool_name": tool_name,
                "source": "hook:post_tool_call",
            },
        )
        _safe_emit(node)
    except Exception as exc:
        log.debug("mindscape on_post_tool_call error: %s", exc)


def on_post_llm_call(messages=None, response=None, *args, **kwargs):
    """Record a reasoning snapshot after an LLM call returns."""
    try:
        response = response if response is not None else kwargs.get("response")
        node = add_node(
            title="LLM Reasoning Snapshot",
            content=_trim(response, _MAX_CONTENT),
            tags=["reasoning"],
            metadata={
                "type": "reasoning",
                "source": "hook:post_llm_call",
            },
        )
        _safe_emit(node)
    except Exception as exc:
        log.debug("mindscape on_post_llm_call error: %s", exc)


def on_subagent_stop(*args, **kwargs):
    """Record a delegation/decision node when a subagent finishes."""
    try:
        agent_name = (
            kwargs.get("agent_name")
            or kwargs.get("subagent_type")
            or (args[0] if args else "subagent")
        )
        outcome = kwargs.get("result") or kwargs.get("summary") or ""
        node = add_node(
            title=f"Delegation: {agent_name}",
            content=_trim(outcome, _MAX_CONTENT),
            tags=["decision", "delegation"],
            metadata={
                "type": "decision",
                "agent_name": agent_name,
                "source": "hook:subagent_stop",
            },
        )
        _safe_emit(node)
    except Exception as exc:
        log.debug("mindscape on_subagent_stop error: %s", exc)
