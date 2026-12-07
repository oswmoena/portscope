// Entry point for the map view. Loaded on demand from main.ts, so the list
// view does not pay for React and React Flow until the map is opened.

import { createRoot } from "react-dom/client";
import { ReactFlowProvider } from "@xyflow/react";
import { MapView, type MapProps } from "./MapView";

export function mountMap(el: HTMLElement) {
  const root = createRoot(el);
  return {
    render(props: MapProps) {
      root.render(
        <ReactFlowProvider>
          <MapView {...props} />
        </ReactFlowProvider>,
      );
    },
  };
}
