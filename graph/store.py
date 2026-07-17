"""Mindscape graph storage — simple JSON-backed graph with safe load/save."""

from pathlib import Path
import json
import logging
import uuid
import threading
from datetime import datetime

log = logging.getLogger(__name__)

BASE = Path.home() / ".hermes" / "mindscape"
BASE.mkdir(parents=True, exist_ok=True)

GRAPH_FILE = BASE / "graph.json"
_lock = threading.Lock()

_EMPTY_GRAPH = {"nodes": [], "edges": []}


def _now() -> str:
    return datetime.utcnow().isoformat()


def _write(graph: dict) -> None:
    GRAPH_FILE.write_text(json.dumps(graph, indent=2, ensure_ascii=False))


def safe_load_graph() -> dict:
    """Load graph.json. Returns an empty graph if missing or malformed."""
    if not GRAPH_FILE.exists():
        _write(_EMPTY_GRAPH)
        return {"nodes": [], "edges": []}
    try:
        raw = GRAPH_FILE.read_text()
        if not raw.strip():
            return {"nodes": [], "edges": []}
        data = json.loads(raw)
        if not isinstance(data, dict):
            raise ValueError("graph.json root is not an object")
        nodes = data.get("nodes") or []
        edges = data.get("edges") or []
        if not isinstance(nodes, list) or not isinstance(edges, list):
            raise ValueError("graph.json nodes/edges are not lists")
        return {"nodes": nodes, "edges": edges}
    except Exception as exc:
        log.warning("mindscape: graph.json malformed (%s); recovering with empty graph", exc)
        try:
            backup = GRAPH_FILE.with_suffix(".broken.json")
            backup.write_text(GRAPH_FILE.read_text())
        except Exception:
            pass
        _write(_EMPTY_GRAPH)
        return {"nodes": [], "edges": []}


def load_graph() -> dict:
    """Backward-compatible wrapper."""
    return safe_load_graph()


def save_graph(graph: dict) -> None:
    _write(graph)


def _truncate(value, limit: int = 4000):
    if isinstance(value, str) and len(value) > limit:
        return value[:limit] + "…"
    return value


def add_node(title, content="", tags=None, metadata=None, auto_link=True):
    title = (title or "").strip() or "Untitled"
    content = _truncate(content or "")
    tags = list(dict.fromkeys(tags or []))  # dedup, preserve order
    metadata = dict(metadata or {})

    with _lock:
        graph = safe_load_graph()

        # Dedup by title (case-insensitive)
        for node in graph["nodes"]:
            if node.get("title", "").lower() == title.lower():
                # Lightly merge: refresh updated_at, merge tags, keep newest content
                changed = False
                existing_tags = list(node.get("tags") or [])
                merged_tags = existing_tags[:]
                for t in tags:
                    if t not in merged_tags:
                        merged_tags.append(t)
                        changed = True
                if merged_tags != existing_tags:
                    node["tags"] = merged_tags
                for k, v in metadata.items():
                    if node.setdefault("metadata", {}).get(k) != v:
                        node["metadata"][k] = v
                        changed = True
                if content and node.get("content") != content:
                    node["content"] = content
                    changed = True
                if changed:
                    node["updated_at"] = _now()
                    save_graph(graph)
                return node

        node = {
            "id": str(uuid.uuid4()),
            "title": title,
            "content": content,
            "tags": tags,
            "metadata": metadata,
            "created_at": _now(),
            "updated_at": _now(),
        }
        if "importance" in metadata:
            node["importance"] = metadata.get("importance")
        if "confidence" in metadata:
            node["confidence"] = metadata.get("confidence")
        graph["nodes"].append(node)

        # Auto-link nodes that share at least one tag (skipped when auto_link=False)
        if auto_link:
            new_tags = set(node["tags"])
            if new_tags:
                for existing in graph["nodes"][:-1]:
                    shared = new_tags & set(existing.get("tags", []))
                    if not shared:
                        continue
                    if _edge_exists(graph["edges"], node["id"], existing["id"], "shared-tag"):
                        continue
                    graph["edges"].append({
                        "source": node["id"],
                        "target": existing["id"],
                        "relation": "shared-tag",
                    })

        save_graph(graph)
        return node


def update_node(node_id, title=None, content=None, tags=None, metadata=None):
    with _lock:
        graph = safe_load_graph()
        for node in graph["nodes"]:
            if node["id"] == node_id:
                if title is not None:
                    node["title"] = title
                if content is not None:
                    node["content"] = _truncate(content)
                if tags is not None:
                    node["tags"] = list(dict.fromkeys(tags))
                if metadata is not None:
                    node["metadata"] = metadata
                    if "importance" in metadata:
                        node["importance"] = metadata["importance"]
                    if "confidence" in metadata:
                        node["confidence"] = metadata["confidence"]
                node["updated_at"] = _now()
                save_graph(graph)
                return node
        return None


def delete_node(node_id):
    with _lock:
        graph = safe_load_graph()
        before = len(graph["nodes"])
        graph["nodes"] = [n for n in graph["nodes"] if n["id"] != node_id]
        graph["edges"] = [
            e for e in graph["edges"]
            if e["source"] != node_id and e["target"] != node_id
        ]
        if len(graph["nodes"]) < before:
            save_graph(graph)
            return True
        return False


def get_node(node_id):
    graph = safe_load_graph()
    return next((n for n in graph["nodes"] if n["id"] == node_id), None)


def _edge_exists(edges, source, target, relation):
    for e in edges:
        if e.get("relation") != relation:
            continue
        if (e["source"] == source and e["target"] == target) or \
           (e["source"] == target and e["target"] == source and relation == "shared-tag"):
            return True
    return False


def add_edge(source, target, relation="related"):
    with _lock:
        graph = safe_load_graph()

        node_ids = {n["id"] for n in graph["nodes"]}
        if source not in node_ids or target not in node_ids:
            return None

        for edge in graph["edges"]:
            if (
                edge["source"] == source
                and edge["target"] == target
                and edge.get("relation") == relation
            ):
                return edge
            if (
                relation == "shared-tag"
                and edge.get("relation") == "shared-tag"
                and edge["source"] == target
                and edge["target"] == source
            ):
                return edge

        edge = {"source": source, "target": target, "relation": relation}
        graph["edges"].append(edge)
        save_graph(graph)
        return edge


def delete_edge(source, target, relation=None):
    with _lock:
        graph = safe_load_graph()
        before = len(graph["edges"])
        if relation:
            graph["edges"] = [
                e for e in graph["edges"]
                if not (
                    e["source"] == source
                    and e["target"] == target
                    and e.get("relation") == relation
                )
            ]
        else:
            graph["edges"] = [
                e for e in graph["edges"]
                if not (e["source"] == source and e["target"] == target)
            ]
        if len(graph["edges"]) < before:
            save_graph(graph)
            return True
        return False


def search_nodes(query="", tags=None, node_type=None, limit=50):
    """Search by title/content/tags/metadata.type."""
    graph = safe_load_graph()
    q = (query or "").lower().strip()
    results = []

    for node in graph["nodes"]:
        if q:
            in_title = q in node.get("title", "").lower()
            in_content = q in (node.get("content") or "").lower()
            in_tags = any(q in (t or "").lower() for t in node.get("tags", []))
            if not (in_title or in_content or in_tags):
                continue
        if tags:
            node_tags = set(node.get("tags", []))
            if not set(tags) & node_tags:
                continue
        if node_type:
            if node.get("metadata", {}).get("type") != node_type:
                continue
        results.append(node)
        if len(results) >= limit:
            break

    return results
