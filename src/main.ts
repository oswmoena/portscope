import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getVersion } from "@tauri-apps/api/app";
import { Menu } from "@tauri-apps/api/menu";
import { displayName, type Group, type PortEntry } from "./types";

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const rowsEl = $<HTMLTableSectionElement>("#rows");
const emptyEl = $<HTMLDivElement>("#empty");
const summaryEl = $<HTMLParagraphElement>("#summary");
const searchEl = $<HTMLInputElement>("#search");
const showSystemEl = $<HTMLInputElement>("#show-system");
const refreshBtn = $<HTMLButtonElement>("#refresh");
const logEl = $<HTMLOListElement>("#log");
const freeForm = $<HTMLFormElement>("#free-port");
const freeStart = $<HTMLInputElement>("#free-start");
const freeResult = $<HTMLOutputElement>("#free-result");
const updateBtn = $<HTMLButtonElement>("#update");
const tableWrap = $<HTMLElement>(".table-wrap");
const mapEl = $<HTMLElement>("#map-view");
const nameDialog = $<HTMLDialogElement>("#name-dialog");
const nameTitle = $<HTMLLabelElement>("#name-title");
const nameInput = $<HTMLInputElement>("#name-input");
const nameHint = $<HTMLParagraphElement>("#name-hint");

let entries: PortEntry[] = [];
let groups: Group[] = [];
let lastSnapshot = "";
let previous: Map<string, PortEntry> | null = null;
let inFlight = false;
const freshIds = new Set<string>();
/** Rows (by entry id) and groups (`group:<id>`) whose stop button is waiting for a second click. */
const confirming = new Map<string, number>();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const tildify = (p: string) => p.replace(/^\/Users\/[^/]+/, "~").replace(/^[A-Za-z]:\\Users\\[^\\]+/i, "~");

const fmtPorts = (ports: number[]) => ports.map((p) => `:${p}`).join(", ");

/** Ports for a group header: the first few, then "+N". */
function fmtPortsShort(ports: number[], max = 6): string {
  const sorted = [...ports].sort((a, b) => a - b);
  const shown = fmtPorts(sorted.slice(0, max));
  return sorted.length > max ? `${shown} +${sorted.length - max}` : shown;
}

function log(tag: string, message: string, cls = "") {
  const li = document.createElement("li");
  const time = new Date().toLocaleTimeString();
  li.innerHTML = `<time>${time}</time><span class="tag">[${esc(tag)}]</span><span class="${cls}">${esc(message)}</span>`;
  logEl.append(li);
  while (logEl.children.length > 300) logEl.firstElementChild?.remove();
  logEl.scrollTop = logEl.scrollHeight;
}

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

async function refresh(manual = false) {
  if (inFlight) return;
  inFlight = true;
  if (manual) refreshBtn.classList.add("spin");
  try {
    apply(await invoke<PortEntry[]>("list_ports"), manual);
  } catch (err) {
    log("error", String(err), "err");
  } finally {
    inFlight = false;
    refreshBtn.classList.remove("spin");
  }
}

/** Applies a new snapshot, from a manual refresh or from the backend's scan loop. */
function apply(next: PortEntry[], forceRender = false) {
  diffAndLog(next);
  entries = next;
  const snapshot = JSON.stringify(next);
  if (snapshot !== lastSnapshot || forceRender) {
    lastSnapshot = snapshot;
    render();
  }
}

