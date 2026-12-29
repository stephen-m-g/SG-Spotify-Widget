import { useEffect, useRef } from "react";

/** The canvas is bigger than the sphere, to leave room for its haze. */
const SIZE = 44;
const RADIUS = 10.5;

/** Particles per square of pixels, so it looks as dense on any screen. */
const DENSITY = 190;
const MAX_POINTS = 760;

type Color = [number, number, number];
const GREEN: Color[] = [
  [6, 104, 46],
  [30, 215, 96], // Spotify's green.
  [196, 255, 214],
];
const GRAY: Color[] = [
  [84, 84, 84],
  [140, 140, 140],
  [205, 205, 205],
];

/** Spread evenly over a sphere, with some drifting off it as haze. */
const POINTS = Array.from({ length: MAX_POINTS }, () => {
  const z = Math.random() * 2 - 1;
  const angle = Math.random() * Math.PI * 2;
  const flat = Math.sqrt(1 - z * z);
  const drift = Math.random() < 0.3 ? Math.random() ** 2 * 0.6 : 0;
  return {
    x: Math.cos(angle) * flat,
    y: Math.sin(angle) * flat,
    z,
    distance: 1 + drift,
    light: (0.5 + Math.random() * 0.8) * (drift ? 0.55 : 1),
    // Its own small bounce, so neighbours don't move as one.
    pace: 5 + Math.random() * 7,
    phase: Math.random() * Math.PI * 2,
  };
});

const mix = (a: number, b: number, amount: number) => a + (b - a) * amount;

/** The color `amount` of the way along a ramp of three. */
function along(ramp: Color[], amount: number, channel: number) {
  const step = amount * 2;
  return step < 1
    ? mix(ramp[0][channel], ramp[1][channel], step)
    : mix(ramp[1][channel], ramp[2][channel], step - 1);
}

type Motion = {
  /** 1 while playing and 0 when paused, easing in between. */
  energy: number;
  /** How hard it's pulsing now, and what it's heading for. */
  pulse: number;
  target: number;
  nextBeat: number;
  time: number;
};

/** Moves on by `ms`. The beats are made up: Windows doesn't share the sound. */
function advance(motion: Motion, playing: boolean, ms: number) {
  const towards = playing ? 1 : 0;
  motion.energy += (towards - motion.energy) * (1 - Math.exp(-ms / 160));
  if (Math.abs(towards - motion.energy) < 0.004) motion.energy = towards;

  motion.time += (ms / 1000) * motion.energy;
  motion.nextBeat -= ms;
  if (motion.nextBeat <= 0) {
    motion.target = 0.3 + Math.random() * 0.7;
    motion.nextBeat = 170 + Math.random() * 330;
  }
  // Swells quickly and falls away slowly, as a drum does.
  const pace = motion.target > motion.pulse ? 55 : 210;
  motion.pulse += (motion.target - motion.pulse) * (1 - Math.exp(-ms / pace));
  motion.target *= Math.exp(-ms / 240);
}

function draw(canvas: HTMLCanvasElement, { energy, pulse, time }: Motion) {
  const context = canvas.getContext("2d")!;
  const size = canvas.width;
  const scale = size / SIZE;
  const center = size / 2;
  const beat = pulse * energy;
  const light = new Float32Array(size * size);

  // Waves that rise and fall in place. If they travelled, it would seem to spin.
  const [a, b, c] = [
    Math.sin(time * 6.1),
    Math.sin(time * 8.3 + 1),
    Math.sin(time * 4.7 + 2),
  ];
  const count = Math.min(MAX_POINTS, Math.round(DENSITY * scale * scale));
  for (const point of POINTS.slice(0, count)) {
    // Particles only ever move straight in and out from the center.
    const { x, y, z } = point;
    const ripple =
      Math.sin(x * 6 + 1) * Math.sin(y * 5 + 2) * a +
      Math.sin(y * 8 + z * 3) * b * 0.7 +
      Math.sin(x * 7 - y * 4) * c * 0.7;
    const bounce = Math.sin(time * point.pace + point.phase);
    const swell =
      1 +
      0.2 * beat +
      energy * (0.11 * ripple * (0.35 + pulse) + 0.045 * bounce);
    const radius = RADIUS * scale * point.distance * swell;

    // Shared between the four nearest pixels, so it glides instead of jumping.
    const px = center + x * radius - 0.5;
    const py = center + y * radius - 0.5;
    const [left, top] = [Math.floor(px), Math.floor(py)];
    if (left < 0 || top < 0 || left > size - 2 || top > size - 2) continue;
    const [fx, fy] = [px - left, py - top];
    const strength =
      point.light * (0.25 + 0.375 * (z + 1)) * (0.75 + 0.9 * beat);
    const at = top * size + left;
    light[at] += strength * (1 - fx) * (1 - fy);
    light[at + 1] += strength * fx * (1 - fy);
    light[at + size] += strength * (1 - fx) * fy;
    light[at + size + 1] += strength * fx * fy;
  }

  const image = context.createImageData(size, size);
  const haze = 0.1 + energy * 0.08 + 0.4 * beat;
  const spread = (RADIUS * scale * (1 + 0.2 * beat)) ** 2;
  for (let at = 0; at < light.length; at++) {
    const x = (at % size) + 0.5 - center;
    const y = Math.floor(at / size) + 0.5 - center;
    const total = light[at] + haze * Math.exp((-1.3 * (x * x + y * y)) / spread);
    const amount = 1 - Math.exp(-1.5 * total);
    for (let channel = 0; channel < 3; channel++) {
      image.data[at * 4 + channel] = mix(
        along(GRAY, amount, channel),
        along(GREEN, amount, channel),
        energy,
      );
    }
    image.data[at * 4 + 3] = 255 * amount;
  }
  context.putImageData(image, 0, 0);
}

type Props = {
  playing: boolean;
  /** Whether anyone can see it, so it rests while the drop-down is closed. */
  visible: boolean;
};

/** A hazy sphere of particles: green and pulsing, or gray and still if paused. */
export default function Orb({ playing, visible }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const motion = useRef<Motion>({
    energy: playing ? 1 : 0,
    pulse: 0,
    target: 0,
    nextBeat: 0,
    time: 0,
  });

  useEffect(() => {
    if (!visible) return;
    const canvas = ref.current!;
    canvas.width = canvas.height = Math.round(SIZE * devicePixelRatio);

    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      motion.current.energy = playing ? 1 : 0;
      draw(canvas, motion.current);
      return;
    }

    let frame = 0;
    let last = performance.now();
    const step = (now: number) => {
      // A long gap means it wasn't being drawn, so don't jump ahead.
      advance(motion.current, playing, Math.min(Math.max(now - last, 0), 50));
      last = now;
      draw(canvas, motion.current);
      // Once it has settled to gray, there's nothing left to move.
      if (playing || motion.current.energy > 0) {
        frame = requestAnimationFrame(step);
      }
    };
    step(last);
    return () => cancelAnimationFrame(frame);
  }, [playing, visible]);

  return (
    <canvas
      ref={ref}
      className="orb"
      role="img"
      aria-label={playing ? "Playing" : "Paused"}
    />
  );
}
