// The hatch that marks review work with an unknown seat. CSS draws it with
// `--review-unknown` in the stylesheet; SVG cannot fill with that gradient, so
// a chart defines this pattern of the same two colors, stripe and period.
// The CSS gradient's 135° runs its stripes the way this pattern's 45° turn does.
export const REVIEW_HATCH = { angleDeg: 45, periodPx: 5, stripePx: 2 } as const;

// The pattern, for a chart's <defs>; fill with `url(#id)`.
export function ReviewHatchPattern({ id }: { id: string }) {
  const { angleDeg, periodPx, stripePx } = REVIEW_HATCH;
  return (
    <pattern
      height={periodPx}
      id={id}
      patternTransform={`rotate(${String(angleDeg)})`}
      patternUnits="userSpaceOnUse"
      width={periodPx}
    >
      <rect fill="var(--review-hatch-gap)" height={periodPx} width={periodPx} />
      <rect fill="var(--review-hatch-stripe)" height={periodPx} width={stripePx} />
    </pattern>
  );
}
