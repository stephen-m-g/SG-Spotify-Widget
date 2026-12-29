import { useCallback, useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { DEMO, demoArt } from "./useNowPlaying";

/** Mirrors `Track` in src-tauri/src/spotify.rs. */
export type Track = {
  name: string;
  artist: string;
  uri: string;
  art: string | null;
};

/** Mirrors `Request` in src-tauri/src/spotify.rs. */
export type SongRequest = {
  track: Track;
  /** Started, as nothing was playing. Otherwise it's in the queue. */
  playing: boolean;
};

/** `upcoming` starts with the next song. */
export type Neighbours = { previous: Track | null; upcoming: Track[] };

const demoTrack = (name: string): Track => ({
  name,
  artist: "Browser Preview",
  uri: `demo:${name}`,
  art: demoArt(name.length % 2 ? "#2f5d62" : "#6b3a5b"),
});

/** In a browser, /?panel&connected previews the panel with an account. */
const demoConnected = new URLSearchParams(location.search).has("connected");

/** Whether an account is connected, and a way to connect one. */
export function useConnection() {
  const [connected, setConnected] = useState(!isTauri() && demoConnected);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isTauri()) return;
    const subscription = listen<boolean>("spotify-connected", (event) => {
      setConnected(event.payload);
      if (event.payload) setError(null);
    });
    subscription
      .then(() => invoke<boolean>("spotify_connected"))
      .then(setConnected)
      .catch((reason) => setError(String(reason)));
    return () => {
      subscription.then((unlisten) => unlisten()).catch(console.error);
    };
  }, []);

  const connect = useCallback(() => {
    setError(null);
    if (!isTauri()) return;
    invoke("connect_spotify").catch((reason) => setError(String(reason)));
  }, []);

  return { connected, connect, error };
}

/** Queues the first song found for `query`. */
export async function requestSong(query: string): Promise<SongRequest> {
  if (isTauri()) return invoke("request_song", { query });
  await new Promise((resolve) => setTimeout(resolve, 400));
  if (query === "nothing") throw "No songs found.";
  const track = demoTrack(query);
  // Ask for "start …" to preview a request while nothing is playing.
  const playing = query.startsWith("start");
  if (playing) {
    const detail = { ...DEMO, title: track.name, art: track.art, positionMs: 0 };
    setTimeout(
      () => window.dispatchEvent(new CustomEvent("demo-control", { detail })),
      600,
    );
  }
  return { track, playing };
}

export async function getNeighbours(
  withPrevious: boolean,
): Promise<Neighbours> {
  if (isTauri()) return invoke("neighbours", { withPrevious });
  return {
    previous: demoTrack("The last song"),
    upcoming: [demoTrack("The next"), demoTrack("One after")],
  };
}
