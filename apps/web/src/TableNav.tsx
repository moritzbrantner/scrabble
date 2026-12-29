import { playerInviteUrl } from "./player-invite";
import { useCopy } from "./preferences";
import { matchUrl } from "./transport/browser-match";
import { readBoardClaim, readBoardSession, readPlayerSession } from "./transport/resume-capability";

/** The seat this tab already holds in the match, if any. */
export function savedSeat(endpoint: string, matchId: string): string | undefined {
  try {
    return readPlayerSession(matchUrl(endpoint, matchId).href)?.playerId;
  } catch {
    // Unreadable private storage never blocks the view that is open.
    return undefined;
  }
}

/** Whether this tab created the match's board. Merely opening a public board URL never counts. */
export function holdsBoard(endpoint: string, matchId: string): boolean {
  try {
    const route = matchUrl(endpoint, matchId).href;
    return readBoardSession(route) !== undefined || readBoardClaim(route) !== undefined;
  } catch {
    return false;
  }
}

/** Switches a tab that both hosts and plays between the board and its own tiles. */
export function TableNav({
  matchId,
  view,
  yourTurn = false,
}: {
  matchId: string;
  view: "board" | "player";
  yourTurn?: boolean;
}) {
  const { t } = useCopy();
  let links: { board: string; player: string };
  try {
    const url = playerInviteUrl(
      new URL(window.location.href),
      matchId,
      Boolean(import.meta.env.DEV),
      import.meta.env.BASE_URL,
    );
    const player = url.href;
    url.searchParams.set("view", "board");
    links = { board: url.href, player };
  } catch {
    return null;
  }
  return (
    <nav className="table-nav" aria-label={t("nav.title")}>
      {view === "board" ? (
        <>
          <span aria-current="page">{t("nav.board")}</span>
          <a href={links.player}>
            {t("nav.player")}
            {yourTurn && <strong> · {t("nav.yourTurn")}</strong>}
          </a>
        </>
      ) : (
        <>
          <a href={links.board}>{t("nav.board")}</a>
          <span aria-current="page">{t("nav.player")}</span>
        </>
      )}
    </nav>
  );
}
