// Shapes with text: rectangle, rounded rectangle, ellipse, diamond, and free
// text without a box. Double-click to write; the label can sit in the centre
// or at the top (handy for a big rectangle that marks an area).

import { useContext, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Handle, NodeResizer, Position, type Node, type NodeProps } from "@xyflow/react";
import { MapCtx } from "./context";
import { COLORS, COLOR_NAMES } from "./palette";

export const SHAPE_KINDS = ["rect", "rounded", "ellipse", "diamond", "text"] as const;
export type ShapeKind = (typeof SHAPE_KINDS)[number];
export const SHAPE_NAMES: Record<ShapeKind, string> = {
  rect: "Rectángulo",
  rounded: "Rectángulo redondeado",
  ellipse: "Elipse",
  diamond: "Rombo",
  text: "Texto",
};

export type ShapeData = { text: string; color: string; kind: ShapeKind; valign: "center" | "top"; size: "s" | "m" | "l" };
export type ShapeNode = Node<ShapeData, "shape">;

/** Ellipse and diamond are drawn in SVG so they stretch with the box. */
function Outline({ kind }: { kind: ShapeKind }) {
  if (kind !== "ellipse" && kind !== "diamond") return null;
  return (
    <svg className="shape-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      {kind === "ellipse" ? (
        <ellipse cx="50" cy="50" rx="49" ry="49" vectorEffect="non-scaling-stroke" />
      ) : (
        <polygon points="50,1 99,50 50,99 1,50" vectorEffect="non-scaling-stroke" />
      )}
    </svg>
  );
}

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

  const cls = `shape k-${data.kind} c-${data.color} v-${data.valign} z-${data.size}`;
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
      <Outline kind={data.kind} />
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
        </div>
      )}
    </div>
  );
}
