import { useEffect, useRef, useState } from "react";
import { searchSpotify } from "./useNowPlaying";
import { playTrack, searchTracks, type Track } from "./useSpotify";

/** Long enough that typing a word makes one request, not one per letter. */
const TYPING_PAUSE_MS = 350;

type Results = { query: string; tracks: Track[] };

type Props = { open: boolean; connected: boolean; onDone: () => void };

export default function Search({ open, connected, onDone }: Props) {
  const [text, setText] = useState("");
  const [results, setResults] = useState<Results | null>(null);
  const [selected, setSelected] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const query = text.trim();

  useEffect(() => {
    if (!open) return;
    setText("");
    setResults(null);
    setError(null);
    setNotice(null);
    input.current?.focus();
  }, [open]);

  useEffect(() => {
    setSelected(0);
    setError(null);
    if (!connected || query.length < 2) {
      setResults(null);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      searchTracks(query)
        .then((tracks) => current && setResults({ query, tracks }))
        .catch((reason) => current && setError(String(reason)));
    }, TYPING_PAUSE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, connected]);

  async function play(chosen?: Track) {
    if (!query || busy) return;
    if (!connected) {
      searchSpotify(query);
      onDone();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // Enter can come before the results do, so fetch them if they're stale.
      const ready = results?.query === query ? results.tracks : null;
      const track =
        chosen ?? ready?.[selected] ?? (await searchTracks(query))[0];
      if (!track) throw "No songs found.";
      if ((await playTrack(track)) === "playing") {
        onDone();
      } else {
        setText("");
        setNotice(`Added ${track.name} to your queue.`);
        input.current?.focus();
      }
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  function onKeyDown(event: React.KeyboardEvent) {
    const count = results?.tracks.length ?? 0;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step || !count) return;
    event.preventDefault();
    setSelected((selected + step + count) % count);
  }

  const tracks = results?.tracks ?? [];

  return (
    <>
      <form
        className="search"
        onSubmit={(event) => {
          event.preventDefault();
          play();
        }}
      >
        <input
          ref={input}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setNotice(null);
          }}
          onKeyDown={onKeyDown}
          placeholder="Song or artist"
          aria-label="Song or artist"
          spellCheck={false}
        />
        <button className="open-button" disabled={!query || busy}>
          {connected ? "Play" : "Search"}
        </button>
      </form>
      {tracks.length > 0 && (
        <ul className="results">
          {tracks.map((track, index) => (
            <li key={track.uri}>
              <button
                className={index === selected ? "selected" : undefined}
                onMouseEnter={() => setSelected(index)}
                onClick={() => play(track)}
              >
                {track.art ? <img src={track.art} alt="" /> : <span />}
                <span>
                  <strong>{track.name}</strong>
                  <small>{track.artist}</small>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="note">{error}</p>}
      {notice && (
        <p className="note" role="status">
          {notice}
        </p>
      )}
      {results && !tracks.length && !error && (
        <p className="note">No songs found.</p>
      )}
    </>
  );
}
