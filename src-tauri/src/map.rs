//! The map view: where each app sits, how apps connect, and the apps seen
//! before (shown greyed out while they are stopped).
//!
//! Connections come from two sources:
//! - **manual**: drawn by the user;
//! - **auto**: seen as open TCP connections between local processes
//!   (see `ports::local_links`). They start as suggestions; the user confirms
//!   or dismisses them, and a dismissed pair never comes back.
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

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct MapState {
    pub nodes: HashMap<String, MapNode>,
    pub edges: Vec<MapEdge>,
    /// `source->target` pairs the user dismissed; never suggested again.
    pub dismissed: BTreeSet<String>,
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
            }
        }
    }

    /// Drawing over a suggested connection confirms it.
    pub fn connect(&mut self, source: &str, target: &str) -> Result<(), String> {
        if source == target {
            return Err("Una app no se puede conectar consigo misma".into());
        }
        if !self.nodes.contains_key(source) || !self.nodes.contains_key(target) {
            return Err("Esa app ya no está en el mapa".into());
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

pub struct Store {
    path: Option<PathBuf>,
    state: Mutex<MapState>,
}

pub fn setup(app: &AppHandle) {
    let path = persist::path(app, FILE_NAME);
    let state = path.as_deref().map(persist::load).unwrap_or_default();
    app.manage(Store { path, state: Mutex::new(state) });
}

pub fn current(app: &AppHandle) -> MapState {
    app.try_state::<Store>()
        .map(|s| s.state.lock().unwrap().clone())
        .unwrap_or_default()
}

/// Changes the map, saves it and returns the new state.
pub fn update<F>(app: &AppHandle, f: F) -> Result<MapState, String>
where
    F: FnOnce(&mut MapState) -> Result<(), String>,
{
    let store = app.state::<Store>();
    let mut state = store.state.lock().unwrap();
    let mut next = state.clone();
    f(&mut next)?;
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
