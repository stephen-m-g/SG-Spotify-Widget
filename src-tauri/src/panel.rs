//! The drop-down panel. Tapping the hotkey toggles the player; holding it opens
//! the song search box.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, PhysicalPosition};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

pub const LABEL: &str = "panel";
/// Development builds use their own, so they can run beside an installed widget.
const HOTKEY: &str = if cfg!(debug_assertions) {
    "Alt+Shift+N"
} else {
    "Alt+Shift+M"
};
const HOLD_AFTER: Duration = Duration::from_millis(300);

#[derive(Clone, Copy, PartialEq)]
enum Key {
    Up,
    /// Down, but not for long enough to count as a hold. The number identifies
    /// this press, so an old timer can't act on a newer one.
    Down(u64),
    Held,
}

pub fn register_hotkey(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let key = Arc::new(Mutex::new(Key::Up));
    let presses = Mutex::new(0_u64);

    app.plugin(tauri_plugin_global_shortcut::Builder::new().build())?;
    app.global_shortcut()
        .on_shortcut(HOTKEY, move |app, _, event| match event.state() {
            ShortcutState::Pressed => {
                let mut current = key.lock().unwrap();
                if *current != Key::Up {
                    return; // Keyboard auto-repeat.
                }
                let mut count = presses.lock().unwrap();
                *count += 1;
                let press = Key::Down(*count);
                *current = press;

                let (key, app) = (key.clone(), app.clone());
                std::thread::spawn(move || {
                    std::thread::sleep(HOLD_AFTER);
                    let mut current = key.lock().unwrap();
                    if *current == press {
                        *current = Key::Held;
                        drop(current);
                        open(&app, "hold");
                    }
                });
            }
            ShortcutState::Released => {
                let previous = std::mem::replace(&mut *key.lock().unwrap(), Key::Up);
                if matches!(previous, Key::Down(_)) {
                    open(app, "tap");
                }
            }
        })?;
    Ok(())
}

/// Shows the window, then lets the UI decide what the gesture does and animate it.
fn open(app: &AppHandle, gesture: &str) {
    if let Err(error) = show(app).and_then(|()| app.emit_to(LABEL, "hotkey", gesture)) {
        eprintln!("could not open the panel: {error}");
    }
}

fn show(app: &AppHandle) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window(LABEL) else {
        return Ok(());
    };
    if !window.is_visible()? {
        // Drop down from the top centre of whichever screen the mouse is on.
        let cursor = app.cursor_position()?;
        if let Some(monitor) = app.monitor_from_point(cursor.x, cursor.y)? {
            let width = window
                .outer_size()?
                .to_logical::<f64>(window.scale_factor()?)
                .width
                * monitor.scale_factor();
            let x = monitor.position().x + (monitor.size().width as i32 - width as i32) / 2;
            window.set_position(PhysicalPosition::new(x, monitor.position().y))?;
        }
        window.show()?;
    }
    window.set_focus()
}

#[tauri::command]
pub fn hide_panel(app: AppHandle) -> Result<(), String> {
    match app.get_webview_window(LABEL) {
        Some(window) => window.hide().map_err(|error| error.to_string()),
        None => Ok(()),
    }
}
