import { Button } from "@moritzbrantner/ui/client";
import { useEffect, useRef, useState } from "react";

import { NewGameLink } from "./NewGameLink";
import { ConnectionStatus } from "./ConnectionStatus";
import { copy, type Copy } from "./copy";
import {
  CreationError,
  newCreateRequest,
  startRematch,
  type CreateRequest,
  type JoinInformation,
} from "./create-game";
import { fixtures } from "./fixtures";
import { encodeGameCommand } from "./game-protocol";
import { localTrust, MatchSession } from "./match-session";
import { PlayerInvite } from "./PlayerInvite";
import { useCopy } from "./preferences";
import { type PublicSnapshot, type Ruleset } from "./public-state";
import { type ClockObservation } from "./MatchClocks";
import { SameTabJoin } from "./SameTabJoin";
import { SharedBoard } from "./SharedBoard";
import { savedSeat, TableNav } from "./TableNav";
import { BrowserMatch, matchUrl, type ConnectionState } from "./transport/browser-match";
import {
  forgetBoardClaim,
  readBoardClaim,
  readBoardSession,
  saveBoardSession,
} from "./transport/resume-capability";
import { ProtocolError } from "./transport/wire";

/** One object: every snapshot of a started match sets it, and only a new object renders. */
const idle = { kind: "idle" } as const;

