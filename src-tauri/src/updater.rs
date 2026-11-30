//! Self-update from GitHub Releases (tauri-plugin-updater).
//!
//! Each release publishes a signed `latest.json`. PortScope checks it on start
//! and every few hours; when there is a newer version it keeps it pending and
//! offers it in the window and in the menu bar. Installing only happens when
//! the user asks, so the app never restarts in the middle of their work.

use crate::tray;
use std::sync::Mutex;
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

const CHECK_EVERY: Duration = Duration::from_secs(6 * 60 * 60);

pub const EVENT_UPDATE: &str = "update-available";

#[derive(Default)]
pub struct Pending(Mutex<Option<Update>>);

pub fn setup(app: &AppHandle) {
    app.manage(Pending::default());
    let handle = app.clone();
    thread::spawn(move || loop {
        tauri::async_runtime::block_on(check(&handle));
        thread::sleep(CHECK_EVERY);
    });
}

/// Version waiting to be installed, if any.
pub fn pending_version(app: &AppHandle) -> Option<String> {
    let state = app.try_state::<Pending>()?;
    let pending = state.0.lock().unwrap();
    pending.as_ref().map(|u| u.version.clone())
}

async fn check(app: &AppHandle) {
    let result = match app.updater() {
        Ok(updater) => updater.check().await,
        Err(err) => Err(err),
    };
    match result {
        Ok(Some(update)) => {
            let version = update.version.clone();
            let is_new = pending_version(app).as_deref() != Some(version.as_str());
            *app.state::<Pending>().0.lock().unwrap() = Some(update);
            if is_new {
                let _ = app.emit(EVENT_UPDATE, &version);
                tray::log(app, "portscope", format!("nueva versión disponible: v{version}"), "up");
                tray::rebuild_menu(app);
            }
        }
        Ok(None) => {}
        // Offline or GitHub unreachable: try again on the next round, quietly.
        Err(err) => eprintln!("update check failed: {err}"),
    }
}

/// Downloads and installs the pending update, then restarts PortScope.
pub async fn install(app: AppHandle) -> Result<(), String> {
    let update = app
        .state::<Pending>()
        .0
        .lock()
        .unwrap()
        .clone()
        .ok_or("No hay actualizaciones pendientes")?;

    tray::log(&app, "portscope", format!("descargando v{}…", update.version), "");
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|e| format!("No se pudo actualizar: {e}"))?;
    app.restart();
}
