//! The map view: where each app sits, how apps connect, and the apps seen
//! before (shown greyed out while they are stopped).
//!
//! Connections come from two sources:
//! - **manual**: drawn by the user;
//! - **auto**: seen as open TCP connections between local processes
//!   (see `ports::local_links`). They start as suggestions; the user confirms
//!   or dismisses them, and a dismissed pair never comes back.
//!
//! Notes (sticky notes with ToDos, `note:<id>`) and shapes with text
//! (`shape:<id>`: rectangles, ellipses, diamonds, arrows, free text) live on the same
//! canvas as `Note`s with a `kind`; both can be linked to apps.
//!
//! Saved as `map.json` next to `labels.json`, keyed by `PortEntry::key`.

use crate::persist;
use crate::ports::{Kind, PortEntry};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

const FILE_NAME: &str = "map.json";
pub const EVENT_MAP: &str = "map-updated";

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct MapNode {
    /// None until the view places it for the first time.
    pub x: Option<f64>,
    pub y: Option<f64>,
    /// Last seen name, ports and framework, to draw it while it is stopped.
    pub name: String,
    pub ports: Vec<u16>,
    pub framework: Option<String>,
    pub kind: Kind,
    /// Last known group, so a stopped app still sits inside its group's frame.
    pub group_id: Option<String>,
    /// One of `COLORS`, chosen by the user.
    pub color: Option<String>,
}

/// The palette shared by notes and app boxes (the view maps names to colors).
pub const COLORS: &[&str] = &["yellow", "orange", "pink", "purple", "blue", "green", "gray"];
const NOTE_MAX_CHARS: usize = 5000;
/// `note` is a sticky note; the rest are shapes (`text` = text without a box).
pub const KINDS: &[&str] = &["note", "rect", "rounded", "ellipse", "diamond", "arrow", "text"];
const VALIGNS: &[&str] = &["top", "center", "bottom"];
const HALIGNS: &[&str] = &["left", "center", "right"];
const DIRS: &[&str] = &["right", "left", "up", "down"];
const SIZES: &[&str] = &["s", "m", "l"];

fn check(what: &str, value: &str, allowed: &[&str]) -> Result<(), String> {
    allowed
        .contains(&value)
        .then_some(())
        .ok_or_else(|| format!("{what} desconocido: {value}"))
}

fn check_color(color: &str) -> Result<(), String> {
    COLORS
        .contains(&color)
        .then_some(())
        .ok_or_else(|| format!("Color desconocido: {color}"))
}

/// A sticky note or a shape. In notes, lines starting with `[ ]` / `[x]`
/// are shown as ToDos; in shapes the text is a centred (or top) label.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Note {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub text: String,
    pub color: String,
    /// One of `KINDS`; old map.json files have none, so they are notes.
    pub kind: String,
    /// Shapes: label position, vertical (`top`, `center`, `bottom`)…
    pub valign: String,
    /// …and horizontal (`left`, `center`, `right`).
    pub halign: String,
    /// Arrows: where they point (`right`, `left`, `up`, `down`).
    pub dir: String,
    /// Shapes: label size (`s`, `m`, `l`).
    pub size: String,
}

impl Default for Note {
    fn default() -> Self {
        Note {
            x: 0.0,
            y: 0.0,
            width: 220.0,
            height: 160.0,
            text: String::new(),
            color: "yellow".into(),
            kind: "note".into(),
            valign: "center".into(),
            halign: "center".into(),
            dir: "right".into(),
            size: "m".into(),
        }
    }
}

