/**
 * The beats of a scene, in words, with the current one marked. It repeats what the picture
 * shows, so it is hidden from assistive technology; the caption says the same in a sentence.
 */
export function Beats({
  beats,
  at,
  done = false,
}: {
  beats: readonly { label: string }[];
  /** The beat the scene is on, or -1. */
  at: number;
  /** Every beat has happened (a still picture of the finished scene). */
  done?: boolean;
}) {
  return (
    <ol className="beats" aria-hidden="true">
      {beats.map((beat, i) => {
        const state = done || i < at ? "is-past" : i === at ? "is-on" : "";
        return (
          <li key={beat.label} className={state || undefined}>
            {beat.label}
          </li>
        );
      })}
    </ol>
  );
}
