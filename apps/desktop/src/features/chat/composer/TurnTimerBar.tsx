import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { IconCircleCheck, IconSparkles } from "../../../components/icons";
import { formatToolDuration } from "../../../lib/tool-display";
import { useAppStore } from "../../../stores/app-store";

type TurnClock = {
  owner: string | null;
  beganAt: number;
  settledAt?: number;
};

/**
 * The turn clock above the composer.
 *
 * It starts the moment a run starts, ticks once per second while the run is
 * live, and freezes on the final duration when the run settles. Moving to
 * another conversation drops the clock instead of carrying one conversation's
 * timing into another.
 *
 * The clock is deliberately UI-only: nothing is written to the transcript or
 * persisted, so a reload forgets the last run rather than inventing a
 * duration it never measured.
 */
export function TurnTimerBar() {
  const { t } = useTranslation();
  const isRunning = useAppStore((state) => state.isRunning);
  const owner = useAppStore((state) => state.activeSessionId);
  const [clock, setClock] = useState<TurnClock>();
  const [now, setNow] = useState(() => Date.now());
  const wasRunning = useRef(false);

  // Edge detection, not level: the clock starts once per run and freezes once
  // per run. A re-render while running must not restart the stopwatch.
  useEffect(() => {
    const started = isRunning && !wasRunning.current;
    const settled = !isRunning && wasRunning.current;
    wasRunning.current = isRunning;
    if (started) {
      const beganAt = Date.now();
      setNow(beganAt);
      setClock({ owner: owner ?? null, beganAt });
      return;
    }
    if (settled) {
      setClock((current) =>
        current && current.settledAt === undefined
          ? { ...current, settledAt: Date.now() }
          : current,
      );
    }
  }, [isRunning, owner]);

  useEffect(() => {
    if (!isRunning) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [isRunning]);

  // No run recorded, or the reader moved elsewhere: nothing to show.
  if (!clock || clock.owner !== owner) return null;
  const seconds = Math.max(0, Math.floor(((clock.settledAt ?? now) - clock.beganAt) / 1_000));

  return (
    <div className={`turn-timer-bar${isRunning ? " running" : ""}`} role="status">
      <span className="tool-activity-icon" aria-hidden>
        {isRunning ? <IconSparkles size={14} /> : <IconCircleCheck size={14} />}
      </span>
      <span className={`tool-activity-label${isRunning ? " running" : ""}`}>
        {isRunning ? t("chat.turnTimerRunning") : t("chat.turnTimerDone")}
      </span>
      {isRunning ? <span className="activity-marker" aria-hidden /> : null}
      <span className="turn-sep" aria-hidden>·</span>
      <span className="turn-duration">{formatToolDuration(seconds)}</span>
    </div>
  );
}
