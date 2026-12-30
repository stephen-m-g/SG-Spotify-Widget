mod focus;
mod login;
mod media;
mod panel;
mod spotify;
mod together;

use tauri::{
    AppHandle, Manager, State, WindowEvent,
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
};
use tauri_plugin_opener::OpenerExt;

#[tauri::command]
fn now_playing(latest: State<media::Latest>) -> Option<media::NowPlaying> {
    media::latest(&latest)
}

// `async` runs this off the main thread, since it waits on Windows.
#[tauri::command(async)]
fn control(action: media::Action) -> Result<bool, String> {
    media::control(action).map_err(|error| error.to_string())
}

/// Goes to Spotify's window, or starts it if there isn't one.
#[tauri::command]
fn open_spotify(app: AppHandle) -> Result<(), String> {
    if focus::spotify() {
        return Ok(());
    }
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

/// Nothing shows until the hotkey is pressed, so the tray is how you quit.
fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let disconnect =
        MenuItem::with_id(app, "disconnect", "Disconnect Spotify", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&disconnect, &quit])?;

    TrayIconBuilder::new()
        .icon(app.default_window_icon().expect("bundled icon").clone())
        .tooltip("Now Playing Widget")
        .menu(&menu)
        .on_menu_event(move |app, event| match event.id().as_ref() {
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
        .manage(media::Latest::default())
        .manage(spotify::Spotify::new())
        .invoke_handler(tauri::generate_handler![
            now_playing,
            control,
            open_spotify,
            search_spotify,
            panel::hide_panel,
            panel::close_widgets,
            spotify::spotify_connected,
            spotify::connect_spotify,
            spotify::request_song,
            spotify::previous_track,
            spotify::neighbours
        ])
        .setup(|app| {
            build_tray(app)?;
            // Another app may own the hotkey; the tray still lets you quit.
            if let Err(error) = panel::register_hotkey(app.handle()) {
                eprintln!("could not register the hotkey: {error}");
            }
            panel::join_widgets(app.handle())?;
            media::start(app.handle().clone());
            Ok(())
        })
        // Closing the only window, as Alt+F4 does, would quit. Put it away instead.
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = window.hide();
            }
            WindowEvent::Focused(false) => together::left(),
            _ => {}
        })
        .run(tauri::generate_context!())
        .expect("error while running the widget");
}
