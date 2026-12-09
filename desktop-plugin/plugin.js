/**
 * Mindscape -- Desktop/Webapp plugin.
 *
 * 1:1 port of the original deprecated-Dashboard plugin
 * (~/projects/privat/mindscape/dashboard/src/index.js, v2.1) to the new
 * Desktop Plugin SDK. Interactive knowledge-graph browser: force-directed
 * SVG graph, timeline, clusters and search views, agent-cognition node
 * inspector, live WebSocket updates.
 *
 * Fixes applied during the port (see hermes-desktop-plugins skill):
 * - window.__HERMES_PLUGIN_SDK__ / window.__HERMES_PLUGINS__ registration
 *   replaced with plain 'react' + '@hermes/plugin-sdk' imports.
 * - apiFetch no longer builds an 'Authorization: Bearer <token>' header
 *   from window.__HERMES_SESSION_TOKEN__ (that global is never injected in
 *   the new app -- it's cookie-session auth only); now uses
 *   credentials: 'include' like every other ported plugin.
 * - native window.confirm()/alert() replaced: node deletion now uses an
 *   inline two-step confirm in the inspector's Delete button (same pattern
 *   as hub-spoke's DeleteButton), and seed/vault-import feedback uses
 *   host.notify(...) instead of alert().
 * - the plugin's own dashboard/dist/style.css is inlined verbatim into a
 *   <style> tag in register() -- every rule already uses
 *   hsl(var(--token, <fallback>)) with an inline fallback, so it renders
 *   its own self-contained dark palette with zero edits needed and no
 *   compat-var shim.
 *
 * KNOWN LIMITATION: the live WebSocket auto-update (graph.ws, used for
 * real-time node/edge changes) authenticates with a ?token= query param
 * checked against the backend's legacy web_server._SESSION_TOKEN global
 * (dashboard/plugin_api.py's _check_ws_token). The new app never exposes
 * that token to the browser (cookie-session auth replaced it), so this
 * query param is always empty here and the backend will likely reject the
 * handshake -- the live dot will probably sit on red/disconnected. This is
 * a graceful degradation, not a crash: the REST graph load and the manual
 * Refresh button are unaffected. Fixing live updates for real needs the
 * backend's _check_ws_token to also accept the app's cookie session,
 * which is a deliberate backend-auth change, not a frontend port edit --
 * flagged for a separate pass rather than decided silently here.
 */

import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { ROUTES_AREA, SIDEBAR_NAV_AREA, host } from '@hermes/plugin-sdk'

