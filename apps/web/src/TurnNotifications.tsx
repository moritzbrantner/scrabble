import { Button } from "@moritzbrantner/ui/client";
import { useEffect, useState } from "react";

import { useCopy } from "./preferences";
import {
  disableTurnNotifications,
  enableTurnNotifications,
  turnNotificationsEnabled,
  type ControlExchange,
  type TurnNotificationResult,
} from "./turn-notifications";

/** How long "on" and "off" stay visible; the bell keeps showing the state. Problems stay. */
const CONFIRMATION_MS = 5000;

/** Per-device opt-in; the permission prompt only follows this deliberate button press. */
export function TurnNotifications({
  gameId,
  playerId,
  control,
}: {
  gameId: string;
  playerId: string;
  control: ControlExchange | undefined;
}) {
  const { t } = useCopy();
  const [enabled, setEnabled] = useState(() => turnNotificationsEnabled(gameId, playerId));
  const [result, setResult] = useState<TurnNotificationResult>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (result !== "enabled" && result !== "disabled") {
      return;
    }
    const timer = setTimeout(() => setResult(undefined), CONFIRMATION_MS);
    return () => clearTimeout(timer);
  }, [result]);
  const label = t(enabled ? "push.disable" : "push.enable");
  return (
    <section className="turn-notifications" aria-label={t("push.title")}>
      <Button
        variant="outline"
        size="icon"
        aria-label={label}
        title={label}
        aria-pressed={enabled}
        disabled={busy || control === undefined}
        onClick={async () => {
          if (control === undefined) {
            return;
          }
          setBusy(true);
          const next = enabled
            ? await disableTurnNotifications(control, gameId, playerId)
            : await enableTurnNotifications(control, gameId, playerId);
          setResult(next);
          setEnabled(turnNotificationsEnabled(gameId, playerId));
          setBusy(false);
        }}
      >
        <BellIcon on={enabled} />
      </Button>
      <p role="status">{result !== undefined && t(`push.${result}`)}</p>
    </section>
  );
}

function BellIcon({ on }: { on: boolean }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" fill={on ? "currentColor" : "none"} />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </svg>
  );
}
