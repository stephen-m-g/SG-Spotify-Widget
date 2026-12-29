# Now Playing Widget

A small Windows desktop widget that shows and controls what Spotify is playing.
The current song and its controls come from Windows' media sessions, with no login.
Connecting Spotify adds direct play from search and the previous/next song names.

## Setup

Needs Node, Rust and the Microsoft C++ Build Tools.

    npm install
    npm run tauri dev      # run the widget with hot reload
    npm run tauri build    # make an installer
    npm run dev            # UI only, in a browser, with demo data

Drag the card to move it. Quit, or keep it on top, from the tray icon.

Press Alt+Shift+M to drop the player down from the top of the screen. Space plays
or pauses, and the left and right arrows skip. Point at either end of it to see
the previous or next song. Hold the hotkey
to search for a song instead. Esc or clicking away closes either one. When run with
`tauri dev` the hotkey is Alt+Shift+N, so it can run beside the installed widget.

## Connecting Spotify

1. Create an app at https://developer.spotify.com/dashboard (needs Premium), with
   the redirect URI `http://127.0.0.1:43821/callback`.
2. Put its Client ID in `CLIENT_ID` in `src-tauri/src/login.rs`. Never add the
   client secret; the login doesn't use it.
3. Press the hotkey and choose Connect Spotify.

The login lasts 180 days and is kept in Windows Credential Manager. Remove it with
Disconnect Spotify in the tray menu.

A requested song is queued and skipped to, so your playlist carries on after it. If
you already have songs queued, those play first.

## Layout

- `src/` – React UI
- `src-tauri/src/media.rs` – reads and controls Spotify through Windows
- `src-tauri/src/panel.rs` – the hotkey and the drop-down window
- `src-tauri/src/login.rs` – signing in and storing the login
- `src-tauri/src/spotify.rs` – search, play and previous/next through Spotify's API
- `src-tauri/src/lib.rs` – window, tray and the commands the UI can call
- `src-tauri/tauri.conf.json` – window size and behaviour
