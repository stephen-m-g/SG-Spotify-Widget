import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import Player from "./Player";
import Search from "./Search";
import { useNowPlaying } from "./useNowPlaying";
import { getNeighbours, useConnection, type Neighbours } from "./useSpotify";

type View = { open: boolean; mode: "player" | "search" };

/** Matches the closing transition in App.css. */
const CLOSE_MS = 220;

const close = (view: View): View => ({ ...view, open: false });
const hold = (): View => ({ open: true, mode: "search" });
const tap = (view: View): View =>
  view.open ? close(view) : { open: true, mode: "player" };

export default function Panel() {
  const [view, setView] = useState<View>({ open: false, mode: "player" });
  const { connected, connect, error } = useConnection();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setView(close);
      // Stand-ins for the hotkey when previewing in a browser.
      if (!isTauri() && event.key === "F2") setView(tap);
      if (!isTauri() && event.key === "F4") setView(hold);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    const subscriptions = [
      listen<"tap" | "hold">("hotkey", ({ payload }) =>
        setView(payload === "tap" ? tap : hold),
      ),
      getCurrentWindow().onFocusChanged(({ payload: focused }) => {
        if (!focused) setView(close);
      }),
    ];
    return () => {
      for (const subscription of subscriptions) {
        subscription.then((unlisten) => unlisten()).catch(console.error);
      }
    };
  }, []);

  useEffect(() => {
    if (view.open || !isTauri()) return;
    const timer = setTimeout(() => {
      invoke("hide_panel").catch(console.error);
    }, CLOSE_MS);
    return () => clearTimeout(timer);
  }, [view.open]);

  return (
    <div className={view.open ? "panel open" : "panel"} inert={!view.open}>
      {view.mode === "player" ? (
        <>
          <Player />
          {connected && <UpNext open={view.open} />}
        </>
      ) : (
        <Search
          open={view.open}
          connected={connected}
          onDone={() => setView(close)}
        />
      )}
      {!connected && (
        <div className="connect">
          <p>{error ?? "Connect to play requests and see what's next"}</p>
          <button onClick={connect}>Connect Spotify</button>
        </div>
      )}
    </div>
  );
}

/** Names the songs before and after this one. */
function UpNext({ open }: { open: boolean }) {
  const track = useNowPlaying();
  const [found, setFound] = useState<{
    current: string | null;
    songs: Neighbours;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = track && `${track.title}\n${track.artist}`;
  const needsPrevious = !track?.previous;
  // Don't show one song's neighbours beside another.
  const songs = found?.current === current ? found?.songs : null;

  useEffect(() => {
    if (!open) return;
    let active = true;
    // Skipping quickly through songs should only look up the last one.
    const timer = setTimeout(() => {
      getNeighbours(needsPrevious)
        .then((songs) => {
          if (!active) return;
          setFound({ current, songs });
          setError(null);
        })
        .catch((reason) => active && setError(String(reason)));
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [open, current, needsPrevious]);

  if (error) return <p className="note">{error}</p>;

  const rows = [
    ["Previous", track?.previous ?? songs?.previous],
    ["Next", songs?.next],
  ] as const;
  return (
    <dl className="up-next">
      {rows.map(([label, song]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{song ? [song.name, song.artist].filter(Boolean).join(", ") : "–"}</dd>
        </div>
      ))}
    </dl>
  );
}
