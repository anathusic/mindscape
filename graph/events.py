"""In-process event bus with WebSocket fan-out for real-time dashboard updates."""

import asyncio
import json
import logging
from typing import Callable, List

log = logging.getLogger(__name__)

_subscribers: List[Callable] = []
_ws_connections: List = []


def subscribe(callback: Callable) -> Callable:
    """Register a sync callback; returns an unsubscribe callable."""
    _subscribers.append(callback)
    return lambda: _subscribers.remove(callback) if callback in _subscribers else None


def emit(event_type: str, data: dict) -> None:
    payload = json.dumps({"event": event_type, "data": data})

    for cb in list(_subscribers):
        try:
            cb(event_type, data)
        except Exception as exc:
            log.warning("mindscape event subscriber error: %s", exc)

    # Fan-out to live WebSocket connections (fire-and-forget).
    try:
        loop = asyncio.get_event_loop()
        if loop.is_running():
            asyncio.ensure_future(_broadcast(payload))
    except RuntimeError:
        pass


async def _broadcast(message: str) -> None:
    dead = []
    for ws in list(_ws_connections):
        try:
            await ws.send_text(message)
        except Exception:
            dead.append(ws)
    for ws in dead:
        if ws in _ws_connections:
            _ws_connections.remove(ws)


def register_ws(ws) -> None:
    _ws_connections.append(ws)


def unregister_ws(ws) -> None:
    if ws in _ws_connections:
        _ws_connections.remove(ws)
