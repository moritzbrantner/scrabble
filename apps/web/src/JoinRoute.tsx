import { Button } from "@moritzbrantner/ui/client";
import { useEffect, useMemo, useState } from "react";

import { NewGameLink } from "./NewGameLink";
import { copy, type Copy } from "./copy";
import { JoinError, lookupGame } from "./create-game";
import { playerInviteUrl, validInviteId } from "./player-invite";
import { PlayerPhone } from "./PlayerPhone";
import { holdsBoard, TableNav } from "./TableNav";
import { useCopy } from "./preferences";

type State = { kind: "checking" | "ready" } | { kind: "failed"; message: Copy };
export function JoinRoute({
  matchId: invitedMatchId,
  endpoint,
  api,
  certificateHash,
}: {
  matchId: string;
  endpoint?: string;
  api?: string;
  certificateHash?: string;
}) {
  const { t } = useCopy();
  // A followed rematch replaces the invited match in place, carrying the previous name (#33).
  const [{ matchId, name }, setFollowed] = useState<{ matchId: string; name?: string }>({
    matchId: invitedMatchId,
  });
  const [state, setState] = useState<State>({ kind: "checking" });
  const [attempt, setAttempt] = useState(0);
  const hosting = useMemo(
    () => endpoint !== undefined && validInviteId(matchId) && holdsBoard(endpoint, matchId),
    [endpoint, matchId],
  );
  useEffect(() => {
    const controller = new AbortController();
    if (!validInviteId(matchId)) {
      setState({
        kind: "failed",
        message: copy("join.invalidInvite"),
      });
    } else if (endpoint === undefined || api === undefined) {
      setState({
        kind: "failed",
        message: copy("join.unconfigured"),
      });
    } else {
      setState({ kind: "checking" });
      void lookupGame(api, endpoint, matchId, controller.signal).then(
        () => {
          if (!controller.signal.aborted) {
            setState({ kind: "ready" });
          }
        },
        (error: unknown) => {
          if (!controller.signal.aborted) {
            setState({
              kind: "failed",
              message: error instanceof JoinError ? error.copy : copy("join.checkFailed"),
            });
          }
        },
      );
    }
    return () => controller.abort();
  }, [matchId, endpoint, api, attempt]);
  if (state.kind === "ready" && endpoint !== undefined && api !== undefined) {
    return (
      <>
        {hosting && <TableNav matchId={matchId} view="player" />}
        <PlayerPhone
          key={matchId}
          hosting={hosting}
          {...(name === undefined ? {} : { initialName: name })}
          onFollowRematch={(join, previousName) => {
            // Rebuild from the invite whitelist so no other query field follows the player.
            // Ambiguous development fields are dropped from the address rather than blocking the
            // follow; this tab keeps its already validated connection settings.
            const page = new URL(window.location.href);
            const base = import.meta.env.BASE_URL;
            let location: URL;
            try {
              location = playerInviteUrl(page, join.matchId, Boolean(import.meta.env.DEV), base);
            } catch {
              location = playerInviteUrl(page, join.matchId, false, base);
            }
            window.history.replaceState(null, "", location);
            setFollowed({ matchId: join.matchId, name: previousName });
          }}
          api={api}
          endpoint={endpoint}
          matchId={matchId}
          {...(certificateHash === undefined ? {} : { certificateHash })}
        />
      </>
    );
  }
  return (
    <main className="create-board">
      <h1>{t("join.title")}</h1>
      {state.kind === "checking" ? (
        <p role="status">{t("join.checking")}</p>
      ) : (
        state.kind === "failed" && (
          <>
            <p role="alert">{t(state.message)}</p>
            <NewGameLink />
            <Button onClick={() => setAttempt((value) => value + 1)}>{t("join.retry")}</Button>
          </>
        )
      )}
    </main>
  );
}
