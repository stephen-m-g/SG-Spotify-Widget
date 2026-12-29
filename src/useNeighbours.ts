import { useCallback, useEffect, useRef, useState } from "react";
import type { NowPlaying } from "./useNowPlaying";
import { getNeighbours } from "./useSpotify";

export type Song = { name: string; artist: string; art: string | null };

type Known = {
  /** Which song the rest describes. */
  current: Song;
  previous: Song | null;
  /** Null until looked up. */
  upcoming: Song[] | null;
  /** Whether `previous` was looked up, rather than just not known yet. */
  checkedPrevious: boolean;
};

const RETRY_MS = [2000, 4000, 8000];
const COVER_WAIT_MS = 1500;

/**
 * The songs before and after `track`. They are looked up as each song starts,
 * whether or not the panel is open, and the queue covers several songs ahead,
 * so skipping can show the new pair at once.
 */
export function useNeighbours(
  track: NowPlaying | null,
  connected: boolean,
  open: boolean,
) {
  const [known, setKnown] = useState<Known | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The song and the one before it, as of the last render. */
  const last = useRef<{ song: Song; previous: Song | null } | null>(null);

  // The title is briefly missing while Spotify changes song.
  const song = track?.title
    ? { name: track.title, artist: track.artist, art: track.art }
    : null;
  const changed = song && !(known && isSame(known.current, song));
  const now = changed ? moveTo(song, known, last.current) : known;
  if (now !== known) setKnown(now);

  const previous = track?.previous ?? now?.previous ?? null;
  const needsPrevious = !track?.previous;
  const complete =
    !!now?.upcoming && (!needsPrevious || now.checkedPrevious);

  useEffect(() => {
    if (song) last.current = { song, previous };
  });

  // Fetch covers a few songs ahead, so they're there when it's their turn.
  const ahead = now?.upcoming?.slice(0, 3);
  useEffect(() => {
    if (ahead) loadCovers(ahead);
  }, [ahead?.map((song) => song.art).join()]);

  /** A request changes what's next, so forget that until it's looked up. */
  const [requests, setRequests] = useState(0);
  const refresh = useCallback(() => {
    setKnown((known) => known && { ...known, upcoming: null });
    setRequests((count) => count + 1);
  }, []);

  const current = now && `${now.current.name}\n${now.current.artist}`;
  // While closed, only look up what isn't already known.
  const upToDate = !open && complete && now.upcoming!.length > 2;

  // Looks again on opening, since the queue may have been changed.
  useEffect(() => {
    if (!connected || !current || upToDate) return;
    let latest = true;
    let timer: ReturnType<typeof setTimeout>;

    async function look(attempt: number) {
      let problem: string | null = null;
      try {
        const { previous, upcoming } = await getNeighbours(needsPrevious);
        await loadCovers([previous, ...upcoming.slice(0, 2)]);
        if (!latest) return;
        setKnown(
          (known) =>
            known && {
              ...known,
              previous: needsPrevious ? previous : known.previous,
              checkedPrevious: known.checkedPrevious || needsPrevious,
              // Spotify can report an empty queue when it has been idle.
              upcoming:
                upcoming.length || (attempt === RETRY_MS.length && !known.upcoming)
                  ? upcoming
                  : known.upcoming,
            },
        );
        if (upcoming.length) {
          setError(null);
          return;
        }
      } catch (reason) {
        problem = String(reason);
      }
      if (!latest) return;
      if (attempt < RETRY_MS.length) {
        timer = setTimeout(() => look(attempt + 1), RETRY_MS[attempt]);
      } else {
        setError(problem);
      }
    }

    // Skipping quickly through songs should only look up the last one.
    timer = setTimeout(() => look(0), 150);
    return () => {
      latest = false;
      clearTimeout(timer);
    };
  }, [connected, current, needsPrevious, open, upToDate, requests]);

  // Hold both back until both are known, so they appear together.
  const ready =
    !connected ||
    error !== null ||
    complete;
  return {
    previous: ready ? previous : null,
    next: (ready && now?.upcoming?.[0]) || null,
    /** Still being looked up. */
    loading: !ready,
    error,
    refresh,
  };
}

/** Works out what it can about a new song from what was known about the last. */
function moveTo(
  song: Song,
  known: Known | null,
  last: { song: Song; previous: Song | null } | null,
): Known {
  const fresh = { current: song, previous: null, checkedPrevious: false };
  const upcoming = known?.upcoming;
  if (upcoming?.[0]?.name === song.name) {
    return { ...fresh, upcoming: upcoming.slice(1) };
  }
  // Went back, so the song just left is next.
  if (upcoming && last?.previous?.name === song.name) {
    return { ...fresh, upcoming: [last.song, ...upcoming] };
  }
  return { ...fresh, upcoming: null };
}

const isSame = (a: Song, b: Song) => a.name === b.name && a.artist === b.artist;

/** Loads covers before they're shown, without waiting long for a slow one. */
async function loadCovers(songs: (Song | null)[]) {
  const covers = songs.flatMap((song) => {
    if (!song?.art) return [];
    const image = new Image();
    image.src = song.art;
    return [image.decode().catch(() => {})];
  });
  const giveUp = new Promise((resolve) => setTimeout(resolve, COVER_WAIT_MS));
  await Promise.race([Promise.all(covers), giveUp]);
}
