//! Reads and controls Spotify through Windows' system media sessions, the same
//! source the volume flyout uses. No Spotify login is involved.

use std::collections::HashSet;
use std::sync::{
    Mutex,
    mpsc::{Receiver, Sender, channel},
};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use windows::{
    Foundation::TypedEventHandler,
    Media::Control::{
        GlobalSystemMediaTransportControlsSession as Session,
        GlobalSystemMediaTransportControlsSessionManager as SessionManager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as PlaybackStatus,
    },
    Storage::Streams::DataReader,
    core::Result,
};

/// WinRT times count 100ns ticks, and its clock starts in 1601 rather than 1970.
const TICKS_PER_MS: i64 = 10_000;
const UNIX_EPOCH_IN_WINRT_MS: i64 = 11_644_473_600_000;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NowPlaying {
    title: String,
    artist: String,
    /// Album art as a data URL.
    art: Option<String>,
    playing: bool,
    position_ms: i64,
    duration_ms: i64,
    can_previous: bool,
    can_next: bool,
    /// The song before this one, if the widget saw it play.
    previous: Option<Song>,
}

#[derive(Clone, Serialize)]
pub struct Song {
    name: String,
    artist: String,
    art: Option<String>,
}

impl Song {
    fn is(&self, other: &Song) -> bool {
        self.name == other.name && self.artist == other.artist
    }
}

/// Each remembered song holds its cover, so don't keep them all day.
const MAX_PAST: usize = 50;

/// The songs seen since the widget started. Spotify's own history can miss
/// skipped songs, so it can't say what came before this one.
#[derive(Default)]
struct History {
    current: Option<Song>,
    past: Vec<Song>,
    seen: HashSet<String>,
}

impl History {
    fn visit(&mut self, song: Song) {
        // The title is briefly empty while Spotify changes song.
        if song.name.is_empty() {
            return;
        }
        if let Some(current) = self.current.as_mut().filter(|c| c.is(&song)) {
            // The cover can arrive after the title.
            if song.art.is_some() {
                current.art = song.art;
            }
            return;
        }
        self.seen.insert(song.name.clone());
        if self.past.last().is_some_and(|last| last.is(&song)) {
            self.past.pop(); // Went back.
        } else {
            self.past.extend(self.current.take());
            if self.past.len() > MAX_PAST {
                self.past.remove(0);
            }
        }
        self.current = Some(song);
    }
}

/// The latest state, so the UI can ask for it when it loads.
#[derive(Default)]
pub struct Latest {
    playing: Mutex<Option<NowPlaying>>,
    history: Mutex<History>,
}

impl Latest {
    pub fn title(&self) -> Option<String> {
        let playing = self.playing.lock().unwrap();
        playing.as_ref().map(|p| p.title.clone())
    }

    pub fn has_seen(&self, name: &str) -> bool {
        self.history.lock().unwrap().seen.contains(name)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Toggle,
    Next,
    Previous,
}

enum Signal {
    /// An app started or stopped offering media controls.
    Sessions,
    /// Track, playback state or position changed.
    Playback,
}

/// A session plus its event subscriptions, which are removed on drop.
struct Watched {
    session: Session,
    media: i64,
    playback: i64,
    timeline: i64,
}

impl Watched {
    fn new(session: Session, tx: &Sender<Signal>) -> Result<Self> {
        let (a, b, c) = (tx.clone(), tx.clone(), tx.clone());
        Ok(Self {
            media: session.MediaPropertiesChanged(&TypedEventHandler::new(move |_, _| {
                let _ = a.send(Signal::Playback);
                Ok(())
            }))?,
            playback: session.PlaybackInfoChanged(&TypedEventHandler::new(move |_, _| {
                let _ = b.send(Signal::Playback);
                Ok(())
            }))?,
            timeline: session.TimelinePropertiesChanged(&TypedEventHandler::new(move |_, _| {
                let _ = c.send(Signal::Playback);
                Ok(())
            }))?,
            session,
        })
    }
}

impl Drop for Watched {
    fn drop(&mut self) {
        let _ = self.session.RemoveMediaPropertiesChanged(self.media);
        let _ = self.session.RemovePlaybackInfoChanged(self.playback);
        let _ = self.session.RemoveTimelinePropertiesChanged(self.timeline);
    }
}

/// Watches Spotify on a background thread and emits `now-playing` on changes.
pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        let (tx, rx) = channel();
        if let Err(error) = watch(&app, tx, rx) {
            eprintln!("media watcher stopped: {error}");
        }
    });
}

fn watch(app: &AppHandle, tx: Sender<Signal>, rx: Receiver<Signal>) -> Result<()> {
    let manager = SessionManager::RequestAsync()?.get()?;
    let sessions_tx = tx.clone();
    manager.SessionsChanged(&TypedEventHandler::new(move |_, _| {
        let _ = sessions_tx.send(Signal::Sessions);
        Ok(())
    }))?;

    let mut watched = attach(&manager, &tx);
    publish(app, watched.as_ref());

    while let Ok(first) = rx.recv() {
        // Changing track fires several events at once; handle them together.
        let mut sessions_changed = matches!(first, Signal::Sessions);
        while let Ok(signal) = rx.try_recv() {
            sessions_changed |= matches!(signal, Signal::Sessions);
        }
        if sessions_changed {
            watched = attach(&manager, &tx);
        }
        publish(app, watched.as_ref());
    }
    Ok(())
}

