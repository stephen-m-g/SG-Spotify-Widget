//! Brings Spotify's own window to the front.

use std::path::Path;

use windows::{
    Win32::{
        Foundation::{HWND, LPARAM},
        System::Threading::{
            OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
            QueryFullProcessImageNameW,
        },
        UI::WindowsAndMessaging::{
            EnumWindows, GWL_EXSTYLE, GetWindowLongPtrW, GetWindowTextLengthW,
            GetWindowThreadProcessId, IsIconic, IsWindowVisible, SW_RESTORE, SetForegroundWindow,
            ShowWindow, WS_EX_TOPMOST,
        },
    },
    core::{BOOL, Owned, PWSTR, Result},
};

/// Returns false if Spotify has no window, as when it's closed or in the tray.
/// Windows allows this only while the widget itself is in front.
pub fn spotify() -> bool {
    let Some(window) = windows().into_iter().find(|&window| is_spotify(window)) else {
        return false;
    };
    unsafe {
        if IsIconic(window).as_bool() {
            let _ = ShowWindow(window, SW_RESTORE);
        }
        SetForegroundWindow(window).as_bool()
    }
}

/// Every top-level window, front to back.
fn windows() -> Vec<HWND> {
    unsafe extern "system" fn add(window: HWND, found: LPARAM) -> BOOL {
        // `found` is the list below, which outlives the call.
        unsafe { (*(found.0 as *mut Vec<HWND>)).push(window) };
        true.into()
    }
    let mut found = Vec::new();
    let _ = unsafe { EnumWindows(Some(add), LPARAM(&raw mut found as isize)) };
    found
}

fn is_spotify(window: HWND) -> bool {
    let shown = unsafe {
        // Spotify's miniplayer stays on top, and isn't the window to go to.
        let on_top = GetWindowLongPtrW(window, GWL_EXSTYLE) & WS_EX_TOPMOST.0 as isize != 0;
        IsWindowVisible(window).as_bool() && GetWindowTextLengthW(window) > 0 && !on_top
    };
    shown
        && program(window).is_ok_and(|path| {
            Path::new(&path)
                .file_name()
                .is_some_and(|name| name.eq_ignore_ascii_case("Spotify.exe"))
        })
}

/// The path of the program that a window belongs to.
fn program(window: HWND) -> Result<String> {
    let mut path = [0_u16; 1024];
    let mut length = path.len() as u32;
    unsafe {
        let mut id = 0;
        GetWindowThreadProcessId(window, Some(&mut id));
        let process = Owned::new(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, id)?);
        QueryFullProcessImageNameW(
            *process,
            PROCESS_NAME_WIN32,
            PWSTR(path.as_mut_ptr()),
            &mut length,
        )?;
    }
    Ok(String::from_utf16_lossy(&path[..length as usize]))
}
