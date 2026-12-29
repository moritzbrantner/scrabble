import { privateDisplay } from "@moritzbrantner/phone-controller/private-display";
import { Button, Input } from "@moritzbrantner/ui/client";
import { useEffect, useRef, useState, useSyncExternalStore, type ChangeEvent } from "react";

import { ConnectionStatus } from "./ConnectionStatus";
import { copy, type Copy } from "./copy";
import { JoinError, lookupGame, lookupRematch, type JoinInformation } from "./create-game";
import { fixtures } from "./fixtures";
import {
  decodeWordRejection,
  decodeExchangeRejection,
  encodeGameCommand,
  matchesTurnRejection,
  type TurnRejection,
  type SubmittedTurnAction,
} from "./game-protocol";
import { localTrust, MatchSession } from "./match-session";
import { MatchClocks, type ClockObservation } from "./MatchClocks";
import { TurnHistory } from "./TurnHistory";
import { useForegroundRetry } from "./foreground-retry";
import { MoveEditor } from "./MoveEditor";
import { premoveKey } from "./move-draft";
import { TurnNotifications } from "./TurnNotifications";
import { PlayerRack } from "./PlayerRack";
import { useCopy } from "./preferences";
import {
  faceText,
  faceValues,
  maxWordLength,
  type PlayerSnapshot,
  type Ruleset,
} from "./public-state";
import { BrowserMatch, matchUrl, type ConnectionState } from "./transport/browser-match";
import {
  forgetPlayerSession,
  readPlayerSession,
  savePlayerSession,
  type ResumeCapability,
} from "./transport/resume-capability";
import { ProtocolError } from "./transport/wire";

type Intent =
  | { mode: "new"; name: string }
  | { mode: "resume"; resume: ResumeCapability; name?: string };
type State =
  | { kind: "entry"; message?: Copy }
  | { kind: "joining" }
  | { kind: "joined"; message?: Copy }
  | { kind: "failed"; message: Copy; foregroundRetry?: boolean };
/** One object: every snapshot confirms it, and only a new state object renders. */
const joined: State = { kind: "joined" };
function validName(name: string): boolean {
  const characters = Array.from(name.trim());
  return (
    characters.length >= 1 &&
    characters.length <= 32 &&
    characters.every((character) => {
      const scalar = character.codePointAt(0);
      return scalar !== undefined && scalar > 31 && (scalar < 127 || scalar > 159);
    })
  );
}

