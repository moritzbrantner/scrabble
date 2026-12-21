// A recipient's view of a shared custom board layout (#101; Decision 1.33).
// The link grants use and copy only; no owner capability is ever involved.
import { Button } from "@moritzbrantner/ui/client";
import { useEffect, useState } from "react";

import { BoardLayoutPreview } from "./BoardLayoutPreview";
import { NewGameLink } from "./NewGameLink";
import { type Copy } from "./copy";
import { type BoardChoice, layoutFailure } from "./CustomLayouts";
import { boardRow, copyShared, fetchShared, type SharedLayout } from "./layout-library";
import { useCopy } from "./preferences";

function useSharedLayout(api: string, shareId: string) {
  const [shared, setShared] = useState<SharedLayout>();
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    let active = true;
    void fetchShared(api, shareId)
      .then((value) => {
        if (active) {
          setShared(value);
        }
      })
      .catch(() => {
        if (active) {
          setUnavailable(true);
        }
      });
    return () => {
      active = false;
    };
  }, [api, shareId]);
  return { shared, unavailable };
}

function sharedChoice(shared: SharedLayout): BoardChoice {
  return {
    value: `share:${shared.shareId}`,
    row: boardRow(shared.name, shared.board, shared.layout),
  };
}

/** Restores a layout chosen with "Use for a new game" after reload (#240).
 * A withdrawn or unavailable share is an explicit error, never another layout. */
export function SharedLayoutSelection({
  api,
  shareId,
  onLoaded,
}: {
  api: string;
  shareId: string;
  onLoaded: (choice: BoardChoice) => void;
}) {
  const { t } = useCopy();
  const { shared, unavailable } = useSharedLayout(api, shareId);
  useEffect(() => {
    if (shared) {
      onLoaded(sharedChoice(shared));
    }
  }, [shared, onLoaded]);
  return (
    <main className="create-board">
      <h1>Scrabble</h1>
      {unavailable ? (
        <>
          <p role="alert">{t("shared.unavailable")}</p>
          <NewGameLink />
        </>
      ) : (
        <p role="status">{t("shared.loading")}</p>
      )}
    </main>
  );
}

export function SharedLayoutView({
  api,
  shareId,
  onUse,
}: {
  api: string;
  shareId: string;
  onUse?: (choice: BoardChoice) => void;
}) {
  const { t } = useCopy();
  const { shared, unavailable } = useSharedLayout(api, shareId);
  const [copy, setCopy] = useState<
    { kind: "idle" | "saving" | "saved" } | { kind: "failed"; message: Copy }
  >({ kind: "idle" });
  const choice = shared && sharedChoice(shared);
  async function saveCopy() {
    if (!shared || copy.kind === "saving") {
      return;
    }
    setCopy({ kind: "saving" });
    try {
      await copyShared(api, shared.shareId, shared.name);
      setCopy({ kind: "saved" });
    } catch (error) {
      setCopy({ kind: "failed", message: layoutFailure(error) });
    }
  }
  return (
    <main className="create-board">
      <h1>Scrabble</h1>
      <section className="shared-layout" aria-label={t("shared.region")}>
        {!shared && !unavailable && <p role="status">{t("shared.loading")}</p>}
        {unavailable && (
          <>
            <p role="alert">{t("shared.unavailable")}</p>
            <NewGameLink />
          </>
        )}
        {shared && choice && (
          <>
            <h2>{shared.name}</h2>
            <p className="setting-note">{t("shared.note")}</p>
            <BoardLayoutPreview board={choice.row} />
            <div className="layout-editor-actions">
              <Button
                type="button"
                disabled={copy.kind === "saving"}
                onClick={() => void saveCopy()}
              >
                {t("shared.copy")}
              </Button>
              {onUse && (
                <Button type="button" variant="outline" onClick={() => onUse(choice)}>
                  {t("shared.use")}
                </Button>
              )}
            </div>
            <p role="status">{copy.kind === "saved" ? t("shared.copied") : ""}</p>
            {copy.kind === "failed" && <p role="alert">{t(copy.message)}</p>}
          </>
        )}
      </section>
    </main>
  );
}
