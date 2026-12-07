//! Small JSON files in the app's config folder (labels, map layout).
//! Updates never touch that folder, so the user's data survives them.

use serde::{de::DeserializeOwned, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

pub fn path(app: &AppHandle, file_name: &str) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join(file_name))
}

/// Reads the file, or returns the default when it is missing. An unreadable
/// file is kept as `<name>.bak` instead of being overwritten on the next save.
pub fn load<T: DeserializeOwned + Default>(path: &Path) -> T {
    let Ok(text) = fs::read_to_string(path) else { return T::default() };
    serde_json::from_str(&text).unwrap_or_else(|err| {
        eprintln!("{} is invalid ({err}); keeping a copy as .bak", path.display());
        let _ = fs::rename(path, path.with_extension("json.bak"));
        T::default()
    })
}

/// Writes then renames, so a crash never leaves a half-written file.
pub fn save<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let json = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json).map_err(|e| format!("No se pudo guardar: {e}"))?;
    fs::rename(&tmp, path).map_err(|e| format!("No se pudo guardar: {e}"))
}
