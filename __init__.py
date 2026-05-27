from .tools.graph_tools import (
    create_thought_node,
    link_nodes,
    query_graph,
    update_thought_node,
    delete_thought_node,
)
from .hooks.graph_hooks import (
    on_post_tool_call,
    on_post_llm_call,
    on_session_start,
    on_subagent_stop,
)


def register(ctx):
    ctx.register_tool(
        name="create_thought_node",
        toolset="mindscape",
        schema={
            "name": "create_thought_node",
            "description": "Create a thought node in the cognitive graph.",
            "parameters": {
                "type": "object",
                "properties": {
                    "title": {"type": "string"},
                    "content": {"type": "string"},
                    "tags": {"type": "array", "items": {"type": "string"}},
                    "metadata": {"type": "object"},
                },
                "required": ["title"],
            },
        },
        handler=create_thought_node,
        description="Create a thought node.",
    )

    ctx.register_tool(
        name="link_nodes",
        toolset="mindscape",
        schema={
            "name": "link_nodes",
            "description": "Link two nodes together in the knowledge graph.",
            "parameters": {
                "type": "object",
                "properties": {
                    "source": {"type": "string", "description": "Source node ID"},
                    "target": {"type": "string", "description": "Target node ID"},
                    "relation": {"type": "string", "description": "Relationship label"},
                },
                "required": ["source", "target"],
            },
        },
        handler=link_nodes,
        description="Link graph nodes.",
    )

    ctx.register_tool(
        name="query_graph",
        toolset="mindscape",
        schema={
            "name": "query_graph",
            "description": "Search the knowledge graph by text, tags, or type.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string"},
                    "tags": {"type": "array", "items": {"type": "string"}},
                    "limit": {"type": "integer", "default": 50},
                },
                "required": [],
            },
        },
        handler=query_graph,
        description="Search graph memory.",
    )

    ctx.register_tool(
        name="update_thought_node",
        toolset="mindscape",
        schema={
            "name": "update_thought_node",
            "description": "Update an existing thought node by ID.",
            "parameters": {
                "type": "object",
                "properties": {
                    "node_id": {"type": "string"},
                    "title": {"type": "string"},
                    "content": {"type": "string"},
                    "tags": {"type": "array", "items": {"type": "string"}},
                    "metadata": {"type": "object"},
                },
                "required": ["node_id"],
            },
        },
        handler=update_thought_node,
        description="Update a thought node.",
    )

    ctx.register_tool(
        name="delete_thought_node",
        toolset="mindscape",
        schema={
            "name": "delete_thought_node",
            "description": "Delete a thought node and its edges by ID.",
            "parameters": {
                "type": "object",
                "properties": {
                    "node_id": {"type": "string"},
                },
                "required": ["node_id"],
            },
        },
        handler=delete_thought_node,
        description="Delete a thought node.",
    )

    # Hook registration is defensive — some hook names may not exist in older
    # Hermes versions; we skip silently rather than crash the whole plugin.
    for hook_name, fn in (
        ("post_tool_call", on_post_tool_call),
        ("post_llm_call", on_post_llm_call),
        ("on_session_start", on_session_start),
        ("session_start", on_session_start),
        ("subagent_stop", on_subagent_stop),
    ):
        try:
            ctx.register_hook(hook_name, fn)
        except Exception:
            pass
