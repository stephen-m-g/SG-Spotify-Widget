//! Spotify's Web API: used only for what Windows' media sessions can't provide,
//! which is finding and queueing a requested song, and naming the songs either side.

use std::time::{Duration, Instant};

use reqwest::{Client, Method, RequestBuilder, Response, StatusCode, header::CONTENT_LENGTH};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::json;
use tauri::{AppHandle, Emitter, State, async_runtime::Mutex};

use crate::{login, media};

const API: &str = "https://api.spotify.com/v1";
const TOKEN_URL: &str = "https://accounts.spotify.com/api/token";
const NOT_CONNECTED: &str = "Connect Spotify first.";

/// Errors are messages for the UI to show.
type Result<T> = std::result::Result<T, String>;

pub struct Spotify {
    http: Client,
    /// Held while refreshing, so two requests can't both spend a refresh token.
    access: Mutex<Option<Access>>,
    /// The last request, until it shows up in the queue.
    requested: Mutex<Option<Requested>>,
}

struct Access {
    token: String,
    expires: Instant,
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    expires_in: u64,
    /// Left out when the existing refresh token is still good.
    refresh_token: Option<String>,
}

#[derive(Deserialize)]
struct TokenError {
    error: String,
}

/// A track as Spotify sends it. Podcast episodes have no artists or album.
#[derive(Clone, Deserialize)]
struct ApiTrack {
    name: String,
    uri: String,
    #[serde(default)]
    artists: Vec<Artist>,
    #[serde(default)]
    album: Album,
}

#[derive(Clone, Deserialize)]
struct Artist {
    name: String,
}

#[derive(Clone, Deserialize, Default)]
struct Album {
    #[serde(default)]
    images: Vec<Image>,
}

#[derive(Clone, Deserialize)]
struct Image {
    url: String,
}

#[derive(Deserialize)]
struct SearchResponse {
    tracks: Page<ApiTrack>,
}

#[derive(Deserialize)]
struct Page<T> {
    items: Vec<T>,
    /// Where to find the next page, if there is one.
    next: Option<String>,
}

/// A playlist wraps each of its songs, and an album doesn't.
#[derive(Deserialize)]
#[serde(untagged)]
enum Listed {
    // First, because anything matches a variant whose fields are all optional.
    InAlbum(ApiTrack),
    InPlaylist { item: Option<ApiTrack> },
}

impl Listed {
    fn track(self) -> Option<ApiTrack> {
        match self {
            Self::InPlaylist { item } => item,
            Self::InAlbum(track) => Some(track),
        }
    }
}

#[derive(Deserialize)]
struct Playback {
    #[serde(default)]
    is_playing: bool,
    #[serde(default)]
    shuffle_state: bool,
    context: Option<Context>,
    item: Option<ApiTrack>,
}

/// The playlist, album or similar that a song is playing from.
#[derive(Deserialize)]
struct Context {
    uri: String,
}

#[derive(Deserialize)]
struct Queue {
    currently_playing: Option<ApiTrack>,
    queue: Vec<ApiTrack>,
}

#[derive(Deserialize)]
struct Played {
    track: ApiTrack,
    context: Option<Context>,
}

#[derive(Deserialize)]
struct Devices {
    devices: Vec<Device>,
}

#[derive(Deserialize)]
struct Device {
    id: Option<String>,
    is_restricted: bool,
    #[serde(rename = "type")]
    kind: String,
}

/// A track as the UI wants it.
#[derive(Serialize)]
pub struct Track {
    name: String,
    artist: String,
    uri: String,
    art: Option<String>,
}

/// The song a request found.
#[derive(Serialize)]
pub struct Request {
    track: Track,
    /// Started, as nothing was playing. Otherwise it's in the queue.
    playing: bool,
}

#[derive(Serialize)]
pub struct Neighbours {
    previous: Option<Track>,
    upcoming: Vec<Track>,
}

/// A song that was just added to the queue. Spotify takes a moment to include it
/// when asked what's next.
struct Requested {
    track: ApiTrack,
    /// How often it was coming up already, such as later in the playlist.
    before: usize,
}

impl Requested {
    fn count(track: &ApiTrack, queue: &[ApiTrack]) -> usize {
        queue.iter().filter(|t| t.is(track)).count()
    }

    fn is_in(&self, queue: &[ApiTrack]) -> bool {
        Self::count(&self.track, queue) > self.before
    }
}

