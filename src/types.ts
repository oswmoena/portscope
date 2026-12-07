// Shapes shared by the list (main.ts) and the map view (map/).

export type Kind = "dev" | "docker" | "system";

export interface PortEntry {
  id: string;
  /** Stable identity for names and groups (folder, container or process). */
  key: string;
  pid: number;
  process: string;
  command: string;
  ports: number[];
  exposed: boolean;
  cwd: string | null;
  projectRoot: string | null;
  appName: string;
  customName: string | null;
  groupId: string | null;
  framework: string | null;
  kind: Kind;
}

export interface Group {
  id: string;
  name: string;
  collapsed: boolean;
}

/** The name to show: the user's own, or the detected one. */
export const displayName = (e: PortEntry) => e.customName ?? e.appName;
