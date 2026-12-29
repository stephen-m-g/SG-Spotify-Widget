import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Ticker } from "./Island";
import { searchSpotify } from "./useNowPlaying";
import { requestSong, type Track } from "./useSpotify";

/** Long enough to read which song was found. */
export const SHOW_REQUEST_MS = 2200;

type Props = {
  open: boolean;
  connected: boolean;
  /** The song started, as nothing was playing. The player shows it. */
  onStarted: (track: Track) => void;
  onQueued: () => void;
  /** The queued song has been shown for long enough. */
  onShown: () => void;
  onClose: () => void;
};

/** Type a song or artist and press Enter to queue the first song found. */
export default function Search({
  open,
  connected,
  onStarted,
  onQueued,
  onShown,
  onClose,
}: Props) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [queued, setQueued] = useState<Track | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const query = text.trim();

  // Before it's drawn, so the last song doesn't flash up again.
  useLayoutEffect(() => {
    if (!open) return;
    setText("");
    setError(null);
    setQueued(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (!queued) {
      input.current?.focus();
      return;
    }
    const timer = setTimeout(onShown, SHOW_REQUEST_MS);
    return () => clearTimeout(timer);
  }, [open, queued, onShown]);

  async function submit() {
    if (!query || busy) return;
    if (!connected) {
      searchSpotify(query);
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { track, playing } = await requestSong(query);
      if (playing) {
        onStarted(track);
      } else {
        setQueued(track);
        onQueued();
      }
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  if (queued) {
    return (
      <main className="island request" role="status">
        <div className="playing from-next">
          {queued.art ? (
            <img src={queued.art} alt="" draggable={false} />
          ) : (
            <span className="no-art" />
          )}
          <div>
            <Ticker text={queued.name} />
            <p>{queued.artist}</p>
          </div>
        </div>
        <strong>Added to queue</strong>
      </main>
    );
  }

  return (
    <>
      <form
        className="search"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <input
          ref={input}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setError(null);
          }}
          readOnly={busy}
          placeholder="search a song"
          aria-label="Song or artist"
          spellCheck={false}
        />
      </form>
      {error && (
        <p className="note" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