impl ApiTrack {
    /// Spotify may swap in another release of the same song, with its own URI.
    fn is(&self, other: &ApiTrack) -> bool {
        self.uri == other.uri || (self.name == other.name && self.artist() == other.artist())
    }

    fn artist(&self) -> String {
        let names: Vec<_> = self.artists.iter().map(|a| a.name.as_str()).collect();
        names.join(", ")
    }
}

impl Track {
    /// Spotify may swap in another release of the same song, with its own URI.
    fn is(&self, other: &ApiTrack) -> bool {
        self.uri == other.uri || (self.name == other.name && self.artist == other.artist())
    }
}

impl From<ApiTrack> for Track {
    fn from(track: ApiTrack) -> Self {
        Self {
            artist: track.artist(),
            name: track.name,
            uri: track.uri,
            // Spotify lists images largest first, usually 640, 300 and 64 pixels.
            art: {
                let mut images = track.album.images;
                let middle = images.len() / 2;
                (!images.is_empty()).then(|| images.swap_remove(middle).url)
            },
        }
    }
}

impl Spotify {
    pub fn new() -> Self {
        Self {
            http: Client::builder()
                .timeout(Duration::from_secs(10))
                .build()
                .expect("HTTP client"),
            access: Mutex::new(None),
            requested: Mutex::new(None),
        }
    }

    /// Trades a login code or refresh token for an access token.
    async fn request_token(&self, app: &AppHandle, form: &[(&str, &str)]) -> Result<Access> {
        let response = self
            .http
            .post(TOKEN_URL)
            .form(form)
            .send()
            .await
            .map_err(offline)?;
        if !response.status().is_success() {
            let status = response.status();
            let error = response.json::<TokenError>().await.map(|e| e.error);
            return Err(match error.as_deref() {
                Ok("invalid_grant") => {
                    login::forget()?;
                    announce(app);
                    "Your Spotify login has expired. Connect again.".into()
                }
                Ok("invalid_client") => "Spotify doesn't recognise the app's Client ID.".into(),
                _ => format!("Spotify login failed ({status}). Try again shortly."),
            });
        }
        let tokens: TokenResponse = response.json().await.map_err(unexpected)?;
        if let Some(refresh_token) = tokens.refresh_token {
            login::remember(&refresh_token)?;
        }
        Ok(Access {
            token: tokens.access_token,
            // Renew a minute early, so a token can't expire mid-request.
            expires: Instant::now() + Duration::from_secs(tokens.expires_in.saturating_sub(60)),
        })
    }

    async fn token(&self, app: &AppHandle) -> Result<String> {
        let mut access = self.access.lock().await;
        if let Some(current) = access.as_ref().filter(|a| a.expires > Instant::now()) {
            return Ok(current.token.clone());
        }
        *access = None;
        let refresh_token = login::saved()?.ok_or(NOT_CONNECTED)?;
        let renewed = self
            .request_token(
                app,
                &[
                    ("grant_type", "refresh_token"),
                    ("refresh_token", &refresh_token),
                    ("client_id", login::CLIENT_ID),
                ],
            )
            .await?;
        Ok(access.insert(renewed).token.clone())
    }

    async fn get<T: DeserializeOwned>(
        &self,
        app: &AppHandle,
        path: &str,
        query: &[(&str, &str)],
    ) -> Result<T> {
        let response = self
            .http
            .get(format!("{API}{path}"))
            .bearer_auth(self.token(app).await?)
            .query(query)
            .send()
            .await
            .map_err(offline)?;
        let response = check(response)?;
        // Spotify has nothing to say, such as when nothing is playing.
        if response.status() == StatusCode::NO_CONTENT {
            return serde_json::from_value(json!({}))
                .map_err(|_| "Nothing is playing on Spotify.".into());
        }
        response.json().await.map_err(unexpected)
    }

    async fn start(&self, app: &AppHandle, uri: &str, device: Option<&str>) -> Result<Response> {
        let mut request = self
            .http
            .request(Method::PUT, format!("{API}/me/player/play"))
            .bearer_auth(self.token(app).await?)
            .json(&json!({ "uris": [uri] }));
        if let Some(id) = device {
            request = request.query(&[("device_id", id)]);
        }
        request.send().await.map_err(offline)
    }

    async fn post(&self, app: &AppHandle, path: &str, query: &[(&str, &str)]) -> Result<Response> {
        empty_post(&self.http, &format!("{API}{path}"))
            .bearer_auth(self.token(app).await?)
            .query(query)
            .send()
            .await
            .map_err(offline)
    }

