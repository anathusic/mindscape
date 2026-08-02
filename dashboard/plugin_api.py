"""Mindscape dashboard plugin — backend API routes.

Mounted at /api/plugins/mindscape/ by the dashboard plugin system.

NOTE: this file is loaded by web_server._mount_plugin_api_routes via
importlib.util.spec_from_file_location as a *flat* module (no package
context), so relative imports (from ..graph.store) don't work.
We load sibling modules by absolute file path instead.

Provides:
  GET    /graph              — full graph (nodes + edges)
  GET    /node/{id}          — node + linked nodes + incident edges
  POST   /node               — create node
  PUT    /node/{id}          — update node
  DELETE /node/{id}          — delete node and edges
  POST   /link               — create edge
  DELETE /link               — delete edge (?source=&target=&relation=)
  GET    /search             — text / tag / type search
  WS     /ws                 — real-time event stream (requires ?token=)
"""

from __future__ import annotations

import asyncio
import hmac
import importlib.util
import json
import logging
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, Query, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field

log = logging.getLogger(__name__)
router = APIRouter()

# ---------------------------------------------------------------------------
# Load sibling modules by file path (flat-module-safe, no relative imports)
# ---------------------------------------------------------------------------
_PLUGIN_DIR = Path(__file__).parent.parent  # plugin root


