// Exports the whole map (every box, note, shape and connection) as PNG, JPEG
// or PDF. The libraries load only when exporting.

import { getNodesBounds, type Node } from "@xyflow/react";

export type ExportFormat = "png" | "jpg" | "pdf";

const PAD = 40;

/** UI chrome that should not end up in the picture. */
const SKIP = ["react-flow__handle", "react-flow__resize-control", "note-tools"];

/**
 * Renders `viewport` (the `.react-flow__viewport` element) framed around all
 * `nodes` and returns a data URL in the requested format.
 */
export async function renderMap(format: ExportFormat, nodes: Node[], viewport: HTMLElement): Promise<string> {
  const { toJpeg, toPng } = await import("html-to-image");
  const b = getNodesBounds(nodes);
  const width = Math.ceil(b.width + PAD * 2);
  const height = Math.ceil(b.height + PAD * 2);
  const background = getComputedStyle(document.documentElement).getPropertyValue("--panel").trim() || "#ffffff";

  const options = {
    backgroundColor: background,
    width,
    height,
    pixelRatio: 2,
    // Draw at 100 % zoom with the map's top-left corner at the padding,
    // whatever zoom and pan the view has right now.
    style: { width: `${width}px`, height: `${height}px`, transform: `translate(${PAD - b.x}px, ${PAD - b.y}px) scale(1)` },
    filter: (el: HTMLElement) => !SKIP.some((c) => el.classList?.contains(c)),
  };

  if (format === "png") return toPng(viewport, options);
  // JPEG inside the PDF too: jsPDF stores PNGs uncompressed (a 0.5 MB map
  // became a 29 MB PDF); JPEG at this size stays sharp and small.
  const jpeg = await toJpeg(viewport, { ...options, quality: 0.92 });
  if (format === "jpg") return jpeg;

  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({
    orientation: width >= height ? "landscape" : "portrait",
    unit: "px",
    format: [width, height],
    hotfixes: ["px_scaling"],
  });
  pdf.addImage(jpeg, "JPEG", 0, 0, width, height);
  return pdf.output("datauristring");
}

/** e.g. portscope-mapa-2026-12-07 */
export function exportName(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `portscope-mapa-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
