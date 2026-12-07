// Shapes with text: rectangle, rounded rectangle, ellipse, diamond, block
// arrow, and free text without a box. Double-click to write; the label can sit
// in any of 9 positions (top/middle/bottom × left/centre/right).

import { useContext, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Handle, NodeResizer, Position, type Node, type NodeProps } from "@xyflow/react";
import { MapCtx } from "./context";
import { COLORS, COLOR_NAMES } from "./palette";

export const SHAPE_KINDS = ["rect", "rounded", "ellipse", "diamond", "arrow", "text"] as const;
export type ShapeKind = (typeof SHAPE_KINDS)[number];
export const SHAPE_NAMES: Record<ShapeKind, string> = {
  rect: "Rectángulo",
  rounded: "Rectángulo redondeado",
  ellipse: "Elipse",
  diamond: "Rombo",
  arrow: "Flecha",
  text: "Texto",
};

export type VAlign = "top" | "center" | "bottom";
export type HAlign = "left" | "center" | "right";
export type Dir = "right" | "left" | "up" | "down";
export const DIR_NAMES: Record<Dir, string> = { right: "→ Derecha", left: "← Izquierda", up: "↑ Arriba", down: "↓ Abajo" };

/** Block arrow pointing right in a 100×100 box; the other directions are flips/turns of it. */
const ARROW: Record<Dir, string> = {
  right: "0,30 68,30 68,4 100,50 68,96 68,70 0,70",
  left: "100,30 32,30 32,4 0,50 32,96 32,70 100,70",
  up: "30,100 30,32 4,32 50,0 96,32 70,32 70,100",
  down: "30,0 30,68 4,68 50,100 96,68 70,68 70,0",
};

export type ShapeData = {
  text: string;
  color: string;
  kind: ShapeKind;
  valign: VAlign;
  halign: HAlign;
  dir: Dir;
  size: "s" | "m" | "l";
};
export type ShapeNode = Node<ShapeData, "shape">;

/** Ellipse, diamond and arrow are drawn in SVG so they stretch with the box. */
function Outline({ kind, dir }: { kind: ShapeKind; dir: Dir }) {
  if (kind !== "ellipse" && kind !== "diamond" && kind !== "arrow") return null;
  return (
    <svg className="shape-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      {kind === "ellipse" && <ellipse cx="50" cy="50" rx="49" ry="49" vectorEffect="non-scaling-stroke" />}
      {kind === "diamond" && <polygon points="50,1 99,50 50,99 1,50" vectorEffect="non-scaling-stroke" />}
      {kind === "arrow" && <polygon points={ARROW[dir] ?? ARROW.right} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />}
    </svg>
  );
}

/** Tiny icons for the alignment buttons: three bars, or a box with a bar. */
function AlignIcon({ h, v }: { h?: HAlign; v?: VAlign }) {
  if (h) {
    const x = { left: 2, center: 4, right: 6 }[h];
    return (
      <svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true">
        <path d={`M2 3h10M${x} 7h6M2 11h10`} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }
  const y = { top: 4, center: 7, bottom: 10 }[v!];
  return (
    <svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true">
      <rect x="1.5" y="1.5" width="11" height="11" rx="2" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path d={`M4 ${y}h6`} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

const H_NAMES: Record<HAlign, string> = { left: "Izquierda", center: "Centro", right: "Derecha" };
const V_NAMES: Record<VAlign, string> = { top: "Arriba", center: "Al medio", bottom: "Abajo" };

export function ShapeNodeView({ id, data, selected }: NodeProps<ShapeNode>) {
  const { call, editing, setEditing } = useContext(MapCtx);
  const isEditing = editing === id;
  const [draft, setDraft] = useState(data.text);
  const primed = useRef(false);
  useEffect(() => {
    if (isEditing && !primed.current) setDraft(data.text);
    if (!isEditing) primed.current = false;
  }, [isEditing]); // eslint-disable-line react-hooks/exhaustive-deps

  const update = (patch: Record<string, unknown>) => call("figura", invoke("update_note", { id, patch }));
  const save = () => {
    setEditing(null);
    if (draft !== data.text) update({ text: draft });
  };
  const startEdit = () => {
    primed.current = true;
    setDraft(data.text);
    setEditing(id);
  };

  const valign = data.valign ?? "center";
  const halign = data.halign ?? "center";
  const dir = data.dir ?? "right";
  const cls = `shape k-${data.kind} c-${data.color} v-${valign} h-${halign} d-${dir} z-${data.size}`;
  return (
    <div className={cls} onDoubleClick={() => !isEditing && startEdit()}>
      <NodeResizer
        isVisible={selected && !isEditing}
        minWidth={60}
        minHeight={32}
        lineClassName="note-resize-line"
        handleClassName="note-resize-handle"
        onResizeEnd={(_, p) => update({ x: p.x, y: p.y, width: p.width, height: p.height })}
      />
      <Handle type="target" position={Position.Left} />
      <Handle type="source" position={Position.Right} />
      <Outline kind={data.kind} dir={dir} />
      {isEditing ? (
        <textarea
          className="shape-edit nodrag nowheel"
          autoFocus
          value={draft}
          placeholder="Texto"
          onChange={(e) => setDraft(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === "Escape") setEditing(null);
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save();
          }}
        />
      ) : (
        <div className="shape-label">{data.text || (selected ? <span className="note-empty">Doble clic para escribir</span> : null)}</div>
      )}
      {selected && !isEditing && (
        <div className="note-tools shape-tools nodrag">
          {COLORS.map((c) => (
            <button
              key={c}
              className={`swatch c-${c} ${c === data.color ? "on" : ""}`}
              title={COLOR_NAMES[c]}
              aria-label={COLOR_NAMES[c]}
              onClick={() => update({ color: c })}
            />
          ))}
          <span className="tools-sep" />
          {(["left", "center", "right"] as const).map((h) => (
            <button
              key={h}
              className={`tool-icon ${halign === h ? "on" : ""}`}
              title={`Texto: ${H_NAMES[h].toLowerCase()}`}
              aria-label={`Texto: ${H_NAMES[h].toLowerCase()}`}
              onClick={() => update({ halign: h })}
            >
              <AlignIcon h={h} />
            </button>
          ))}
          <span className="tools-sep" />
          {(["top", "center", "bottom"] as const).map((v) => (
            <button
              key={v}
              className={`tool-icon ${valign === v ? "on" : ""}`}
              title={`Texto: ${V_NAMES[v].toLowerCase()}`}
              aria-label={`Texto: ${V_NAMES[v].toLowerCase()}`}
              onClick={() => update({ valign: v })}
            >
              <AlignIcon v={v} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
