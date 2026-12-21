import { test, expect } from "bun:test";

import { renderToStaticMarkup } from "react-dom/server";

import { App } from "./App";
import { fixtures } from "./fixtures";
import { publicSnapshot } from "./public-state";
import { SharedBoard } from "./SharedBoard";

test("unconfigured entry point explicitly reports unavailable service", () => {
  // Bun 1.5 exposes Vite-style DEV/MODE flags on import.meta.env in tests; the
  // unconfigured production entry point needs neither of them nor the addresses.
  const env = import.meta.env as Record<string, unknown>;
  const keys = ["DEV", "MODE", "VITE_SCRABBLE_ENDPOINT", "VITE_SCRABBLE_API"];
  const saved = new Map(keys.filter((key) => key in env).map((key) => [key, env[key]]));
  for (const key of keys) {
    delete env[key];
    // Bun 1.5 restores its built-in flags after delete; they still accept assignment.
    if (key in env) {
      env[key] = undefined;
    }
  }
  try {
    const html = renderToStaticMarkup(<App />);
    expect(html).toContain("Scrabble</h1>");
    expect(html).toContain('role="alert"');
    expect(html).toContain("The game service is unavailable.");
    expect(html).not.toContain("<td ");
  } finally {
    for (const [key, value] of saved) {
      env[key] = value;
    }
  }
});
for (const phase of ["lobby", "playing", "finished"] as const) {
  test(`public ${phase} fixture renders without private state`, () => {
    const snapshot = fixtures.snapshots[phase];
    const html = renderToStaticMarkup(<SharedBoard snapshot={snapshot} rules={fixtures.ruleset} />);
    expect((html.match(/<td /g) ?? []).length).toBe(225);
    expect(html).toContain(`${snapshot.remaining_tiles} tiles remaining`);
    expect(html).not.toContain("rack");
    if (phase === "playing") {
      expect(html).toContain("blank");
      expect(html).toContain("Ada&#x27;s turn");
    }
    if (phase === "finished") {
      expect(html).toContain("Winner: Ada");
    }
  });
}
test("public boundary rejects rack injection and malformed identifiers", () => {
  expect(publicSnapshot.safeParse({ ...fixtures.snapshots.playing, rack: ["Q"] }).success).toBe(
    false,
  );
  expect(
    publicSnapshot.safeParse({ ...fixtures.snapshots.playing, game_id: "invalid" }).success,
  ).toBe(false);
});

test("finished ties display every winner and final negative scores", () => {
  const snapshot = publicSnapshot.parse({
    ...fixtures.snapshots.finished,
    phase: { kind: "finished", winners: ["1", "2"] },
    players: fixtures.snapshots.finished.players.map((player) => ({ ...player, score: -2 })),
  });
  const html = renderToStaticMarkup(<SharedBoard snapshot={snapshot} rules={fixtures.ruleset} />);
  expect(html).toContain("Tie: Ada, Lin");
  expect((html.match(/-2 points/g) ?? []).length).toBe(2);
  expect(html).toContain("Game finished");
});

test("shared board renders only committed tiles, never a proposed placement", () => {
  const snapshot = fixtures.snapshots.playing;
  // A legacy client's leaked preview field is not part of the public contract (Decision 2.6).
  expect(
    publicSnapshot.safeParse({
      ...snapshot,
      preview: { player_id: "1", turn: "0", tiles: [] },
    }).success,
  ).toBe(false);
  const html = renderToStaticMarkup(<SharedBoard snapshot={snapshot} rules={fixtures.ruleset} />);
  expect(html).toContain("Committed A");
  expect(html).not.toContain("Tentative");
  expect(html).not.toContain("tentative-tile");
});