// Same createElement shorthand the original dashboard/src/index.js used
// throughout (`const h = React.createElement`) -- kept so the ported body
// below (which still calls h(...) everywhere) didn't need a mass rename.
const h = React.createElement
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
  // Cookie session auth (the new app's model) replaces the old dashboard's
  // window.__HERMES_SESSION_TOKEN__ bearer header, which no longer exists here.
  const res = await fetch(API + path, {
    credentials: "include",
    headers: {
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
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  useEffect(() => setConfirmingDelete(false), [nodeId]);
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
      confirmingDelete
        ? h(
            React.Fragment,
            null,
            h(
              "span",
              { style: { fontSize: 11, color: "var(--color-destructive)", marginLeft: 4 } },
              "Wirklich löschen?"
            ),
            h(
              "button",
              {
                className: "ms-btn ms-btn-danger",
                onClick: () => onDelete(node.id),
              },
              "Ja, löschen"
            ),
            h(
              "button",
              { className: "ms-btn", onClick: () => setConfirmingDelete(false) },
              "Abbrechen"
            )
          )
        : h(
            "button",
            {
              className: "ms-btn ms-btn-danger",
              onClick: () => setConfirmingDelete(true),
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
    // Confirmation now happens inline in NodeInspector's Delete button
    // (two-step: Delete -> Wirklich löschen?/Abbrechen), not a native confirm().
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
      host.notify({ kind: "error", message: "Failed to seed demo graph: " +
          (err && err.message ? err.message : err) });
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
      host.notify({ kind: "success", message: "Vault imported: " +
        result.imported_nodes + " nodes, " +
        result.imported_edges + " edges" +
        (result.skipped ? " (" + result.skipped + " skipped)" : "") });
    } catch (err) {
      console.error("[mindscape] vault-import failed:", err);
      host.notify({ kind: "error", message: "Vault import failed: " +
        (err && err.message ? err.message : err) });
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

const MINDSCAPE_CSS = '/* Mindscape plugin styles v2.1 — readability + full-height layout polish */\n\n/* CSS variables for node-type semantics. Tuned for the dark Hermes theme. */\n.ms-root {\n  --ms-type-reasoning: #38bdf8; /* cyan/blue */\n  --ms-type-tool-call: #f59e0b; /* amber */\n  --ms-type-memory: #a78bfa; /* violet */\n  --ms-type-decision: #22c55e; /* green */\n  --ms-type-session: #14b8a6; /* teal */\n  --ms-type-error: #ef4444; /* red */\n  --ms-type-manual: #94a3b8; /* slate gray */\n  --ms-type-default: #6b7280;\n}\n\n/* ---- Root: fill from current top to the bottom of the viewport ----\n   The JS in MindscapeApp sets .ms-root height in px each resize, but we also\n   keep a CSS fallback so the layout never visually detaches from the bottom\n   if the JS measurement is delayed.\n*/\n.ms-root {\n  display: flex;\n  flex-direction: column;\n  min-height: 100%;\n  height: 100%;\n  font-family: inherit;\n  color: inherit;\n  overflow: hidden;\n  position: relative;\n  box-sizing: border-box;\n}\n\n.ms-root * {\n  box-sizing: border-box;\n}\n\n/* ---- Top bar ---- */\n.ms-topbar {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  padding: 10px 16px;\n  border-bottom: 1px solid hsl(var(--border, 220 13% 22%));\n  flex-shrink: 0;\n  flex-wrap: wrap;\n}\n\n.ms-topbar h2 {\n  font-size: 1rem;\n  font-weight: 600;\n  margin: 0;\n  margin-right: 8px;\n  white-space: nowrap;\n}\n\n.ms-tabs {\n  display: flex;\n  gap: 4px;\n}\n\n.ms-tab {\n  padding: 4px 12px;\n  border-radius: 6px;\n  font-size: 0.82rem;\n  font-weight: 500;\n  cursor: pointer;\n  border: 1px solid transparent;\n  background: transparent;\n  color: inherit;\n  transition: background 0.15s;\n}\n\n.ms-tab:hover {\n  background: hsl(var(--muted, 220 13% 18%));\n}\n\n.ms-tab.active {\n  background: hsl(var(--primary, 221 83% 53%) / 0.15);\n  border-color: hsl(var(--primary, 221 83% 53%) / 0.4);\n  color: hsl(var(--primary, 221 83% 53%));\n}\n\n.ms-topbar-spacer {\n  flex: 1;\n}\n\n.ms-status {\n  font-size: 0.75rem;\n  opacity: 0.6;\n  white-space: nowrap;\n}\n\n/* ---- Body layout (must fill remaining height) ---- */\n.ms-body {\n  display: flex;\n  flex: 1 1 auto;\n  min-height: 0; /* critical for flex children to scroll inside */\n  height: 100%;\n  overflow: hidden;\n  position: relative;\n}\n\n/* ---- Filter sidebar (overlay floating panel) ---- */\n.ms-filters {\n  display: flex;\n  flex-direction: column;\n  gap: 14px;\n}\n\n.ms-filters-overlay {\n  position: absolute;\n  top: 0;\n  left: 0;\n  bottom: 0;\n  z-index: 30;\n  width: 240px;\n  height: 100%;\n  background: hsl(var(--background, 224 71% 4%) / 0.96);\n  border-right: 1px solid hsl(var(--border, 220 13% 22%));\n  padding: 0;\n  overflow-y: auto;\n  backdrop-filter: blur(8px);\n  box-shadow: 4px 0 24px rgba(0, 0, 0, 0.3);\n}\n\n.ms-filters-header {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  padding: 10px 12px 8px;\n  border-bottom: 1px solid hsl(var(--border, 220 13% 22%));\n  flex-shrink: 0;\n}\n\n.ms-filters-overlay .ms-filter-section {\n  padding: 10px 12px 0;\n}\n\n.ms-filter-section h4 {\n  font-size: 0.72rem;\n  font-weight: 600;\n  text-transform: uppercase;\n  letter-spacing: 0.06em;\n  opacity: 0.6;\n  margin: 0 0 6px;\n}\n\n.ms-filter-tag {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  padding: 2px 7px;\n  border-radius: 999px;\n  font-size: 0.75rem;\n  cursor: pointer;\n  border: 1px solid hsl(var(--border, 220 13% 22%));\n  background: transparent;\n  margin: 2px 2px 0 0;\n  color: inherit;\n  transition: background 0.12s;\n}\n\n.ms-filter-tag:hover {\n  background: hsl(var(--muted, 220 13% 18%));\n}\n\n.ms-filter-tag.active {\n  background: hsl(var(--primary, 221 83% 53%) / 0.18);\n  border-color: hsl(var(--primary, 221 83% 53%) / 0.5);\n  color: hsl(var(--primary, 221 83% 53%));\n}\n\n.ms-slider-row {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  font-size: 0.8rem;\n}\n\n.ms-slider-row input[type="range"] {\n  flex: 1;\n  accent-color: hsl(var(--primary, 221 83% 53%));\n}\n\n/* ---- Main content (fills body remainder, full height to bottom) ---- */\n.ms-main {\n  flex: 1 1 auto;\n  min-width: 0;\n  min-height: 0;\n  height: 100%;\n  overflow: hidden;\n  position: relative;\n  display: flex;\n}\n\n/* ---- Graph canvas ---- */\n.ms-graph-wrap {\n  flex: 1;\n  position: relative;\n  overflow: hidden;\n  background: hsl(var(--background, 224 71% 4%));\n}\n\n.ms-graph-svg {\n  width: 100%;\n  height: 100%;\n  cursor: grab;\n  display: block;\n}\n\n.ms-graph-svg:active {\n  cursor: grabbing;\n}\n\n.ms-node circle {\n  transition: r 0.15s, stroke-width 0.15s, filter 0.15s;\n  cursor: pointer;\n}\n\n.ms-node text {\n  font-size: 10px;\n  fill: currentColor;\n  pointer-events: none;\n  dominant-baseline: middle;\n  paint-order: stroke;\n  stroke: hsl(var(--background, 224 71% 4%));\n  stroke-width: 3px;\n  stroke-linejoin: round;\n  opacity: 0.78;\n}\n\n.ms-node.is-selected text,\n.ms-node.is-hover text {\n  font-size: 12px;\n  font-weight: 600;\n  opacity: 1;\n}\n\n.ms-node.is-selected circle {\n  filter: drop-shadow(0 0 8px hsl(var(--primary, 221 83% 53%) / 0.85))\n    drop-shadow(0 0 14px hsl(var(--primary, 221 83% 53%) / 0.45));\n}\n\n.ms-link {\n  stroke-opacity: 0.35;\n  transition: stroke-opacity 0.12s;\n}\n\n.ms-link.is-incident {\n  stroke-opacity: 0.75;\n}\n\n/* ---- Tooltip ---- */\n.ms-tooltip {\n  position: absolute;\n  pointer-events: none;\n  background: hsl(var(--popover, 224 71% 8%));\n  border: 1px solid hsl(var(--border, 220 13% 22%));\n  border-radius: 8px;\n  padding: 8px 12px;\n  font-size: 0.8rem;\n  max-width: 280px;\n  z-index: 50;\n  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);\n}\n\n.ms-tooltip-title {\n  font-weight: 600;\n  margin-bottom: 4px;\n}\n.ms-tooltip-content {\n  opacity: 0.75;\n  margin-bottom: 6px;\n  font-size: 0.76rem;\n  white-space: pre-wrap;\n}\n.ms-tooltip-tags {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 4px;\n}\n.ms-tooltip-tag {\n  padding: 1px 6px;\n  border-radius: 999px;\n  font-size: 0.68rem;\n  background: hsl(var(--muted, 220 13% 18%));\n}\n.ms-tooltip-type {\n  display: inline-block;\n  padding: 1px 7px;\n  border-radius: 999px;\n  font-size: 0.66rem;\n  font-weight: 600;\n  text-transform: uppercase;\n  letter-spacing: 0.05em;\n  margin-bottom: 5px;\n  background: rgba(255, 255, 255, 0.08);\n}\n\n/* ---- Node inspector panel (full height to bottom) ---- */\n.ms-inspector {\n  width: 320px;\n  flex-shrink: 0;\n  height: 100%;\n  border-left: 1px solid hsl(var(--border, 220 13% 22%));\n  display: flex;\n  flex-direction: column;\n  overflow: hidden;\n  background: hsl(var(--background, 224 71% 4%) / 0.55);\n}\n\n.ms-inspector-header {\n  display: flex;\n  align-items: flex-start;\n  padding: 12px 14px;\n  border-bottom: 1px solid hsl(var(--border, 220 13% 22%));\n  gap: 8px;\n  flex-shrink: 0;\n}\n\n.ms-inspector-header h3 {\n  flex: 1;\n  margin: 0;\n  font-size: 0.95rem;\n  font-weight: 600;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  word-break: break-word;\n  line-height: 1.3;\n}\n\n.ms-inspector-type-pill {\n  display: inline-block;\n  padding: 2px 8px;\n  border-radius: 999px;\n  font-size: 0.66rem;\n  font-weight: 600;\n  text-transform: uppercase;\n  letter-spacing: 0.05em;\n  margin-top: 6px;\n  color: #fff;\n  background: rgba(255, 255, 255, 0.1);\n  border: 1px solid rgba(255, 255, 255, 0.15);\n}\n\n.ms-inspector-body {\n  flex: 1;\n  min-height: 0;\n  overflow-y: auto;\n  padding: 14px;\n  display: flex;\n  flex-direction: column;\n  gap: 14px;\n}\n\n.ms-inspector-section h4 {\n  font-size: 0.72rem;\n  font-weight: 600;\n  text-transform: uppercase;\n  letter-spacing: 0.06em;\n  opacity: 0.6;\n  margin: 0 0 8px;\n}\n\n.ms-inspector-content {\n  font-size: 0.82rem;\n  opacity: 0.9;\n  line-height: 1.55;\n  white-space: pre-wrap;\n  word-break: break-word;\n}\n\n.ms-tags {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 4px;\n}\n\n.ms-tag {\n  padding: 2px 8px;\n  border-radius: 999px;\n  font-size: 0.72rem;\n  background: hsl(var(--muted, 220 13% 18%));\n  border: 1px solid hsl(var(--border, 220 13% 22%));\n}\n\n.ms-kv-table {\n  display: grid;\n  grid-template-columns: auto 1fr;\n  gap: 4px 12px;\n  font-size: 0.78rem;\n}\n\n.ms-kv-table dt {\n  opacity: 0.55;\n  font-weight: 500;\n  text-transform: uppercase;\n  font-size: 0.66rem;\n  letter-spacing: 0.05em;\n  align-self: center;\n}\n\n.ms-kv-table dd {\n  margin: 0;\n  word-break: break-word;\n  opacity: 0.9;\n}\n\n.ms-linked-list {\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n}\n\n.ms-linked-item {\n  padding: 7px 10px;\n  border-radius: 7px;\n  font-size: 0.8rem;\n  cursor: pointer;\n  border: 1px solid hsl(var(--border, 220 13% 22%));\n  background: transparent;\n  color: inherit;\n  text-align: left;\n  transition: background 0.12s, border-color 0.12s;\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  line-height: 1.3;\n}\n\n.ms-linked-item:hover {\n  background: hsl(var(--muted, 220 13% 18%));\n  border-color: hsl(var(--primary, 221 83% 53%) / 0.45);\n}\n\n.ms-linked-dir {\n  font-size: 0.7rem;\n  opacity: 0.55;\n  width: 14px;\n  text-align: center;\n}\n\n.ms-linked-title {\n  flex: 1;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.ms-linked-rel {\n  font-size: 0.66rem;\n  opacity: 0.55;\n  padding: 1px 6px;\n  border-radius: 999px;\n  background: rgba(255, 255, 255, 0.05);\n  border: 1px solid rgba(255, 255, 255, 0.08);\n}\n\n.ms-meta {\n  font-size: 0.75rem;\n  opacity: 0.55;\n}\n\n.ms-inspector-actions {\n  display: flex;\n  gap: 8px;\n  padding: 12px 14px;\n  border-top: 1px solid hsl(var(--border, 220 13% 22%));\n  flex-shrink: 0;\n}\n\n/* ---- Timeline view ---- */\n.ms-timeline {\n  flex: 1;\n  min-height: 0;\n  overflow-y: auto;\n  padding: 16px;\n  display: flex;\n  flex-direction: column;\n  gap: 0;\n}\n\n.ms-timeline-item {\n  display: flex;\n  gap: 12px;\n  padding: 10px 0;\n  cursor: pointer;\n  border-bottom: 1px solid hsl(var(--border, 220 13% 22%) / 0.5);\n}\n\n.ms-timeline-item:hover .ms-timeline-title {\n  color: hsl(var(--primary, 221 83% 53%));\n}\n\n.ms-timeline-dot {\n  width: 8px;\n  height: 8px;\n  border-radius: 50%;\n  background: hsl(var(--primary, 221 83% 53%));\n  margin-top: 6px;\n  flex-shrink: 0;\n  box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.15);\n}\n\n.ms-timeline-title {\n  font-size: 0.88rem;\n  font-weight: 500;\n  transition: color 0.12s;\n}\n\n.ms-timeline-meta {\n  font-size: 0.73rem;\n  opacity: 0.55;\n  margin-top: 3px;\n}\n/* ============================================================\n   Clusters view — readable card-style accordion\n   ============================================================ */\n.ms-clusters {\n  flex: 1 1 auto;\n  overflow-y: auto;\n  padding: 14px 18px 18px;\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n}\n\n.ms-clusters-toolbar {\n  display: flex;\n  justify-content: space-between;\n}\n\n.ms-cluster {\n  height: auto;\n  max-height: none;\n  display: block;\n  border: 1px solid rgba(255, 255, 255, 0.11);\n  border-radius: 9px;\n  background: rgba(0, 0, 0, 0.12);\n}\n\n.ms-cluster.is-open {\n  height: auto;\n  max-height: none;\n  border-color: rgba(255, 255, 255, 0.18);\n  background: rgba(255, 255, 255, 0.035);\n}\n\n.ms-cluster-header,\nbutton.ms-cluster-header {\n  height: auto;\n  min-height: 38px;\n  max-height: none;\n  padding: 0 12px;\n  display: flex;\n  align-items: center;\n  gap: 9px;\n  background: transparent;\n  color: rgba(255, 255, 255, 0.86);\n  font-size: 13px;\n  font-weight: 600;\n  line-height: 1.2;\n  border: 0;\n  width: 100%;\n  text-align: left;\n}\n\nbutton.ms-cluster-header:hover,\nbutton.ms-cluster-header:focus-visible {\n  background: rgba(255, 255, 255, 0.045);\n  outline: none;\n}\n\n.ms-cluster.is-open > .ms-cluster-header,\n.ms-cluster.is-open > button.ms-cluster-header {\n  border-bottom: 1px solid rgba(255, 255, 255, 0.08);\n  background: rgba(255, 255, 255, 0.025);\n}\n\n.ms-cluster-caret {\n  width: 14px;\n  height: 14px;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex: 0 0 14px;\n  color: rgba(255, 255, 255, 0.48);\n  font-size: 10px;\n}\n\n.ms-cluster-title {\n  flex: 1 1 auto;\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.ms-cluster-badge {\n  margin-left: auto;\n  flex: 0 0 auto;\n  padding: 2px 7px;\n  border-radius: 999px;\n  background: rgba(255, 255, 255, 0.07);\n  border: 1px solid rgba(255, 255, 255, 0.09);\n  color: rgba(255, 255, 255, 0.58);\n  font-size: 11px;\n  font-weight: 500;\n  opacity: 1;\n}\n\n/* This is the actual body-height fix */\n.ms-cluster-items {\n  display: flex;\n  flex-direction: column;\n  height: auto;\n  min-height: 0;\n  max-height: none;\n  overflow: visible;\n  flex: 0 0 auto;\n}\n\n.ms-cluster-item,\nbutton.ms-cluster-item {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  width: 100%;\n  height: auto;\n  min-height: 34px;\n  max-height: none;\n  padding: 7px 12px 7px 34px;\n  background: transparent;\n  border: 0;\n  border-top: 1px solid rgba(255, 255, 255, 0.045);\n  color: rgba(255, 255, 255, 0.74);\n  font-family: inherit;\n  font-size: 12.5px;\n  line-height: 1.25;\n  text-align: left;\n  cursor: pointer;\n  overflow: visible;\n}\n\n.ms-cluster-item:hover,\nbutton.ms-cluster-item:hover,\nbutton.ms-cluster-item:focus-visible {\n  background: rgba(255, 255, 255, 0.045);\n  color: rgba(255, 255, 255, 0.94);\n  outline: none;\n}\n\n.ms-cluster-item-title {\n  flex: 1 1 auto;\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.ms-cluster-item-type {\n  flex: 0 0 auto;\n  padding: 1px 6px;\n  border-radius: 999px;\n  background: rgba(255, 255, 255, 0.055);\n  border: 1px solid rgba(255, 255, 255, 0.07);\n  color: rgba(255, 255, 255, 0.48);\n  font-size: 10px;\n  font-weight: 600;\n  text-transform: uppercase;\n  letter-spacing: 0.04em;\n}\n\n/* ---- Search view ---- */\n.ms-search {\n  flex: 1;\n  min-height: 0;\n  display: flex;\n  flex-direction: column;\n  padding: 16px;\n  gap: 12px;\n}\n\n.ms-search-input-row {\n  display: flex;\n  gap: 8px;\n}\n\n.ms-search-input {\n  flex: 1;\n  padding: 8px 14px;\n  border-radius: 8px;\n  border: 1px solid hsl(var(--border, 220 13% 22%));\n  background: hsl(var(--muted, 220 13% 18%) / 0.4);\n  color: inherit;\n  font-size: 0.9rem;\n  font-family: inherit;\n}\n\n.ms-search-input:focus {\n  outline: none;\n  border-color: hsl(var(--primary, 221 83% 53%) / 0.5);\n}\n\n.ms-search-results {\n  flex: 1;\n  min-height: 0;\n  overflow-y: auto;\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n}\n\n.ms-search-result {\n  padding: 10px 12px;\n  border-radius: 8px;\n  border: 1px solid hsl(var(--border, 220 13% 22%));\n  cursor: pointer;\n  background: transparent;\n  color: inherit;\n  text-align: left;\n  font-family: inherit;\n  transition: background 0.12s, border-color 0.12s;\n}\n\n.ms-search-result:hover {\n  background: hsl(var(--muted, 220 13% 18%));\n  border-color: hsl(var(--primary, 221 83% 53%) / 0.4);\n}\n\n.ms-search-result-title {\n  font-size: 0.86rem;\n  font-weight: 500;\n  margin-bottom: 3px;\n}\n\n.ms-search-result-snippet {\n  font-size: 0.76rem;\n  opacity: 0.6;\n  overflow: hidden;\n  display: -webkit-box;\n  -webkit-line-clamp: 2;\n  -webkit-box-orient: vertical;\n}\n\n/* ---- Edit modal ---- */\n.ms-modal-backdrop {\n  position: fixed;\n  inset: 0;\n  background: rgba(0, 0, 0, 0.55);\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  z-index: 200;\n}\n\n.ms-modal {\n  background: hsl(var(--popover, 224 71% 8%));\n  border: 1px solid hsl(var(--border, 220 13% 22%));\n  border-radius: 12px;\n  padding: 20px;\n  width: 420px;\n  max-width: 95vw;\n  display: flex;\n  flex-direction: column;\n  gap: 14px;\n}\n\n.ms-modal h3 {\n  margin: 0;\n  font-size: 1rem;\n}\n\n.ms-form-group {\n  display: flex;\n  flex-direction: column;\n  gap: 5px;\n}\n\n.ms-form-group label {\n  font-size: 0.78rem;\n  font-weight: 500;\n  opacity: 0.7;\n}\n\n.ms-form-input,\n.ms-form-textarea {\n  padding: 6px 10px;\n  border-radius: 7px;\n  border: 1px solid hsl(var(--border, 220 13% 22%));\n  background: hsl(var(--muted, 220 13% 18%) / 0.4);\n  color: inherit;\n  font-family: inherit;\n  font-size: 0.85rem;\n  resize: vertical;\n}\n\n.ms-form-input:focus,\n.ms-form-textarea:focus {\n  outline: none;\n  border-color: hsl(var(--primary, 221 83% 53%) / 0.6);\n}\n\n.ms-modal-actions {\n  display: flex;\n  gap: 8px;\n  justify-content: flex-end;\n  margin-top: 4px;\n}\n\n/* ---- Buttons ---- */\n.ms-btn {\n  padding: 5px 12px;\n  border-radius: 7px;\n  font-size: 0.82rem;\n  font-weight: 500;\n  cursor: pointer;\n  border: 1px solid hsl(var(--border, 220 13% 22%));\n  background: transparent;\n  color: inherit;\n  transition: background 0.12s, border-color 0.12s;\n  font-family: inherit;\n  white-space: nowrap;\n}\n\n.ms-btn:hover {\n  background: hsl(var(--muted, 220 13% 18%));\n}\n\n.ms-btn-primary {\n  background: hsl(var(--primary, 221 83% 53%));\n  border-color: transparent;\n  color: #fff;\n}\n\n.ms-btn-primary:hover {\n  opacity: 0.88;\n}\n\n.ms-btn-danger {\n  background: hsl(var(--destructive, 0 72% 51%) / 0.15);\n  border-color: hsl(var(--destructive, 0 72% 51%) / 0.4);\n  color: hsl(var(--destructive, 0 72% 51%));\n}\n\n.ms-btn-danger:hover {\n  background: hsl(var(--destructive, 0 72% 51%) / 0.25);\n}\n\n.ms-btn-icon {\n  padding: 4px 6px;\n  border-radius: 6px;\n  font-size: 1rem;\n  line-height: 1;\n}\n\n.ms-btn-active {\n  background: hsl(var(--primary, 221 83% 53%) / 0.15);\n  border-color: hsl(var(--primary, 221 83% 53%) / 0.4);\n  color: hsl(var(--primary, 221 83% 53%));\n}\n\n/* ---- Empty state ---- */\n.ms-empty {\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  justify-content: center;\n  flex: 1;\n  gap: 10px;\n  padding: 32px;\n  opacity: 0.75;\n  font-size: 0.9rem;\n  text-align: center;\n}\n\n.ms-empty-icon {\n  font-size: 2.6rem;\n  opacity: 0.6;\n}\n\n.ms-empty-title {\n  font-size: 1.02rem;\n  font-weight: 600;\n  margin-top: 4px;\n}\n\n.ms-empty-hint {\n  font-size: 0.8rem;\n  opacity: 0.55;\n  max-width: 360px;\n  line-height: 1.5;\n}\n\n.ms-empty-actions {\n  display: flex;\n  gap: 8px;\n  margin-top: 6px;\n}\n\n/* ---- Graph controls overlay ---- */\n.ms-graph-controls {\n  position: absolute;\n  top: 10px;\n  right: 12px;\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n  z-index: 10;\n}\n\n.ms-graph-ctrl-btn {\n  width: 30px;\n  height: 30px;\n  border-radius: 7px;\n  border: 1px solid hsl(var(--border, 220 13% 22%));\n  background: hsl(var(--background, 224 71% 4%) / 0.88);\n  color: inherit;\n  font-size: 0.9rem;\n  cursor: pointer;\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  backdrop-filter: blur(6px);\n  transition: background 0.12s;\n}\n\n.ms-graph-ctrl-btn:hover {\n  background: hsl(var(--muted, 220 13% 18%));\n}\n\n/* ---- Depth/info readout ---- */\n.ms-depth-info {\n  position: absolute;\n  bottom: 12px;\n  left: 12px;\n  font-size: 0.72rem;\n  opacity: 0.55;\n  pointer-events: none;\n}\n\n/* ---- Loading ---- */\n.ms-loading {\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  flex: 1;\n  opacity: 0.55;\n  font-size: 0.9rem;\n}\n\n/* Remove dashboard wrapper bottom padding only when Mindscape is mounted */\n.w-full.min-w-0:has(.ms-root) {\n  padding-bottom: 0 !important;\n}\n';

export default {
  id: 'mindscape',
  name: 'Mindscape',
  register(ctx) {
    const style = document.createElement('style')
    style.textContent = MINDSCAPE_CSS
    document.head.appendChild(style)
    ctx.onDispose(() => style.remove())

    ctx.register({
      id: 'route',
      area: ROUTES_AREA,
      data: { path: '/mindscape' },
      render: () => React.createElement(MindscapeApp, {})
    })
    ctx.register({
      id: 'nav',
      area: SIDEBAR_NAV_AREA,
      data: { path: '/mindscape', label: 'Mindscape', codicon: 'type-hierarchy' }
    })
  }
}