/// Fields to change on a note; the rest stay as they are.
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct NotePatch {
    pub text: Option<String>,
    pub color: Option<String>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub valign: Option<String>,
    pub halign: Option<String>,
    pub dir: Option<String>,
    pub size: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct MapEdge {
    pub id: String,
    pub source: String,
    pub target: String,
    /// Detected from live connections rather than drawn.
    pub auto: bool,
    /// An auto edge the user kept (drawn solid, like a manual one).
    pub confirmed: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct MapState {
    pub nodes: HashMap<String, MapNode>,
    pub edges: Vec<MapEdge>,
    /// `source->target` pairs the user dismissed; never suggested again.
    pub dismissed: BTreeSet<String>,
    /// Sticky notes by id (`note:<uuid>`).
    pub notes: HashMap<String, Note>,
}

#[derive(Deserialize)]
pub struct NodePos {
    pub key: String,
    pub x: f64,
    pub y: f64,
}

fn pair(source: &str, target: &str) -> String {
    format!("{source}->{target}")
}

impl MapState {
    fn edge_between(&self, source: &str, target: &str) -> Option<usize> {
        self.edges.iter().position(|e| e.source == source && e.target == target)
    }

    /// Records the running apps and the connections seen between them.
    /// Returns whether anything changed (so the caller saves and notifies).
    pub fn observe(&mut self, entries: &[PortEntry], links: &[(String, String)]) -> bool {
        let mut changed = false;
        for e in entries.iter().filter(|e| e.kind != Kind::System) {
            let node = self.nodes.entry(e.key.clone()).or_default();
            let name = e.custom_name.clone().unwrap_or_else(|| e.app_name.clone());
            let seen = (name, e.ports.clone(), e.framework.clone(), e.kind, e.group_id.clone());
            let before = (node.name.clone(), node.ports.clone(), node.framework.clone(), node.kind, node.group_id.clone());
            if before != seen {
                (node.name, node.ports, node.framework, node.kind, node.group_id) = seen;
                changed = true;
            }
        }
        for (source, target) in links {
            if self.edge_between(source, target).is_none() && !self.dismissed.contains(&pair(source, target)) {
                self.edges.push(MapEdge {
                    id: format!("a:{}", pair(source, target)),
                    source: source.clone(),
                    target: target.clone(),
                    auto: true,
                    confirmed: false,
                });
                changed = true;
            }
        }
        changed
    }

    pub fn move_nodes(&mut self, moves: &[NodePos]) {
        for m in moves {
            if let Some(n) = self.nodes.get_mut(&m.key) {
                (n.x, n.y) = (Some(m.x), Some(m.y));
            } else if let Some(n) = self.notes.get_mut(&m.key) {
                (n.x, n.y) = (m.x, m.y);
            }
        }
    }

    fn has(&self, key: &str) -> bool {
        self.nodes.contains_key(key) || self.notes.contains_key(key)
    }

    /// `None` goes back to the default look.
    pub fn set_node_color(&mut self, key: &str, color: Option<&str>) -> Result<(), String> {
        if let Some(c) = color {
            check_color(c)?;
        }
        let node = self.nodes.get_mut(key).ok_or("Esa app ya no está en el mapa")?;
        node.color = color.map(String::from);
        Ok(())
    }

    /// The view picks the id, so it can open the new item for editing right away.
    pub fn add_note(&mut self, id: &str, x: f64, y: f64, color: &str, kind: &str) -> Result<(), String> {
        check("Tipo", kind, KINDS)?;
        let prefix = if kind == "note" { "note:" } else { "shape:" };
        if !id.starts_with(prefix) || id.len() <= prefix.len() || self.notes.contains_key(id) {
            return Err("Id inválido".into());
        }
        check_color(color)?;
        let (width, height) = match kind {
            "note" => (220.0, 160.0),
            "text" => (220.0, 60.0),
            "ellipse" | "diamond" => (180.0, 120.0),
            "arrow" => (200.0, 90.0),
            _ => (200.0, 110.0),
        };
        self.notes.insert(id.into(), Note { x, y, width, height, color: color.into(), kind: kind.into(), ..Note::default() });
        Ok(())
    }

    pub fn update_note(&mut self, id: &str, patch: NotePatch) -> Result<(), String> {
        if let Some(c) = &patch.color {
            check_color(c)?;
        }
        if let Some(v) = &patch.valign {
            check("Alineación", v, VALIGNS)?;
        }
        if let Some(h) = &patch.halign {
            check("Alineación", h, HALIGNS)?;
        }
        if let Some(d) = &patch.dir {
            check("Dirección", d, DIRS)?;
        }
        if let Some(z) = &patch.size {
            check("Tamaño", z, SIZES)?;
        }
        let note = self.notes.get_mut(id).ok_or("Eso ya no existe")?;
        if let Some(t) = patch.text {
            note.text = t.chars().take(NOTE_MAX_CHARS).collect();
        }
        if let Some(c) = patch.color {
            note.color = c;
        }
        if let Some(v) = patch.valign {
            note.valign = v;
        }
        if let Some(h) = patch.halign {
            note.halign = h;
        }
        if let Some(d) = patch.dir {
            note.dir = d;
        }
        if let Some(z) = patch.size {
            note.size = z;
        }
        note.x = patch.x.unwrap_or(note.x);
        note.y = patch.y.unwrap_or(note.y);
        // Never smaller than something you can still grab.
        let (min_w, min_h) = if note.kind == "note" { (140.0, 80.0) } else { (60.0, 32.0) };
        note.width = patch.width.unwrap_or(note.width).max(min_w);
        note.height = patch.height.unwrap_or(note.height).max(min_h);
        Ok(())
    }

    pub fn delete_note(&mut self, id: &str) {
        self.notes.remove(id);
        self.edges.retain(|e| e.source != id && e.target != id);
    }

    /// What the scanner keeps learning (new apps, their names and ports) wins
    /// over an older snapshot; everything the user arranged comes from it.
    /// Used by undo/redo so going back never forgets apps seen meanwhile.
    pub fn restored_from(&self, snapshot: &MapState) -> MapState {
        let mut out = snapshot.clone();
        for (key, cur) in &self.nodes {
            match out.nodes.get_mut(key) {
                Some(n) => {
                    n.name = cur.name.clone();
                    n.ports = cur.ports.clone();
                    n.framework = cur.framework.clone();
                    n.kind = cur.kind;
                    n.group_id = cur.group_id.clone();
                }
                // Missing from the snapshot means seen after it (apps only leave
                // the map through `forget_node`, itself an undoable step): keep it.
                None => {
                    out.nodes.insert(key.clone(), cur.clone());
                }
            }
        }
        out
    }

    /// Drawing over a suggested connection confirms it.
    pub fn connect(&mut self, source: &str, target: &str) -> Result<(), String> {
        if source == target {
            return Err("Una app no se puede conectar consigo misma".into());
        }
        if !self.has(source) || !self.has(target) {
            return Err("Eso ya no está en el mapa".into());
        }
        match self.edge_between(source, target) {
            Some(i) => self.edges[i].confirmed = true,
            None => {
                let millis = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or_default();
                self.edges.push(MapEdge {
                    id: format!("m:{millis}:{}", pair(source, target)),
                    source: source.into(),
                    target: target.into(),
                    auto: false,
                    confirmed: true,
                });
            }
        }
        self.dismissed.remove(&pair(source, target));
        Ok(())
    }

    pub fn confirm_edge(&mut self, id: &str) {
        if let Some(e) = self.edges.iter_mut().find(|e| e.id == id) {
            e.confirmed = true;
        }
    }

    /// Removing a detected connection also stops suggesting it.
    pub fn remove_edge(&mut self, id: &str) {
        if let Some(i) = self.edges.iter().position(|e| e.id == id) {
            let e = self.edges.remove(i);
            if e.auto {
                self.dismissed.insert(pair(&e.source, &e.target));
            }
        }
    }

    /// Forgets a stopped app and its connections. It comes back if it runs again.
    pub fn forget_node(&mut self, key: &str) {
        self.nodes.remove(key);
        self.edges.retain(|e| e.source != key && e.target != key);
        self.dismissed.retain(|p| !p.starts_with(&format!("{key}->")) && !p.ends_with(&format!("->{key}")));
    }
}

// ---------------------------------------------------------------------------
// Persistence and app state
// ---------------------------------------------------------------------------

/// Undo/redo stacks of map snapshots for this session (not saved to disk).
#[derive(Default)]
pub struct History {
    undo: Vec<MapState>,
    redo: Vec<MapState>,
}

const HISTORY_MAX: usize = 100;

impl History {
    /// A user change is about to replace `before`.
    fn record(&mut self, before: MapState) {
        self.undo.push(before);
        if self.undo.len() > HISTORY_MAX {
            self.undo.remove(0);
        }
        self.redo.clear();
    }

    /// The state to go back to from `current`, if any.
    fn undo(&mut self, current: &MapState) -> Option<MapState> {
        let snapshot = self.undo.pop()?;
        self.redo.push(current.clone());
        Some(current.restored_from(&snapshot))
    }

    fn redo(&mut self, current: &MapState) -> Option<MapState> {
        let snapshot = self.redo.pop()?;
        self.undo.push(current.clone());
        Some(current.restored_from(&snapshot))
    }
}

pub struct Store {
    path: Option<PathBuf>,
    state: Mutex<MapState>,
    history: Mutex<History>,
}

pub fn setup(app: &AppHandle) {
    let path = persist::path(app, FILE_NAME);
    let state = path.as_deref().map(persist::load).unwrap_or_default();
    app.manage(Store { path, state: Mutex::new(state), history: Mutex::default() });
}

pub fn current(app: &AppHandle) -> MapState {
    app.try_state::<Store>()
        .map(|s| s.state.lock().unwrap().clone())
        .unwrap_or_default()
}

/// A user change: applies it, saves it, and makes it undoable.
pub fn update<F>(app: &AppHandle, f: F) -> Result<MapState, String>
where
    F: FnOnce(&mut MapState) -> Result<(), String>,
{
    apply(app, f, true)
}

/// A change the view makes on its own (placing new apps): saved, not undoable.
pub fn update_untracked<F>(app: &AppHandle, f: F) -> Result<MapState, String>
where
    F: FnOnce(&mut MapState) -> Result<(), String>,
{
    apply(app, f, false)
}

fn apply<F>(app: &AppHandle, f: F, track: bool) -> Result<MapState, String>
where
    F: FnOnce(&mut MapState) -> Result<(), String>,
{
    let store = app.state::<Store>();
    let mut state = store.state.lock().unwrap();
    let mut next = state.clone();
    f(&mut next)?;
    if next == *state {
        return Ok(next);
    }
    if let Some(path) = &store.path {
        persist::save(path, &next)?;
    }
    if track {
        store.history.lock().unwrap().record(state.clone());
    }
    *state = next;
    Ok(state.clone())
}

/// Steps back (or forward) one user change. Unchanged if there is none.
pub fn step(app: &AppHandle, forward: bool) -> Result<MapState, String> {
    let store = app.state::<Store>();
    let mut state = store.state.lock().unwrap();
    let mut history = store.history.lock().unwrap();
    let next = if forward { history.redo(&state) } else { history.undo(&state) };
    let Some(next) = next else { return Ok(state.clone()) };
    if let Some(path) = &store.path {
        persist::save(path, &next)?;
    }
    *state = next;
    Ok(state.clone())
}

/// Called after every scan: keeps nodes fresh and adds new suggestions.
pub fn observe(app: &AppHandle, entries: &[PortEntry], links: &[(String, String)]) {
    let Some(store) = app.try_state::<Store>() else { return };
    let snapshot = {
        let mut state = store.state.lock().unwrap();
        if !state.observe(entries, links) {
            return;
        }
        if let Some(path) = &store.path {
            if let Err(err) = persist::save(path, &*state) {
                eprintln!("map: {err}");
            }
        }
        state.clone()
    };
    let _ = app.emit(EVENT_MAP, &snapshot);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(key: &str, ports: Vec<u16>, kind: Kind) -> PortEntry {
        PortEntry {
            id: format!("pid:{key}"),
            key: key.into(),
            pid: 1,
            process: "node".into(),
            command: String::new(),
            ports,
            exposed: false,
            cwd: None,
            project_root: None,
            app_name: key.trim_start_matches("dir:/").into(),
            custom_name: None,
            group_id: None,
            framework: None,
            kind,
        }
    }

    fn links(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
    }

    #[test]
    fn observes_apps_and_suggests_connections_once() {
        let mut m = MapState::default();
        let entries = vec![
            entry("dir:/bff", vec![3001], Kind::Dev),
            entry("dir:/users", vec![3002], Kind::Dev),
            entry("proc:rapportd", vec![49709], Kind::System),
        ];
        let seen = links(&[("dir:/bff", "dir:/users")]);
        assert!(m.observe(&entries, &seen));
        assert_eq!(m.nodes.len(), 2, "system processes stay off the map");
        assert_eq!(m.nodes["dir:/bff"].ports, vec![3001]);
        assert_eq!(m.edges.len(), 1);
        assert!(m.edges[0].auto && !m.edges[0].confirmed);
        // Same scan again: nothing new to save.
        assert!(!m.observe(&entries, &seen));
    }

    #[test]
    fn dismissed_suggestions_stay_gone_until_drawn() {
        let mut m = MapState::default();
        let entries = vec![entry("dir:/a", vec![1], Kind::Dev), entry("dir:/b", vec![2], Kind::Dev)];
        let seen = links(&[("dir:/a", "dir:/b")]);
        m.observe(&entries, &seen);
        let id = m.edges[0].id.clone();
        m.remove_edge(&id);
        assert!(m.edges.is_empty());
        assert!(!m.observe(&entries, &seen), "a dismissed pair is not suggested again");

        // Drawing it by hand brings it back as a confirmed connection.
        m.connect("dir:/a", "dir:/b").unwrap();
        assert_eq!(m.edges.len(), 1);
        assert!(!m.edges[0].auto && m.edges[0].confirmed);
        assert!(m.dismissed.is_empty());
        assert!(m.connect("dir:/a", "dir:/a").is_err());
        assert!(m.connect("dir:/a", "dir:/zzz").is_err());
    }

    #[test]
    fn connecting_over_a_suggestion_confirms_it() {
        let mut m = MapState::default();
        let entries = vec![entry("dir:/a", vec![1], Kind::Dev), entry("dir:/b", vec![2], Kind::Dev)];
        m.observe(&entries, &links(&[("dir:/a", "dir:/b")]));
        m.connect("dir:/a", "dir:/b").unwrap();
        assert_eq!(m.edges.len(), 1);
        assert!(m.edges[0].auto && m.edges[0].confirmed);
    }

    #[test]
    fn notes_lifecycle() {
        let mut m = MapState::default();
        m.observe(&[entry("dir:/a", vec![1], Kind::Dev)], &[]);
        assert!(m.add_note("x", 0.0, 0.0, "yellow", "note").is_err(), "ids must start with note:");
        assert!(m.add_note("note:1", 0.0, 0.0, "red", "note").is_err(), "only palette colors");
        m.add_note("note:1", 5.0, 6.0, "blue", "note").unwrap();
        assert!(m.add_note("note:1", 0.0, 0.0, "blue", "note").is_err(), "no duplicate ids");

        m.update_note("note:1", NotePatch { text: Some("[ ] VPN".into()), width: Some(10.0), ..Default::default() }).unwrap();
        let n = &m.notes["note:1"];
        assert_eq!((n.text.as_str(), n.color.as_str(), n.x, n.width), ("[ ] VPN", "blue", 5.0, 140.0));
        assert!(m.update_note("note:1", NotePatch { color: Some("teal".into()), ..Default::default() }).is_err());

        // A note can be linked to an app, and moves like one.
        m.connect("note:1", "dir:/a").unwrap();
        m.move_nodes(&[NodePos { key: "note:1".into(), x: 50.0, y: 60.0 }]);
        assert_eq!((m.notes["note:1"].x, m.notes["note:1"].y), (50.0, 60.0));

        m.delete_note("note:1");
        assert!(m.notes.is_empty() && m.edges.is_empty(), "its links go with it");
    }

    #[test]
    fn shapes_with_text() {
        let mut m = MapState::default();
        assert!(m.add_note("shape:1", 0.0, 0.0, "blue", "hexagon").is_err(), "only known shapes");
        assert!(m.add_note("note:1", 0.0, 0.0, "blue", "rect").is_err(), "shapes use the shape: prefix");
        m.add_note("shape:1", 0.0, 0.0, "blue", "ellipse").unwrap();
        let s = &m.notes["shape:1"];
        assert_eq!((s.kind.as_str(), s.width, s.height, s.valign.as_str()), ("ellipse", 180.0, 120.0, "center"));

        let patch = NotePatch {
            text: Some("Zona VPN".into()),
            valign: Some("top".into()),
            size: Some("l".into()),
            width: Some(10.0),
            ..Default::default()
        };
        m.update_note("shape:1", patch).unwrap();
        let s = &m.notes["shape:1"];
        assert_eq!((s.text.as_str(), s.valign.as_str(), s.size.as_str(), s.width), ("Zona VPN", "top", "l", 60.0));
        assert!(m.update_note("shape:1", NotePatch { valign: Some("middle".into()), ..Default::default() }).is_err());

        // Text can sit anywhere: 3 vertical x 3 horizontal positions.
        let corner = NotePatch { valign: Some("bottom".into()), halign: Some("right".into()), ..Default::default() };
        m.update_note("shape:1", corner).unwrap();
        assert_eq!((m.notes["shape:1"].valign.as_str(), m.notes["shape:1"].halign.as_str()), ("bottom", "right"));
        assert!(m.update_note("shape:1", NotePatch { halign: Some("justify".into()), ..Default::default() }).is_err());

        // Arrows point right until turned.
        m.add_note("shape:2", 0.0, 0.0, "gray", "arrow").unwrap();
        assert_eq!((m.notes["shape:2"].dir.as_str(), m.notes["shape:2"].width), ("right", 200.0));
        m.update_note("shape:2", NotePatch { dir: Some("up".into()), ..Default::default() }).unwrap();
        assert_eq!(m.notes["shape:2"].dir, "up");
        assert!(m.update_note("shape:2", NotePatch { dir: Some("diagonal".into()), ..Default::default() }).is_err());
        assert!(m.update_note("shape:1", NotePatch { size: Some("xl".into()), ..Default::default() }).is_err());
    }

    #[test]
    fn old_notes_without_kind_load_as_notes() {
        let n: Note = serde_json::from_str(r#"{"x":1,"y":2,"width":200,"height":100,"text":"hola","color":"pink"}"#).unwrap();
        assert_eq!((n.kind.as_str(), n.valign.as_str(), n.halign.as_str(), n.size.as_str()), ("note", "center", "center", "m"));
    }

    #[test]
    fn undo_and_redo_keep_what_the_scanner_learned() {
        let mut m = MapState::default();
        m.observe(&[entry("dir:/a", vec![1], Kind::Dev)], &[]);
        let mut h = History::default();

        // User adds a shape, then deletes it.
        h.record(m.clone());
        m.add_note("shape:1", 0.0, 0.0, "blue", "rect").unwrap();
        h.record(m.clone());
        m.delete_note("shape:1");
        // Meanwhile the scanner sees a new app and new ports.
        m.observe(&[entry("dir:/a", vec![1, 2], Kind::Dev), entry("dir:/b", vec![3], Kind::Dev)], &[]);

        // Undo the delete: the shape is back, and nothing the scanner saw is lost.
        m = h.undo(&m).unwrap();
        assert!(m.notes.contains_key("shape:1"));
        assert!(m.nodes.contains_key("dir:/b"));
        assert_eq!(m.nodes["dir:/a"].ports, vec![1, 2]);

        // Undo the add, then redo it.
        m = h.undo(&m).unwrap();
        assert!(m.notes.is_empty());
        assert!(h.undo(&m).is_none(), "nothing left to undo");
        m = h.redo(&m).unwrap();
        assert!(m.notes.contains_key("shape:1"));

        // A new change clears the redo stack.
        h.record(m.clone());
        m.set_node_color("dir:/a", Some("green")).unwrap();
        assert!(h.redo(&m).is_none());
    }

    #[test]
    fn undo_brings_back_a_forgotten_app_where_it_was() {
        let mut m = MapState::default();
        m.observe(&[entry("dir:/a", vec![1], Kind::Dev)], &[]);
        m.move_nodes(&[NodePos { key: "dir:/a".into(), x: 7.0, y: 8.0 }]);
        let mut h = History::default();
        h.record(m.clone());
        m.forget_node("dir:/a");
        m = h.undo(&m).unwrap();
        assert_eq!((m.nodes["dir:/a"].x, m.nodes["dir:/a"].y), (Some(7.0), Some(8.0)));
    }

    #[test]
    fn colors_app_boxes() {
        let mut m = MapState::default();
        m.observe(&[entry("dir:/a", vec![1], Kind::Dev)], &[]);
        m.set_node_color("dir:/a", Some("green")).unwrap();
        assert_eq!(m.nodes["dir:/a"].color.as_deref(), Some("green"));
        // Scans don't wipe the user's color.
        m.observe(&[entry("dir:/a", vec![1, 2], Kind::Dev)], &[]);
        assert_eq!(m.nodes["dir:/a"].color.as_deref(), Some("green"));
        m.set_node_color("dir:/a", None).unwrap();
        assert_eq!(m.nodes["dir:/a"].color, None);
        assert!(m.set_node_color("dir:/a", Some("neon")).is_err());
        assert!(m.set_node_color("dir:/zzz", Some("green")).is_err());
    }

    #[test]
    fn moves_and_forgets_nodes() {
        let mut m = MapState::default();
        let entries = vec![entry("dir:/a", vec![1], Kind::Dev), entry("dir:/b", vec![2], Kind::Dev)];
        m.observe(&entries, &links(&[("dir:/a", "dir:/b")]));
        m.move_nodes(&[NodePos { key: "dir:/a".into(), x: 10.0, y: 20.0 }]);
        assert_eq!((m.nodes["dir:/a"].x, m.nodes["dir:/a"].y), (Some(10.0), Some(20.0)));

        let id = m.edges[0].id.clone();
        m.remove_edge(&id);
        m.forget_node("dir:/b");
        assert!(!m.nodes.contains_key("dir:/b"));
        assert!(m.dismissed.is_empty(), "forgetting an app clears its dismissed pairs too");
    }
}
