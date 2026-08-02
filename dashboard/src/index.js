/**
 * Mindscape — Interactive Knowledge Graph Dashboard Plugin v2.1
 * Pre-compiled bundle using window.__HERMES_PLUGIN_SDK__
 *
 * Views: Graph (force-directed SVG) | Timeline | Clusters | Search
 * Features: typed nodes, agent cognition inspector, live WebSocket updates,
 *           tag/type/depth filters, seed-demo bootstrap, polished readability.
 */
(function () {
  "use strict";

  // -------------------------------------------------------------------------
  // SDK bindings
  // -------------------------------------------------------------------------
  const sdk = window.__HERMES_PLUGIN_SDK__;
  if (!sdk) {
    console.error("[mindscape] __HERMES_PLUGIN_SDK__ not available");
    return;
  }
  const React = sdk.React;
  const { useState, useEffect, useCallback, useRef, useMemo } = sdk.hooks;
  const h = React.createElement;
  const API = "/api/plugins/mindscape";

  // -------------------------------------------------------------------------
  // Node-type semantics
  // -------------------------------------------------------------------------
  const NODE_TYPES = {
    reasoning: { label: "Reasoning", color: "#38bdf8" },
    "tool-call": { label: "Tool Call", color: "#f59e0b" },
    memory: { label: "Memory", color: "#a78bfa" },
    decision: { label: "Decision", color: "#22c55e" },
    session: { label: "Session", color: "#14b8a6" },
    error: { label: "Error", color: "#ef4444" },
    manual: { label: "Manual", color: "#94a3b8" },
  };
  const DEFAULT_TYPE_COLOR = "#6b7280";
  const TYPE_TAG_MAP = {
    reasoning: "reasoning",
    "tool-call": "tool-call",
    memory: "memory",
    decision: "decision",
    session: "session",
    error: "error",
    manual: "manual",
  };

  function determineNodeType(node) {
    if (!node) return "manual";
    const t = (node.metadata || {}).type;
    if (t && NODE_TYPES[t]) return t;
    for (const tag of node.tags || []) {
      if (TYPE_TAG_MAP[tag]) return TYPE_TAG_MAP[tag];
    }
    return "manual";
  }

  function nodeColor(node, isSelected) {
    if (isSelected) return "#6366f1";
    const t = determineNodeType(node);
    return (NODE_TYPES[t] && NODE_TYPES[t].color) || DEFAULT_TYPE_COLOR;
  }

  function nodeClass(node) {
    return "ms-node ms-node-type-" + determineNodeType(node);
  }

  // -------------------------------------------------------------------------
  // Fetch helpers
  // -------------------------------------------------------------------------
  async function apiFetch(path, opts = {}) {
    const token = window.__HERMES_SESSION_TOKEN__ || "";
    const res = await fetch(API + path, {
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        ...opts.headers,
      },
      ...opts,
    });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  }

  function postJSON(path, body) {
    return apiFetch(path, {
      method: "POST",
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  function putJSON(path, body) {
    return apiFetch(path, { method: "PUT", body: JSON.stringify(body) });
  }

  function delFetch(path) {
    return apiFetch(path, { method: "DELETE" });
  }

  // -------------------------------------------------------------------------
  // Force-directed layout (pure JS, no D3 dependency)
  // -------------------------------------------------------------------------
  function createForceLayout(nodes, edges, width, height) {
    // Slightly more spacious layout — better label readability.
    const NODE_REPULSION = 4600;
    const SPRING_LENGTH = 150;
    const SPRING_K = 0.035;
    const GRAVITY = 0.018;
    const DAMPING = 0.86;
    const MIN_DIST = 1;

    const cx = width / 2,
      cy = height / 2;
    const state = {};
    for (const n of nodes) {
      if (!state[n.id]) {
        state[n.id] = {
          x: cx + (Math.random() - 0.5) * Math.min(width, height) * 0.6,
          y: cy + (Math.random() - 0.5) * Math.min(width, height) * 0.6,
          vx: 0,
          vy: 0,
        };
      }
    }

    function tick(prevPositions) {
      const pos = {};
      for (const n of nodes) {
        const p = prevPositions[n.id] || state[n.id];
        pos[n.id] = { x: p.x, y: p.y, vx: p.vx, vy: p.vy };
      }

      const ids = nodes.map((n) => n.id);
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          const a = pos[ids[i]],
            b = pos[ids[j]];
          const dx = b.x - a.x,
            dy = b.y - a.y;
          const dist = Math.max(Math.sqrt(dx * dx + dy * dy), MIN_DIST);
          const force = NODE_REPULSION / (dist * dist);
          const fx = (dx / dist) * force,
            fy = (dy / dist) * force;
          a.vx -= fx;
          a.vy -= fy;
          b.vx += fx;
          b.vy += fy;
        }
      }

      for (const e of edges) {
        const a = pos[e.source],
          b = pos[e.target];
        if (!a || !b) continue;
        const dx = b.x - a.x,
          dy = b.y - a.y;
        const dist = Math.max(Math.sqrt(dx * dx + dy * dy), MIN_DIST);
        const stretch = dist - SPRING_LENGTH;
        const force = SPRING_K * stretch;
        const fx = (dx / dist) * force,
          fy = (dy / dist) * force;
        a.vx += fx;
        a.vy += fy;
        b.vx -= fx;
        b.vy -= fy;
      }

      for (const id of ids) {
        const p = pos[id];
        p.vx += (cx - p.x) * GRAVITY;
        p.vy += (cy - p.y) * GRAVITY;
      }

      for (const id of ids) {
        const p = pos[id];
        p.vx *= DAMPING;
        p.vy *= DAMPING;
        p.x += p.vx;
        p.y += p.vy;
      }

      return pos;
    }

    return { tick, initial: state };
  }

  // -------------------------------------------------------------------------
  // useGraph — loads graph, manages live WS updates
  // -------------------------------------------------------------------------
  function useGraph() {
    const [graph, setGraph] = useState({ nodes: [], edges: [] });
    const [loading, setLoading] = useState(true);
    const [wsStatus, setWsStatus] = useState("disconnected");
    const wsRef = useRef(null);

    const load = useCallback(() => {
      apiFetch("/graph")
        .then((g) => {
          setGraph(g || { nodes: [], edges: [] });
          setLoading(false);
        })
        .catch(() => setLoading(false));
    }, []);

    useEffect(() => {
      load();
    }, [load]);

    useEffect(() => {
      const token = window.__HERMES_SESSION_TOKEN__ || "";
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      const url = `${proto}//${
        location.host
      }${API}/ws?token=${encodeURIComponent(token)}`;

      let ws;
      let dead = false;
      let retryTimer = null;

      function connect() {
        if (dead) return;
        try {
          ws = new WebSocket(url);
        } catch (err) {
          setWsStatus("disconnected");
          retryTimer = setTimeout(connect, 5000);
          return;
        }
        wsRef.current = ws;
        setWsStatus("connecting");

        ws.onopen = () => setWsStatus("connected");
        ws.onclose = () => {
          setWsStatus("disconnected");
          if (!dead) retryTimer = setTimeout(connect, 5000);
        };
        ws.onerror = () => {
          try {
            ws.close();
          } catch {}
        };
        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data);
            if (msg.event === "mindscape.graph.init" || msg.event === "mindscape.graph.changed") {
              setGraph(msg.data || { nodes: [], edges: [] });
            } else if (msg.event === "mindscape.node.created") {
              setGraph((g) => {
                if (g.nodes.find((n) => n.id === msg.data.id)) return g;
                return { ...g, nodes: [...g.nodes, msg.data] };
              });
            } else if (msg.event === "mindscape.node.updated") {
              setGraph((g) => ({
                ...g,
                nodes: g.nodes.map((n) =>
                  n.id === msg.data.id ? msg.data : n
                ),
              }));
            } else if (msg.event === "mindscape.node.deleted") {
              setGraph((g) => ({
                nodes: g.nodes.filter((n) => n.id !== msg.data.id),
                edges: g.edges.filter(
                  (e) => e.source !== msg.data.id && e.target !== msg.data.id
                ),
              }));
            } else if (msg.event === "mindscape.edge.created") {
              setGraph((g) => {
                const dup = g.edges.find(
                  (e) =>
                    e.source === msg.data.source &&
                    e.target === msg.data.target &&
                    e.relation === msg.data.relation
                );
                if (dup) return g;
                return { ...g, edges: [...g.edges, msg.data] };
              });
            }
          } catch {
            /* ignore */
          }
        };
      }

      connect();
      return () => {
        dead = true;
        clearTimeout(retryTimer);
        if (ws) {
          try {
            ws.close();
          } catch {}
        }
      };
    }, []);

    return { graph, setGraph, loading, wsStatus, reload: load };
  }

  // -------------------------------------------------------------------------
  // NodeTooltip
  // -------------------------------------------------------------------------
  function NodeTooltip({ node, x, y }) {
    if (!node) return null;
    const type = determineNodeType(node);
    const typeInfo = NODE_TYPES[type];
    const style = {
      position: "absolute",
      left: x + 14 + "px",
      top: y - 8 + "px",
      pointerEvents: "none",
      zIndex: 50,
    };
    return h(
      "div",
      { className: "ms-tooltip", style },
      typeInfo &&
        h(
          "div",
          {
            className: "ms-tooltip-type",
            style: {
              color: typeInfo.color,
              borderColor: typeInfo.color + "55",
            },
          },
          typeInfo.label
        ),
      h("div", { className: "ms-tooltip-title" }, node.title),
      node.content &&
        h(
          "div",
          { className: "ms-tooltip-content" },
          node.content.slice(0, 140) + (node.content.length > 140 ? "…" : "")
        ),
      node.tags &&
        node.tags.length > 0 &&
        h(
          "div",
          { className: "ms-tooltip-tags" },
          ...node.tags
            .slice(0, 6)
            .map((t) => h("span", { key: t, className: "ms-tooltip-tag" }, t))
        )
    );
  }

  // -------------------------------------------------------------------------
  // GraphCanvas — SVG force-directed graph with pan/zoom
  // -------------------------------------------------------------------------
  function GraphCanvas({
    graphKey,
    nodes,
    edges,
    selectedNodeId,
    onSelect,
    filterDepth,
  }) {
    const svgRef = useRef(null);
    const [positions, setPositions] = useState({});
    const [tooltip, setTooltip] = useState(null);
    const [hoverId, setHoverId] = useState(null);
    const [transform, setTransform] = useState({ x: 0, y: 0, scale: 1 });
    const dragRef = useRef(null);
    const layoutRef = useRef(null);
    const animRef = useRef(null);

    useEffect(() => {
      if (nodes.length === 0) return;
      const svg = svgRef.current;
      if (!svg) return;
      const svgRect = svg.getBoundingClientRect();
      const w = svgRect.width || svg.clientWidth || window.innerWidth * 0.72;
      const hH = svgRect.height || svg.clientHeight || window.innerHeight * 0.8;

      layoutRef.current = createForceLayout(nodes, edges, w, hH);
      let currentPos = { ...layoutRef.current.initial };
      setPositions({ ...currentPos });

      let frame = 0;
      const MAX_FRAMES = 180;

      function autoFit(posMap) {
        const svgEl = svgRef.current;
        if (!svgEl) return;
        const r = svgEl.getBoundingClientRect();
        const sw = r.width || svgEl.clientWidth || 900;
        const sh = r.height || svgEl.clientHeight || 600;
        const allPos = nodes.map((n) => posMap[n.id]).filter(Boolean);
        if (!allPos.length) return;
        const pad = 90;
        const minX = Math.min(...allPos.map((p) => p.x)) - pad;
        const maxX = Math.max(...allPos.map((p) => p.x)) + pad;
        const minY = Math.min(...allPos.map((p) => p.y)) - pad;
        const maxY = Math.max(...allPos.map((p) => p.y)) + pad;
        const s = Math.min(sw / (maxX - minX), sh / (maxY - minY), 2.5);
        setTransform({
          scale: s,
          x: (sw - (maxX + minX) * s) / 2,
          y: (sh - (maxY + minY) * s) / 2,
        });
      }

      function animate() {
        if (frame >= MAX_FRAMES) {
          autoFit(currentPos);
          return;
        }
        currentPos = layoutRef.current.tick(currentPos);
        setPositions({ ...currentPos });
        frame++;
        animRef.current = requestAnimationFrame(animate);
      }

      cancelAnimationFrame(animRef.current);
      animRef.current = requestAnimationFrame(animate);
      return () => cancelAnimationFrame(animRef.current);
    }, [graphKey, nodes.map((n) => n.id).join(","), edges.length]);

    function onWheel(e) {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      setTransform((t) => ({
        ...t,
        scale: Math.max(0.1, Math.min(10, t.scale * factor)),
      }));
    }

    function onSvgMouseDown(e) {
      if (e.target === svgRef.current || e.target.tagName === "rect") {
        dragRef.current = {
          type: "pan",
          startX: e.clientX - transform.x,
          startY: e.clientY - transform.y,
        };
      }
    }

    function onMouseMove(e) {
      const drag = dragRef.current;
      if (!drag) return;
      if (drag.type === "pan") {
        const sx = drag.startX,
          sy = drag.startY;
        setTransform((t) => ({ ...t, x: e.clientX - sx, y: e.clientY - sy }));
      } else if (drag.type === "node") {
        const svg = svgRef.current;
        if (!svg) return;
        const rect = svg.getBoundingClientRect();
        const nx = (e.clientX - rect.left - transform.x) / transform.scale;
        const ny = (e.clientY - rect.top - transform.y) / transform.scale;
        const nid = drag.nodeId;
        setPositions((p) => ({
          ...p,
          [nid]: { ...p[nid], x: nx, y: ny, vx: 0, vy: 0 },
        }));
      }
    }

    function onMouseUp() {
      dragRef.current = null;
    }

    function onNodeMouseDown(e, nodeId) {
      e.stopPropagation();
      dragRef.current = { type: "node", nodeId };
    }

    function onNodeClick(e, node) {
      e.stopPropagation();
      if (dragRef.current && dragRef.current.type === "node") {
        dragRef.current = null;
        return;
      }
      onSelect(node);
    }

    function onNodeMouseEnter(e, node) {
      const svg = svgRef.current;
      const rect = svg.getBoundingClientRect();
      const pos = positions[node.id];
      if (!pos) return;
      const sx = pos.x * transform.scale + transform.x;
      const sy = pos.y * transform.scale + transform.y;
      setTooltip({ node, x: sx, y: sy });
      setHoverId(node.id);
    }

    function onNodeMouseLeave() {
      setTooltip(null);
      setHoverId(null);
    }

    const visibleIds = useMemo(() => {
      if (!selectedNodeId || filterDepth >= 10)
        return new Set(nodes.map((n) => n.id));
      const visited = new Set();
      const queue = [selectedNodeId];
      visited.add(selectedNodeId);
      for (let depth = 0; depth < filterDepth; depth++) {

        const next = [];
        for (const id of queue) {
          for (const e of edges) {
            if (e.source === id && !visited.has(e.target)) {
              visited.add(e.target);
              next.push(e.target);
            }
            if (e.target === id && !visited.has(e.source)) {
              visited.add(e.source);
              next.push(e.source);
            }
          }
        }
        queue.length = 0;
        queue.push(...next);
      }
      return visited;
    }, [selectedNodeId, filterDepth, nodes, edges]);

    const visibleNodes = nodes.filter((n) => visibleIds.has(n.id));
    const visibleEdges = edges.filter(
      (e) => visibleIds.has(e.source) && visibleIds.has(e.target)
    );

    function fitView() {
      const visPos = visibleNodes.map((n) => positions[n.id]).filter(Boolean);
      const svgEl = svgRef.current;
      if (!svgEl || visPos.length === 0) return;
      const svgRect = svgEl.getBoundingClientRect();
      const svgW = svgRect.width || 900;
      const svgH = svgRect.height || 600;
      const pad = 70;
      const minX = Math.min(...visPos.map((p) => p.x)) - pad;
      const maxX = Math.max(...visPos.map((p) => p.x)) + pad;
      const minY = Math.min(...visPos.map((p) => p.y)) - pad;
      const maxY = Math.max(...visPos.map((p) => p.y)) + pad;
      const s = Math.min(svgW / (maxX - minX), svgH / (maxY - minY), 2.5);
      setTransform({
        scale: s,
        x: (svgW - (maxX + minX) * s) / 2,
        y: (svgH - (maxY + minY) * s) / 2,
      });
    }

    function nodeRadius(node) {
      if (node.id === selectedNodeId) return 14;
      if (node.id === hoverId) return 11;
      return 8;
    }

    function truncateLabel(node, maxLen) {
      const t = node.title || "";
      return t.length > maxLen ? t.slice(0, maxLen - 1) + "…" : t;
    }

    return h(
      "div",
      { className: "ms-graph-wrap" },
      h(
        "svg",
        {
          ref: svgRef,
          className: "ms-graph-svg",
          onWheel,
          onMouseDown: onSvgMouseDown,
          onMouseMove,
          onMouseUp,
          onMouseLeave: onMouseUp,
        },
        h("rect", {
          x: 0,
          y: 0,
          width: "100%",
          height: "100%",
          fill: "transparent",
        }),
        h(
          "g",
          {
            transform: `translate(${transform.x},${transform.y}) scale(${transform.scale})`,
          },
          h(
            "g",
            { className: "ms-links" },
            ...visibleEdges
              .map((e, i) => {
                const s = positions[e.source],
                  t = positions[e.target];
                if (!s || !t) return null;
                const incident =
                  selectedNodeId &&
                  (e.source === selectedNodeId || e.target === selectedNodeId);
                return h("line", {
                  key: `${e.source}-${e.target}-${e.relation}-${i}`,
                  className: "ms-link" + (incident ? " is-incident" : ""),
                  x1: s.x,
                  y1: s.y,
                  x2: t.x,
                  y2: t.y,
                  stroke: incident
                    ? "#a5b4fc"
                    : e.relation === "shared-tag"
                    ? "#6366f1"
                    : "#6b7280",
                  strokeWidth: incident
                    ? 1.6
                    : e.relation === "shared-tag"
                    ? 1
                    : 0.9,
                  strokeDasharray:
                    e.relation === "shared-tag" ? "4 3" : undefined,
                });
              })
              .filter(Boolean)
          ),
          h(
            "g",
            { className: "ms-nodes" },
            ...visibleNodes
              .map((node) => {
                const pos = positions[node.id];
                if (!pos) return null;
                const r = nodeRadius(node);
                const isSelected = node.id === selectedNodeId;
                const isHover = node.id === hoverId;
                const showFull = isSelected || isHover;
                const labelMax = showFull ? 36 : 14;
                const fill = nodeColor(node, isSelected);
                const cls =
                  nodeClass(node) +
                  (isSelected ? " is-selected" : "") +
                  (isHover ? " is-hover" : "");
                return h(
                  "g",
                  {
                    key: node.id,
                    className: cls,
                    transform: `translate(${pos.x},${pos.y})`,
                    onMouseDown: (e) => onNodeMouseDown(e, node.id),
                    onClick: (e) => onNodeClick(e, node),
                    onMouseEnter: (e) => onNodeMouseEnter(e, node),
                    onMouseLeave: onNodeMouseLeave,
                  },
                  h("circle", {
                    r,
                    fill,
                    stroke: isSelected ? "#ffffff" : "rgba(255,255,255,0.18)",
                    strokeWidth: isSelected ? 2.5 : 1,
                    opacity: 0.92,
                  }),
                  h(
                    "text",
                    {
                      x: r + 6,
                      y: 0,
                      fill: "currentColor",
                    },
                    truncateLabel(node, labelMax)
                  )
                );
              })
              .filter(Boolean)
          )
        )
      ),
      h(
        NodeTooltip,
        tooltip
          ? { node: tooltip.node, x: tooltip.x, y: tooltip.y }
          : { node: null, x: 0, y: 0 }
      ),
      h(
        "div",
        { className: "ms-graph-controls" },
        h(
          "button",
          {
            className: "ms-graph-ctrl-btn",
            onClick: fitView,
            title: "Fit all nodes",
          },
          "⊡"
        ),
        h(
          "button",
          {
            className: "ms-graph-ctrl-btn",
            onClick: () =>
              setTransform((t) => ({
                ...t,
                scale: Math.min(t.scale * 1.25, 10),
              })),
            title: "Zoom in",
          },
          "+"
        ),
        h(
          "button",
          {
            className: "ms-graph-ctrl-btn",
            onClick: () =>
              setTransform((t) => ({
                ...t,
                scale: Math.max(t.scale * 0.8, 0.1),
              })),
            title: "Zoom out",
          },
          "−"
        ),
        h(
          "button",
          {
            className: "ms-graph-ctrl-btn",
            onClick: () => setTransform({ x: 0, y: 0, scale: 1 }),
            title: "Reset view",
          },
          "⌖"
        )
      ),
      h(
        "div",
        { className: "ms-depth-info" },
        visibleNodes.length + " nodes · " + visibleEdges.length + " edges"
      )
    );
  }

  // -------------------------------------------------------------------------
  // NodeInspector — agent cognition inspector
  // -------------------------------------------------------------------------
  function NodeInspector({
    nodeId,
    graph,
    onClose,
    onNavigate,
    onEdit,
    onDelete,
  }) {
    const node = useMemo(
      () => graph.nodes.find((n) => n.id === nodeId),
      [nodeId, graph]
    );
    const linkedRels = useMemo(() => {
      if (!node) return [];
      const rels = [];
      for (const e of graph.edges) {
        if (e.source === nodeId) {
          rels.push({ id: e.target, rel: e.relation, dir: "→" });
        } else if (e.target === nodeId) {
          rels.push({ id: e.source, rel: e.relation, dir: "←" });
        }
      }
      return rels
        .map((r) => ({
          ...graph.nodes.find((n) => n.id === r.id),
          _rel: r.rel,
          _dir: r.dir,
        }))
        .filter((n) => n && n.id);
    }, [nodeId, graph]);

    if (!node) return null;

    function fmt(iso) {
      if (!iso) return "";
      try {
        return new Date(iso).toLocaleString();
      } catch {
        return iso;
      }
    }

    const type = determineNodeType(node);
    const typeInfo = NODE_TYPES[type];
    const meta = node.metadata || {};
    const headerColor = typeInfo ? typeInfo.color : DEFAULT_TYPE_COLOR;

    // Curated metadata fields shown prominently
    const PROMINENT_FIELDS = [
      "source",
      "tool_name",
      "agent_name",
      "session_id",
    ];
    const NUMERIC_FIELDS = ["confidence", "importance"];

    const prominent = PROMINENT_FIELDS.map((k) =>
      meta[k] != null ? { k, v: meta[k] } : null
    ).filter(Boolean);
    const numeric = NUMERIC_FIELDS.map((k) => {
      const v = meta[k] != null ? meta[k] : node[k];
      return v != null ? { k, v } : null;
    }).filter(Boolean);
    const remainingMeta = Object.entries(meta).filter(
      ([k]) =>
        k !== "type" &&
        !PROMINENT_FIELDS.includes(k) &&
        !NUMERIC_FIELDS.includes(k)
    );

    function renderPercent(value) {
      const num = typeof value === "number" ? value : parseFloat(value);
      if (isNaN(num)) return String(value);
      if (num <= 1) return Math.round(num * 100) + "%";
      return String(value);
    }

    return h(
      "div",
      { className: "ms-inspector" },
      h(
        "div",
        { className: "ms-inspector-header" },
        h(
          "div",
          { style: { flex: 1, minWidth: 0 } },
          h("h3", null, node.title),
          typeInfo &&
            h(
              "span",
              {
                className: "ms-inspector-type-pill",
                style: {
                  background: headerColor + "22",
                  borderColor: headerColor + "55",
                  color: headerColor,
                },
              },
              typeInfo.label
            )
        ),
        h(
          "button",
          { className: "ms-btn ms-btn-icon", onClick: onClose, title: "Close" },
          "✕"
        )
      ),
      h(
        "div",
        { className: "ms-inspector-body" },
        node.content &&
          h(
            "div",
            { className: "ms-inspector-section" },
            h("h4", null, "Content"),
            h("div", { className: "ms-inspector-content" }, node.content)
          ),
        h(
          "div",
          { className: "ms-inspector-section" },
          h("h4", null, "Tags"),
          node.tags && node.tags.length > 0
            ? h(
                "div",
                { className: "ms-tags" },
                ...node.tags.map((t) =>
                  h("span", { key: t, className: "ms-tag" }, t)
                )
              )
            : h("span", { className: "ms-meta" }, "No tags")
        ),
        (prominent.length > 0 ||
          numeric.length > 0 ||
          remainingMeta.length > 0) &&
          h(
            "div",
            { className: "ms-inspector-section" },
            h("h4", null, "Metadata"),
            h(
              "dl",
              { className: "ms-kv-table" },
              ...prominent.flatMap(({ k, v }) => [
                h("dt", { key: "dt-" + k }, k.replace(/_/g, " ")),
                h("dd", { key: "dd-" + k }, String(v)),
              ]),
              ...numeric.flatMap(({ k, v }) => [
                h("dt", { key: "dt-" + k }, k),
                h("dd", { key: "dd-" + k }, renderPercent(v)),
              ]),
              ...remainingMeta.flatMap(([k, v]) => [
                h("dt", { key: "dt-" + k }, k),
                h(
                  "dd",
                  { key: "dd-" + k },
                  typeof v === "object" ? JSON.stringify(v) : String(v)
                ),
              ])
            )
          ),
        h(
          "div",
          { className: "ms-inspector-section" },
          h("h4", null, "Timestamps"),
          h(
            "dl",
            { className: "ms-kv-table" },
            h("dt", null, "Created"),
            h("dd", null, fmt(node.created_at) || "—"),
            h("dt", null, "Updated"),
            h("dd", null, fmt(node.updated_at) || "—")
          )
        ),
        h(
          "div",
          { className: "ms-inspector-section" },
          h("h4", null, "Relations (" + linkedRels.length + ")"),
          linkedRels.length === 0
            ? h("span", { className: "ms-meta" }, "No connections")
            : h(
                "div",
                { className: "ms-linked-list" },
                ...linkedRels.map((ln) =>
                  h(
                    "button",
                    {
                      key: ln.id + "-" + ln._rel + "-" + ln._dir,
                      className: "ms-linked-item",
                      onClick: () => onNavigate(ln.id),
                      title: ln.title,
                    },
                    h("span", { className: "ms-linked-dir" }, ln._dir),
                    h("span", { className: "ms-linked-title" }, ln.title),
                    h(
                      "span",
                      { className: "ms-linked-rel" },
                      ln._rel || "related"
                    )
                  )
                )
              )
        )
      ),
      h(
        "div",
        { className: "ms-inspector-actions" },
        h(
          "button",
          { className: "ms-btn", onClick: () => onEdit(node) },
          "Edit"
        ),
        h(
          "button",
          {
            className: "ms-btn ms-btn-danger",
            onClick: () => onDelete(node.id),
          },
          "Delete"
        )
      )
    );
  }

  // -------------------------------------------------------------------------
  // EditModal
  // -------------------------------------------------------------------------
  function EditModal({ node, onSave, onClose }) {
    const [title, setTitle] = useState(node ? node.title : "");
    const [content, setContent] = useState(node ? node.content || "" : "");
    const [tagsStr, setTagsStr] = useState(
      node ? (node.tags || []).join(", ") : ""
    );
    const [typeStr, setTypeStr] = useState(
      node ? (node.metadata || {}).type || "manual" : "manual"
    );
    const [saving, setSaving] = useState(false);

    async function submit(e) {
      e.preventDefault();
      setSaving(true);
      try {
        await onSave({
          title: title.trim(),
          content,
          tags: tagsStr
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean),
          metadata: Object.assign({}, node ? node.metadata || {} : {}, {
            type: typeStr,
          }),
        });
        onClose();
      } catch {
        setSaving(false);
      }
    }

    return h(
      "div",
      { className: "ms-modal-backdrop", onClick: onClose },
      h(
        "div",
        { className: "ms-modal", onClick: (e) => e.stopPropagation() },
        h("h3", null, node ? "Edit Node" : "New Node"),
        h(
          "form",
          { onSubmit: submit },
          h(
            "div",
            { className: "ms-form-group" },

            h("label", null, "Title *"),
            h("input", {
              className: "ms-form-input",
              value: title,
              onChange: (e) => setTitle(e.target.value),
              required: true,
              autoFocus: true,
            })
          ),
          h(
            "div",
            { className: "ms-form-group" },
            h("label", null, "Type"),
            h(
              "select",
              {
                className: "ms-form-input",
                value: typeStr,
                onChange: (e) => setTypeStr(e.target.value),
              },
              ...Object.entries(NODE_TYPES).map(([k, v]) =>
                h("option", { key: k, value: k }, v.label)
              )
            )
          ),
          h(
            "div",
            { className: "ms-form-group" },
            h("label", null, "Content"),
            h("textarea", {
              className: "ms-form-textarea",
              rows: 4,
              value: content,
              onChange: (e) => setContent(e.target.value),
            })
          ),
          h(
            "div",
            { className: "ms-form-group" },
            h("label", null, "Tags (comma-separated)"),
            h("input", {
              className: "ms-form-input",
              value: tagsStr,
              onChange: (e) => setTagsStr(e.target.value),
              placeholder: "e.g. reasoning, tool-call",
            })
          ),
          h(
            "div",
            { className: "ms-modal-actions" },
            h(
              "button",
              { type: "button", className: "ms-btn", onClick: onClose },
              "Cancel"
            ),
            h(
              "button",
              {
                type: "submit",
                className: "ms-btn ms-btn-primary",
                disabled: saving,
              },
              saving ? "Saving…" : "Save"
            )
          )
        )
      )
    );
  }

  // -------------------------------------------------------------------------
  // FilterSidebar
  // -------------------------------------------------------------------------
  function FilterSidebar({ allTags, filters, setFilters, onClose }) {
    function toggleTag(tag) {
      setFilters((f) => {
        const has = f.tags.includes(tag);
        return {
          ...f,
          tags: has ? f.tags.filter((t) => t !== tag) : [...f.tags, tag],
        };
      });
    }

    const TYPE_FILTERS = ["all", ...Object.keys(NODE_TYPES)];

    return h(
      "div",
      { className: "ms-filters ms-filters-overlay" },
      h(
        "div",
        { className: "ms-filters-header" },
        h(
          "span",
          { style: { fontWeight: 600, fontSize: "0.82rem" } },
          "Filters"
        ),
        h(
          "button",
          { className: "ms-btn ms-btn-icon", onClick: onClose, title: "Close" },
          "✕"
        )
      ),
      h(
        "div",
        { className: "ms-filter-section" },
        h("h4", null, "Tags"),
        allTags.length === 0
          ? h(
              "span",
              { style: { fontSize: "0.75rem", opacity: 0.5 } },
              "No tags yet"
            )
          : h(
              "div",
              null,
              ...allTags.map((tag) =>
                h(
                  "button",
                  {
                    key: tag,
                    className:
                      "ms-filter-tag" +
                      (filters.tags.includes(tag) ? " active" : ""),
                    onClick: () => toggleTag(tag),
                  },
                  tag
                )
              )
            )
      ),
      h(
        "div",
        { className: "ms-filter-section" },
        h("h4", null, "Connection Depth"),
        h(
          "div",
          { className: "ms-slider-row" },
          h("input", {
            type: "range",
            min: 1,
            max: 10,
            value: filters.depth,
            onChange: (e) =>
              setFilters((f) => ({ ...f, depth: +e.target.value })),
          }),
          h("span", null, filters.depth === 10 ? "∞" : filters.depth)
        )
      ),
      h(
        "div",
        { className: "ms-filter-section" },
        h("h4", null, "Node Type"),
        ...TYPE_FILTERS.map((type) =>
          h(
            "button",
            {
              key: type,
              className:
                "ms-filter-tag" +
                (filters.nodeType === (type === "all" ? null : type)
                  ? " active"
                  : ""),
              onClick: () =>
                setFilters((f) => ({
                  ...f,
                  nodeType: type === "all" ? null : type,
                })),
            },
            type === "all"
              ? "all"
              : NODE_TYPES[type]
              ? NODE_TYPES[type].label
              : type
          )
        )
      )
    );
  }

  // -------------------------------------------------------------------------
  // EmptyState — friendly agentic empty state with seed-demo CTA
  // -------------------------------------------------------------------------
  function EmptyState({ icon, title, hint, onSeed, seeding }) {
    return h(
      "div",
      { className: "ms-empty" },
      h("div", { className: "ms-empty-icon" }, icon || "🧠"),
      h("div", { className: "ms-empty-title" }, title || "Mindscape is empty."),
      h(
        "div",
        { className: "ms-empty-hint" },
        hint || "Ask Hermes to create a cognitive map or add a node manually."
      ),
      onSeed &&
        h(
          "div",
          { className: "ms-empty-actions" },
          h(
            "button",
            {
              className: "ms-btn ms-btn-primary",
              onClick: onSeed,
              disabled: seeding,
            },
            seeding ? "Seeding…" : "Seed Demo"
          )
        )
    );
  }

  // -------------------------------------------------------------------------
  // TimelineView
  // -------------------------------------------------------------------------
  function TimelineView({ nodes, onSelect, onSeed, seeding }) {
    const sorted = useMemo(
      () =>
        [...nodes].sort(
          (a, b) => new Date(b.created_at) - new Date(a.created_at)
        ),
      [nodes]
    );

    function relTime(iso) {
      if (!iso) return "";
      const diff = Date.now() - new Date(iso).getTime();
      const s = Math.floor(diff / 1000);
      if (s < 60) return s + "s ago";
      const m = Math.floor(s / 60);
      if (m < 60) return m + "m ago";
      const hr = Math.floor(m / 60);
      if (hr < 24) return hr + "h ago";
      return Math.floor(hr / 24) + "d ago";
    }

    if (sorted.length === 0)
      return h(EmptyState, {
        icon: "⏱",
        title: "No activity in the timeline yet.",
        hint: "When Hermes runs tools or makes decisions, events will appear here in real time.",
        onSeed,
        seeding,
      });

    return h(
      "div",
      { className: "ms-timeline" },
      ...sorted.map((node) => {
        const type = determineNodeType(node);
        const typeInfo = NODE_TYPES[type];
        return h(
          "div",
          {
            key: node.id,
            className: "ms-timeline-item",
            onClick: () => onSelect(node.id),
          },
          h("div", {
            className: "ms-timeline-dot",
            style: {
              background: typeInfo ? typeInfo.color : DEFAULT_TYPE_COLOR,
            },
          }),
          h(
            "div",
            { style: { flex: 1, minWidth: 0 } },
            h("div", { className: "ms-timeline-title" }, node.title),
            h(
              "div",
              { className: "ms-timeline-meta" },
              (typeInfo ? typeInfo.label + " · " : "") +
                relTime(node.created_at) +
                (node.tags && node.tags.length
                  ? " · " + node.tags.slice(0, 3).join(", ")
                  : "")
            )
          )
        );
      })
    );
  }

  // -------------------------------------------------------------------------
  // ClustersView
  // -------------------------------------------------------------------------
  function ClustersView({ nodes, onSelect, onSeed, seeding }) {
    const [collapsed, setCollapsed] = useState({});

    const clusters = useMemo(() => {
      const map = {};
      const untagged = [];
      for (const node of nodes) {
        if (!node.tags || node.tags.length === 0) {
          untagged.push(node);
          continue;
        }
        for (const tag of node.tags) {
          (map[tag] = map[tag] || []).push(node);
        }
      }
      const result = Object.entries(map).sort(
        (a, b) => b[1].length - a[1].length
      );
      if (untagged.length) result.push(["(untagged)", untagged]);
      return result;
    }, [nodes]);

    if (clusters.length === 0)
      return h(EmptyState, {
        icon: "🗂",
        title: "No clusters yet.",
        hint: "Nodes will be grouped here by their tags. Add tagged nodes to populate.",
        onSeed,
        seeding,
      });

    const allCollapsed = clusters.every(([tag]) => collapsed[tag]);
    function toggleAll() {
      if (allCollapsed) {
        setCollapsed({});
      } else {
        const next = {};
        clusters.forEach(([tag]) => {
          next[tag] = true;
        });
        setCollapsed(next);
      }
    }

    return h(
      "div",
      { className: "ms-clusters" },
      h(
        "div",
        { className: "ms-clusters-toolbar" },
        h(
          "span",
          { className: "ms-clusters-count" },
          clusters.length + " groups · " + nodes.length + " nodes"
        ),
        h(
          "button",
          { className: "ms-btn", onClick: toggleAll },
          allCollapsed ? "Expand all" : "Collapse all"
        )
      ),
      ...clusters.map(([tag, tagNodes]) => {
        const isOpen = !collapsed[tag];
        return h(
          "div",
          { key: tag, className: "ms-cluster" + (isOpen ? " is-open" : "") },
          h(
            "button",
            {
              className: "ms-cluster-header",
              type: "button",
              onClick: () => setCollapsed((c) => ({ ...c, [tag]: !c[tag] })),
            },
            h("span", { className: "ms-cluster-caret" }, isOpen ? "▾" : "▸"),
            h("span", { className: "ms-cluster-title" }, tag),
            h(
              "span",
              { className: "ms-cluster-badge" },
              tagNodes.length + " node" + (tagNodes.length !== 1 ? "s" : "")
            )
          ),
          isOpen &&
            h(
              "div",
              { className: "ms-cluster-items" },
              ...tagNodes.map((n) => {
                const type = determineNodeType(n);
                const typeInfo = NODE_TYPES[type];
                return h(
                  "button",
                  {
                    key: n.id,
                    className: "ms-cluster-item",
                    type: "button",
                    onClick: () => onSelect(n.id),
                    title: n.title,
                  },
                  h("span", { className: "ms-cluster-item-title" }, n.title),
                  typeInfo &&
                    h(
                      "span",
                      {
                        className: "ms-cluster-item-type",
                        style: {
                          color: typeInfo.color,
                          borderColor: typeInfo.color + "44",
                        },
                      },
                      typeInfo.label
                    )
                );
              })
            )
        );
      })
    );
  }

  // -------------------------------------------------------------------------
  // SearchView
  // -------------------------------------------------------------------------
  function SearchView({ onSelect, totalNodes, onSeed, seeding }) {
    const [q, setQ] = useState("");
    const [results, setResults] = useState([]);
    const [searching, setSearching] = useState(false);
    const timerRef = useRef(null);

    function doSearch(val) {
      if (!val.trim()) {
        setResults([]);
        return;
      }
      setSearching(true);
      clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        apiFetch(`/search?q=${encodeURIComponent(val)}&limit=50`)
          .then((r) => {
            setResults(r.results || []);
            setSearching(false);
          })
          .catch(() => setSearching(false));
      }, 300);
    }

    function onChange(e) {
      setQ(e.target.value);
      doSearch(e.target.value);
    }

    if (totalNodes === 0) {
      return h(
        "div",
        { className: "ms-search" },
        h(EmptyState, {
          icon: "🔍",
          title: "Nothing to search yet.",
          hint: "Add a node or seed the demo graph to start searching.",
          onSeed,
          seeding,
        })
      );
    }

    return h(
      "div",
      { className: "ms-search" },
      h(
        "div",
        { className: "ms-search-input-row" },
        h("input", {
          className: "ms-search-input",
          placeholder: "Search nodes by title, content, or tag…",
          value: q,
          onChange,
          autoFocus: true,
        })
      ),
      searching &&
        h("div", { style: { fontSize: "0.8rem", opacity: 0.5 } }, "Searching…"),
      h(
        "div",
        { className: "ms-search-results" },
        results.length === 0 && q.trim() && !searching
          ? h(
              "div",
              { className: "ms-empty" },
              h("div", { className: "ms-empty-icon" }, "🔍"),
              h(
                "div",
                { className: "ms-empty-title" },
                'No results for "' + q + '"'
              ),
              h(
                "div",
                { className: "ms-empty-hint" },
                "Try a different keyword, or check the Clusters view for an overview."
              )
            )
          : results.map((node) => {
              const type = determineNodeType(node);
              const typeInfo = NODE_TYPES[type];
              return h(
                "button",
                {
                  key: node.id,
                  className: "ms-search-result",
                  onClick: () => onSelect(node.id),
                },
                h(
                  "div",
                  { className: "ms-search-result-title" },
                  node.title,
                  typeInfo &&
                    h(
                      "span",

                      {
                        className: "ms-inspector-type-pill",
                        style: {
                          color: typeInfo.color,
                          borderColor: typeInfo.color + "55",
                          background: typeInfo.color + "11",
                          marginLeft: 8,
                          marginTop: 0,
                          verticalAlign: "middle",
                        },
                      },
                      typeInfo.label
                    )
                ),
                node.content &&
                  h(
                    "div",
                    { className: "ms-search-result-snippet" },
                    node.content
                  )
              );
            })
      )
    );
  }

  // -------------------------------------------------------------------------
  // MindscapeApp — root component
  // -------------------------------------------------------------------------
  function MindscapeApp() {
    const rootRef = useRef(null);
    const { graph, setGraph, loading, wsStatus, reload } = useGraph();
    const [graphKey, setGraphKey] = useState(0);
    const [activeTab, setActiveTab] = useState("graph");
    const [selectedNodeId, setSelectedNodeId] = useState(null);
    const [editingNode, setEditingNode] = useState(null);
    const [showNewModal, setShowNewModal] = useState(false);
    const [showFilters, setShowFilters] = useState(false);
    const [filters, setFilters] = useState({
      tags: [],
      depth: 10,
      nodeType: null,
    });
    const [seeding, setSeeding] = useState(false);
    const [vaultImporting, setVaultImporting] = useState(false);

    // Fill from this element's top edge to the bottom of the viewport.
    useEffect(() => {
      const el = rootRef.current;
      if (!el) return;
      function applyHeight() {
        const top = el.getBoundingClientRect().top;
        el.style.height = Math.max(window.innerHeight - top, 320) + "px";
      }
      applyHeight();
      // Re-apply on resize and when fonts/layout settle.
      window.addEventListener("resize", applyHeight);
      const ro = window.ResizeObserver ? new ResizeObserver(applyHeight) : null;
      if (ro && el.parentElement) ro.observe(el.parentElement);
      const settleTimer = setTimeout(applyHeight, 250);
      return () => {
        window.removeEventListener("resize", applyHeight);
        clearTimeout(settleTimer);
        if (ro) ro.disconnect();
      };
    }, []);

    const allTags = useMemo(
      () => [...new Set(graph.nodes.flatMap((n) => n.tags || []))].sort(),
      [graph.nodes]
    );

    const filteredNodes = useMemo(() => {
      let ns = graph.nodes;
      if (filters.tags.length > 0) {
        ns = ns.filter((n) =>
          filters.tags.some((t) => (n.tags || []).includes(t))
        );
      }
      if (filters.nodeType) {
        ns = ns.filter((n) => determineNodeType(n) === filters.nodeType);
      }
      return ns;
    }, [graph.nodes, filters]);

    const filteredIds = useMemo(
      () => new Set(filteredNodes.map((n) => n.id)),
      [filteredNodes]
    );
    const filteredEdges = useMemo(
      () =>
        graph.edges.filter(
          (e) => filteredIds.has(e.source) && filteredIds.has(e.target)
        ),
      [graph.edges, filteredIds]
    );

    async function handleDeleteNode(nodeId) {
      if (!confirm("Delete this node and all its connections?")) return;
      await delFetch(`/node/${nodeId}`);
      setGraph((g) => ({
        nodes: g.nodes.filter((n) => n.id !== nodeId),
        edges: g.edges.filter(
          (e) => e.source !== nodeId && e.target !== nodeId
        ),
      }));
      setSelectedNodeId(null);
    }

    async function handleSaveEdit(data) {
      if (editingNode) {
        const updated = await putJSON(`/node/${editingNode.id}`, data);
        setGraph((g) => ({
          ...g,
          nodes: g.nodes.map((n) => (n.id === editingNode.id ? updated : n)),
        }));
      } else {
        const created = await postJSON("/node", data);
        setGraph((g) => ({ ...g, nodes: [...g.nodes, created] }));
      }
      setEditingNode(null);
      setShowNewModal(false);
    }

    function bumpAndReload() {
      setGraphKey((k) => k + 1);
      return reload();
    }

    async function handleSeedDemo(force) {
      if (seeding) return;
      setSeeding(true);
      try {
        await postJSON("/seed-demo" + (force ? "?force=true" : ""));
        await bumpAndReload();
      } catch (err) {
        console.error("[mindscape] seed-demo failed:", err);
        alert(
          "Failed to seed demo graph: " +
            (err && err.message ? err.message : err)
        );
      } finally {
        setSeeding(false);
      }
    }

    async function handleVaultImport() {
      if (vaultImporting) return;
      setVaultImporting(true);
      try {
        const result = await postJSON("/vault-import");
        await bumpAndReload();
        alert(
          "Vault imported: " +
          result.imported_nodes + " nodes, " +
          result.imported_edges + " edges" +
          (result.skipped ? " (" + result.skipped + " skipped)" : "")
        );
      } catch (err) {
        console.error("[mindscape] vault-import failed:", err);
        alert(
          "Vault import failed: " +
          (err && err.message ? err.message : err)
        );
      } finally {
        setVaultImporting(false);
      }
    }

    function selectNode(nodeId) {
      setSelectedNodeId(nodeId);
      if (activeTab !== "graph") setActiveTab("graph");
    }

    const wsIcon =
      wsStatus === "connected" ? "🟢" : wsStatus === "connecting" ? "🟡" : "🔴";

    const TABS = [
      { id: "graph", label: "Graph" },
      { id: "timeline", label: "Timeline" },
      { id: "clusters", label: "Clusters" },
      { id: "search", label: "Search" },
    ];

    const isEmpty = !loading && graph.nodes.length === 0;

    return h(
      "div",
      { ref: rootRef, className: "ms-root" },
      h(
        "div",
        { className: "ms-topbar" },
        h("h2", null, "Mindscape"),
        h(
          "div",
          { className: "ms-tabs" },
          ...TABS.map((t) =>
            h(
              "button",
              {
                key: t.id,
                className: "ms-tab" + (activeTab === t.id ? " active" : ""),
                onClick: () => setActiveTab(t.id),
              },
              t.label
            )
          )
        ),
        h("div", { className: "ms-topbar-spacer" }),
        activeTab !== "search" &&
          h(
            "button",
            {
              className: "ms-btn" + (showFilters ? " ms-btn-active" : ""),
              onClick: () => setShowFilters((f) => !f),
              title: "Toggle filters",
            },
            "⊞ Filters"
          ),
        h(
          "button",
          {
            className: "ms-btn",
            onClick: () => setShowNewModal(true),
            title: "New Node",
          },
          "+ Node"
        ),
        isEmpty &&
          h(
            "button",
            {
              className: "ms-btn ms-btn-primary",
              onClick: () => handleSeedDemo(false),
              title: "Create a demo graph",
              disabled: seeding,
            },
            seeding ? "Seeding…" : "Seed Demo"
          ),
        h(
          "button",
          {
            className: "ms-btn",
            onClick: handleVaultImport,
            title: "Import Vault notes into graph",
            disabled: vaultImporting,
          },
          vaultImporting ? "Importing…" : "🗄 Vault laden"
        ),
        h(
          "button",
          { className: "ms-btn", onClick: bumpAndReload, title: "Refresh" },
          "↻"
        ),
        h(
          "span",
          { className: "ms-status" },
          wsIcon + " " + graph.nodes.length + " nodes"
        )
      ),

      h(
        "div",
        { className: "ms-body" },
        showFilters &&
          activeTab !== "search" &&
          h(FilterSidebar, {
            allTags,
            filters,
            setFilters,
            onClose: () => setShowFilters(false),
          }),

        h(
          "div",
          { className: "ms-main" },
          loading
            ? h("div", { className: "ms-loading" }, "Loading graph…")
            : activeTab === "graph"
            ? graph.nodes.length === 0
              ? h(EmptyState, {
                  icon: "🧠",
                  title: "Mindscape is empty.",
                  hint: "Ask Hermes to create a cognitive map, add a node, or seed a demo graph to start exploring.",
                  onSeed: () => handleSeedDemo(false),
                  seeding,
                })
              : h(GraphCanvas, {
                  graphKey,
                  nodes: filteredNodes,
                  edges: filteredEdges,
                  selectedNodeId,
                  onSelect: (node) => setSelectedNodeId(node.id),
                  filterDepth: filters.depth,
                })
            : activeTab === "timeline"
            ? h(TimelineView, {
                nodes: filteredNodes,
                onSelect: selectNode,
                onSeed:
                  graph.nodes.length === 0 ? () => handleSeedDemo(false) : null,
                seeding,
              })
            : activeTab === "clusters"
            ? h(ClustersView, {
                nodes: filteredNodes,
                onSelect: selectNode,
                onSeed:
                  graph.nodes.length === 0 ? () => handleSeedDemo(false) : null,
                seeding,
              })
            : activeTab === "search"
            ? h(SearchView, {
                onSelect: selectNode,
                totalNodes: graph.nodes.length,
                onSeed: () => handleSeedDemo(false),
                seeding,
              })
            : null
        ),

        selectedNodeId &&
          h(NodeInspector, {
            nodeId: selectedNodeId,
            graph,
            onClose: () => setSelectedNodeId(null),
            onNavigate: (id) => setSelectedNodeId(id),
            onEdit: (node) => setEditingNode(node),
            onDelete: handleDeleteNode,
          })
      ),

      (editingNode || showNewModal) &&
        h(EditModal, {
          node: editingNode || null,
          onSave: handleSaveEdit,
          onClose: () => {
            setEditingNode(null);
            setShowNewModal(false);
          },
        })
    );
  }

  // -------------------------------------------------------------------------
  // Register with Hermes plugin system
  // -------------------------------------------------------------------------
  if (window.__HERMES_PLUGINS__) {
    window.__HERMES_PLUGINS__.register("mindscape", MindscapeApp);
  } else {
    console.error("[mindscape] __HERMES_PLUGINS__ not available");
  }
})();
