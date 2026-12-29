import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** Mirrors `NowPlaying` in src-tauri/src/media.rs. */
export type NowPlaying = {
  title: string;
  artist: string;
  art: string | null;
  playing: boolean;
  positionMs: number;
  durationMs: number;
  canPrevious: boolean;
  canNext: boolean;
  /** Null if the widget hasn't seen an earlier song play. */
  previous: { name: string; artist: string } | null;
};

export type Action = "toggle" | "next" | "previous";

/** Shown by `npm run dev` in a normal browser, where there is no Rust side. */
const DEMO: NowPlaying = {
  title: "A demo track with a title too long to fit",
  artist: "Browser Preview",
  art: null,
  playing: true,
  positionMs: 83_000,
  durationMs: 214_000,
  canPrevious: true,
  canNext: true,
  previous: null,
};

export function useNowPlaying() {
  const [track, setTrack] = useState<NowPlaying | null>(null);

  useEffect(() => {
    if (!isTauri()) {
      if (import.meta.env.DEV) setTrack(DEMO);
      return;
    }
    let active = true;
    let sawEvent = false;
    const subscription = listen<NowPlaying | null>("now-playing", (event) => {
      sawEvent = true;
      if (active) setTrack(event.payload);
    });
    // Subscribe first, then load, so a change in between isn't missed.
    subscription
      .then(() => invoke<NowPlaying | null>("now_playing"))
      .then((initial) => {
        if (active && !sawEvent) setTrack(initial);
      })
      .catch(console.error);
    return () => {
      active = false;
      subscription.then((unlisten) => unlisten()).catch(console.error);
    };
  }, []);

  return track;
}

/** Position advances locally between updates from Windows. */
export function usePosition(track: NowPlaying | null) {
  const [position, setPosition] = useState(0);

  useEffect(() => {
    if (!track) return;
    const receivedAt = performance.now();
    const update = () => {
      const elapsed = track.playing ? performance.now() - receivedAt : 0;
      setPosition(Math.min(track.positionMs + elapsed, track.durationMs));
    };
    update();
    if (!track.playing) return;
    const timer = setInterval(update, 500);
    return () => clearInterval(timer);
  }, [track]);

  return position;
}

export function control(action: Action) {
  if (!isTauri()) return;
  const done =
    action === "previous"
      ? invoke("previous_track")
      : invoke("control", { action });
  done.catch(console.error);
}

export function openSpotify() {
  if (isTauri()) invoke("open_spotify").catch(console.error);
}

export function searchSpotify(query: string) {
  if (isTauri()) invoke("search_spotify", { query }).catch(console.error);
}
