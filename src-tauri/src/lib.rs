mod actions;
mod labels;
mod map;
mod persist;
mod ports;
mod tray;
mod updater;

use labels::Group;
use map::{MapState, NodePos, NotePatch};
use ports::PortEntry;
use tauri::{AppHandle, WindowEvent};

/// Runs blocking work (spawning lsof/ps/docker) off the main thread so the UI stays responsive.
async fn blocking<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn list_ports(app: AppHandle) -> Result<Vec<PortEntry>, String> {
    let mut entries = blocking(ports::list_ports).await?;
    labels::apply(&app, &mut entries);
    tray::publish(&app, entries.clone());
    Ok(entries)
}

// --- Custom names and groups (labels.rs) -----------------------------------

/// Saves a label change and refreshes the window and the menu bar with it.
fn relabel<F>(app: &AppHandle, f: F) -> Result<Vec<Group>, String>
where
    F: FnOnce(&mut labels::Labels) -> Result<(), String>,
{
    let groups = labels::update(app, f)?;
    tray::republish(app);
    Ok(groups)
}

#[tauri::command]
fn get_groups(app: AppHandle) -> Vec<Group> {
    labels::current(&app).groups
}

#[tauri::command]
fn rename_app(app: AppHandle, key: String, name: String) -> Result<Vec<Group>, String> {
    relabel(&app, |l| {
        l.rename_app(&key, &name);
        Ok(())
    })
}

/// Creates a group and, when `key` is given, moves that app into it.
#[tauri::command]
fn create_group(app: AppHandle, name: String, key: Option<String>) -> Result<Vec<Group>, String> {
    relabel(&app, |l| {
        let id = l.create_group(&name)?;
        match key {
            Some(k) => l.assign(&k, Some(&id)),
            None => Ok(()),
        }
    })
}

#[tauri::command]
fn rename_group(app: AppHandle, id: String, name: String) -> Result<Vec<Group>, String> {
    relabel(&app, |l| l.rename_group(&id, &name))
}

#[tauri::command]
fn delete_group(app: AppHandle, id: String) -> Result<Vec<Group>, String> {
    relabel(&app, |l| {
        l.delete_group(&id);
        Ok(())
    })
}

#[tauri::command]
fn assign_group(app: AppHandle, key: String, group_id: Option<String>) -> Result<Vec<Group>, String> {
    relabel(&app, |l| l.assign(&key, group_id.as_deref()))
}

#[tauri::command]
fn set_group_collapsed(app: AppHandle, id: String, collapsed: bool) -> Result<Vec<Group>, String> {
    // Only the window shows this; no need to rebuild the menu bar.
    labels::update(&app, |l| l.set_collapsed(&id, collapsed))
}

#[tauri::command]
async fn stop_group(app: AppHandle, id: String) -> Result<(), String> {
    blocking(move || {
        tray::stop_group(&app, &id);
        Ok(())
    })
    .await
}

#[tauri::command]
async fn find_free_port(start: u16, end: u16) -> Result<u16, String> {
    blocking(move || ports::find_free_port(start, end)).await
}

#[tauri::command]
async fn kill_process(pid: u32, force: bool) -> Result<(), String> {
    blocking(move || actions::kill_process(pid, force)).await
}

#[tauri::command]
async fn stop_container(name: String) -> Result<(), String> {
    blocking(move || actions::stop_container(&name)).await
}

#[tauri::command]
fn open_url(port: u16) -> Result<(), String> {
    actions::open_url(port)
}

#[tauri::command]
fn reveal_folder(path: String) -> Result<(), String> {
    actions::reveal_folder(&path)
}

#[tauri::command]
fn open_in_editor(path: String) -> Result<(), String> {
    actions::open_in_editor(&path)
}

#[tauri::command]
fn pending_update(app: AppHandle) -> Option<String> {
    updater::pending_version(&app)
}

#[tauri::command]
async fn install_update(app: AppHandle) -> Result<(), String> {
    updater::install(app).await
}

// --- Map view (map.rs) -------------------------------------------------------

#[tauri::command]
fn get_map(app: AppHandle) -> MapState {
    map::current(&app)
}

/// `auto`: the view placing new apps by itself, which is not an undoable step.
#[tauri::command]
fn move_map_nodes(app: AppHandle, moves: Vec<NodePos>, auto: Option<bool>) -> Result<MapState, String> {
    let f = |m: &mut MapState| {
        m.move_nodes(&moves);
        Ok(())
    };
    if auto == Some(true) {
        map::update_untracked(&app, f)
    } else {
        map::update(&app, f)
    }
}