export function PlayerPhone({
  endpoint,
  api,
  matchId,
  certificateHash,
  initialName,
  onFollowRematch,
  hosting = false,
}: {
  endpoint: string;
  api: string;
  matchId: string;
  certificateHash?: string;
  /** A rematch follow joins under the previous display name without retyping it (#33). */
  initialName?: string;
  onFollowRematch?: (join: JoinInformation, name: string) => void;
  /** This tab also holds the match's board, where the match is started. */
  hosting?: boolean;
}) {
  const { t, number } = useCopy();
  const route = matchUrl(endpoint, matchId).href;
  const [privacy] = useState(() => {
    const display = privateDisplay();
    return { ...display, subscribe: (listener: () => void) => display.subscribe(listener) };
  });
  const covered = useSyncExternalStore(privacy.subscribe, privacy.covered, privacy.covered);
  const [whole, setWhole] = useState(false);
  const toggleWhole = useRef(() => {});
  const [wholeBoard] = useState({ toggle: toggleWhole, onChange: setWhole });
  const touchPress = useRef(false);
  const togglePrivacy = () => (covered ? privacy.reveal() : privacy.cover());
  const [name, setName] = useState(initialName ?? "");
  const [state, setState] = useState<State>({ kind: "entry" });
  const [intent, setIntent] = useState<Intent>();
  const [connection, setConnection] = useState<ConnectionState>({ kind: "idle" });
  const [snapshot, setSnapshot] = useState<PlayerSnapshot>();
  const [clockObservation, setClockObservation] = useState<ClockObservation>();
  const [rules, setRules] = useState<Ruleset>(fixtures.ruleset);
  // Rejection decoding runs in long-lived transport callbacks; read the current match rules.
  const rulesRef = useRef(rules);
  rulesRef.current = rules;
  const [turnRejection, setTurnRejection] = useState<TurnRejection>();
  const submittedAction = useRef<SubmittedTurnAction>(undefined);
  const privateResume = useRef<ResumeCapability>(undefined);
  const activeClient = useRef<BrowserMatch>(undefined);
  useEffect(() => {
    try {
      const saved = readPlayerSession(route);
      if (saved !== undefined) {
        privateResume.current = saved;
        setIntent({ mode: "resume", resume: saved });
      } else if (initialName !== undefined && validName(initialName)) {
        setIntent({ mode: "new", name: initialName.trim() });
      }
    } catch {
      setState({
        kind: "failed",
        message: copy("phone.savedUnreadable"),
      });
    }
    // The initial name applies once, on mount of this match's phone.
  }, [route]);
  useEffect(() => {
    if (intent === undefined) {
      return;
    }
    let active = true;
    let client: BrowserMatch | undefined;
    const session = new MatchSession(setRules);
    let nameSent = false;
    let savedFailed = false;
    let resumeStopped = false;
    let nameTimeout: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const desiredName = intent.name;
    const fail = (message: Copy) => {
      if (active) {
        setState({ kind: "failed", message });
      }
    };
    const connect = async () => {
      if (!active) {
        return;
      }
      setState({ kind: "joining" });
      try {
        const join = await lookupGame(
          api,
          endpoint,
          matchId,
          controller.signal,
          intent.mode === "new" ? "new" : "available",
        );
        if (!active) {
          return;
        }
        const trust = localTrust(certificateHash);
        client = new BrowserMatch({
          autoReconnect: true,
          endpoint,
          matchId,
          ...(trust === undefined ? {} : { serverCertificateHashes: trust }),
          ...(intent.mode === "resume" ? { resume: intent.resume } : {}),
          onResume: (capability) => {
            if (!active) {
              return;
            }
            privateResume.current = capability;
            try {
              savePlayerSession(capability);
            } catch {
              savedFailed = true;
              throw new Error("Unable to persist player session");
            }
          },
          onState: (next) => {
            if (!active) {
              return;
            }
            setConnection(next);
            if (session.observe(next)) {
              nameSent = false;
              clearTimeout(nameTimeout);
              submittedAction.current = undefined;
              setTurnRejection(undefined);
            }
            if (next.kind === "resume-failed") {
              resumeStopped = true;
              fail(copy("session.resumeStopped"));
            }
            if (next.kind === "disconnected" || next.kind === "failed") {
              fail(savedFailed ? copy("phone.saveFailed") : copy("phone.ended"));
            }
            if (next.kind === "incompatible") {
              fail(copy("connection.incompatible"));
            }
          },
          onCommandRejected: ({ sequence, payload }) => {
            if (!active) {
              return;
            }
            const feedback =
              decodeExchangeRejection(payload) ??
              decodeWordRejection(payload, maxWordLength(rulesRef.current));
            if (feedback.game_id !== join.gameId) {
              throw new ProtocolError("Rejection belongs to a different match");
            }
            if (!matchesTurnRejection(submittedAction.current, sequence, feedback)) {
              return;
            }
            submittedAction.current = undefined;
            setTurnRejection(feedback);
          },
          onSnapshot: (frame) => {
            const current = active ? session.decode(frame, join.gameId) : undefined;
            if (current === undefined) {
              return;
            }
            const playerId = session.playerId;
            const own = current.public.players.find((player) => player.id === playerId);
            if (own === undefined && current.public.host === undefined) {
              throw new ProtocolError("Player is absent from the roster");
            }
            if (own === undefined && current.public.phase.kind !== "lobby") {
              clearTimeout(nameTimeout);
              fail(copy("phone.lateSeat"));
              return;
            }
            if (own === undefined && desiredName === undefined) {
              clearTimeout(nameTimeout);
              setState({ kind: "entry", message: copy("phone.chooseName") });
              return;
            }
            setSnapshot(current);
            const clock = session.clock(frame, current);
            if (clock !== undefined) {
              setClockObservation(clock);
            }
            if (desiredName !== undefined && own?.display_name !== desiredName) {
              if (current.public.phase.kind !== "lobby") {
                clearTimeout(nameTimeout);
                setState({
                  kind: "joined",
                  message: copy("phone.lateName", { name: own?.display_name ?? String(playerId) }),
                });
                return;
              }
              if (!nameSent && current.public.phase.kind === "lobby") {
                nameSent = true;
                nameTimeout = setTimeout(() => fail(copy("phone.nameUnconfirmed")), 5000);
                void client
                  ?.sendCommand((sequence, authenticated) =>
                    encodeGameCommand({
                      version: 1,
                      game_id: current.public.game_id,
                      player_id: authenticated,
                      sequence,
                      expected_turn: "0",
                      command: { kind: "set_name", display_name: desiredName },
                    }),
                  )
                  .catch(() => fail(copy("phone.nameSendFailed")));
              }
              return;
            }
            clearTimeout(nameTimeout);
            setState(joined);
          },
        });
        activeClient.current = client;
        await client.run();
        if (active && session.playerId === undefined && !savedFailed && !resumeStopped) {
          // Recheck current authority after a raced admission rejection; never allocate a fallback identity.
          await lookupGame(
            api,
            endpoint,
            matchId,
            controller.signal,
            intent.mode === "new" ? "new" : "available",
          );
          fail(intent.mode === "resume" ? copy("phone.resumeFailed") : copy("phone.connectFailed"));
        }
      } catch (error) {
        if (active && error instanceof JoinError) {
          fail(error.copy);
        } else if (active) {
          // The public lookup (or an admission that never produced a seat) was interrupted,
          // e.g. by a backgrounded page: repeating it cannot duplicate this player.
          setState({
            kind: "failed",
            message: copy("phone.connectFailed"),
            foregroundRetry: client === undefined && !(error instanceof ProtocolError),
          });
        }
      }
    };
    Promise.resolve()
      .then(connect)
      .catch(() => fail(copy("phone.connectFailed")));
    return () => {
      active = false;
      controller.abort();
      clearTimeout(nameTimeout);
      client?.close();
      if (activeClient.current === client) {
        activeClient.current = undefined;
      }
    };
  }, [intent, endpoint, api, matchId, certificateHash]);
  function join() {
    if (!validName(name)) {
      setState({
        kind: "entry",
        message: copy("phone.invalidName"),
      });
      return;
    }
    const saved = privateResume.current;
    setIntent(
      saved === undefined
        ? { mode: "new", name: name.trim() }
        : { mode: "resume", resume: saved, name: name.trim() },
    );
  }
  function retry() {
    const saved = privateResume.current;
    if (saved === undefined) {
      join();
      return;
    }
    setIntent({ mode: "resume", resume: saved, ...(validName(name) ? { name: name.trim() } : {}) });
  }
  useForegroundRetry(state.kind === "failed" && state.foregroundRetry === true, retry);
  function reset() {
    try {
      activeClient.current?.close();
      forgetPlayerSession(route);
      privateResume.current = undefined;
      setIntent(undefined);
      setSnapshot(undefined);
      setConnection({ kind: "idle" });
      setState({ kind: "entry" });
    } catch {
      setState({
        kind: "failed",
        message: copy("phone.clearFailed"),
      });
    }
  }
  const own = snapshot?.public.players.find((player) => player.id === snapshot.own_rack.player_id);
  const phase = snapshot?.public.phase;
  const finished = phase?.kind === "finished";
  const [rematch, setRematch] = useState<JoinInformation>();
  useEffect(() => {
    if (!finished || rematch !== undefined) {
      return;
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      try {
        const found = await lookupRematch(api, endpoint, matchId, controller.signal);
        if (found !== undefined) {
          setRematch(found);
          return;
        }
      } catch {
        // Discovery is best effort; keep checking while this finished view is shown.
      }
      if (!controller.signal.aborted) {
        timer = setTimeout(() => void check(), 2000);
      }
    };
    void check();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [finished, rematch, api, endpoint, matchId]);
  const values = faceValues(rules);
  const unplayed = (snapshot?.own_rack.tiles ?? []).reduce((sum, tile) => {
    const text = faceText(tile.face);
    return text === null ? sum : sum + (values.get(text) ?? 0);
  }, 0);
  let rackSummary = t("phone.wentOut");
  if (own?.forfeited) {
    rackSummary = t("clock.frozenRack");
  } else if (snapshot?.own_rack.tiles.length !== 0) {
    rackSummary = t(unplayed === 1 ? "phone.unplayedOne" : "phone.unplayedOther", {
      count: unplayed,
    });
  }
  const canAct =
    state.kind === "joined" &&
    connection.kind === "connected" &&
    phase?.kind === "playing" &&
    phase.active_player === snapshot?.own_rack.player_id;
  return (
    <main className="player-phone">
      <div className="phone-play">
        <div className="phone-identity">
          <h1>
            {state.kind === "joined" ? (own?.display_name ?? t("app.player")) : t("join.title")}
          </h1>
          {snapshot !== undefined &&
            own !== undefined &&
            phase?.kind === "playing" &&
            !own.forfeited &&
            state.kind === "joined" && (
              <TurnNotifications
                gameId={snapshot.public.game_id}
                playerId={snapshot.own_rack.player_id}
                control={
                  connection.kind === "connected"
                    ? async (payload) => {
                        const client = activeClient.current;
                        if (client === undefined) {
                          throw new Error("Not connected");
                        }
                        return client.control(payload);
                      }
                    : undefined
                }
              />
            )}
          {own !== undefined && phase?.kind === "playing" && !own.forfeited && !covered && (
            <Button
              variant="outline"
              size="icon"
              aria-label={t("editor.whole")}
              title={t("editor.whole")}
              aria-pressed={whole}
              onClick={() => wholeBoard.toggle.current()}
            >
              <WholeBoardIcon whole={whole} />
            </Button>
          )}
          {own !== undefined && phase?.kind !== "lobby" && (
            <Button
              variant="outline"
              aria-controls="private-play"
              aria-expanded={!covered}
              onPointerDown={(event) => {
                if (event.isPrimary) {
                  touchPress.current = event.pointerType === "touch";
                }
              }}
              onPointerUp={(event) => {
                // A tile drag can suppress the following synthetic click. Handle a
                // touch release inside the button once, even if a click follows.
                if (!event.isPrimary || event.pointerType !== "touch") {
                  return;
                }
                const hit = document.elementFromPoint(event.clientX, event.clientY);
                if (event.currentTarget.contains(hit)) {
                  togglePrivacy();
                }
              }}
              onClick={(event) => {
                if (event.detail === 0 || !touchPress.current) {
                  togglePrivacy();
                }
              }}
            >
              {t(covered ? "phone.reveal" : "phone.cover")}
            </Button>
          )}
        </div>
        {state.kind === "entry" && state.message !== undefined && (
          <p role="alert">{t(state.message)}</p>
        )}
        {state.kind === "entry" && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              join();
            }}
          >
            <label htmlFor="player-name">{t("join.name")}</label>
            <Input
              id="player-name"
              value={name}
              onChange={(event: ChangeEvent<HTMLInputElement>) => setName(event.target.value)}
              autoComplete="nickname"
              maxLength={128}
            />
            <Button type="submit">{t("join.title")}</Button>
          </form>
        )}
        {state.kind === "joining" && <p role="status">{t("join.joining")}</p>}
        {state.kind === "joined" && state.message !== undefined && (
          <p role="alert">{t(state.message)}</p>
        )}
        {state.kind === "failed" && (
          <>
            <p role="alert">{t(state.message)}</p>
            <Button onClick={retry}>{t("phone.retry")}</Button>
            <Button onClick={reset}>{t("phone.new")}</Button>
          </>
        )}
        {snapshot !== undefined && (
          <>
            <p className="sr-only" data-testid="player-identity">
              {t("phone.identity", { player: snapshot.own_rack.player_id })}
            </p>
            <div className="phone-status">
              {phase?.kind === "playing" && (
                <p role="status" aria-live="polite">
                  {phase.active_player === snapshot.own_rack.player_id
                    ? t("phone.yourTurn")
                    : t("phone.waitPlayer", {
                        name:
                          snapshot.public.players.find(
                            (player) => player.id === phase.active_player,
                          )?.display_name ?? t("app.activePlayer"),
                      })}
                </p>
              )}
              <ConnectionStatus state={connection} />
            </div>
            <MatchClocks
              snapshot={snapshot.public}
              {...(clockObservation === undefined ? {} : { observation: clockObservation })}
            />
            {phase?.kind === "lobby" && <p>{t(hosting ? "phone.hosting" : "phone.waitHost")}</p>}
            {own?.forfeited && <p role="status">{t("clock.eliminated")}</p>}
            {phase?.kind === "finished" && (
              <>
                <p>{t("phone.finished")}</p>
                {!covered && <p>{rackSummary}</p>}
                {rematch !== undefined && onFollowRematch !== undefined && own !== undefined && (
                  <Button onClick={() => onFollowRematch(rematch, own.display_name)}>
                    {t("rematch.join")}
                  </Button>
                )}
              </>
            )}
            {own !== undefined && phase?.kind !== "lobby" && (
              <>
                <ol className="phone-scores" aria-label={t("board.players")}>
                  {[...snapshot.public.players]
                    .sort(
                      (left, right) =>
                        Number(Boolean(left.forfeited)) - Number(Boolean(right.forfeited)),
                    )
                    .map((player) => (
                      <li
                        key={player.id}
                        className={
                          phase?.kind === "playing" && phase.active_player === player.id
                            ? "active-player"
                            : ""
                        }
                      >
                        <span>
                          {player.display_name}
                          {player.forfeited && <small> · {t("clock.forfeited")}</small>}
                        </span>
                        <strong aria-label={t("score.points", { count: player.score })}>
                          {number(player.score)}
                        </strong>
                      </li>
                    ))}
                </ol>
                {covered && (
                  <p className="rack-cover" role="status">
                    {t("phone.covered")}
                  </p>
                )}
                <div id="private-play" hidden={covered} inert={covered}>
                  {phase?.kind === "playing" && !own.forfeited ? (
                    <MoveEditor
                      snapshot={snapshot}
                      rules={rules}
                      canAct={canAct}
                      canPrepare={state.kind === "joined" && connection.kind === "connected"}
                      persistKey={premoveKey(snapshot)}
                      wholeBoard={wholeBoard}
                      {...(turnRejection === undefined ? {} : { turnRejection })}
                      onPreview={async (placements) => {
                        const client = activeClient.current;
                        if (
                          !canAct ||
                          client === undefined ||
                          snapshot.public.phase.kind !== "playing"
                        ) {
                          return;
                        }
                        const turn = snapshot.public.phase.turn;
                        await client.sendCommand((sequence, authenticated) =>
                          encodeGameCommand({
                            version: 1,
                            game_id: snapshot.public.game_id,
                            player_id: authenticated,
                            sequence,
                            expected_turn: turn,
                            command: { kind: "preview", placements },
                          }),
                        );
                      }}
                      onTurnAction={async (command) => {
                        const client = activeClient.current;
                        if (
                          !canAct ||
                          client === undefined ||
                          snapshot.public.phase.kind !== "playing"
                        ) {
                          throw new Error("Turn action cannot be sent");
                        }
                        const turn = snapshot.public.phase.turn;
                        setTurnRejection(undefined);
                        await client.sendCommand((sequence, authenticated) => {
                          submittedAction.current = {
                            gameId: snapshot.public.game_id,
                            turn,
                            sequence,
                            kind: command.kind,
                          };
                          return encodeGameCommand({
                            version: 1,
                            game_id: snapshot.public.game_id,
                            player_id: authenticated,
                            sequence,
                            expected_turn: turn,
                            command,
                          });
                        });
                      }}
                    />
                  ) : (
                    <PlayerRack rack={snapshot.own_rack} rules={rules} canAct={false} />
                  )}
                </div>
              </>
            )}
          </>
        )}
      </div>
      {snapshot !== undefined &&
        own !== undefined &&
        phase?.kind !== "lobby" &&
        (rules.board_shape === "hexagon" || snapshot.public.clock !== undefined) && (
          <TurnHistory snapshot={snapshot.public} />
        )}
    </main>
  );
}

/** Arrows pointing out to the corners, or back in once the whole board shows. */
function WholeBoardIcon({ whole }: { whole: boolean }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path
        d={
          whole
            ? "M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"
            : "M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"
        }
      />
    </svg>
  );
}
