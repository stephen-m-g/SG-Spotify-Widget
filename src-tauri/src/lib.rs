mod login;
mod media;
mod panel;
mod spotify;

use tauri::{
    AppHandle, Manager, State,
    menu::{CheckMenuItem, Menu, MenuItem},
    tray::TrayIconBuilder,
};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_window_state::StateFlags;

#[tauri::command]
fn now_playing(latest: State<media::Latest>) -> Option<media::NowPlaying> {
    media::latest(&latest)
}

// `async` runs this off the main thread, since it waits on Windows.
#[tauri::command(async)]
fn control(action: media::Action) -> Result<bool, String> {
    media::control(action).map_err(|error| error.to_string())
}

#[tauri::command]
fn open_spotify(app: AppHandle) -> Result<(), String> {
    app.opener()
        .open_url("spotify:", None::<&str>)
        .map_err(|error| error.to_string())
}

/// Shows results for `query` in the Spotify app.
#[tauri::command]
fn search_spotify(app: AppHandle, query: String) -> Result<(), String> {
    app.opener()
        .open_url(
            format!("spotify:search:{}", urlencoding::encode(&query)),
            None::<&str>,
        )
        .map_err(|error| error.to_string())
}

/// The widget has no taskbar button, so the tray is how you manage and quit it.
fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let on_top = CheckMenuItem::with_id(app, "on_top", "Keep on top", true, false, None::<&str>)?;
    let disconnect =
        MenuItem::with_id(app, "disconnect", "Disconnect Spotify", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&on_top, &disconnect, &quit])?;

    TrayIconBuilder::new()
        .icon(app.default_window_icon().expect("bundled icon").clone())
        .tooltip("Now Playing Widget")
        .menu(&menu)
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "on_top" => {
                let pinned = on_top.is_checked().unwrap_or(false);
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_always_on_bottom(!pinned);
                    let _ = window.set_always_on_top(pinned);
                }
            }
            "disconnect" => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let spotify = app.state::<spotify::Spotify>();
                    if let Err(error) = spotify::disconnect(&app, &spotify).await {
                        eprintln!("could not disconnect Spotify: {error}");
                    }
                });
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::POSITION)
                .with_denylist(&[panel::LABEL])
                .build(),
        )
        .manage(media::Latest::default())
        .manage(spotify::Spotify::new())
        .invoke_handler(tauri::generate_handler![
            now_playing,
            control,
            open_spotify,
            search_spotify,
            panel::hide_panel,
            spotify::spotify_connected,
            spotify::connect_spotify,
            spotify::search_tracks,
            spotify::play_track,
            spotify::previous_track,
            spotify::neighbours
        ])
        .setup(|app| {
            build_tray(app)?;
            // New windows open in front, and the configured `alwaysOnBottom` only
            // stops later raises, so switch it off and on to send this one back.
            if let Some(window) = app.get_webview_window("main") {
                window.set_always_on_bottom(false)?;
                window.set_always_on_bottom(true)?;
            }
            // Another app may own the hotkey; the widget still works without it.
            if let Err(error) = panel::register_hotkey(app.handle()) {
                eprintln!("could not register the hotkey: {error}");
            }
            media::start(app.handle().clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running the widget");
}
