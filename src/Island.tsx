import { useLayoutEffect, useRef, useState } from "react";
import Orb from "./Orb";
import type { Song } from "./useNeighbours";
import { openSpotify, usePosition, type NowPlaying } from "./useNowPlaying";

export type Side = "previous" | "next";

type Props = {
  track: NowPlaying | null;
  /** Can be ahead of `track`, which waits to hear from Windows. */
  playing: boolean;
  /** Which way the last skip went, so the new song can arrive from there. */
  heading: Side;
  /** A song that was just requested, before the bar and sphere come in. */
  intro: boolean;
  /** Whether the drop-down is open. */
  visible: boolean;
  onSkip: (side: Side) => void;
  onOpen: () => void;
};

/** What's playing, in a pill. It's made for the keyboard: see Panel for keys. */
export default function Island({
  track,
  playing,
  heading,
  intro,
  visible,
  onSkip,
  onOpen,
}: Props) {
  const position = usePosition(track);

  if (!track) {
    return (
      <main className="island idle">
        <p>Nothing playing</p>
        <button className="open-button" onClick={openSpotify}>
          Open Spotify
        </button>
      </main>
    );
  }

  const progress = track.durationMs ? position / track.durationMs : 0;

  return (
    <main className={intro ? "island intro" : "island"}>
      <div
        // A new song is a new element, so it animates in.
        key={`${track.title}\n${track.artist}`}
        className={`playing from-${heading}`}
      >
        {track.art ? (
          <img src={track.art} alt="" draggable={false} />
        ) : (
          <span className="no-art" />
        )}
        <div>
          <Ticker text={track.title} />
          <p>{track.artist}</p>
        </div>
      </div>
      {/* Always here, so it can fade away as the intro ends. */}
      <strong className="started" aria-hidden={!intro}>
        Playing now
      </strong>
      <Orb playing={playing} visible={visible} />
      <div className="line">
        <div style={{ transform: `scaleX(${progress})` }} />
      </div>
      <button
        className="middle"
        tabIndex={-1}
        onMouseDown={(event) => event.preventDefault()}
        data-middle
        onClick={onOpen}
        aria-label="Go to Spotify"
      />
      {(["previous", "next"] as const).map((side) => (
        <button
          key={side}
          className={`edge ${side}`}
          // Space belongs to play and pause, so never take the focus.
          tabIndex={-1}
          onMouseDown={(event) => event.preventDefault()}
          data-side={side}
          onClick={() => onSkip(side)}
          aria-label={side === "next" ? "Next song" : "Previous song"}
        />
      ))}
    </main>
  );
}

const TICKER_PX_PER_SECOND = 28;

/** A title that scrolls, whether or not music is playing, if it's too long. */
export function Ticker({ text }: { text: string }) {
  const box = useRef<HTMLHeadingElement>(null);
  const words = useRef<HTMLSpanElement>(null);
  /** The width of the text, if that's more than there is room for. */
  const [excess, setExcess] = useState(0);

  useLayoutEffect(() => {
    const measure = () => {
      const width = words.current!.offsetWidth;
      setExcess(width > box.current!.clientWidth ? width : 0);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, [text]);

  const time = `${excess / TICKER_PX_PER_SECOND}s`;
  return (
    <h1
      ref={box}
      className={excess ? "ticker moving" : "ticker"}
      style={{ "--time": time } as React.CSSProperties}
    >
      <span>
        <span>
          <span ref={words}>{text}</span>
        </span>
        {excess > 0 && <span aria-hidden>{text}</span>}
      </span>
    </h1>
  );
}

/** How wide a preview is at rest, and the limits when it expands. */
const PEEK_WIDTH = 120;
const WIDE_MIN = 150;
const WIDE_MAX = 260;

/** The padding, cover and gap around a preview's text. See .peek in App.css. */
const AROUND_TEXT = 69;

const canvas = document.createElement("canvas").getContext("2d")!;

function widthOf(text: string, font: string) {
  const { fontFamily } = getComputedStyle(document.documentElement);
  canvas.font = `${font} ${fontFamily}`;
  return Math.ceil(canvas.measureText(text).width);
}

const titleWidth = (title: string) => widthOf(title, "600 13px");

/** How much wider a preview gets to show its whole title. */
export function peekGrowth(title: string, artist = "") {
  const text = Math.max(titleWidth(title), widthOf(artist, "11px"));
  const wide = text + AROUND_TEXT + 4; // A little slack for rounding.
  return Math.min(Math.max(wide, WIDE_MIN), WIDE_MAX) - PEEK_WIDTH;
}

type PeekProps = {
  side: Side;
  /** Expanding is for when the mouse is on the preview itself. */
  state: "hidden" | "shown" | "wide";
  song: Song | null;
  fallback: string;
  onPick: (side: Side) => void;
};

/** A small pill beside the main one, for the song on that side. Click to play. */
export function Peek({ side, state, song, fallback, onPick }: PeekProps) {
  const title = song?.name ?? fallback;
  // Even expanded, there's a limit, so scroll what still doesn't fit.
  const scrolls =
    state === "wide" && titleWidth(title) > WIDE_MAX - AROUND_TEXT;
  return (
    <button
      className={`peek ${side} ${state}`}
      tabIndex={-1}
      onMouseDown={(event) => event.preventDefault()}
      data-side={side}
      data-peek
      onClick={() => song && onPick(side)}
      aria-label={`${side === "next" ? "Next" : "Previous"}: ${title}`}
    >
      {song?.art && <img src={song.art} alt="" draggable={false} />}
      <div>
        {scrolls ? <Ticker text={title} /> : <h1>{title}</h1>}
        {song?.artist && <p>{song.artist}</p>}
      </div>
    </button>
  );
}
