import json
from ..graph.store import add_node, update_node, delete_node, add_edge, search_nodes
from ..graph import events as ev


def create_thought_node(params, **kwargs):
    del kwargs
    node = add_node(
        title=params["title"],
        content=params.get("content", ""),
        tags=params.get("tags", []),
        metadata=params.get("metadata", {}),
    )
    ev.emit("mindscape.node.created", node)
    return json.dumps({"success": True, "node": node})


def link_nodes(params, **kwargs):
    del kwargs
    edge = add_edge(
        source=params["source"],
        target=params["target"],
        relation=params.get("relation", "related"),
    )
    ev.emit("mindscape.edge.created", edge)
    return json.dumps({"success": True, "edge": edge})


def query_graph(params, **kwargs):
    del kwargs
    matches = search_nodes(
        query=params.get("query", ""),
        tags=params.get("tags"),
        limit=params.get("limit", 50),
    )
    return json.dumps({"success": True, "matches": matches})


def update_thought_node(params, **kwargs):
    del kwargs
    node = update_node(
        node_id=params["node_id"],
        title=params.get("title"),
        content=params.get("content"),
        tags=params.get("tags"),
        metadata=params.get("metadata"),
    )
    if not node:
        return json.dumps({"success": False, "error": "Node not found"})
    ev.emit("mindscape.node.updated", node)
    return json.dumps({"success": True, "node": node})


def delete_thought_node(params, **kwargs):
    del kwargs
    ok = delete_node(params["node_id"])
    if ok:
        ev.emit("mindscape.node.deleted", {"id": params["node_id"]})
    return json.dumps({"success": ok})
