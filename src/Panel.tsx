import { useCallback, useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import Island, { Peek, peekGrowth, type Side } from "./Island";
import Search from "./Search";
import Tracer from "./Tracer";
import { useNeighbours } from "./useNeighbours";
import { control, useNowPlaying, type Action } from "./useNowPlaying";
import { useConnection } from "./useSpotify";

type View = { open: boolean; mode: "player" | "search" };

/** One pulse of the edge that a skip went towards. */
type Pulse = { id: number; side: Side };

/** Matches the closing transition on .panel in App.css. */
const CLOSE_MS = 260;

const KEYS: Partial<Record<string, Action>> = {
  " ": "toggle",
  ArrowLeft: "previous",
  ArrowRight: "next",
};

const close = (view: View): View => ({ ...view, open: false });
const hold = (): View => ({ open: true, mode: "search" });
const tap = (view: View): View =>
  view.open ? close(view) : { open: true, mode: "player" };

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
  const songs = useNeighbours(track, connected, view.open);
  const [heading, setHeading] = useState<Side>("next");
  const [pointed, point, dismiss] = usePointed(view.open);
  const panel = useRef<HTMLDivElement>(null);
  const [pulse, setPulse] = useState<Pulse | null>(null);

  const skip = useCallback((side: Side) => {
    setHeading(side);
    control(side);
    setPulse((last) => ({ id: (last?.id ?? 0) + 1, side }));
    // Answer the key at once, since Spotify takes a moment to change song.
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const push = side === "next" ? 6 : -6;
    panel.current?.animate(
      { transform: ["none", `translateX(${push}px)`, "none"] },
      { duration: 260, easing: "ease-out" },
    );
  }, []);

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

  const hasKeys = view.open && view.mode === "player" && track !== null;
  useEffect(() => {
    if (!hasKeys) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const action = KEYS[event.key];
      // Leave Space alone on a focused button, such as Connect Spotify.
      if (!action || event.target instanceof HTMLButtonElement) return;
      event.preventDefault();
      if (event.repeat) return; // Holding an arrow shouldn't race ahead.
      if (action === "toggle") control(action);
      else skip(action);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hasKeys, skip]);

  useEffect(() => {
    if (!isTauri()) return;
    const subscriptions = [
      listen<"tap" | "hold">("hotkey", ({ payload }) =>
        whenDrawing(() => setView(payload === "tap" ? tap : hold)),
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
    if (view.open) return;
    setPulse(null); // Or opening again would replay it.
    if (!isTauri()) return;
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
      onMouseOver={(event) => point(event.target)}
      onMouseOut={(event) => {
        if (!event.relatedTarget) point(null); // Left the window.
      }}
      // The window is wider than the panel, so its empty parts count as away.
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) setView(close);
      }}
    >
      <div
        className={[
          "panel",
          view.mode === "search" && "search-mode",
          wide && `beside-${wide}`,
        ]
          .filter(Boolean)
          .join(" ")}
        ref={panel}
      >
        {view.open && pulse && (
          <div key={pulse.id} className={`pulse ${pulse.side}`} />
        )}
        <div className="body">
          {view.mode === "player" ? (
            <Island
              track={track}
              heading={heading}
              visible={view.open}
              onSkip={skip}
            />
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
