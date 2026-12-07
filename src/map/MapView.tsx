// Map view: running apps as boxes you arrange like a whiteboard, with the
// connections between them, plus sticky notes with ToDos, shapes with text,
// and export to PNG / JPEG / PDF. Positions, connections and stopped apps live in
// the backend (map.rs); this component draws them and sends the changes back.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Menu } from "@tauri-apps/api/menu";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Panel,
  Position,
  ReactFlow,
  applyNodeChanges,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeChange,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { displayName, type Group, type Kind, type PortEntry } from "../types";
import { MapCtx, type MapCtxValue } from "./context";
import { NoteNodeView, type NoteNode } from "./NoteNode";
import {
  DIR_NAMES,
  SHAPE_KINDS,
  SHAPE_NAMES,
  ShapeNodeView,
  type Dir,
  type HAlign,
  type ShapeData,
  type ShapeKind,
  type ShapeNode,
  type VAlign,
} from "./ShapeNode";
import { exportName, renderMap, type ExportFormat } from "./export";
import { COLORS, COLOR_NAMES, COLOR_VALUES, type Color } from "./palette";

export interface MapProps {
  entries: PortEntry[];
  groups: Group[];
  log: (tag: string, message: string, cls?: string) => void;
}

// Mirrors map.rs
interface SavedNode {
  x: number | null;
  y: number | null;
  name: string;
  ports: number[];
  framework: string | null;
  kind: Kind;
  groupId: string | null;
  color: string | null;
}
interface SavedNote {
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  color: string;
  kind: "note" | ShapeKind;
  valign: VAlign;
  halign: HAlign;
  dir: Dir;
  size: "s" | "m" | "l";
}
interface SavedEdge {
  id: string;
  source: string;
  target: string;
  auto: boolean;
  confirmed: boolean;
}
interface MapState {
  nodes: Record<string, SavedNode>;
  edges: SavedEdge[];
  dismissed: string[];
  notes: Record<string, SavedNote>;
}

type AppData = {
  name: string;
  ports: number[];
  framework: string | null;
  kind: Kind;
  online: boolean;
  groupId: string | null;
  color: string | null;
  /** The running process, when there is one. */
  entry: PortEntry | null;
};
type AppNode = Node<AppData, "app">;
type FrameNode = Node<{ name: string }, "frame">;
type CanvasNode = AppNode | NoteNode | ShapeNode;
const isApp = (n: Node): n is AppNode => n.type === "app";
const isNoteKey = (key: string) => key.startsWith("note:");

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = IS_MAC ? "⌘" : "Ctrl+";
const REDO_KEYS = IS_MAC ? "⌘⇧Z" : "Ctrl+Y";

const NODE_W = 230;
const NODE_H = 96;
const GAP_X = 70;
const GAP_Y = 70;
const PER_ROW = 4;
const FRAME_PAD = 22;
const FRAME_LABEL = 26;

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

