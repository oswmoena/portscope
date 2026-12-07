// What custom nodes (notes) need from the map view without prop drilling.

import { createContext } from "react";

export interface MapCtxValue {
  /** Runs a backend call that returns the new map state; logs failures. */
  call: (label: string, p: Promise<unknown>) => void;
  /** The note being edited, if any. */
  editing: string | null;
  setEditing: (id: string | null) => void;
}

export const MapCtx = createContext<MapCtxValue>({
  call: () => {},
  editing: null,
  setEditing: () => {},
});