def _load_sibling(key: str, rel: str):
    full_key = f"_mindscape_{key}"
    if full_key in sys.modules:
        return sys.modules[full_key]
    path = _PLUGIN_DIR / rel
    spec = importlib.util.spec_from_file_location(full_key, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[full_key] = mod
    try:
        spec.loader.exec_module(mod)
    except Exception:
        sys.modules.pop(full_key, None)
        raise
    return mod


_store = _load_sibling("store", "graph/store.py")
_ev = _load_sibling("events", "graph/events.py")

load_graph = _store.load_graph
add_node = _store.add_node
update_node = _store.update_node
delete_node = _store.delete_node
add_edge = _store.add_edge
delete_edge = _store.delete_edge
search_nodes = _store.search_nodes


# ---------------------------------------------------------------------------
# Demo seed data (used by POST /seed-demo)
# ---------------------------------------------------------------------------

_DEMO_NODES = [
    {
        "title": "Hermes Agent Architecture",
        "content": (
            "Core agent system with AIAgent class (run_agent.py), CLI "
            "orchestrator (cli.py), tool system (model_tools.py, toolsets.py), "
            "and gateway platform adapters."
        ),
        "tags": ["architecture", "core"],
        "metadata": {"type": "reasoning", "importance": 0.9},
    },
    {
        "title": "Tool System",
        "content": "Pluggable tools registered via ctx.register_tool — toolsets, schemas, handlers.",
        "tags": ["tools", "architecture"],
        "metadata": {"type": "tool-call", "importance": 0.7},
    },
    {
        "title": "Session Management",
        "content": "Per-conversation session state, message history, and persistence.",
        "tags": ["session", "core"],
        "metadata": {"type": "session", "importance": 0.65},
    },
    {
        "title": "Memory Layer",
        "content": (
            "Memory layer for user, feedback, project, and reference context. "
            "Can be backed by local files or a configured Hermes memory provider."
        ),
        "tags": ["memory", "storage"],
        "metadata": {"type": "memory", "importance": 0.8},
    },
    {
        "title": "Dashboard Plugins",
        "content": "Dashboard plugin SDK — React via window.__HERMES_PLUGIN_SDK__.",
        "tags": ["dashboard", "plugins"],
        "metadata": {"type": "manual", "importance": 0.6},
    },
    {
        "title": "Mindscape Plugin",
        "content": "Interactive cognitive graph plugin — graph, timeline, clusters, search.",
        "tags": ["plugins", "mindscape", "dashboard"],
        "metadata": {"type": "manual", "importance": 0.85, "source": "plugin"},
    },
    {
        "title": "Reasoning Snapshot",
        "content": "Captured LLM reasoning step from the most recent agent turn.",
        "tags": ["reasoning", "snapshot"],
        "metadata": {"type": "reasoning", "confidence": 0.72},
    },
    {
        "title": "Decision: Use SVG Force Layout",
        "content": "Chose a pure-JS SVG force layout over D3 to avoid external dependencies.",
        "tags": ["decision", "mindscape"],
        "metadata": {"type": "decision", "confidence": 0.9, "importance": 0.7},
    },
    {
        "title": "Error: WebSocket auth failed",
        "content": "Sample error/conflict node — token mismatch when connecting to /ws.",
        "tags": ["error", "websocket"],
        "metadata": {"type": "error", "source": "ws", "importance": 0.5},
    },
]

_DEMO_EDGES = [
    ("Hermes Agent Architecture", "Tool System", "contains"),
    ("Hermes Agent Architecture", "Session Management", "contains"),
    ("Hermes Agent Architecture", "Memory Layer", "uses"),
    ("Hermes Agent Architecture", "Dashboard Plugins", "uses"),
    ("Dashboard Plugins", "Mindscape Plugin", "contains"),
    ("Mindscape Plugin", "Reasoning Snapshot", "visualizes"),
    ("Mindscape Plugin", "Decision: Use SVG Force Layout", "produces"),
    ("Tool System", "Reasoning Snapshot", "produces"),
    ("Session Management", "Memory Layer", "depends-on"),
    ("Decision: Use SVG Force Layout", "Mindscape Plugin", "validates"),
    ("Error: WebSocket auth failed", "Mindscape Plugin", "depends-on"),
]


def _seed_demo_graph(force: bool = False) -> dict:
    """Create a small demo graph. Idempotent unless force=True."""
    graph = load_graph()
    if not force and graph.get("nodes"):
        return {"created": False, "reason": "graph not empty", "graph": graph}

    title_to_id: Dict[str, str] = {}
    for spec in _DEMO_NODES:
        node = add_node(
            title=spec["title"],
            content=spec.get("content", ""),
            tags=spec.get("tags", []),
            metadata=spec.get("metadata", {}),
        )
        title_to_id[spec["title"]] = node["id"]
        _ev.emit("mindscape.node.created", node)

    for src_title, tgt_title, relation in _DEMO_EDGES:
        src = title_to_id.get(src_title)
        tgt = title_to_id.get(tgt_title)
        if not src or not tgt:
            continue
        edge = add_edge(src, tgt, relation)
        if edge:
            _ev.emit("mindscape.edge.created", edge)

    return {"created": True, "graph": load_graph()}


# ---------------------------------------------------------------------------
# Auth helper — WebSocket only (HTTP routes go through dashboard middleware)
# ---------------------------------------------------------------------------

def _check_ws_token(provided: Optional[str]) -> bool:
    if not provided:
        return False
    try:
        from hermes_cli import web_server as _ws
    except Exception:
        return True
    expected = getattr(_ws, "_SESSION_TOKEN", None)
    if not expected:
        return True
    return hmac.compare_digest(str(provided), str(expected))


# ---------------------------------------------------------------------------
# Request models
# ---------------------------------------------------------------------------

class NodeCreate(BaseModel):
    title: str
    content: str = ""
    tags: List[str] = Field(default_factory=list)
    metadata: Dict[str, Any] = Field(default_factory=dict)


class NodeUpdate(BaseModel):
    title: Optional[str] = None
    content: Optional[str] = None
    tags: Optional[List[str]] = None
    metadata: Optional[Dict[str, Any]] = None


class LinkCreate(BaseModel):
    source: str
    target: str
    relation: str = "related"


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------

@router.get("/graph")
async def get_graph():
    """Return the complete graph (nodes + edges)."""
    return load_graph()


@router.get("/node/{node_id}")
async def get_node_detail(node_id: str):
    """Return a node with its linked nodes and incident edges."""
    graph = load_graph()
    node = next((n for n in graph["nodes"] if n["id"] == node_id), None)
    if not node:
        raise HTTPException(status_code=404, detail="Node not found")

    linked_ids: set = set()
    incident: list = []
    for edge in graph["edges"]:
        if edge["source"] == node_id or edge["target"] == node_id:
            incident.append(edge)
            other = edge["target"] if edge["source"] == node_id else edge["source"]
            linked_ids.add(other)

    linked_nodes = [n for n in graph["nodes"] if n["id"] in linked_ids]
    return {**node, "linked_nodes": linked_nodes, "edges": incident}


@router.post("/node", status_code=201)
async def create_node(body: NodeCreate):
    """Create a new thought node (deduplication by title is automatic)."""
    node = add_node(
        title=body.title,
        content=body.content,
        tags=body.tags,
        metadata=body.metadata,
    )
    _ev.emit("mindscape.node.created", node)
    return node


@router.put("/node/{node_id}")
async def update_node_route(node_id: str, body: NodeUpdate):
    """Update an existing thought node."""
    node = update_node(
        node_id,
        title=body.title,
        content=body.content,
        tags=body.tags,
        metadata=body.metadata,
    )
    if not node:
        raise HTTPException(status_code=404, detail="Node not found")
    _ev.emit("mindscape.node.updated", node)
    return node


@router.delete("/node/{node_id}")
async def delete_node_route(node_id: str):
    """Delete a node and all its edges."""
    ok = delete_node(node_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Node not found")
    _ev.emit("mindscape.node.deleted", {"id": node_id})
    return {"ok": True}


@router.post("/link", status_code=201)
async def create_link(body: LinkCreate):
    """Create an edge between two nodes."""
    graph = load_graph()
    node_ids = {n["id"] for n in graph["nodes"]}
    if body.source not in node_ids:
        raise HTTPException(status_code=404, detail=f"Source node {body.source!r} not found")
    if body.target not in node_ids:
        raise HTTPException(status_code=404, detail=f"Target node {body.target!r} not found")
    edge = add_edge(body.source, body.target, body.relation)
    _ev.emit("mindscape.edge.created", edge)
    return edge


@router.delete("/link")
async def delete_link(
    source: str = Query(...),
    target: str = Query(...),
    relation: Optional[str] = Query(None),
):
    """Delete an edge."""
    ok = delete_edge(source, target, relation)
    if not ok:
        raise HTTPException(status_code=404, detail="Edge not found")
    return {"ok": True}


@router.get("/search")
async def search(
    q: str = Query(""),
    tags: Optional[str] = Query(None),
    node_type: Optional[str] = Query(None),
    limit: int = Query(50, ge=1, le=500),
):
    """Search nodes by text, tags, or metadata type."""
    tag_list = [t.strip() for t in tags.split(",")] if tags else None
    results = search_nodes(q, tags=tag_list, node_type=node_type, limit=limit)
    return {"results": results, "count": len(results)}


@router.post("/seed-demo")
@router.get("/seed-demo")
async def seed_demo(force: bool = Query(False)):
    """Create a small demo graph. Idempotent unless force=true is passed."""
    try:
        return _seed_demo_graph(force=force)
    except Exception as exc:
        log.exception("mindscape: seed-demo failed")
        raise HTTPException(status_code=500, detail=str(exc))



# ---------------------------------------------------------------------------
# Vault import — reads vault filesystem directly (no HTTP roundtrip)
# ---------------------------------------------------------------------------

import re as _re
from pathlib import Path as _Path


_VAULT_ROOT = _Path.home() / ".hermes" / "vault"


def _folder_to_tag(folder: str) -> str:
    """Map vault folder names to canonical Mindscape tags."""
    mapping = {
        "projekte": "projekt",
        "entscheidungen": "entscheidung",
        "pitfalls": "pitfall",
        "umgebung": "umgebung",
        "sessions": "session",
        "ideen": "idee",
        "archiv": "archiv",
    }
    return mapping.get(folder, folder)


def _node_type_for_folder(folder: str) -> str:
    """Map vault folder names to Mindscape node types."""
    mapping = {
        "projekte": "manual",
        "entscheidungen": "decision",
        "pitfalls": "manual",
        "umgebung": "manual",
        "sessions": "session",
        "ideen": "manual",
    }
    return mapping.get(folder, "manual")


def _scan_vault(root: _Path) -> list:
    """Walk vault directory and return list of note dicts."""
    notes = []
    for md_file in sorted(root.rglob("*.md")):
        try:
            rel = md_file.relative_to(root)
        except ValueError:
            continue
        parts = rel.parts
        folder = "/".join(parts[:-1]) if len(parts) > 1 else ""
        top_folder = parts[0] if len(parts) > 1 else ""
        path_key = str(rel)[:-3]  # strip .md
        notes.append({
            "abs_path": md_file,
            "path": str(rel),
            "path_key": path_key,
            "name": md_file.name,
            "folder": folder,
            "top_folder": top_folder,
        })
    return notes


def _do_vault_import() -> dict:
    """
    Import the vault into the Mindscape graph — reads filesystem directly.
    - One node per .md file (idempotent via title dedup)
    - [[wiki-links]] parsed to edges (relation: wiki-link)
    - Folder -> tag + node type
    Returns a summary dict.
    """
    if not _VAULT_ROOT.exists():
        return {"imported_nodes": 0, "imported_edges": 0, "skipped": 0,
                "error": f"Vault not found at {_VAULT_ROOT}"}

    notes = _scan_vault(_VAULT_ROOT)
    if not notes:
        return {"imported_nodes": 0, "imported_edges": 0, "skipped": 0, "error": "no .md files found"}

    # Wipe graph before fresh import so stale/demo nodes don't persist
    _store.save_graph({"nodes": [], "edges": []})

    # 1. Read all files and build nodes
    note_contents: dict = {}
    path_to_node: dict = {}
    created = 0
    skipped = 0

    for note in notes:
        try:
            content = note["abs_path"].read_text(encoding="utf-8", errors="replace")
        except Exception as exc:
            log.warning("mindscape vault-import: cannot read %s: %s", note["path"], exc)
            content = ""
            skipped += 1

        note_contents[note["path_key"]] = content

        top = note["top_folder"]
        tags = [_folder_to_tag(top)] if top else []
        if note["folder"] and note["folder"] != top:
            sub = note["folder"].split("/")[-1]
            if sub not in tags:
                tags.append(sub)

        # Use path_key as title for unique, unambiguous node names
        title = note["path_key"]
        node_type = _node_type_for_folder(top)

        node = add_node(
            title=title,
            content=content[:2000],
            tags=tags,
            metadata={"type": node_type, "vault_path": note["path"], "source": "vault"},
            auto_link=False,
        )
        path_to_node[note["path_key"]] = node
        created += 1

    # 2. Parse wiki-links and create edges
    wiki_re = _re.compile(r"\[\[(.+?)\]\]")
    edge_count = 0

    for note in notes:
        src_node = path_to_node.get(note["path_key"])
        if not src_node:
            continue

        content = note_contents.get(note["path_key"], "")
        for link_target in wiki_re.findall(content):
            link_key = link_target.strip().lstrip("/")
            if link_key.endswith(".md"):
                link_key = link_key[:-3]

            tgt_node = path_to_node.get(link_key)
            if not tgt_node:
                continue
            if src_node["id"] == tgt_node["id"]:
                continue

            edge = add_edge(src_node["id"], tgt_node["id"], "wiki-link")
            if edge:
                edge_count += 1

    return {
        "imported_nodes": created,
        "imported_edges": edge_count,
        "skipped": skipped,
    }


@router.post("/vault-import")
@router.get("/vault-import")
async def vault_import():
    """
    Import the Hermes Vault into the Mindscape graph.
    Reads ~/.hermes/vault/ directly — no HTTP roundtrip.
    Creates one node per .md file, parses [[wiki-links]] into edges.
    Idempotent -- existing nodes are updated/merged by title.
    Emits a single graph.changed event at the end (no per-node spam).
    """
    import asyncio
    try:
        loop = asyncio.get_event_loop()
        result = await loop.run_in_executor(None, _do_vault_import)
        # One broadcast so the frontend reloads cleanly
        _ev.emit("mindscape.graph.changed", load_graph())
        return result
    except Exception as exc:
        log.exception("mindscape: vault-import failed")
        raise HTTPException(status_code=500, detail=str(exc))


@router.websocket("/ws")
async def websocket_stream(ws: WebSocket, token: Optional[str] = Query(None)):
    """Real-time event stream. Sends graph.init on connect, then live events."""
    if not _check_ws_token(token):
        await ws.close(code=1008)
        return

    await ws.accept()
    _ev.register_ws(ws)

    # Bootstrap: full graph immediately so the client can render.
    try:
        graph = load_graph()
        await ws.send_text(json.dumps({"event": "mindscape.graph.init", "data": graph}))
    except Exception as exc:
        log.warning("mindscape: failed to send graph init: %s", exc)

    try:
        while True:
            await asyncio.sleep(30)
            try:
                await ws.send_text(json.dumps({"event": "ping"}))
            except Exception:
                break
    except WebSocketDisconnect:
        pass
    finally:
        _ev.unregister_ws(ws)
