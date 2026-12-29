import {
  control,
  openSpotify,
  useNowPlaying,
  usePosition,
} from "./useNowPlaying";

const ICONS = {
  previous: "M6 5h2v14H6zM19 5v14L9 12z",
  next: "M16 5h2v14h-2zM5 5v14l10-7z",
  play: "M7 4v16l13-8z",
  pause: "M6 4h4v16H6zM14 4h4v16h-4z",
};

function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d={ICONS[name]} />
    </svg>
  );
}

function formatTime(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export default function Player() {
  const track = useNowPlaying();
  const position = usePosition(track);

  if (!track) {
    return (
      <main className="card empty" data-tauri-drag-region="deep">
        <p>Nothing playing on Spotify</p>
        <button className="open-button" onClick={openSpotify}>
          Open Spotify
        </button>
      </main>
    );
  }

  const progress = track.durationMs ? position / track.durationMs : 0;

  // "deep" makes everything except the buttons a handle for moving the window.
  return (
    <main className="card" data-tauri-drag-region="deep">
      {track.art && (
        <img className="backdrop" src={track.art} alt="" draggable={false} />
      )}
      <button className="art" onClick={openSpotify} aria-label="Open Spotify">
        {track.art && <img src={track.art} alt="" draggable={false} />}
      </button>
      <section className="details">
        <h1 title={track.title}>{track.title}</h1>
        <p title={track.artist}>{track.artist}</p>
        <div className="controls">
          <button
            onClick={() => control("previous")}
            disabled={!track.canPrevious}
            aria-label="Previous track"
          >
            <Icon name="previous" />
          </button>
          <button
            onClick={() => control("toggle")}
            aria-label={track.playing ? "Pause" : "Play"}
          >
            <Icon name={track.playing ? "pause" : "play"} />
          </button>
          <button
            onClick={() => control("next")}
            disabled={!track.canNext}
            aria-label="Next track"
          >
            <Icon name="next" />
          </button>
          <span className="time">
            {formatTime(position)} / {formatTime(track.durationMs)}
          </span>
        </div>
        <div className="progress">
          <div style={{ transform: `scaleX(${progress})` }} />
        </div>
      </section>
    </main>
  );
}
