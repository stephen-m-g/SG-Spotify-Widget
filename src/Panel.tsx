import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import Island, { Peek, peekGrowth, type Side } from "./Island";
import Search, { SHOW_REQUEST_MS } from "./Search";
import Tracer from "./Tracer";
import { useNeighbours } from "./useNeighbours";
import {
  control,
  openSpotify,
  useNowPlaying,
  type Action,
  type NowPlaying,
} from "./useNowPlaying";
import { useConnection, type Track } from "./useSpotify";

type View = { open: boolean; mode: "player" | "search" };

/**
 * One pulse of green on the border: on the side that a skip went towards, or
 * all the way round for a request. It's softer for what happens by itself.
 */
type Pulse = { id: number; look: Side | "both" | "next soft" };

/** Long enough for Windows to report what a key press did. */
const TOGGLE_MS = 1500;
const SKIP_MS = 4000;

/** Matches the closing transition on .panel in App.css. */
const CLOSE_MS = 260;

const KEYS: Partial<Record<string, Action>> = {
  " ": "toggle",
  ArrowLeft: "previous",
  ArrowRight: "next",
};

const close = (view: View): View => ({ ...view, open: false });
const hold = (): View => ({ open: true, mode: "search" });
const show = (view: View): View =>
  view.open ? view : { open: true, mode: "player" };
const tap = (view: View): View => (view.open ? close(view) : show(view));

/**
 * Runs `callback` once the window is really drawing. It has only just been
 * shown when the hotkey arrives, and would miss the start of an animation.
 */
const whenDrawing = (callback: () => void) =>
  requestAnimationFrame(() => requestAnimationFrame(callback));

