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
  previous: { name: string; artist: string; art: string | null } | null;
};

export type Action = "toggle" | "next" | "previous";

/** A plain cover, so layouts can be judged in a browser. */
export const demoArt = (color: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><path fill="${color}" d="M0 0h9v9H0z"/><circle cx="6" cy="6" r="4" fill="#fff" opacity=".35"/></svg>`,
  )}`;

/** Shown by `npm run dev` in a normal browser, where there is no Rust side. */
const DEMO: NowPlaying = {
  title: "A demo track with a title too long to fit",
  artist: "Browser Preview",
  art: demoArt("#7a4a2b"),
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
      // In a browser, /?panel&idle previews having nothing playing.
      const idle = new URLSearchParams(location.search).has("idle");
      if (!import.meta.env.DEV || idle) return;
      setTrack(DEMO);
      // Enough to try the controls: one song, and one after it.
      const act = (event: Event) => {
        const action = (event as CustomEvent<Action>).detail;
        if (action === "toggle") {
          setTrack((track) => track && { ...track, playing: !track.playing });
        } else if (action === "previous") {
          setTrack(DEMO);
        } else {
          setTrack({
            ...DEMO,
            title: "The next",
            art: demoArt("#2f5d62"),
            positionMs: 0,
            previous: { name: DEMO.title, artist: DEMO.artist, art: DEMO.art },
          });
        }
      };
      window.addEventListener("demo-control", act);
      return () => window.removeEventListener("demo-control", act);
    }
    let active = true;
    let sawEvent = false;
    const subscription = listen<NowPlaying | null>("now-playing", (event) => {
      sawEvent = true;
      // The title is briefly missing while Spotify changes song.
      if (active && event.payload?.title !== "") setTrack(event.payload);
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
    const timer = setInterval(update, 250);
    return () => clearInterval(timer);
  }, [track]);

  return position;
}

export function formatTime(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function control(action: Action) {
  if (!isTauri()) {
    window.dispatchEvent(new CustomEvent("demo-control", { detail: action }));
    return;
  }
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
