//! Signing in to Spotify with OAuth's PKCE flow. The user signs in on Spotify's
//! own page in their browser, which hands a code back to a local address. Only
//! the refresh token is kept, in Windows Credential Manager.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::time::{Duration, Instant};

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use keyring::Entry;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Url};
use tauri_plugin_opener::OpenerExt;

/// From developer.spotify.com/dashboard. It identifies the app and isn't secret.
pub const CLIENT_ID: &str = "b779730b25534d6388ee22e060d05d23";

/// Must match a redirect URI registered on the dashboard exactly.
pub const REDIRECT_URI: &str = "http://127.0.0.1:43821/callback";
const ADDRESS: &str = "127.0.0.1:43821";

/// `playlist-read-private` finds the song before this one in a private playlist.
const SCOPES: &str = "user-read-playback-state user-modify-playback-state \
    user-read-recently-played playlist-read-private";
const SIGN_IN_WITHIN: Duration = Duration::from_secs(180);

type Result<T> = std::result::Result<T, String>;

pub struct Grant {
    pub code: String,
    pub verifier: String,
}

fn entry() -> Result<Entry> {
    Entry::new("com.nowplaying.widget", "spotify-refresh-token").map_err(vault_error)
}

fn vault_error(error: keyring::Error) -> String {
    format!("Windows Credential Manager: {error}")
}

pub fn saved() -> Result<Option<String>> {
    match entry()?.get_password() {
        Ok(token) => Ok(Some(token)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(vault_error(error)),
    }
}

pub fn remember(refresh_token: &str) -> Result<()> {
    entry()?.set_password(refresh_token).map_err(vault_error)
}

pub fn forget() -> Result<()> {
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(vault_error(error)),
    }
}

pub async fn ask_in_browser(app: &AppHandle) -> Result<Grant> {
    if CLIENT_ID.is_empty() {
        return Err("Add your Spotify Client ID to login.rs first.".into());
    }
    // Listen before opening the browser, so the reply can't arrive too early.
    let listener = TcpListener::bind(ADDRESS)
        .map_err(|_| "Sign-in is already open in your browser. Finish it there.")?;

    let verifier = random_text()?;
    let state = random_text()?;
    let url = Url::parse_with_params(
        "https://accounts.spotify.com/authorize",
        [
            ("client_id", CLIENT_ID),
            ("response_type", "code"),
            ("redirect_uri", REDIRECT_URI),
            ("scope", SCOPES),
            ("state", &state),
            ("code_challenge_method", "S256"),
            ("code_challenge", &challenge(&verifier)),
        ],
    )
    .map_err(|error| error.to_string())?;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|error| error.to_string())?;

    let code = tauri::async_runtime::spawn_blocking(move || {
        wait_for_code(&listener, &state, SIGN_IN_WITHIN)
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(Grant { code, verifier })
}

fn random_text() -> Result<String> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|error| error.to_string())?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier))
}

fn wait_for_code(listener: &TcpListener, state: &str, within: Duration) -> Result<String> {
    listener
        .set_nonblocking(true)
        .map_err(|error| error.to_string())?;
    let deadline = Instant::now() + within;
    while Instant::now() < deadline {
        let Ok((mut stream, _)) = listener.accept() else {
            std::thread::sleep(Duration::from_millis(100));
            continue;
        };
        // Ignore anything that isn't the reply to this sign-in.
        let reply = read_target(&mut stream).and_then(|target| parse_reply(&target, state));
        respond(&mut stream, reply.as_ref());
        if let Some(result) = reply {
            return result;
        }
    }
    Err("Spotify sign-in timed out. Try again.".into())
}

/// The path and query from the first line of an HTTP request.
fn read_target(stream: &mut TcpStream) -> Option<String> {
    stream.set_nonblocking(false).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(2))).ok()?;
    let mut request = Vec::new();
    let mut chunk = [0; 2048];
    while !request.contains(&b'\n') && request.len() < 16_384 {
        match stream.read(&mut chunk).ok()? {
            0 => break,
            read => request.extend_from_slice(&chunk[..read]),
        }
    }
    let text = String::from_utf8_lossy(&request);
    let target = text.strip_prefix("GET ")?.split(' ').next()?;
    Some(target.to_owned())
}

/// `None` if this isn't a reply to our request, going by its `state`.
fn parse_reply(target: &str, state: &str) -> Option<Result<String>> {
    let url = Url::parse(&format!("http://{ADDRESS}{target}")).ok()?;
    let param = |name| {
        url.query_pairs()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.into_owned())
    };
    if url.path() != "/callback" || param("state")? != state {
        return None;
    }
    Some(param("code").ok_or_else(|| "Spotify sign-in was cancelled.".into()))
}

fn respond(stream: &mut TcpStream, reply: Option<&Result<String>>) {
    let (status, message) = match reply {
        Some(Ok(_)) => ("200 OK", "Signed in. You can close this tab."),
        Some(Err(_)) => ("200 OK", "Sign-in cancelled. You can close this tab."),
        None => ("404 Not Found", "Not found."),
    };
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\n\
         Content-Length: {}\r\nConnection: close\r\n\r\n{message}",
        message.len()
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn challenge_matches_the_rfc_7636_example() {
        assert_eq!(
            challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn ignores_replies_with_the_wrong_state() {
        assert!(parse_reply("/callback?code=c&state=other", "mine").is_none());
        assert!(parse_reply("/callback?code=c", "mine").is_none());
        assert!(parse_reply("/favicon.ico", "mine").is_none());
        let denied = parse_reply("/callback?error=access_denied&state=mine", "mine");
        assert!(denied.unwrap().is_err());
    }

    #[test]
    fn takes_the_code_from_a_real_request() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let browser = std::thread::spawn(move || {
            let visit = |target: &str| {
                let mut stream = TcpStream::connect(address).unwrap();
                write!(stream, "GET {target} HTTP/1.1\r\nHost: x\r\n\r\n").unwrap();
                let mut reply = String::new();
                stream.read_to_string(&mut reply).unwrap();
                reply
            };
            (
                visit("/favicon.ico"),
                visit("/callback?code=a%2Fb&state=mine"),
            )
        });
        let code = wait_for_code(&listener, "mine", Duration::from_secs(5));
        assert_eq!(code.unwrap(), "a/b");
        let (stray, signed_in) = browser.join().unwrap();
        assert!(stray.starts_with("HTTP/1.1 404"));
        assert!(signed_in.contains("Signed in"));
    }
}