export default function Panel() {
  const [view, setView] = useState<View>({ open: false, mode: "player" });
  const { connected, connect, error } = useConnection();
  const track = useNowPlaying();
  const songs = useNeighbours(
    track,
    connected,
    // Coming back from a request looks again, as it may be the next song now.
    view.open && view.mode === "player",
  );
  const [heading, setHeading] = useState<Side>("next");
  const [pointed, point, dismiss] = usePointed(view.open);
  /** Whether the mouse is between the edges, where a click goes to Spotify. */
  const [onMiddle, setOnMiddle] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const [pulse, setPulse] = useState<Pulse | null>(null);
  const { shown, intro, setStarted } = useStarted(track);

  const runPulse = useCallback((look: Pulse["look"]) => {
    setPulse((last) => ({ id: (last?.id ?? 0) + 1, look }));
  }, []);

  // Opening shouldn't replay anything from last time.
  useLayoutEffect(() => {
    setPulse(null);
    setOnMiddle(false);
    if (view.open) setStarted(null);
  }, [view.open]);

  /** Answers a key at once, since Spotify takes a moment to do as it's told. */
  const nudge = useCallback((push: string) => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    panel.current?.animate(
      { transform: ["none", push, "none"] },
      { duration: 260, easing: "ease-out" },
    );
  }, []);

  /** Runs until a skip has had time to change the song. */
  const skipping = useRef<ReturnType<typeof setTimeout>>(undefined);
  const expectChange = useCallback(() => {
    clearTimeout(skipping.current);
    skipping.current = setTimeout(() => {
      skipping.current = undefined;
      setHeading("next"); // As songs that end by themselves go.
    }, SKIP_MS);
  }, []);

  const skip = useCallback(
    (side: Side) => {
      setHeading(side);
      setStarted(null);
      control(side);
      runPulse(side);
      expectChange();
      nudge(`translateX(${side === "next" ? 6 : -6}px)`);
    },
    [nudge, runPulse, expectChange, setStarted],
  );

  // A song that changed by itself gets a softer pulse than a skip.
  const song = track && `${track.title}\n${track.artist}`;
  const lastSong = useRef(song);
  useEffect(() => {
    const changed = song && lastSong.current && song !== lastSong.current;
    lastSong.current = song;
    // A request that starts a song has a pulse of its own.
    if (changed && !skipping.current && view.mode === "player") {
      runPulse("next soft");
    }
  }, [song, view.mode, runPulse]);

  /** What Space should have done, until Windows has had time to say. */
  const [expected, setExpected] = useState<boolean | null>(null);
  const playing = expected ?? track?.playing ?? false;
  useEffect(() => {
    if (expected === null) return;
    const timer = setTimeout(() => setExpected(null), TOGGLE_MS);
    return () => clearTimeout(timer);
  }, [expected]);

  const toggle = useCallback(() => {
    control("toggle");
    setExpected(!playing);
    nudge("scale(0.98)");
  }, [playing, nudge]);

  const showPlayer = useCallback(
    () => setView({ open: true, mode: "player" }),
    [],
  );

  const start = (song: Track) => {
    // Unless it was closed while looking for the song.
    setView((view) => (view.open ? { open: true, mode: "player" } : view));
    setStarted({ track: song, at: performance.now(), settled: false });
    setHeading("next");
    expectChange();
    runPulse("both");
  };

  /** Closes this and any other widgets that are out. */
  const closeAll = useCallback(() => {
    setView(close);
    if (isTauri()) invoke("close_widgets").catch(console.error);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeAll();
      // Stand-ins for the hotkey when previewing in a browser.
      if (!isTauri() && event.key === "F2") setView(tap);
      if (!isTauri() && event.key === "F4") setView(hold);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeAll]);

  const hasKeys = view.open && view.mode === "player" && track !== null;
  useEffect(() => {
    if (!hasKeys) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const action = KEYS[event.key];
      // Leave Space alone on a focused button, such as Connect Spotify.
      if (!action || event.target instanceof HTMLButtonElement) return;
      event.preventDefault();
      if (event.repeat) return; // Holding an arrow shouldn't race ahead.
      if (action === "toggle") toggle();
      else skip(action);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hasKeys, skip, toggle]);

  useEffect(() => {
    if (!isTauri()) return;
    const subscriptions = [
      listen<"tap" | "hold">("hotkey", ({ payload }) =>
        whenDrawing(() => setView(payload === "tap" ? tap : hold)),
      ),
      // With the other widgets: by their hotkey, or by going to another window.
      listen("open", () => whenDrawing(() => setView(show))),
      listen("close", () => setView(close)),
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

  const fallback = (side: Side) =>
    songs.error ??
    (songs.loading
      ? "Looking…"
      : side === "next"
        ? "Queue empty"
        : "No previous");

  // While a preview is expanded, the pill gives up the same width beside it.
  const wide = hasKeys && pointed?.onPeek ? pointed.side : null;
  const growth = wide
    ? peekGrowth(songs[wide]?.name ?? fallback(wide), songs[wide]?.artist)
    : 0;

  return (
    <div
      className={view.open ? "stage open" : "stage"}
      style={{ "--growth": `${growth}px` } as React.CSSProperties}
      inert={!view.open}
      onMouseOver={({ target }) => {
        point(target);
        setOnMiddle(target instanceof Element && target.matches("[data-middle]"));
      }}
      onMouseOut={(event) => {
        if (event.relatedTarget) return;
        point(null); // Left the window.
        setOnMiddle(false);
      }}
      // The window is wider than the panel, so its empty parts count as away.
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) closeAll();
      }}
    >
      <div
        className={[
          "panel",
          wide && `beside-${wide}`,
          hasKeys && onMiddle && "lifted",
        ]
          .filter(Boolean)
          .join(" ")}
        ref={panel}
      >
        {view.open && pulse && (
          <div key={pulse.id} className={`pulse ${pulse.look}`} />
        )}
        <div className="body">
          {view.mode === "player" ? (
            <Island
              track={shown}
              playing={playing}
              heading={heading}
              intro={intro}
              visible={view.open}
              onSkip={skip}
              onOpen={() => {
                openSpotify();
                setView(close);
              }}
            />
          ) : (
            <Search
              open={view.open}
              connected={connected}
              onStarted={start}
              onQueued={() => {
                runPulse("both");
                songs.refresh();
              }}
              onShown={showPlayer}
              onClose={() => setView(close)}
            />
          )}
          {!connected && (
            <div className="connect">
              <p>{error ?? "Connect to play requests and see what's next"}</p>
              <button onClick={connect}>Connect Spotify</button>
            </div>
          )}
        </div>
        {/* Added on opening, which is what sets it running. */}
        {view.open && <Tracer />}
      </div>
      {(["previous", "next"] as const).map((side) => (
        <Peek
          key={side}
          side={side}
          state={
            !hasKeys || pointed?.side !== side
              ? "hidden"
              : pointed.onPeek
                ? "wide"
                : "shown"
          }
          song={songs[side]}
          fallback={fallback(side)}
          onPick={(side) => {
            skip(side);
            dismiss();
          }}
        />
      ))}
    </div>
  );
}

