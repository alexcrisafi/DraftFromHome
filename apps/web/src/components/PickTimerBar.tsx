// The burning bar at the top of the pick page (M10-T9, D-059, A-062). The
// track is the progressbar; the amber fill is anchored left and its width is
// the time left over 15 minutes, so it shrinks from right to left. The text
// sits on the same row, to the right of the track, so the bar stays one line
// tall. No transition: the width changes once a
// second, with or without prefers-reduced-motion.
import {
  TIMER_MAX_MINUTES,
  TIMER_MAX_MS,
  minutesLeft,
  timerText,
} from "../pick-timer";

export function PickTimerBar({ leftMs }: { leftMs: number }) {
  const minutes = minutesLeft(leftMs);
  const text = timerText(minutes);
  const ratio = Math.min(1, Math.max(0, leftMs / TIMER_MAX_MS));
  return (
    <div className="pick-timer">
      <div
        role="progressbar"
        aria-label="Tempo per scegliere"
        aria-valuemin={0}
        aria-valuemax={TIMER_MAX_MINUTES}
        aria-valuenow={minutes}
        aria-valuetext={text}
        className="pick-timer-track"
      >
        <div
          data-testid="pick-timer-fill"
          className="pick-timer-fill"
          style={{ width: `${String(ratio * 100)}%` }}
        />
      </div>
      <p className="pick-timer-text">{text}</p>
    </div>
  );
}