fn attach(manager: &SessionManager, tx: &Sender<Signal>) -> Option<Watched> {
    let session = find_spotify(manager).ok()??;
    Watched::new(session, tx)
        .inspect_err(|error| eprintln!("could not watch Spotify: {error}"))
        .ok()
}

fn find_spotify(manager: &SessionManager) -> Result<Option<Session>> {
    for session in manager.GetSessions()? {
        let app_id = session.SourceAppUserModelId()?.to_string();
        if app_id.to_lowercase().contains("spotify") {
            return Ok(Some(session));
        }
    }
    Ok(None)
}

fn publish(app: &AppHandle, watched: Option<&Watched>) {
    let latest = app.state::<Latest>();
    let mut state = watched.and_then(|w| {
        read(&w.session)
            .inspect_err(|error| eprintln!("could not read Spotify: {error}"))
            .ok()
    });
    if let Some(playing) = &mut state {
        let mut history = latest.history.lock().unwrap();
        history.visit(Song {
            name: playing.title.clone(),
            artist: playing.artist.clone(),
            art: playing.art.clone(),
        });
        playing.previous = history.past.last().cloned();
    }
    *latest.playing.lock().unwrap() = state.clone();
    let _ = app.emit("now-playing", state);
}

fn read(session: &Session) -> Result<NowPlaying> {
    let media = session.TryGetMediaPropertiesAsync()?.get()?;
    let info = session.GetPlaybackInfo()?;
    let controls = info.Controls()?;
    let timeline = session.GetTimelineProperties()?;
    let playing = info.PlaybackStatus()? == PlaybackStatus::Playing;

    // Windows reports the position as of LastUpdatedTime, so catch it up to now.
    let duration_ms = timeline.EndTime()?.Duration / TICKS_PER_MS;
    let mut position_ms = timeline.Position()?.Duration / TICKS_PER_MS;
    let updated_ms = timeline.LastUpdatedTime()?.UniversalTime / TICKS_PER_MS;
    if playing && updated_ms > UNIX_EPOCH_IN_WINRT_MS {
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_millis() as i64);
        position_ms += (now_ms - (updated_ms - UNIX_EPOCH_IN_WINRT_MS)).max(0);
    }

    Ok(NowPlaying {
        title: media.Title()?.to_string(),
        artist: media.Artist()?.to_string(),
        art: read_art(&media).ok(),
        playing,
        position_ms: position_ms.clamp(0, duration_ms.max(0)),
        duration_ms,
        can_previous: controls.IsPreviousEnabled()?,
        can_next: controls.IsNextEnabled()?,
        previous: None, // Filled in from the history.
    })
}

fn read_art(
    media: &windows::Media::Control::GlobalSystemMediaTransportControlsSessionMediaProperties,
) -> Result<String> {
    let stream = media.Thumbnail()?.OpenReadAsync()?.get()?;
    let mime = stream.ContentType()?.to_string();
    let size = stream.Size()? as u32;
    let reader = DataReader::CreateDataReader(&stream)?;
    let loaded = reader.LoadAsync(size)?.get()?;
    let mut bytes = vec![0; loaded as usize];
    reader.ReadBytes(&mut bytes)?;
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

/// Returns false if Spotify isn't running or refused the action.
pub fn control(action: Action) -> Result<bool> {
    let manager = SessionManager::RequestAsync()?.get()?;
    let Some(session) = find_spotify(&manager)? else {
        return Ok(false);
    };
    match action {
        Action::Toggle => session.TryTogglePlayPauseAsync()?.get(),
        Action::Next => session.TrySkipNextAsync()?.get(),
        Action::Previous => session.TrySkipPreviousAsync()?.get(),
    }
}

pub fn latest(state: &Latest) -> Option<NowPlaying> {
    state.playing.lock().unwrap().clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn history_follows_skips_in_both_directions() {
        let song = |name: &str| Song {
            name: name.into(),
            artist: "Artist".into(),
            art: None,
        };
        let mut history = History::default();
        let mut previous_after = |name: &str| {
            history.visit(song(name));
            history.past.last().map(|s| s.name.clone())
        };
        assert_eq!(previous_after("a"), None);
        assert_eq!(previous_after("b").as_deref(), Some("a"));
        assert_eq!(previous_after("").as_deref(), Some("a"));
        assert_eq!(previous_after("c").as_deref(), Some("b"));
        assert_eq!(previous_after("c").as_deref(), Some("b"));
        assert_eq!(previous_after("b").as_deref(), Some("a"));
        assert_eq!(previous_after("a"), None);
        assert_eq!(previous_after("b").as_deref(), Some("a"));
        assert!(history.seen.contains("c"));
    }

    #[test]
    fn history_keeps_a_cover_that_arrives_late() {
        let song = |name: &str, art: Option<&str>| Song {
            name: name.into(),
            artist: "Artist".into(),
            art: art.map(Into::into),
        };
        let mut history = History::default();
        history.visit(song("a", None));
        history.visit(song("a", Some("cover")));
        history.visit(song("a", None));
        history.visit(song("b", None));
        assert_eq!(history.past[0].art.as_deref(), Some("cover"));
    }
}