function diffAndLog(next: PortEntry[]) {
  const current = new Map(next.map((e) => [e.id, e]));
  if (previous === null) {
    const dev = next.filter((e) => e.kind !== "system").length;
    log("portscope", `${next.length} procesos escuchando (${dev} apps de desarrollo)`);
  } else {
    for (const [id, e] of current) {
      const before = previous.get(id);
      if (!before) {
        freshIds.add(id);
        log(displayName(e), `escuchando en ${fmtPorts(e.ports)}`, "up");
        continue;
      }
      const added = e.ports.filter((p) => !before.ports.includes(p));
      const removed = before.ports.filter((p) => !e.ports.includes(p));
      if (added.length) log(displayName(e), `abrió ${fmtPorts(added)}`, "up");
      if (removed.length) log(displayName(e), `liberó ${fmtPorts(removed)}`, "down");
    }
    for (const [id, e] of previous) {
      if (!current.has(id)) log(displayName(e), `se detuvo, liberó ${fmtPorts(e.ports)}`, "down");
    }
  }
  previous = current;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function visibleEntries(): PortEntry[] {
  const q = searchEl.value.trim().toLowerCase();
  return entries.filter((e) => {
    if (!showSystemEl.checked && e.kind === "system") return false;
    if (!q) return true;
    const group = groups.find((g) => g.id === e.groupId)?.name ?? "";
    const hay = [displayName(e), e.appName, group, e.framework ?? "", e.process, e.projectRoot ?? e.cwd ?? "", ...e.ports.map(String)]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
}

function rowHtml(e: PortEntry): string {
  const folder = e.projectRoot ?? (e.kind !== "system" ? e.cwd : null);
  const subtitle =
    e.kind === "docker"
      ? `contenedor Docker`
      : folder
        ? tildify(folder)
        : e.command || e.process;
  const isConfirming = confirming.has(e.id);
  const canStop = e.pid > 0 || e.kind === "docker";

  return `
    <tr data-id="${esc(e.id)}" class="${freshIds.has(e.id) ? "fresh" : ""}">
      <td><span class="dot ${e.kind}" title="${e.kind}"></span></td>
      <td>
        <div class="app-name">
          <span ${e.customName ? `title="Detectado: ${esc(e.appName)}"` : ""}>${esc(displayName(e))}</span>
          ${e.framework ? `<span class="badge">${esc(e.framework)}</span>` : ""}
          ${e.exposed ? `<span class="badge lan" title="Accesible desde la red local">LAN</span>` : ""}
        </div>
        <div class="app-path" title="${esc(e.command)}">${esc(subtitle)}</div>
      </td>
      <td class="pid">${e.pid || "—"}</td>
      <td>
        <div class="ports">
          ${e.ports.map((p) => `<button class="port" data-action="open-url" data-port="${p}" title="Abrir http://localhost:${p}">${p}</button>`).join("")}
        </div>
      </td>
      <td>
        <div class="actions">
          <button class="btn small icon" data-action="menu" title="Renombrar o mover a un grupo" aria-label="Más opciones">⋯</button>
          <button class="btn small" data-action="reveal" ${folder ? "" : "disabled"} title="Abrir carpeta">Carpeta</button>
          <button class="btn small" data-action="editor" ${folder ? "" : "disabled"} title="Abrir en VS Code">Editor</button>
          <button class="btn small danger ${isConfirming ? "confirm" : ""}" data-action="stop" ${canStop ? "" : "disabled"}>
            ${isConfirming ? "¿Seguro?" : "Detener"}
          </button>
        </div>
      </td>
    </tr>`;
}

function groupHtml(g: Group, members: PortEntry[], open: boolean): string {
  const isConfirming = confirming.has(`group:${g.id}`);
  const n = members.length;
  return `
    <tr class="group-row" data-group="${esc(g.id)}">
      <td colspan="5">
        <div class="group-head">
          <button class="chev ${open ? "open" : ""}" data-action="toggle-group" aria-expanded="${open}" title="${open ? "Plegar" : "Desplegar"}">
            <svg viewBox="0 0 24 24" width="14" height="14"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <span class="group-name">${esc(g.name)}</span>
          <span class="group-meta">${n} ${n === 1 ? "app" : "apps"} · ${esc(fmtPortsShort(members.flatMap((e) => e.ports)))}</span>
          <div class="actions">
            <button class="btn small icon" data-action="group-menu" title="Renombrar o eliminar el grupo" aria-label="Opciones del grupo">⋯</button>
            <button class="btn small danger ${isConfirming ? "confirm" : ""}" data-action="stop-group">
              ${isConfirming ? `¿Detener ${n}?` : "Detener grupo"}
            </button>
          </div>
        </div>
      </td>
    </tr>`;
}

function render() {
  renderMap();
  const list = visibleEntries();
  const filtering = searchEl.value.trim() !== "";
  const html: string[] = [];
  let shownGroups = 0;
  for (const g of groups) {
    const members = list.filter((e) => e.groupId === g.id);
    if (!members.length) continue;
    shownGroups++;
    // While filtering, matches show even inside collapsed groups.
    const open = !g.collapsed || filtering;
    html.push(groupHtml(g, members, open));
    if (open) html.push(...members.map(rowHtml));
  }
  const loose = list.filter((e) => !e.groupId);
  if (shownGroups && loose.length) {
    html.push(`<tr class="group-row loose"><td colspan="5"><div class="group-head">
      <span class="group-name">Sin grupo</span><span class="group-meta">${loose.length} ${loose.length === 1 ? "app" : "apps"}</span>
    </div></td></tr>`);
  }
  html.push(...loose.map(rowHtml));
  rowsEl.innerHTML = html.join("");
  freshIds.clear();

  const dev = entries.filter((e) => e.kind !== "system");
  const usedPorts = dev.flatMap((e) => e.ports).length;
  summaryEl.textContent = `${dev.length} apps · ${usedPorts} puertos en uso`;

  emptyEl.hidden = list.length > 0;
  if (!list.length) {
    emptyEl.textContent = searchEl.value
      ? "Nada coincide con el filtro."
      : "No hay apps de desarrollo escuchando en ningún puerto.";
  }
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

async function run(label: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (err) {
    log(label, String(err), "err");
  }
}

async function stop(e: PortEntry) {
  if (!confirming.has(e.id)) {
    confirming.set(e.id, window.setTimeout(() => (confirming.delete(e.id), render()), 3000));
    render();
    return;
  }
  clearTimeout(confirming.get(e.id));
  confirming.delete(e.id);
  log(displayName(e), "deteniendo…");
  await run(displayName(e), () =>
    e.kind === "docker"
      ? invoke("stop_container", { name: e.appName })
      : invoke("kill_process", { pid: e.pid, force: false }),
  );
  setTimeout(() => refresh(true), 600);
}

rowsEl.addEventListener("click", (ev) => {
  const groupRow = (ev.target as HTMLElement).closest<HTMLTableRowElement>("tr.group-row[data-group]");
  if (groupRow) {
    const action = (ev.target as HTMLElement).closest<HTMLButtonElement>("button[data-action]")?.dataset.action;
    onGroupClick(groupRow.dataset.group!, action ?? "toggle-group");
    return;
  }
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>("button[data-action]");
  const row = btn?.closest<HTMLTableRowElement>("tr[data-id]");
  if (!btn || !row || btn.disabled) return;
  const e = entries.find((x) => x.id === row.dataset.id);
  if (!e) return;
  const folder = e.projectRoot ?? e.cwd;

  switch (btn.dataset.action) {
    case "open-url":
      run(e.appName, () => invoke("open_url", { port: Number(btn.dataset.port) }));
      break;
    case "reveal":
      if (folder) run(e.appName, () => invoke("reveal_folder", { path: folder }));
      break;
    case "editor":
      if (folder) run(e.appName, () => invoke("open_in_editor", { path: folder }));
      break;
    case "stop":
      stop(e);
      break;
    case "menu":
      rowMenu(e);
      break;
  }
});

// ---------------------------------------------------------------------------
// Custom names and groups
// ---------------------------------------------------------------------------

/** Applies the groups a backend call returns; its ports-updated event brings the new names. */
async function setGroups(label: string, call: Promise<Group[]>) {
  try {
    groups = await call;
    render();
  } catch (err) {
    log(label, String(err), "err");
  }
}

/** Asks for a name in a small dialog; null when cancelled. */
function askName(title: string, value: string, hint = ""): Promise<string | null> {
  nameTitle.textContent = title;
  nameInput.value = value;
  nameHint.textContent = hint;
  nameHint.hidden = !hint;
  nameDialog.returnValue = "";
  nameDialog.showModal();
  nameInput.select();
  return new Promise((resolve) =>
    nameDialog.addEventListener("close", () => resolve(nameDialog.returnValue === "ok" ? nameInput.value : null), {
      once: true,
    }),
  );
}
$<HTMLButtonElement>("#name-cancel").addEventListener("click", () => nameDialog.close("cancel"));

async function renameApp(e: PortEntry) {
  const name = await askName(
    "Nombre para esta app",
    displayName(e),
    `Detectado: ${e.appName}. Déjalo vacío para volver a ese nombre.`,
  );
  if (name === null) return;
  setGroups(displayName(e), invoke("rename_app", { key: e.key, name }));
}

async function newGroup(e: PortEntry) {
  const name = await askName("Nuevo grupo", "", `${displayName(e)} se moverá a este grupo.`);
  if (name === null) return;
  setGroups(displayName(e), invoke("create_group", { name, key: e.key }));
}

const assign = (e: PortEntry, groupId: string | null) =>
  setGroups(displayName(e), invoke("assign_group", { key: e.key, groupId }));

async function rowMenu(e: PortEntry) {
  const move = [
    ...groups.map((g) => ({ text: g.name, checked: e.groupId === g.id, action: () => assign(e, g.id) })),
    ...(groups.length ? [{ item: "Separator" as const }] : []),
    { text: "Nuevo grupo…", action: () => newGroup(e) },
  ];
  const menu = await Menu.new({
    items: [
      { text: "Renombrar…", action: () => renameApp(e) },
      ...(e.customName
        ? [{ text: `Volver a "${e.appName}"`, action: () => setGroups(e.appName, invoke("rename_app", { key: e.key, name: "" })) }]
        : []),
      { item: "Separator" as const },
      { text: "Mover a grupo", items: move },
      ...(e.groupId ? [{ text: "Quitar del grupo", action: () => assign(e, null) }] : []),
    ],
  });
  await menu.popup();
}

async function groupMenu(g: Group) {
  const menu = await Menu.new({
    items: [
      {
        text: "Renombrar grupo…",
        action: async () => {
          const name = await askName("Nombre del grupo", g.name);
          if (name !== null) setGroups(g.name, invoke("rename_group", { id: g.id, name }));
        },
      },
      {
        text: "Eliminar grupo (sus apps quedan sin grupo)",
        action: () => {
          log(g.name, "grupo eliminado; sus apps quedan sin grupo");
          setGroups(g.name, invoke("delete_group", { id: g.id }));
        },
      },
    ],
  });
  await menu.popup();
}

function onGroupClick(id: string, action: string) {
  const g = groups.find((x) => x.id === id);
  if (!g) return;
  switch (action) {
    case "toggle-group":
      g.collapsed = !g.collapsed;
      render();
      setGroups(g.name, invoke("set_group_collapsed", { id, collapsed: g.collapsed }));
      break;
    case "group-menu":
      groupMenu(g);
      break;
    case "stop-group": {
      const k = `group:${id}`;
      if (!confirming.has(k)) {
        confirming.set(k, window.setTimeout(() => (confirming.delete(k), render()), 3000));
        render();
        return;
      }
      clearTimeout(confirming.get(k));
      confirming.delete(k);
      render();
      run(g.name, () => invoke("stop_group", { id })).then(() => refresh(true));
      break;
    }
  }
}

freeForm.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const start = Math.max(1, Math.min(65535, Number(freeStart.value) || 3000));
  freeResult.hidden = false;
  freeResult.classList.remove("error");
  try {
    const port = await invoke<number>("find_free_port", { start, end: Math.min(65535, start + 999) });
    let copied = false;
    try {
      await navigator.clipboard.writeText(String(port));
      copied = true;
    } catch {
      /* clipboard may be unavailable; still show the port */
    }
    freeResult.textContent = copied ? `${port} · copiado` : String(port);
    log("portscope", `puerto libre sugerido: ${port}`);
  } catch (err) {
    freeResult.textContent = String(err);
    freeResult.classList.add("error");
  }
});

refreshBtn.addEventListener("click", () => refresh(true));
searchEl.addEventListener("input", render);
showSystemEl.addEventListener("change", render);
$<HTMLButtonElement>("#clear-log").addEventListener("click", () => (logEl.innerHTML = ""));

// The Rust side scans every few seconds and pushes changes; actions taken from
// the menu bar are logged here too.
listen<PortEntry[]>("ports-updated", (ev) => apply(ev.payload));
listen<{ tag: string; message: string; cls: string }>("portscope-log", (ev) =>
  log(ev.payload.tag, ev.payload.message, ev.payload.cls),
);
// ---------------------------------------------------------------------------
// Map view (loaded on demand)
// ---------------------------------------------------------------------------

type View = "list" | "map";
let mapApi: { render(props: import("./map/MapView").MapProps): void } | null = null;
let view: View = "list";

function renderMap() {
  if (view === "map" && mapApi) mapApi.render({ entries, groups, log });
}

async function setView(next: View) {
  view = next;
  try {
    localStorage.setItem("portscope:view", next);
  } catch {
    /* storage may be unavailable; the choice just won't be remembered */
  }
  document.querySelectorAll<HTMLButtonElement>(".view-switch button").forEach((b) => {
    const on = b.dataset.view === next;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", String(on));
  });
  document.body.classList.toggle("map-mode", next === "map");
  tableWrap.hidden = next === "map";
  mapEl.hidden = next !== "map";
  if (next === "map" && !mapApi) {
    try {
      const { mountMap } = await import("./map/index.tsx");
      mapApi = mountMap(mapEl);
    } catch (err) {
      log("mapa", `no se pudo cargar: ${err}`, "err");
      return;
    }
  }
  renderMap();
}

document.querySelectorAll<HTMLButtonElement>(".view-switch button").forEach((b) =>
  b.addEventListener("click", () => setView(b.dataset.view as View)),
);
try {
  if (localStorage.getItem("portscope:view") === "map") setView("map");
} catch {
  /* ignore */
}

// Updates: the backend checks GitHub Releases and keeps the newest version pending.
function showUpdate(version: string | null) {
  updateBtn.hidden = !version;
  if (version) updateBtn.textContent = `Actualizar a v${version}`;
}
updateBtn.addEventListener("click", async () => {
  updateBtn.disabled = true;
  updateBtn.textContent = "Actualizando…";
  try {
    await invoke("install_update"); // restarts the app when it succeeds
  } catch (err) {
    log("portscope", String(err), "err");
    updateBtn.disabled = false;
    showUpdate(await invoke<string | null>("pending_update"));
  }
});
listen<string>("update-available", (ev) => showUpdate(ev.payload));
invoke<string | null>("pending_update").then(showUpdate);
invoke<Group[]>("get_groups").then((g) => ((groups = g), render()));
getVersion().then((v) => ($<HTMLSpanElement>("#version").textContent = `v${v}`));

window.addEventListener("focus", () => refresh());
refresh(true);
