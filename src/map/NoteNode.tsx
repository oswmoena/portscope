// Sticky note on the map. Plain text where lines starting with `[ ]` or
// `[x]` (optionally after "- ") are ToDos you can tick without editing.

import { useContext, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Handle, NodeResizer, Position, type Node, type NodeProps } from "@xyflow/react";
import { MapCtx } from "./context";
import { COLORS, COLOR_NAMES } from "./palette";

export type NoteData = { text: string; color: string };
export type NoteNode = Node<NoteData, "note">;

const TODO = /^(\s*(?:[-*]\s+)?)\[( |x|X)\]\s?(.*)$/;

export function parseLine(line: string): { todo: boolean; done: boolean; text: string } {
  const m = TODO.exec(line);
  return m ? { todo: true, done: m[2] !== " ", text: m[3] } : { todo: false, done: false, text: line };
}

/** Ticks or unticks the ToDo on line `index`, keeping everything else as typed. */
export function toggleLine(text: string, index: number): string {
  const lines = text.split("\n");
  const m = TODO.exec(lines[index] ?? "");
  if (m) lines[index] = `${m[1]}[${m[2] === " " ? "x" : " "}] ${m[3]}`;
  return lines.join("\n");
}

export function progress(text: string): { done: number; total: number } {
  const todos = text.split("\n").map(parseLine).filter((l) => l.todo);
  return { done: todos.filter((t) => t.done).length, total: todos.length };
}

/** Adds an empty ToDo on a new line at the end. */
export function appendTodo(text: string): string {
  return text === "" || text.endsWith("\n") ? `${text}[ ] ` : `${text}\n[ ] `;
}

export function NoteNodeView({ id, data, selected }: NodeProps<NoteNode>) {
  const { call, editing, setEditing } = useContext(MapCtx);
  const isEditing = editing === id;
  const [draft, setDraft] = useState(data.text);
  // Editing can also start from outside (context menu, new note): then the
  // draft starts from the saved text unless startEdit already primed it.
  const primed = useRef(false);
  useEffect(() => {
    if (isEditing && !primed.current) setDraft(data.text);
    if (!isEditing) primed.current = false;
  }, [isEditing]); // eslint-disable-line react-hooks/exhaustive-deps

  const update = (patch: Record<string, unknown>) => call("nota", invoke("update_note", { id, patch }));
  const startEdit = (text = data.text) => {
    primed.current = true;
    setDraft(text);
    setEditing(id);
  };
  const save = () => {
    setEditing(null);
    if (draft !== data.text) update({ text: draft });
  };

  const { done, total } = progress(data.text);
  const empty = data.text.trim() === "";

  return (
    <div className={`note c-${data.color}`} onDoubleClick={() => !isEditing && startEdit()}>
      <NodeResizer
        isVisible={selected && !isEditing}
        minWidth={140}
        minHeight={80}
        lineClassName="note-resize-line"
        handleClassName="note-resize-handle"
        onResizeEnd={(_, p) => update({ x: p.x, y: p.y, width: p.width, height: p.height })}
      />
      <Handle type="target" position={Position.Left} />
      <Handle type="source" position={Position.Right} />

      {total > 0 && (
        <div className={`note-progress ${done === total ? "complete" : ""}`}>
          ✓ {done}/{total}
        </div>
      )}

      {isEditing ? (
        <textarea
          className="note-edit nodrag nowheel"
          autoFocus
          value={draft}
          placeholder={"Escribe aquí…\n[ ] así se escribe una tarea"}
          onChange={(e) => setDraft(e.target.value)}
          onFocus={(e) => e.currentTarget.setSelectionRange(draft.length, draft.length)}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === "Escape") setEditing(null);
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save();
          }}
        />
      ) : (
        <div className="note-body nowheel">
          {empty ? (
            <span className="note-empty">Doble clic para escribir</span>
          ) : (
            data.text.split("\n").map((line, i) => {
              const l = parseLine(line);
              return l.todo ? (
                <label key={i} className={`todo nodrag ${l.done ? "done" : ""}`}>
                  <input type="checkbox" checked={l.done} onChange={() => update({ text: toggleLine(data.text, i) })} />
                  <span>{l.text}</span>
                </label>
              ) : (
                <div key={i} className="note-line">
                  {line || " "}
                </div>
              );
            })
          )}
        </div>
      )}

      {selected && !isEditing && (
        <div className="note-tools nodrag">
          {COLORS.map((c) => (
            <button
              key={c}
              className={`swatch c-${c} ${c === data.color ? "on" : ""}`}
              title={COLOR_NAMES[c]}
              aria-label={COLOR_NAMES[c]}
              onClick={() => update({ color: c })}
            />
          ))}
          <button className="note-add" onClick={() => startEdit(appendTodo(data.text))}>
            + tarea
          </button>
        </div>
      )}
    </div>
  );
}
