/**
 * How long each layer's tail is, as a percentage of the way round. They share a
 * head, so the color builds up towards it. With this many, it fades smoothly.
 */
const LENGTHS = Array.from({ length: 14 }, (_, i) => 34 * ((i + 1) / 14) ** 1.5);

/**
 * A green line that runs once around the pill's edge and is gone. To run it
 * again, give it a new `key`.
 */
export default function Tracer() {
  return (
    <svg className="tracer" aria-hidden>
      {LENGTHS.map((length) => (
        <rect
          key={length}
          width="100%"
          height="100%"
          rx="29"
          pathLength="100"
          style={{ "--length": `${length}px` } as React.CSSProperties}
        />
      ))}
    </svg>
  );
}
