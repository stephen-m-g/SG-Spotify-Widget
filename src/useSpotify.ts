import { useCallback, useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { demoArt } from "./useNowPlaying";

/** Mirrors `Track` in src-tauri/src/spotify.rs. */
export type Track = {
  name: string;
  artist: string;
  uri: string;
  art: string | null;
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

export async function searchTracks(query: string): Promise<Track[]> {
  if (isTauri()) return invoke("search_tracks", { query });
  return [query, `${query} (Live)`, `${query} (Remix)`].map(demoTrack);
}

/** "queued" means songs that were already in the queue will play first. */
export async function playTrack(track: Track): Promise<"playing" | "queued"> {
  if (isTauri()) return invoke("play_track", { track });
  return track.name.endsWith("(Live)") ? "queued" : "playing";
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
