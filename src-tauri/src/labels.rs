//! The user's own labels: custom app names and manual groups.
//!
//! They are keyed by `PortEntry::key` (project folder, binary folder or Docker
//! container), so they survive restarts, new PIDs and port changes. Saved as
//! JSON in the app's config folder, which updates don't touch.

use crate::ports::PortEntry;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

const FILE_NAME: &str = "labels.json";

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Group {
    pub id: String,
    pub name: String,
    pub collapsed: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Labels {
    /// Entry key → custom name.
    pub names: HashMap<String, String>,
    /// In creation order; this is also the display order.
    pub groups: Vec<Group>,
    /// Entry key → group id.
    pub members: HashMap<String, String>,
}

fn clean(name: &str) -> Option<String> {
    let name = name.trim();
    (!name.is_empty()).then(|| name.chars().take(80).collect())
}

impl Labels {
    pub fn apply(&self, entries: &mut [PortEntry]) {
        for e in entries {
            e.custom_name = self.names.get(&e.key).cloned();
            e.group_id = self
                .members
                .get(&e.key)
                .filter(|id| self.group(id).is_some())
                .cloned();
        }
    }

    pub fn group(&self, id: &str) -> Option<&Group> {
        self.groups.iter().find(|g| g.id == id)
    }

    fn group_mut(&mut self, id: &str) -> Result<&mut Group, String> {
        self.groups
            .iter_mut()
            .find(|g| g.id == id)
            .ok_or_else(|| "Ese grupo ya no existe".to_string())
    }

    /// An empty name goes back to the detected one.
    pub fn rename_app(&mut self, key: &str, name: &str) {
        match clean(name) {
            Some(n) => self.names.insert(key.to_string(), n),
            None => self.names.remove(key),
        };
    }

    pub fn create_group(&mut self, name: &str) -> Result<String, String> {
        let name = clean(name).ok_or("El grupo necesita un nombre")?;
        let millis = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or_default();
        let mut id = format!("g{millis}");
        while self.group(&id).is_some() {
            id.push('x');
        }
        self.groups.push(Group { id: id.clone(), name, collapsed: false });
        Ok(id)
    }

    pub fn rename_group(&mut self, id: &str, name: &str) -> Result<(), String> {
        let name = clean(name).ok_or("El grupo necesita un nombre")?;
        self.group_mut(id)?.name = name;
        Ok(())
    }

    /// Its apps stay, just without a group.
    pub fn delete_group(&mut self, id: &str) {
        self.groups.retain(|g| g.id != id);
        self.members.retain(|_, g| g != id);
    }

    pub fn assign(&mut self, key: &str, group_id: Option<&str>) -> Result<(), String> {
        match group_id {
            Some(id) => {
                self.group_mut(id)?;
                self.members.insert(key.to_string(), id.to_string());
            }
            None => {
                self.members.remove(key);
            }
        }
        Ok(())
    }

    pub fn set_collapsed(&mut self, id: &str, collapsed: bool) -> Result<(), String> {
        self.group_mut(id)?.collapsed = collapsed;
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

pub struct Store {
    path: Option<PathBuf>,
    labels: Mutex<Labels>,
}

pub fn setup(app: &AppHandle) {
    let path = app.path().app_config_dir().ok().map(|d| d.join(FILE_NAME));
    let labels = path.as_deref().map(load).unwrap_or_default();
    app.manage(Store { path, labels: Mutex::new(labels) });
}

fn load(path: &std::path::Path) -> Labels {
    let Ok(text) = fs::read_to_string(path) else { return Labels::default() };
    serde_json::from_str(&text).unwrap_or_else(|err| {
        // Keep the unreadable file instead of overwriting it on the next save.
        eprintln!("labels.json is invalid ({err}); keeping a copy as labels.json.bak");
        let _ = fs::rename(path, path.with_extension("json.bak"));
        Labels::default()
    })
}

fn save(path: &std::path::Path, labels: &Labels) -> Result<(), String> {
    let json = serde_json::to_string_pretty(labels).map_err(|e| e.to_string())?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    // Write then rename, so a crash never leaves a half-written file.
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json).map_err(|e| format!("No se pudo guardar: {e}"))?;
    fs::rename(&tmp, path).map_err(|e| format!("No se pudo guardar: {e}"))
}

/// Current labels (a copy).
pub fn current(app: &AppHandle) -> Labels {
    app.try_state::<Store>()
        .map(|s| s.labels.lock().unwrap().clone())
        .unwrap_or_default()
}

pub fn apply(app: &AppHandle, entries: &mut [PortEntry]) {
    if let Some(store) = app.try_state::<Store>() {
        store.labels.lock().unwrap().apply(entries);
    }
}

/// Changes the labels, saves them and returns the groups.
pub fn update<F>(app: &AppHandle, f: F) -> Result<Vec<Group>, String>
where
    F: FnOnce(&mut Labels) -> Result<(), String>,
{
    let store = app.state::<Store>();
    let mut labels = store.labels.lock().unwrap();
    let mut next = labels.clone();
    f(&mut next)?;
    if let Some(path) = &store.path {
        save(path, &next)?;
    }
    *labels = next;
    Ok(labels.groups.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ports::Kind;

    fn entry(key: &str) -> PortEntry {
        PortEntry {
            id: format!("pid:{key}"),
            key: key.to_string(),
            pid: 1,
            process: "node".into(),
            command: String::new(),
            ports: vec![3000],
            exposed: false,
            cwd: None,
            project_root: None,
            app_name: "detected".into(),
            custom_name: None,
            group_id: None,
            framework: None,
            kind: Kind::Dev,
        }
    }

    #[test]
    fn renames_and_resets() {
        let mut l = Labels::default();
        l.rename_app("dir:/a", "  Users API  ");
        assert_eq!(l.names["dir:/a"], "Users API");
        l.rename_app("dir:/a", "   ");
        assert!(!l.names.contains_key("dir:/a"));
    }

    #[test]
    fn groups_lifecycle() {
        let mut l = Labels::default();
        assert!(l.create_group(" ").is_err());
        let bxb = l.create_group("BXB").unwrap();
        let sql = l.create_group("Cloud SQL").unwrap();
        assert_ne!(bxb, sql);

        l.assign("dir:/a", Some(&bxb)).unwrap();
        l.assign("dir:/b", Some(&sql)).unwrap();
        assert!(l.assign("dir:/c", Some("nope")).is_err());

        let mut entries = vec![entry("dir:/a"), entry("dir:/b"), entry("dir:/c")];
        l.rename_app("dir:/a", "Users");
        l.apply(&mut entries);
        assert_eq!(entries[0].custom_name.as_deref(), Some("Users"));
        assert_eq!(entries[0].group_id.as_deref(), Some(bxb.as_str()));
        assert_eq!(entries[2].group_id, None);

        // Deleting a group keeps its apps, ungrouped.
        l.delete_group(&sql);
        l.apply(&mut entries);
        assert_eq!(entries[1].group_id, None);
        assert!(!l.members.contains_key("dir:/b"));

        l.rename_group(&bxb, "Boxboard").unwrap();
        l.set_collapsed(&bxb, true).unwrap();
        assert_eq!(l.groups[0], Group { id: bxb, name: "Boxboard".into(), collapsed: true });
    }

    #[test]
    fn saves_and_loads() {
        let dir = std::env::temp_dir().join(format!("portscope-labels-{}", std::process::id()));
        let path = dir.join(FILE_NAME);
        let mut l = Labels::default();
        let id = l.create_group("BXB").unwrap();
        l.assign("docker:db", Some(&id)).unwrap();
        save(&path, &l).unwrap();
        let back = load(&path);
        assert_eq!(back.groups, l.groups);
        assert_eq!(back.members["docker:db"], id);

        fs::write(&path, "{ not json").unwrap();
        assert!(load(&path).groups.is_empty());
        assert!(path.with_extension("json.bak").exists());
        fs::remove_dir_all(&dir).unwrap();
    }
}