/// Deletes several notes/shapes and connections as one undoable step.
#[tauri::command]
fn delete_map_items(app: AppHandle, notes: Vec<String>, edges: Vec<String>) -> Result<MapState, String> {
    map::update(&app, |m| {
        edges.iter().for_each(|e| m.remove_edge(e));
        notes.iter().for_each(|n| m.delete_note(n));
        Ok(())
    })
}

#[tauri::command]
fn undo_map(app: AppHandle) -> Result<MapState, String> {
    map::step(&app, false)
}

#[tauri::command]
fn redo_map(app: AppHandle) -> Result<MapState, String> {
    map::step(&app, true)
}

#[tauri::command]
fn connect_apps(app: AppHandle, source: String, target: String) -> Result<MapState, String> {
    map::update(&app, |m| m.connect(&source, &target))
}

#[tauri::command]
fn confirm_map_edge(app: AppHandle, id: String) -> Result<MapState, String> {
    map::update(&app, |m| {
        m.confirm_edge(&id);
        Ok(())
    })
}

#[tauri::command]
fn remove_map_edge(app: AppHandle, id: String) -> Result<MapState, String> {
    map::update(&app, |m| {
        m.remove_edge(&id);
        Ok(())
    })
}

#[tauri::command]
fn forget_map_node(app: AppHandle, key: String) -> Result<MapState, String> {
    map::update(&app, |m| {
        m.forget_node(&key);
        Ok(())
    })
}

#[tauri::command]
fn set_map_color(app: AppHandle, key: String, color: Option<String>) -> Result<MapState, String> {
    map::update(&app, |m| m.set_node_color(&key, color.as_deref()))
}

/// Adds a sticky note (`kind` = "note") or a shape ("rect", "ellipse", …).
#[tauri::command]
fn add_note(app: AppHandle, id: String, x: f64, y: f64, color: String, kind: String) -> Result<MapState, String> {
    map::update(&app, |m| m.add_note(&id, x, y, &color, &kind))
}

/// Asks where to save an exported map and writes it. `data` is a data URL or
/// plain base64. Returns the saved path, or None if the user cancelled.
#[tauri::command]
async fn export_file(app: AppHandle, name: String, ext: String, data: String) -> Result<Option<String>, String> {
    use base64::Engine;
    use tauri_plugin_dialog::DialogExt;

    let label = match ext.as_str() {
        "png" => "Imagen PNG",
        "jpg" => "Imagen JPEG",
        "pdf" => "Documento PDF",
        _ => return Err(format!("Formato no soportado: {ext}")),
    };
    let b64 = data.split_once(',').map_or(data.as_str(), |(_, d)| d);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| format!("Exportación inválida: {e}"))?;

    blocking(move || {
        let Some(path) = app
            .dialog()
            .file()
            .set_file_name(format!("{name}.{ext}"))
            .add_filter(label, &[ext.as_str()])
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let path = path.into_path().map_err(|e| e.to_string())?;
        std::fs::write(&path, bytes).map_err(|e| format!("No se pudo guardar: {e}"))?;
        Ok(Some(path.display().to_string()))
    })
    .await
}

#[tauri::command]
fn update_note(app: AppHandle, id: String, patch: NotePatch) -> Result<MapState, String> {
    map::update(&app, |m| m.update_note(&id, patch))
}

#[tauri::command]
fn delete_note(app: AppHandle, id: String) -> Result<MapState, String> {
    map::update(&app, |m| {
        m.delete_note(&id);
        Ok(())
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            labels::setup(app.handle()); // before the tray, which shows the labels
            map::setup(app.handle());
            tray::setup(app.handle())?;
            updater::setup(app.handle());
            Ok(())
        })
        // Closing the window keeps PortScope alive in the menu bar / tray.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let _ = window.hide();
                api.prevent_close();
            }
        })
        .invoke_handler(tauri::generate_handler![
            list_ports,
            find_free_port,
            kill_process,
            stop_container,
            open_url,
            reveal_folder,
            open_in_editor,
            pending_update,
            install_update,
            get_groups,
            rename_app,
            create_group,
            rename_group,
            delete_group,
            assign_group,
            set_group_collapsed,
            stop_group,
            get_map,
            move_map_nodes,
            connect_apps,
            confirm_map_edge,
            remove_map_edge,
            forget_map_node,
            set_map_color,
            add_note,
            update_note,
            delete_note,
            delete_map_items,
            undo_map,
            redo_map,
            export_file
        ])
        .build(tauri::generate_context!())
        .expect("error while building PortScope")
        .run(|_app, _event| {
            // Clicking the Dock icon brings the hidden window back.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = _event {
                tray::show_main(_app);
            }
        });
}