function AppNodeView({ data }: NodeProps<AppNode>) {
  return (
    <div className={`map-node ${data.online ? "" : "offline"} ${data.color ? `c-${data.color}` : ""}`}>
      <Handle type="target" position={Position.Left} />
      <div className="mn-head">
        <span className={`dot ${data.online ? data.kind : "system"}`} />
        <span className="mn-name" title={data.entry && data.entry.customName ? `Detectado: ${data.entry.appName}` : data.name}>
          {data.name}
        </span>
      </div>
      <div className="mn-meta">{data.online ? (data.framework ?? "") : "detenida"}</div>
      <div className="ports">
        {data.ports.map((p) => (
          <button
            key={p}
            className="port nodrag"
            disabled={!data.online}
            title={data.online ? `Abrir http://localhost:${p}` : undefined}
            onClick={() => invoke("open_url", { port: p })}
          >
            {p}
          </button>
        ))}
      </div>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

function FrameView({ data }: NodeProps<FrameNode>) {
  return (
    <div className="map-frame">
      <span className="map-frame-label">{data.name}</span>
    </div>
  );
}

const nodeTypes = { app: AppNodeView, frame: FrameView, note: NoteNodeView, shape: ShapeNodeView };

/** Running entries by key; processes from the same folder share one box. */
function liveByKey(entries: PortEntry[]) {
  const map = new Map<string, { entry: PortEntry; ports: number[] }>();
  for (const e of entries) {
    if (e.kind === "system") continue;
    const cur = map.get(e.key);
    if (cur) cur.ports = [...new Set([...cur.ports, ...e.ports])].sort((a, b) => a - b);
    else map.set(e.key, { entry: e, ports: [...e.ports] });
  }
  return map;
}

/** A dashed frame around each group's boxes, sized from where they sit now. */
function framesFor(all: CanvasNode[], groups: Group[]): FrameNode[] {
  const nodes = all.filter(isApp);
  return groups.flatMap((g) => {
    const members = nodes.filter((n) => n.data.groupId === g.id);
    if (!members.length) return [];
    const x1 = Math.min(...members.map((n) => n.position.x));
    const y1 = Math.min(...members.map((n) => n.position.y));
    const x2 = Math.max(...members.map((n) => n.position.x + (n.measured?.width ?? NODE_W)));
    const y2 = Math.max(...members.map((n) => n.position.y + (n.measured?.height ?? NODE_H)));
    return [
      {
        id: `frame:${g.id}`,
        type: "frame" as const,
        position: { x: x1 - FRAME_PAD, y: y1 - FRAME_PAD - FRAME_LABEL },
        // Fixed size: React Flow then treats the frame as measured and shows it
        // (frames are rebuilt every render, so they never get measured).
        width: x2 - x1 + FRAME_PAD * 2,
        height: y2 - y1 + FRAME_PAD * 2 + FRAME_LABEL,
        data: { name: g.name },
        draggable: false,
        selectable: false,
        focusable: false,
      },
    ];
  });
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export function MapView({ entries, groups, log }: MapProps) {
  const [state, setState] = useState<MapState | null>(null);
  const [nodes, setNodes] = useState<CanvasNode[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const { fitView, screenToFlowPosition, getNodes } = useReactFlow();
  const fitted = useRef(false);
  const wrapper = useRef<HTMLDivElement>(null);

  useEffect(() => {
    invoke<MapState>("get_map").then(setState);
    const off = listen<MapState>("map-updated", (ev) => setState(ev.payload));
    return () => void off.then((f) => f());
  }, []);

  const call = useCallback(
    (label: string, p: Promise<unknown>) =>
      void p.then((s) => setState(s as MapState)).catch((err) => log(label, String(err), "err")),
    [log],
  );
  const ctx = useMemo<MapCtxValue>(() => ({ call, editing, setEditing }), [call, editing]);

  /** New note or shape centred on a canvas point, opened for typing. */
  const addItem = useCallback(
    (kind: "note" | ShapeKind, at: { x: number; y: number }) => {
      const id = `${kind === "note" ? "note" : "shape"}:${crypto.randomUUID()}`;
      setEditing(id);
      const color = kind === "note" ? "yellow" : kind === "text" ? "gray" : "blue";
      call(kind === "note" ? "nota" : "figura", invoke("add_note", { id, x: at.x - 100, y: at.y - 40, color, kind }));
    },
    [call],
  );
  const viewCenter = () => {
    const r = wrapper.current!.getBoundingClientRect();
    return screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
  };
  const shapeItems = (at: () => { x: number; y: number }) =>
    SHAPE_KINDS.map((k) => ({ text: SHAPE_NAMES[k], action: () => addItem(k, at()) }));

  const shapeMenu = async () => {
    const menu = await Menu.new({ items: shapeItems(viewCenter) });
    await menu.popup();
  };

  // Undo / redo: ⌘Z ⌘⇧Z on macOS, Ctrl+Z Ctrl+Y (or Ctrl+Shift+Z) elsewhere.
  const undo = useCallback(() => {
    setEditing(null);
    call("mapa", invoke("undo_map"));
  }, [call]);
  const redo = useCallback(() => {
    setEditing(null);
    call("mapa", invoke("redo_map"));
  }, [call]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      // Only while the map is on screen, and never while typing: text
      // fields keep their own undo.
      if (!wrapper.current?.offsetParent) return;
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, [contenteditable=true]")) return;
      const key = e.key.toLowerCase();
      if (key === "z" && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if ((key === "z" && e.shiftKey) || (key === "y" && e.ctrlKey)) {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  const doExport = async (format: ExportFormat) => {
    const viewport = wrapper.current?.querySelector<HTMLElement>(".react-flow__viewport");
    const all = getNodes();
    if (!viewport || !all.length) return;
    try {
      const data = await renderMap(format, all, viewport);
      const saved = await invoke<string | null>("export_file", { name: exportName(), ext: format, data });
      if (saved) log("mapa", `exportado: ${saved}`, "up");
    } catch (err) {
      log("mapa", `no se pudo exportar: ${err}`, "err");
    }
  };
  const exportMenu = async () => {
    const menu = await Menu.new({
      items: [
        { text: "Imagen PNG", action: () => doExport("png") },
        { text: "Imagen JPEG", action: () => doExport("jpg") },
        { text: "Documento PDF", action: () => doExport("pdf") },
      ],
    });
    await menu.popup();
  };

  const live = useMemo(() => liveByKey(entries), [entries]);

  // Boxes = apps saved on the map + apps running now (the backend may not
  // have recorded a brand-new one yet). Keeps positions the user is dragging.
  useEffect(() => {
    if (!state) return;
    const groupOrder = new Map(groups.map((g, i) => [g.id, i]));
    setNodes((prev) => {
      const before = new Map(prev.map((n) => [n.id, n]));
      const placed: CanvasNode[] = [];
      const fresh: AppNode[] = [];
      for (const key of new Set([...Object.keys(state.nodes), ...live.keys()])) {
        const saved = state.nodes[key];
        const run = live.get(key);
        const data: AppData = run
          ? {
              name: displayName(run.entry),
              ports: run.ports,
              framework: run.entry.framework,
              kind: run.entry.kind,
              online: true,
              groupId: run.entry.groupId,
              color: saved?.color ?? null,
              entry: run.entry,
            }
          : { ...saved, online: false, entry: null };
        const old = before.get(key);
        const pos = old?.position ?? (saved?.x != null && saved?.y != null ? { x: saved.x, y: saved.y } : null);
        const node: AppNode = { id: key, type: "app", position: pos ?? { x: 0, y: 0 }, data, selected: old?.selected };
        if (pos) placed.push(node);
        else fresh.push(node);
      }
      // Notes and shapes keep the size and place they have while being
      // dragged or resized. Shapes go first so they sit behind the apps.
      const shapes: ShapeNode[] = [];
      for (const [id, note] of Object.entries(state.notes ?? {})) {
        const old = before.get(id);
        const geo = {
          position: old?.position ?? { x: note.x, y: note.y },
          width: old?.width ?? note.width,
          height: old?.height ?? note.height,
          selected: old?.selected,
        };
        if ((note.kind ?? "note") === "note") {
          placed.push({ id, type: "note", ...geo, data: { text: note.text, color: note.color } });
        } else {
          const data: ShapeData = {
            text: note.text,
            color: note.color,
            kind: note.kind as ShapeKind,
            valign: note.valign,
            halign: note.halign,
            dir: note.dir,
            size: note.size,
          };
          shapes.push({ id, type: "shape", ...geo, data });
        }
      }
      // New apps go below everything else: each group in its own block of
      // rows (so group frames never overlap), apps without a group last.
      if (fresh.length) {
        let y = placed.length ? Math.max(...placed.map((n) => n.position.y)) + NODE_H + GAP_Y * 1.5 : 0;
        const rank = (n: AppNode) => groupOrder.get(n.data.groupId ?? "") ?? Infinity;
        const blocks = new Map<number, AppNode[]>();
        for (const n of fresh) blocks.set(rank(n), [...(blocks.get(rank(n)) ?? []), n]);
        for (const [, block] of [...blocks].sort(([a], [b]) => a - b)) {
          block.sort((a, b) => a.data.name.localeCompare(b.data.name));
          block.forEach((n, i) => {
            n.position = { x: (i % PER_ROW) * (NODE_W + GAP_X), y: y + Math.floor(i / PER_ROW) * (NODE_H + GAP_Y) };
          });
          // Room for the frame's padding and label between blocks.
          y += Math.ceil(block.length / PER_ROW) * (NODE_H + GAP_Y) + FRAME_PAD * 2 + FRAME_LABEL;
        }
      }
      return [...shapes, ...placed, ...fresh];
    });
  }, [state, live, groups]);

  // Save positions the backend does not have yet (apps placed automatically).
  // Each one is sent once: if saving fails we don't retry on every render.
  const sent = useRef(new Set<string>());
  useEffect(() => {
    if (!state) return;
    const missing = nodes.filter((n) => state.nodes[n.id]?.x == null && state.nodes[n.id] && !sent.current.has(n.id));
    if (missing.length) {
      missing.forEach((n) => sent.current.add(n.id));
      // auto: placing new apps is not something to undo.
      call("mapa", invoke("move_map_nodes", { moves: missing.map((n) => ({ key: n.id, ...n.position })), auto: true }));
    }
  }, [nodes, state, call]);

  // Frame everything once, when the first boxes have been measured.
  useEffect(() => {
    if (fitted.current || !nodes.length || !nodes.every((n) => n.measured)) return;
    fitted.current = true;
    requestAnimationFrame(() => fitView({ padding: 0.15, maxZoom: 1.1 }));
  }, [nodes, fitView]);

  const frames = useMemo(() => framesFor(nodes, groups), [nodes, groups]);
  const allNodes = useMemo<Node[]>(() => [...frames, ...nodes], [frames, nodes]);

  const edges = useMemo<Edge[]>(() => {
    const ids = new Set(nodes.map((n) => n.id));
    return (state?.edges ?? [])
      .filter((e) => ids.has(e.source) && ids.has(e.target))
      .map((e) => {
        const suggested = e.auto && !e.confirmed;
        // A note pinned to an app: a quiet dotted line, no direction.
        if (isNoteKey(e.source) || isNoteKey(e.target)) {
          return { id: e.id, source: e.source, target: e.target, className: "edge-note", data: { suggested: false } };
        }
        return {
          id: e.id,
          source: e.source,
          target: e.target,
          animated: suggested,
          className: suggested ? "edge-suggested" : "edge-confirmed",
          markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18 },
          label: suggested ? "detectada" : undefined,
          data: { suggested },
        };
      });
  }, [state, nodes]);

  const onNodesChange = useCallback((changes: NodeChange[]) => {
    // Frames are derived and boxes are never deleted from the keyboard.
    const mine = changes.filter((c) => c.type !== "remove" && !("id" in c && c.id.startsWith("frame:")));
    setNodes((nds) => applyNodeChanges(mine, nds) as CanvasNode[]);
  }, []);

  const onNodeDragStop = useCallback(
    (_: unknown, __: Node, dragged: Node[]) => {
      const moves = dragged.filter((n) => n.type !== "frame").map((n) => ({ key: n.id, ...n.position }));
      if (moves.length) call("mapa", invoke("move_map_nodes", { moves }));
    },
    [call],
  );

  const onConnect = useCallback(
    (c: Connection) => {
      if (c.source && c.target) call("conexión", invoke("connect_apps", { source: c.source, target: c.target }));
    },
    [call],
  );

  const onEdgeClick = useCallback(
    async (ev: React.MouseEvent, edge: Edge) => {
      ev.preventDefault();
      const suggested = Boolean(edge.data?.suggested);
      const remove = () => call("conexión", invoke("remove_map_edge", { id: edge.id }));
      const menu = await Menu.new({
        items: suggested
          ? [
              { text: "Confirmar conexión", action: () => call("conexión", invoke("confirm_map_edge", { id: edge.id })) },
              { text: "Descartar (no volver a sugerirla)", action: remove },
            ]
          : [{ text: "Eliminar conexión", action: remove }],
      });
      await menu.popup();
    },
    [call],
  );

  /** "Color ▸" submenu for an app box or a note. */
  const colorMenu = useCallback(
    (current: string | null, pick: (c: Color | null) => void, allowNone: boolean) => ({
      text: "Color",
      items: [
        ...COLORS.map((c) => ({ text: COLOR_NAMES[c], checked: current === c, action: () => pick(c) })),
        ...(allowNone ? [{ item: "Separator" as const }, { text: "Sin color", checked: !current, action: () => pick(null) }] : []),
      ],
    }),
    [],
  );

  const onNodeContextMenu = useCallback(
    async (ev: React.MouseEvent, node: Node) => {
      ev.preventDefault();
      if (node.type === "shape") {
        const d = node.data as ShapeData;
        const update = (patch: Record<string, unknown>) => call("figura", invoke("update_note", { id: node.id, patch }));
        const sizes = [["s", "Pequeño"], ["m", "Mediano"], ["l", "Grande"]] as const;
        const menu = await Menu.new({
          items: [
            { text: "Editar texto", action: () => setEditing(node.id) },
            colorMenu(d.color, (c) => c && update({ color: c }), false),
            { text: "Tamaño del texto", items: sizes.map(([z, label]) => ({ text: label, checked: d.size === z, action: () => update({ size: z }) })) },
            {
              text: "Alinear texto",
              items: [
                ...(["top", "center", "bottom"] as const).map((v) => ({
                  text: { top: "Arriba", center: "Al medio", bottom: "Abajo" }[v],
                  checked: d.valign === v,
                  action: () => update({ valign: v }),
                })),
                { item: "Separator" as const },
                ...(["left", "center", "right"] as const).map((h) => ({
                  text: { left: "Izquierda", center: "Centro", right: "Derecha" }[h],
                  checked: d.halign === h,
                  action: () => update({ halign: h }),
                })),
              ],
            },
            ...(d.kind === "arrow"
              ? [
                  {
                    text: "Dirección",
                    items: (Object.keys(DIR_NAMES) as Dir[]).map((dir) => ({
                      text: DIR_NAMES[dir],
                      checked: d.dir === dir,
                      action: () => update({ dir }),
                    })),
                  },
                ]
              : []),
            { item: "Separator" as const },
            { text: "Eliminar figura", action: () => call("figura", invoke("delete_note", { id: node.id })) },
          ],
        });
        await menu.popup();
        return;
      }
      if (node.type === "note") {
        const { color } = node.data as { color: string };
        const menu = await Menu.new({
          items: [
            { text: "Editar", action: () => setEditing(node.id) },
            colorMenu(color, (c) => c && call("nota", invoke("update_note", { id: node.id, patch: { color: c } })), false),
            { item: "Separator" as const },
            { text: "Eliminar nota", action: () => call("nota", invoke("delete_note", { id: node.id })) },
          ],
        });
        await menu.popup();
        return;
      }
      if (node.type !== "app") return;
      const { entry, name, color } = node.data as AppData;
      const paint = colorMenu(color, (c) => call(name, invoke("set_map_color", { key: node.id, color: c })), true);
      const folder = entry ? (entry.projectRoot ?? entry.cwd) : null;
      const run = (label: string, p: Promise<unknown>) => p.catch((err) => log(label, String(err), "err"));
      const items = entry
        ? [
            { text: "Abrir carpeta", enabled: !!folder, action: () => folder && run(name, invoke("reveal_folder", { path: folder })) },
            { text: "Abrir en editor", enabled: !!folder, action: () => folder && run(name, invoke("open_in_editor", { path: folder })) },
            { item: "Separator" as const },
            {
              text: "Detener",
              action: () => {
                log(name, "deteniendo…");
                run(
                  name,
                  entry.kind === "docker"
                    ? invoke("stop_container", { name: entry.appName })
                    : invoke("kill_process", { pid: entry.pid, force: false }),
                );
              },
            },
            { item: "Separator" as const },
            paint,
          ]
        : [paint, { item: "Separator" as const }, { text: "Quitar del mapa", action: () => call(name, invoke("forget_map_node", { key: node.id })) }];
      const menu = await Menu.new({ items });
      await menu.popup();
    },
    [call, log, colorMenu],
  );

  const onPaneContextMenu = useCallback(
    async (ev: MouseEvent | React.MouseEvent) => {
      ev.preventDefault();
      const at = screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
      const menu = await Menu.new({
        items: [
          { text: "Nueva nota aquí", action: () => addItem("note", at) },
          { text: "Nueva figura aquí", items: shapeItems(() => at) },
        ],
      });
      await menu.popup();
    },
    [addItem, screenToFlowPosition], // eslint-disable-line react-hooks/exhaustive-deps
  );

  // Double-click on empty canvas: new note there (instead of zooming in).
  const onDoubleClick = (ev: React.MouseEvent) => {
    if ((ev.target as HTMLElement).classList.contains("react-flow__pane")) {
      addItem("note", screenToFlowPosition({ x: ev.clientX, y: ev.clientY }));
    }
  };

  if (!state) return null;

  return (
    <MapCtx.Provider value={ctx}>
    <div ref={wrapper} className="map-canvas" onDoubleClick={onDoubleClick}>
    <ReactFlow
      nodes={allNodes}
      edges={edges}
      nodeTypes={nodeTypes}
      onNodesChange={onNodesChange}
      onNodeDragStop={onNodeDragStop}
      onConnect={onConnect}
      onEdgeClick={onEdgeClick}
      onNodeContextMenu={onNodeContextMenu}
      onPaneContextMenu={onPaneContextMenu}
      zoomOnDoubleClick={false}
      // Backspace or Delete removes selected notes, shapes and connections
      // (one undoable step). App boxes stay: they come back on the next scan.
      deleteKeyCode={["Backspace", "Delete"]}
      onBeforeDelete={async ({ nodes: nds, edges: eds }) => ({
        nodes: nds.filter((n) => n.type === "note" || n.type === "shape"),
        edges: eds,
      })}
      onDelete={({ nodes: nds, edges: eds }) => {
        if (!nds.length && !eds.length) return;
        call("mapa", invoke("delete_map_items", { notes: nds.map((n) => n.id), edges: eds.map((e) => e.id) }));
      }}
      colorMode="system"
      minZoom={0.2}
      maxZoom={2}
      proOptions={{ hideAttribution: true }}
    >
      <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} />
      <Controls showInteractive={false} />
      <MiniMap
        pannable
        zoomable
        nodeStrokeWidth={2}
        nodeColor={(n) =>
          n.type === "frame"
            ? "transparent"
            : n.type === "note" || n.type === "shape"
              ? (COLOR_VALUES[(n.data as { color: Color }).color] ?? "var(--border)")
              : "var(--border)"
        }
        nodeStrokeColor={(n) => (n.type === "frame" ? "var(--accent)" : "transparent")}
      />
      <Panel position="top-left" className="map-toolbar">
        <button className="btn small map-tool" onClick={() => addItem("note", viewCenter())} title="Nueva nota (o doble clic en un espacio vacío)">
          + Nota
        </button>
        <button className="btn small map-tool" onClick={shapeMenu} title="Rectángulo, elipse, rombo o texto">
          + Figura ▾
        </button>
        <button className="btn small map-tool" onClick={exportMenu} title="Guardar el mapa completo como imagen o PDF">
          Exportar ▾
        </button>
        <span className="toolbar-sep" />
        <button className="btn small map-tool icon" onClick={undo} title={`Deshacer (${MOD}Z)`} aria-label="Deshacer">
          ↶
        </button>
        <button className="btn small map-tool icon" onClick={redo} title={`Rehacer (${REDO_KEYS})`} aria-label="Rehacer">
          ↷
        </button>
      </Panel>
      {nodes.length === 0 ? (
        <Panel position="top-center" className="map-hint">
          Cuando tengas apps corriendo, aparecerán aquí.
        </Panel>
      ) : (
        // Until the first connection exists: once you've made one you know how.
        !state.edges.some((e) => e.confirmed) && (
          <Panel position="top-right" className="map-hint">
            Arrastra desde el punto derecho de una app a otra para conectarlas.
            <br />
            Punteada = detectada sola · clic derecho = opciones
          </Panel>
        )
      )}
    </ReactFlow>
    </div>
    </MapCtx.Provider>
  );
}