    /// Whether `track` is the next song. A song that was just queued can take a
    /// moment to show up.
    async fn is_next(&self, app: &AppHandle, track: &Track) -> Result<bool> {
        for attempt in 0..12 {
            if attempt > 0 {
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
            let found: Queue = self.get(app, "/me/player/queue", &[]).await?;
            if found.queue.first().is_some_and(|next| track.is(next)) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Skips to a song that was just queued. If others were queued before it,
    /// this leaves it to wait its turn, and says so with `false`.
    async fn skip_to(&self, app: &AppHandle, track: &Track) -> Result<bool> {
        if !self.is_next(app, track).await? {
            return Ok(false);
        }
        check(self.post(app, "/me/player/next", &[]).await?)?;
        // Skipping normally starts a paused player, and then this is refused.
        let resumed = self
            .http
            .put(format!("{API}/me/player/play"))
            .header(CONTENT_LENGTH, 0)
            .bearer_auth(self.token(app).await?)
            .send()
            .await
            .map_err(offline)?;
        eprintln!("request: resuming after the skip: {}", resumed.status());
        Ok(true)
    }

    async fn back(&self, app: &AppHandle) -> Result<()> {
        check(self.post(app, "/me/player/previous", &[]).await?).map(|_| ())
    }
}

/// Spotify answers "411 Length Required" to a POST without a
/// Content-Length, and reqwest leaves it out when there is no body.
fn empty_post(http: &Client, url: &str) -> RequestBuilder {
    http.post(url).header(CONTENT_LENGTH, 0)
}

fn offline(_: reqwest::Error) -> String {
    "Couldn't reach Spotify. Check your connection.".into()
}

fn unexpected(error: reqwest::Error) -> String {
    eprintln!("unexpected reply from Spotify: {error:?}");
    "Spotify sent a reply this widget doesn't understand.".into()
}

fn check(response: Response) -> Result<Response> {
    match response.status() {
        status if status.is_success() => Ok(response),
        StatusCode::UNAUTHORIZED => Err("Spotify rejected the login. Connect again.".into()),
        StatusCode::FORBIDDEN => {
            Err("Spotify refused that. It needs Premium and an account the app allows.".into())
        }
        StatusCode::NOT_FOUND => Err("Open Spotify, then try again.".into()),
        StatusCode::TOO_MANY_REQUESTS => {
            Err("Spotify is limiting requests. Try again later.".into())
        }
        status => Err(format!("Spotify had a problem ({status}).")),
    }
}

/// Tells the UI whether an account is connected.
fn announce(app: &AppHandle) {
    let _ = app.emit(
        "spotify-connected",
        login::saved().is_ok_and(|t| t.is_some()),
    );
}

#[tauri::command]
pub fn spotify_connected() -> Result<bool> {
    Ok(login::saved()?.is_some())
}

#[tauri::command]
pub async fn connect_spotify(app: AppHandle, spotify: State<'_, Spotify>) -> Result<()> {
    let grant = login::ask_in_browser(&app).await?;
    let access = spotify
        .request_token(
            &app,
            &[
                ("grant_type", "authorization_code"),
                ("code", &grant.code),
                ("redirect_uri", login::REDIRECT_URI),
                ("client_id", login::CLIENT_ID),
                ("code_verifier", &grant.verifier),
            ],
        )
        .await?;
    *spotify.access.lock().await = Some(access);
    announce(&app);
    Ok(())
}

pub async fn disconnect(app: &AppHandle, spotify: &Spotify) -> Result<()> {
    let mut access = spotify.access.lock().await;
    *access = None;
    login::forget()?;
    announce(app);
    Ok(())
}

/// Adds the first song found for `query` to the queue, so the playlist carries
/// on after it. If nothing is playing, it starts the song too.
#[tauri::command]
pub async fn request_song(
    app: AppHandle,
    spotify: State<'_, Spotify>,
    query: String,
) -> Result<Request> {
    let query: String = query.chars().take(250).collect(); // Spotify's maximum.
    let search = [("q", query.as_str()), ("type", "track"), ("limit", "4")];
    let (found, playback, queue) = tokio::join!(
        spotify.get::<SearchResponse>(&app, "/search", &search),
        spotify.get::<Playback>(&app, "/me/player", &[]),
        spotify.get::<Queue>(&app, "/me/player/queue", &[]),
    );
    let found = found?;
    // If it can't tell, don't risk interrupting a song.
    let paused = playback.is_ok_and(|p| !p.is_playing);
    let track = found.tracks.items.into_iter().next();
    let track = track.ok_or("No songs found.")?;
    let requested = Requested {
        before: queue.map_or(0, |found| Requested::count(&track, &found.queue)),
        track: track.clone(),
    };
    let track = Track::from(track);

    let queued = spotify
        .post(&app, "/me/player/queue", &[("uri", &track.uri)])
        .await?;
    // There's no queue when Spotify has been idle.
    if queued.status() == StatusCode::NOT_FOUND {
        start_idle(&app, &spotify, &track.uri).await?;
        return Ok(Request {
            track,
            playing: true,
        });
    }
    check(queued)?;

    // The song is queued from here on, so a failure shouldn't invite a retry
    // that would queue it twice.
    let playing = paused
        && spotify.skip_to(&app, &track).await.unwrap_or_else(|error| {
            eprintln!("queued a song but could not start it: {error}");
            false
        });
    if !playing {
        *spotify.requested.lock().await = Some(requested);
    }
    Ok(Request { track, playing })
}

/// Plays a song when Spotify has nothing playing, so has no queue to add to.
async fn start_idle(app: &AppHandle, spotify: &Spotify, uri: &str) -> Result<()> {
    let found: Devices = spotify.get(app, "/me/player/devices", &[]).await?;
    let mut usable: Vec<_> = found
        .devices
        .into_iter()
        .filter(|d| !d.is_restricted && d.id.is_some())
        .collect();
    usable.sort_by_key(|d| d.kind != "Computer");
    let device = usable.first().ok_or("Open Spotify, then try again.")?;
    check(spotify.start(app, uri, device.id.as_deref()).await?).map(|_| ())
}

/// Goes to the previous song. Windows' own command restarts the current song
/// when it's a few seconds in, so that is only used if Spotify's API can't help.
#[tauri::command]
pub async fn previous_track(app: AppHandle, spotify: State<'_, Spotify>) -> Result<()> {
    if login::saved()?.is_some() {
        match spotify.back(&app).await {
            Ok(()) => return Ok(()),
            Err(error) => eprintln!("could not go back through Spotify's API: {error}"),
        }
    }
    tauri::async_runtime::spawn_blocking(|| media::control(media::Action::Previous))
        .await
        .map_err(|error| error.to_string())?
        .map(|_| ())
        .map_err(|error| error.to_string())
}

/// The songs coming up and, if `with_previous`, the one before this. Asking for
/// that is only needed when the widget didn't see it play.
#[tauri::command]
pub async fn neighbours(
    app: AppHandle,
    spotify: State<'_, Spotify>,
    latest: State<'_, media::Latest>,
    with_previous: bool,
) -> Result<Neighbours> {
    let upcoming = upcoming(&app, &spotify, &latest).await?;
    let previous = if with_previous {
        // Not worth losing the next song over.
        previous(&app, &spotify, &latest, upcoming.first())
            .await
            .unwrap_or_else(|error| {
                eprintln!("could not look up the previous song: {error}");
                None
            })
    } else {
        None
    };
    Ok(Neighbours {
        previous: previous.map(Track::from),
        upcoming: upcoming.into_iter().map(Track::from).collect(),
    })
}

/// The queue after the song Windows says is playing. Spotify's API can trail a
/// skip or a request by a moment, so give it time to catch up.
async fn upcoming(
    app: &AppHandle,
    spotify: &Spotify,
    latest: &media::Latest,
) -> Result<Vec<ApiTrack>> {
    let mut tries = 0;
    loop {
        let found: Queue = spotify.get(app, "/me/player/queue", &[]).await?;
        tries += 1;
        let title = latest.title();
        let found = found.after(title.as_deref());

        let mut requested = spotify.requested.lock().await;
        let waiting = requested.as_ref().is_some_and(|requested| {
            let started = title.as_ref() == Some(&requested.track.name);
            let (Ok(queue) | Err(queue)) = &found;
            !started && !requested.is_in(queue)
        });
        // It may be too far down the queue to be listed, so don't wait forever.
        if !waiting || tries == 12 {
            *requested = None;
        }
        let waiting = requested.is_some();
        drop(requested);

        match found {
            Ok(upcoming) if !waiting => return Ok(upcoming),
            // The names may just be written differently, so trust Spotify.
            Err(queue) if !waiting && tries >= 5 => return Ok(queue),
            _ => tokio::time::sleep(Duration::from_millis(400)).await,
        }
    }
}

impl Queue {
    /// What follows the song called `title`, or the whole queue as an error if
    /// that song isn't in it.
    fn after(mut self, title: Option<&str>) -> std::result::Result<Vec<ApiTrack>, Vec<ApiTrack>> {
        if self.currently_playing.as_ref().map(|t| t.name.as_str()) == title {
            return Ok(self.queue);
        }
        match self
            .queue
            .iter()
            .position(|t| Some(t.name.as_str()) == title)
        {
            Some(place) => Ok(self.queue.split_off(place + 1)),
            None => Err(self.queue),
        }
    }
}

/// The song before this one in its playlist or album. When shuffling, or if the
/// list can't be read, it's the last song played from there.
async fn previous(
    app: &AppHandle,
    spotify: &Spotify,
    latest: &media::Latest,
    next: Option<&ApiTrack>,
) -> Result<Option<ApiTrack>> {
    let playback: Playback = spotify.get(app, "/me/player", &[]).await?;
    let (Some(context), Some(current)) = (playback.context, playback.item) else {
        return Ok(None);
    };
    if !playback.shuffle_state {
        match in_list(app, spotify, &context.uri, &current, next).await {
            Ok(Place::After(track)) => {
                return Ok(Some(ApiTrack {
                    // Songs listed for an album leave out the album itself.
                    album: if track.album.images.is_empty() {
                        current.album
                    } else {
                        track.album
                    },
                    ..*track
                }));
            }
            Ok(Place::First) => return Ok(None),
            Ok(Place::Unknown) => {}
            Err(error) => eprintln!("could not read the playlist or album: {error}"),
        }
    }
    let history: Page<Played> = spotify
        .get(app, "/me/player/recently-played", &[("limit", "20")])
        .await?;
    Ok(history
        .items
        .into_iter()
        .filter(|p| p.context.as_ref().is_some_and(|c| c.uri == context.uri))
        .map(|p| p.track)
        .find(|t| !t.is(&current) && !latest.has_seen(&t.name)))
}

/// Where the current song is in a playlist or album.
enum Place {
    First,
    After(Box<ApiTrack>),
    Unknown,
}

/// Long playlists are read a page at a time, and only this far.
const MAX_PAGES: usize = 10;

async fn in_list(
    app: &AppHandle,
    spotify: &Spotify,
    context: &str,
    current: &ApiTrack,
    next: Option<&ApiTrack>,
) -> Result<Place> {
    let mut parts = context.split(':').skip(1);
    let (path, size) = match (parts.next(), parts.next()) {
        (Some("playlist"), Some(id)) => (format!("/playlists/{id}/items"), 100),
        (Some("album"), Some(id)) => (format!("/albums/{id}/tracks"), 50),
        _ => return Ok(Place::Unknown),
    };
    let mut tracks: Vec<ApiTrack> = Vec::new();
    for page in 0..MAX_PAGES {
        let (limit, offset) = (size.to_string(), (page * size).to_string());
        let found: Page<Listed> = spotify
            .get(app, &path, &[("limit", &limit), ("offset", &offset)])
            .await?;
        tracks.extend(found.items.into_iter().filter_map(Listed::track));
        if let Some(place) = place(&tracks, current, next) {
            return Ok(match place.checked_sub(1) {
                Some(before) => Place::After(Box::new(tracks.swap_remove(before))),
                None => Place::First,
            });
        }
        if found.next.is_none() {
            break;
        }
    }
    Ok(Place::Unknown)
}

/// Finds `current` by the song after it as well. The user may have sorted the
/// playlist differently in Spotify, and then its order here means nothing.
fn place(tracks: &[ApiTrack], current: &ApiTrack, next: Option<&ApiTrack>) -> Option<usize> {
    let next = next?;
    tracks
        .windows(2)
        .position(|pair| pair[0].is(current) && pair[1].is(next))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_tracks_and_episodes() {
        let queue: Queue = serde_json::from_value(json!({
            "currently_playing": null,
            "queue": [
                {
                    "name": "Song", "uri": "spotify:track:1",
                    "artists": [{ "name": "A" }, { "name": "B" }],
                    "album": { "images": [{ "url": "big" }, { "url": "small" }] }
                },
                { "name": "Episode", "uri": "spotify:episode:2" }
            ]
        }))
        .unwrap();
        let tracks: Vec<Track> = queue.queue.into_iter().map(Track::from).collect();
        assert_eq!(tracks[0].artist, "A, B");
        assert_eq!(tracks[0].art.as_deref(), Some("small"));
        assert_eq!(tracks[1].name, "Episode");
        assert_eq!(tracks[1].art, None);
    }

    fn tracks(names: &[&str]) -> Vec<ApiTrack> {
        let track = |name| json!({ "name": name, "uri": format!("spotify:track:{name}") });
        serde_json::from_value(names.iter().map(track).collect()).unwrap()
    }

    fn names(tracks: &[ApiTrack]) -> Vec<&str> {
        tracks.iter().map(|t| t.name.as_str()).collect()
    }

    #[test]
    fn reads_the_queue_from_the_song_windows_reports() {
        let queue = || Queue {
            currently_playing: tracks(&["a"]).pop(),
            queue: tracks(&["b", "c", "d"]),
        };
        assert_eq!(
            names(&queue().after(Some("a")).ok().unwrap()),
            ["b", "c", "d"]
        );
        assert_eq!(names(&queue().after(Some("c")).ok().unwrap()), ["d"]);
        assert!(queue().after(Some("z")).is_err());
    }

    #[test]
    fn places_a_song_only_if_the_next_one_agrees() {
        let list = tracks(&["a", "b", "x", "b", "c"]);
        let find = |current: &str, next: &str| {
            place(&list, &tracks(&[current])[0], tracks(&[next]).first())
        };
        assert_eq!(find("b", "c"), Some(3));
        assert_eq!(find("a", "b"), Some(0));
        assert_eq!(find("a", "c"), None);
        assert_eq!(place(&list, &list[1], None), None);
    }

    #[test]
    fn reads_songs_from_playlists_and_albums() {
        let page: Page<Listed> = serde_json::from_value(json!({
            "next": null,
            "items": [
                { "added_at": "", "item": { "name": "a", "uri": "1" } },
                { "added_at": "", "item": null },
                { "name": "b", "uri": "2", "artists": [] }
            ]
        }))
        .unwrap();
        let found: Vec<_> = page.items.into_iter().filter_map(Listed::track).collect();
        assert_eq!(names(&found), ["a", "b"]);
    }

    #[test]
    fn nothing_playing_is_not_an_error() {
        let playback: Playback = serde_json::from_value(json!({})).unwrap();
        assert!(playback.context.is_none() && playback.item.is_none());
        assert!(!playback.is_playing);
    }

    #[test]
    fn recognises_the_requested_song_in_the_queue() {
        let queued = |name: &str, uri: &str| -> ApiTrack {
            serde_json::from_value(json!({
                "name": name, "uri": uri, "artists": [{ "name": "A" }, { "name": "B" }]
            }))
            .unwrap()
        };
        let wanted = Track::from(queued("Song", "spotify:track:1"));
        assert!(wanted.is(&queued("Song", "spotify:track:1")));
        assert!(wanted.is(&queued("Song", "spotify:track:2")));
        assert!(!wanted.is(&queued("Other", "spotify:track:3")));
    }

    #[test]
    fn waits_for_a_request_to_join_the_queue() {
        let requested = |before| Requested {
            track: tracks(&["wanted"]).pop().unwrap(),
            before,
        };
        assert!(!requested(0).is_in(&tracks(&["a", "b"])));
        assert!(requested(0).is_in(&tracks(&["wanted", "a", "b"])));
        // It was already further down the playlist.
        assert!(!requested(1).is_in(&tracks(&["a", "wanted"])));
        assert!(requested(1).is_in(&tracks(&["wanted", "a", "wanted"])));
    }

    #[test]
    fn empty_posts_say_their_length() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/next", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            let mut chunk = [0; 1024];
            while !request.ends_with(b"\r\n\r\n") {
                let read = stream.read(&mut chunk).unwrap();
                assert_ne!(read, 0, "connection closed early");
                request.extend_from_slice(&chunk[..read]);
            }
            write!(stream, "HTTP/1.1 204 No Content\r\n\r\n").unwrap();
            String::from_utf8(request).unwrap().to_lowercase()
        });
        let sent = tauri::async_runtime::block_on(empty_post(&Client::new(), &url).send());
        assert!(sent.unwrap().status().is_success());
        let request = server.join().unwrap();
        assert_eq!(
            request.matches("content-length: 0\r\n").count(),
            1,
            "{request}"
        );
    }
}
