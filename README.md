# Now Playing Widget

A small Windows widget that shows and controls what Spotify is playing. It stays
out of sight until you press its hotkey.
The current song and its controls come from Windows' media sessions, with no login.
Connecting Spotify adds song requests and the previous/next song names.

## Setup

Needs Node, Rust and the Microsoft C++ Build Tools.

    npm install
    npm run tauri dev      # run the widget with hot reload
    npm run tauri build    # make an installer
    npm run dev            # UI only, in a browser, with demo data

Press Alt+Shift+M to drop the player down from the top of the screen. Space plays
or pauses, and the left and right arrows skip. Point at either end of it to see
the previous or next song, and click there to play it. Click the middle to go to
Spotify's window.

Hold the hotkey to request a song instead: type a song or artist and press Enter,
and the first song found is added to your queue. It then shows what's playing. Esc
or clicking away closes either one. Quit from the tray icon.

Alt+Shift+A opens or closes all of my widgets that are running at once.

When run with `tauri dev` the hotkey is Alt+Shift+N, and the shared one is
Alt+Shift+D, so it can run beside the installed widget.

## Connecting Spotify

1. Create an app at https://developer.spotify.com/dashboard (needs Premium), with
   the redirect URI `http://127.0.0.1:43821/callback`.
2. Put its Client ID in `CLIENT_ID` in `src-tauri/src/login.rs`. Never add the
   client secret; the login doesn't use it.
3. Press the hotkey and choose Connect Spotify.

The login lasts 180 days and is kept in Windows Credential Manager. Remove it with
Disconnect Spotify in the tray menu.

A requested song plays after any others you have queued, and then your playlist
carries on. If nothing is playing, or it's paused, the song starts at once, unless
others are queued before it.

## Layout

- `src/` – React UI
- `src-tauri/src/media.rs` – reads and controls Spotify through Windows
- `src-tauri/src/panel.rs` – the hotkey and the drop-down window
- `src-tauri/src/focus.rs` – brings Spotify's window to the front
- `src-tauri/src/login.rs` – signing in and storing the login
- `src-tauri/src/spotify.rs` – requests and previous/next through Spotify's API
- `src-tauri/src/together.rs` – the hotkey shared with the other widgets, which have
  the same file
- `src-tauri/src/lib.rs` – the tray and the commands the UI can call
- `src-tauri/tauri.conf.json` – window size and behaviour
