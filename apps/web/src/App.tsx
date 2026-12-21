import { useState } from "react";

import {
  connectionSettings,
  hasDuplicateRoutingParameter,
  type ConnectionMode,
} from "./connection-settings";
import { NewGameLink } from "./NewGameLink";
import { validInviteId } from "./player-invite";
import { CreateBoard } from "./CreateBoard";
import { fixtures } from "./fixtures";
import { moenarchLaunch, reportMoenarchMatch } from "./moenarch-launch";
import { JoinRoute } from "./JoinRoute";
import { ConnectedBoard } from "./ConnectedBoard";
import { useCopy } from "./preferences";
import { SharedBoard } from "./SharedBoard";
import { type BoardChoice } from "./CustomLayouts";
import { SharedLayoutSelection, SharedLayoutView } from "./SharedLayout";
import { SharedWordListView } from "./SharedWordList";
import { type WordChoice } from "./word-list-library";

export function App() {
  const { t } = useCopy();
  // A preference change must not reinterpret the URL written after game creation and remount its owner.
  const [connection] = useState(() =>
    typeof window === "undefined" ? null : new URLSearchParams(window.location.search),
  );
  const [sharedUse, setSharedUse] = useState<BoardChoice>();
  const [sharedWords, setSharedWords] = useState<WordChoice>();
  if (connection !== null && hasDuplicateRoutingParameter(connection)) {
    return (
      <main className="create-board">
        <h1>Scrabble</h1>
        <p role="alert">{t("app.duplicateRouting")}</p>
      </main>
    );
  }
  const view = connection?.get("view");
  const matchId = connection?.get("match");
  const routeError = (() => {
    if (
      view !== undefined &&
      view !== null &&
      !["player", "board", "layout", "word-list"].includes(view)
    ) {
      return "app.unrecognizedLink";
    }
    if (
      (view === "layout" || view === "word-list") &&
      !/^s_[0-9a-f]{32}$/.test(connection?.get("share") ?? "")
    ) {
      return view === "layout" ? "shared.invalid" : "sharedWords.invalid";
    }
    if (connection?.has("layout") && !/^s_[0-9a-f]{32}$/.test(connection.get("layout") ?? "")) {
      return "shared.invalid";
    }
    if (view !== "player" && matchId !== undefined && matchId !== null && !validInviteId(matchId)) {
      return "create.invalidConnection";
    }
    if (view === "board" && !matchId && !connection?.has("launch")) {
      return "app.boardLaunchRequired";
    }
    return undefined;
  })();
  if (routeError !== undefined) {
    return (
      <main className="create-board">
        <h1>Scrabble</h1>
        <p role="alert">{t(routeError)}</p>
        <NewGameLink />
      </main>
    );
  }
  const launch = moenarchLaunch(connection ?? new URLSearchParams());
  if (launch.kind === "invalid" || launch.kind === "unbound") {
    return (
      <main className="create-board">
        <h1>Scrabble</h1>
        <p role="alert">{t(launch.kind === "invalid" ? "launch.invalid" : "launch.unbound")}</p>
      </main>
    );
  }
  const endpoint: string | undefined = import.meta.env.DEV
    ? (connection?.get("server") ?? undefined)
    : import.meta.env.VITE_SCRABBLE_ENDPOINT || undefined;
  const api: string | undefined = import.meta.env.DEV
    ? (connection?.get("api") ?? undefined)
    : import.meta.env.VITE_SCRABBLE_API || undefined;
  let mode: ConnectionMode = "production";
  if (import.meta.env.DEV) {
    mode = "development";
  } else if (import.meta.env.MODE === "test") {
    mode = "test";
  }
  const route = matchId && connection?.get("view") !== "player" ? "board" : "game";
  const settings = connectionSettings(mode, endpoint, api, route);
  if (settings.kind === "unavailable") {
    return (
      <main className="create-board">
        <h1>Scrabble</h1>
        <p role="alert">{t(settings.message)}</p>
      </main>
    );
  }
  let certificateHash: string | undefined;
  if (import.meta.env.DEV) {
    certificateHash = connection?.get("certificate") ?? undefined;
  } else if (import.meta.env.MODE === "test") {
    certificateHash = import.meta.env.VITE_SCRABBLE_TEST_CERTIFICATE_HASH || undefined;
  }
  const localTrust = certificateHash === undefined ? {} : { certificateHash };
  if (connection?.get("view") === "player") {
    return (
      <JoinRoute
        matchId={matchId ?? ""}
        {...(endpoint ? { endpoint } : {})}
        {...(api ? { api } : {})}
        {...localTrust}
      />
    );
  }
  if (endpoint && matchId) {
    return (
      <ConnectedBoard
        endpoint={endpoint}
        {...(api ? { api } : {})}
        matchId={matchId}
        onBoardOwned={reportMoenarchMatch}
        {...localTrust}
      />
    );
  }
  if (api && connection?.get("view") === "layout" && sharedUse === undefined) {
    return (
      <SharedLayoutView
        api={api}
        shareId={connection.get("share") ?? ""}
        {...(endpoint
          ? {
              onUse: (choice: BoardChoice) => {
                // Continue on the create page; the share stays a board choice only.
                // `layout` keeps the public share id so reload restores it (#240).
                const location = new URL(window.location.href);
                location.searchParams.delete("view");
                location.searchParams.delete("share");
                location.searchParams.set("layout", choice.value.slice("share:".length));
                window.history.replaceState(null, "", location);
                setSharedUse(choice);
              },
            }
          : {})}
      />
    );
  }
  const layoutShare = connection?.get("layout");
  if (endpoint && api && layoutShare && sharedUse === undefined) {
    return <SharedLayoutSelection api={api} shareId={layoutShare} onLoaded={setSharedUse} />;
  }
  if (api && connection?.get("view") === "word-list" && sharedWords === undefined) {
    return (
      <SharedWordListView
        api={api}
        shareId={connection.get("share") ?? ""}
        {...(endpoint
          ? {
              onUse: (choice: WordChoice) => {
                // Continue on the create page; the share stays a word-list choice only.
                const location = new URL(window.location.href);
                location.searchParams.delete("view");
                location.searchParams.delete("share");
                window.history.replaceState(null, "", location);
                setSharedWords(choice);
              },
            }
          : {})}
      />
    );
  }
  if (endpoint && api) {
    return (
      <CreateBoard
        endpoint={endpoint}
        api={api}
        {...localTrust}
        {...(sharedUse ? { sharedBoard: sharedUse } : {})}
        {...(sharedWords ? { sharedWordList: sharedWords } : {})}
      />
    );
  }
  const selected = connection?.get("fixture");
  const fixture = selected === "playing" || selected === "finished" ? selected : "lobby";
  return (
    <>
      <SharedBoard snapshot={fixtures.snapshots[fixture]} rules={fixtures.ruleset} />
      <footer>
        <p className="fixture-note">{t("app.preview")}</p>
      </footer>
    </>
  );
}