/** Shared board projection and authenticated Start control. */
export function LiveBoard({
  endpoint,
  matchId,
  certificateHash,
  boardClaim,
  api,
  onRematch,
  onBoardOwned,
}: {
  endpoint: string;
  matchId: string;
  certificateHash?: string;
  boardClaim?: { requestId: string; gameId: string };
  /** Present only in the tab holding this match's creation nonce (#33). */
  api?: string;
  onRematch?: (join: JoinInformation, request: CreateRequest) => void;
  /** Called only after an authoritative snapshot confirms this connection owns the board. */
  onBoardOwned?: (matchId: string) => void;
}) {
  const { t } = useCopy();
  const [failure, setFailure] = useState<Copy>();
  const separateBoard = matchId.startsWith("b_") || matchId.startsWith("p_");
  const [state, setState] = useState<ConnectionState>({ kind: "idle" });
  const [snapshot, setSnapshot] = useState<PublicSnapshot>();
  const [clockObservation, setClockObservation] = useState<ClockObservation>();
  const [rules, setRules] = useState<Ruleset>(fixtures.ruleset);
  const client = useRef<BrowserMatch>(undefined);
  const claimTimeout = useRef<ReturnType<typeof setTimeout>>(undefined);
  const timeout = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [start, setStart] = useState<
    { kind: "idle" | "pending" } | { kind: "failed"; message: Copy }
  >({ kind: "idle" });
  useEffect(() => {
    let mounted = true;
    let match: BrowserMatch | undefined;
    let claimSent = false;
    let ownershipReported = false;
    const session = new MatchSession(setRules);
    try {
      const trust = localTrust(certificateHash);
      const route = matchUrl(endpoint, matchId).href;
      const resume = separateBoard ? readBoardSession(route) : undefined;
      // A reloaded (e.g. discarded) tab recovers the creation nonce it saved (#218).
      const claim = boardClaim ?? (separateBoard ? readBoardClaim(route) : undefined);
      if (separateBoard && resume === undefined && claim === undefined) {
        throw new Error("Board ownership is unavailable in this tab");
      }
      match = new BrowserMatch({
        autoReconnect: true,
        ...(resume === undefined ? {} : { resume }),
        ...(separateBoard ? { onResume: saveBoardSession } : {}),
        ...(trust === undefined ? {} : { serverCertificateHashes: trust }),
        endpoint,
        matchId,
        onState: (next) => {
          if (!mounted) {
            return;
          }
          if (session.observe(next)) {
            claimSent = false;
            ownershipReported = false;
          }
          setFailure(undefined);
          setState(next);
        },
        onSnapshot: (frame) => {
          const projection = mounted ? session.decode(frame) : undefined;
          if (projection === undefined) {
            return;
          }
          const playerId = session.playerId;
          const current = projection.public;
          if (separateBoard) {
            if (current.host === undefined || projection.own_rack.tiles.length !== 0) {
              throw new ProtocolError("Invalid shared board projection");
            }
            if (claim !== undefined && current.game_id !== claim.gameId) {
              throw new ProtocolError("Board claim belongs to a different game");
            }
            if (current.host.id !== null && current.host.id !== playerId) {
              throw new ProtocolError("This connection does not own the board");
            }
            if (current.host.id === null && claim === undefined) {
              throw new ProtocolError("This board session has no confirmed ownership");
            }
            if (current.host.id === null && claim !== undefined && !claimSent) {
              claimSent = true;
              claimTimeout.current = setTimeout(() => {
                if (mounted) {
                  setFailure(copy("lobby.claimTimeout"));
                  setState({
                    kind: "failed",
                    message: "Board ownership was not confirmed. Reconnect and retry.",
                  });
                }
              }, 5000);
              void match
                ?.sendCommand((sequence, authenticated) =>
                  encodeGameCommand({
                    version: 1,
                    game_id: current.game_id,
                    player_id: authenticated,
                    sequence,
                    expected_turn: "0",
                    command: { kind: "claim_board", request_id: claim.requestId },
                  }),
                )
                .catch(() => {
                  clearTimeout(claimTimeout.current);
                  if (mounted) {
                    setFailure(copy("lobby.claimFailed"));
                    setState({
                      kind: "failed",
                      message: "Unable to confirm board ownership. Reconnect and retry.",
                    });
                  }
                });
            }
            if (current.host.id === playerId) {
              clearTimeout(claimTimeout.current);
              if (!ownershipReported) {
                ownershipReported = true;
                // The saved board session now carries ownership; the nonce leaves storage.
                forgetBoardClaim(route);
                onBoardOwned?.(matchId);
              }
            }
          }
          setSnapshot(current);
          const clock = session.clock(frame, projection);
          if (clock !== undefined) {
            setClockObservation(clock);
          }
          if (current.phase.kind !== "lobby") {
            clearTimeout(timeout.current);
            setStart(idle);
          }
        },
      });
      client.current = match;
      // A cancelled effect must not begin a network admission (including StrictMode replay).
      void Promise.resolve()
        .then(() => {
          if (mounted) {
            return match?.run();
          }
        })
        .catch(() => {
          if (mounted) {
            setFailure(copy("board.connectFailed"));
            setState({ kind: "failed", message: "Unable to start the connection." });
          }
        });
    } catch {
      setFailure(copy(separateBoard ? "board.recoverFailed" : "create.invalidConnection"));
      setState({
        kind: "failed",
        message: separateBoard
          ? "Unable to recover this board session. Use the original board tab or create a new game."
          : "Invalid match connection settings.",
      });
    }
    return () => {
      mounted = false;
      match?.close();
      if (client.current === match) {
        client.current = undefined;
      }
      clearTimeout(timeout.current);
      clearTimeout(claimTimeout.current);
    };
  }, [
    endpoint,
    matchId,
    certificateHash,
    separateBoard,
    boardClaim?.requestId,
    boardClaim?.gameId,
    onBoardOwned,
  ]);
  const rematchRequest = useRef<CreateRequest>(undefined);
  const [rematch, setRematch] = useState<
    { kind: "idle" | "pending" } | { kind: "failed"; message: Copy }
  >({ kind: "idle" });
  const canRematch = boardClaim !== undefined && api !== undefined && onRematch !== undefined;
  async function requestRematch() {
    if (!canRematch || rematch.kind === "pending") {
      return;
    }
    setRematch({ kind: "pending" });
    rematchRequest.current ??= newCreateRequest();
    const request = rematchRequest.current;
    try {
      const join = await startRematch(
        api,
        endpoint,
        matchId,
        boardClaim.requestId,
        request,
        new AbortController().signal,
      );
      onRematch(join, request);
    } catch (error) {
      const failure =
        error instanceof CreationError ? error : new CreationError("rematch.failed", true);
      if (!failure.retryable) {
        // A new attempt must not reuse an intent the server refused or that has expired.
        rematchRequest.current = undefined;
      }
      setRematch({ kind: "failed", message: failure.copy });
    }
  }
  async function reconnect() {
    const current = client.current;
    if (current === undefined) {
      return;
    }
    setState({ kind: "connecting" });
    await current.reconnect();
  }
  const host = snapshot?.host === undefined ? snapshot?.players[0]?.id : snapshot.host.id;
  // Read on every render: returning through the browser history restores this page as it was
  // before its tab took a seat.
  const seat = savedSeat(endpoint, matchId);
  const canStart =
    state.kind === "connected" &&
    snapshot?.phase.kind === "lobby" &&
    host === state.admission.playerId &&
    snapshot.players.length >= rules.minimum_players;
  async function startGame() {
    const current = client.current;
    if (!canStart || snapshot === undefined || current === undefined || start.kind === "pending") {
      return;
    }
    setStart({ kind: "pending" });
    timeout.current = setTimeout(() => {
      setStart({ kind: "failed", message: copy("lobby.startTimeout") });
    }, 5000);
    try {
      await current.sendCommand((sequence, playerId) =>
        encodeGameCommand({
          version: 1,
          game_id: snapshot.game_id,
          player_id: playerId,
          sequence,
          expected_turn: "0",
          command: { kind: "start" },
        }),
      );
    } catch {
      clearTimeout(timeout.current);
      setStart({ kind: "failed", message: copy("lobby.startFailed") });
    }
  }
  return (
    <>
      <header className="board-toolbar">
        {seat !== undefined && (
          <TableNav
            matchId={matchId}
            view="board"
            yourTurn={snapshot?.phase.kind === "playing" && snapshot.phase.active_player === seat}
          />
        )}
        <ConnectionStatus state={state} {...(failure === undefined ? {} : { failure })} />
        {seat === undefined &&
          api !== undefined &&
          (snapshot === undefined || snapshot.phase.kind === "lobby") && (
            <SameTabJoin
              key={`${matchId}:${snapshot?.players.length ?? 0}`}
              endpoint={endpoint}
              api={api}
              matchId={matchId}
            />
          )}
        {client.current !== undefined &&
          (state.kind === "disconnected" ||
            state.kind === "failed" ||
            state.kind === "resume-failed") && (
            <Button onClick={() => void reconnect()}>{t("board.reconnect")}</Button>
          )}
        {failure !== undefined && snapshot === undefined && <NewGameLink />}
        {snapshot?.phase.kind === "lobby" && (
          <section aria-label={t("lobby.title")}>
            {snapshot.players.length > 0 && (
              <p>
                {t("lobby.joined", {
                  names: snapshot.players.map((player) => player.display_name).join(", "),
                })}
              </p>
            )}
            <Button
              disabled={!canStart || start.kind === "pending"}
              onClick={() => void startGame()}
            >
              {start.kind === "pending" ? t("lobby.starting") : t("lobby.start")}
            </Button>
            {snapshot.players.length < rules.minimum_players && (
              <p>{t("lobby.minimum", { count: rules.minimum_players })}</p>
            )}
            {state.kind === "connected" && host !== state.admission.playerId && (
              <p>{t("phone.waitHost")}</p>
            )}
            {start.kind === "failed" && <p role="alert">{t(start.message)}</p>}
          </section>
        )}
        {snapshot?.phase.kind === "lobby" && <PlayerInvite key={matchId} matchId={matchId} />}
        {snapshot?.phase.kind === "finished" &&
          separateBoard &&
          (canRematch ? (
            <section aria-label={t("rematch.start")}>
              <Button disabled={rematch.kind === "pending"} onClick={() => void requestRematch()}>
                {rematch.kind === "pending" ? t("rematch.starting") : t("rematch.start")}
              </Button>
              {rematch.kind === "failed" && <p role="alert">{t(rematch.message)}</p>}
            </section>
          ) : (
            <p>{t("rematch.originalBoard")}</p>
          ))}
      </header>
      {snapshot !== undefined && (
        <SharedBoard
          snapshot={snapshot}
          rules={rules}
          {...(clockObservation === undefined ? {} : { clockObservation })}
        />
      )}
    </>
  );
}