/** A song that a request started. */
type Started = { track: Track; at: number; settled: boolean };

/** How much longer to wait if Windows hasn't noticed the song yet. */
const NOTICE_MS = 2500;

/**
 * Shows a song that a request started before Windows reports it, and keeps the
 * same words and cover once it does, so nothing is swapped partway through.
 */
function useStarted(track: NowPlaying | null) {
  const [started, setStarted] = useState<Started | null>(null);
  const noticed = !!started && track?.title === started.track.name;

  useEffect(() => {
    if (!started || started.settled) return;
    const wait = SHOW_REQUEST_MS + (noticed ? 0 : NOTICE_MS);
    const timer = setTimeout(
      () => setStarted({ ...started, settled: true }),
      Math.max(started.at + wait - performance.now(), 0),
    );
    return () => clearTimeout(timer);
  }, [started, noticed]);

  // Another song is playing by now.
  useEffect(() => {
    if (started?.settled && !noticed) setStarted(null);
  }, [started, noticed]);

  const shown = useMemo((): NowPlaying | null => {
    if (!started || (started.settled && !noticed)) return track;
    const { name: title, artist, art } = started.track;
    return noticed && track
      ? { ...track, artist, art: art ?? track.art }
      : {
          title,
          artist,
          art,
          playing: true,
          positionMs: 0,
          durationMs: 0,
          previous: null,
        };
  }, [track, started, noticed]);

  return { shown, intro: !!started && !started.settled, setStarted };
}

/** Long enough to cross the gap between the pill and a preview. */
const LINGER_MS = 160;

type Pointed = { side: Side; onPeek: boolean };

/**
 * Which side's edge or preview the mouse is over, by its `data-side`.
 *
 * This goes by what is under the mouse, not React's onMouseEnter, which misses
 * a move off an element that has just been removed.
 */
function usePointed(open: boolean) {
  const [pointed, setPointed] = useState<Pointed | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  /** Set by a click on a preview, until the mouse is somewhere else. */
  const dismissed = useRef(false);

  const point = useCallback((target: EventTarget | null) => {
    const element =
      target instanceof Element
        ? target.closest<HTMLElement>("[data-side]")
        : null;
    const onPeek = !!element && "peek" in element.dataset;
    // The new song's title appears under a still mouse, which isn't a hover.
    if (onPeek && dismissed.current) return;
    dismissed.current = false;

    clearTimeout(timer.current);
    if (element) setPointed({ side: element.dataset.side as Side, onPeek });
    else timer.current = setTimeout(() => setPointed(null), LINGER_MS);
  }, []);

  const dismiss = useCallback(() => {
    dismissed.current = true;
    clearTimeout(timer.current);
    setPointed(null);
  }, []);

  useEffect(() => {
    if (open) return;
    clearTimeout(timer.current);
    setPointed(null);
  }, [open]);

  return [pointed, point, dismiss] as const;
}
