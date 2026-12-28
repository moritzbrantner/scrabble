import { fileURLToPath } from "node:url";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page, type Locator } from "./fixtures";

import fixtures from "../src/fixtures/public.json" with { type: "json" };
import { selectOpening } from "./game-fixture";
import { touchDrag } from "./drag";
import { observeSnapshots } from "./pages-observer";

async function phoneVisual(page: Page, name: string) {
  // Asserted on the built bundle: CSS minification can change which layout rule wins.
  const board = await page
    .getByRole("region", { name: "Placement board", exact: true })
    .boundingBox();
  const rack = await page.getByRole("list", { name: "Your rack", exact: true }).boundingBox();
  if (board === null || rack === null) {
    throw new Error("Missing board or rack bounds");
  }
  expect(rack.y).toBeGreaterThanOrEqual(board.y + board.height);
  expect(rack.y + rack.height).toBeLessThanOrEqual(page.viewportSize()?.height ?? 0);
  const style = await page.addStyleTag({
    path: fileURLToPath(new URL("./live-phone-visual.css", import.meta.url)),
  });
  try {
    await expect(page).toHaveScreenshot(name, { animations: "disabled", maxDiffPixelRatio: 0.005 });
  } finally {
    await style.evaluate((element) => element.parentNode?.removeChild(element));
  }
}

test("built Pages client plays consecutive turns through isolated phones", async ({
  page,
  browser,
}) => {
  const firstContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    reducedMotion: "reduce",
  });
  const secondContext = await browser.newContext({
    viewport: { width: 844, height: 390 },
    hasTouch: true,
    reducedMotion: "reduce",
  });
  const first = await firstContext.newPage();
  const second = await secondContext.newPage();
  const boardState = await observeSnapshots(page, "1", true);
  const firstState = await observeSnapshots(first, "2");
  const secondState = await observeSnapshots(second, "3");
  try {
    await page.goto("./");
    expect(await page.locator("script[src]").first().getAttribute("src")).toMatch(
      /^\/scrabble\/assets\/.*\.js$/,
    );
    await selectOpening(page);
    await page.getByRole("button", { name: "Create game", exact: true }).click();
    const href = await page
      .getByRole("link", { name: "Join this game", exact: true })
      .getAttribute("href");
    expect(href).not.toBeNull();
    if (href === null) {
      throw new Error("Missing invite");
    }
    expect([...new URL(href).searchParams.keys()].sort()).toEqual(["match", "view"]);
    for (const [phone, name] of [
      [first, "Ada"],
      [second, "Lin"],
    ] as const) {
      await phone.goto(href);
      await phone.getByLabel("Player name", { exact: true }).fill(name);
      await phone.getByRole("button", { name: "Join game", exact: true }).click();
      await expect(phone.getByRole("heading", { name, exact: true })).toBeVisible();
    }
    await page.getByRole("button", { name: "Start game", exact: true }).click();
    await expect.poll(() => firstState()?.own_rack.tiles.length).toBe(7);
    await expect.poll(() => secondState()?.own_rack.tiles.length).toBe(7);
    await expect(first.getByRole("list", { name: "Your rack", exact: true })).toHaveAttribute(
      "aria-disabled",
      "false",
    );
    await phoneVisual(first, "phone-live-portrait.png");
    const rackIds = () => [
      firstState()?.own_rack.tiles.map((tile) => tile.id) ?? [],
      secondState()?.own_rack.tiles.map((tile) => tile.id) ?? [],
    ];
    const initial = rackIds();
    expect(new Set(initial.flat()).size).toBe(14);
    for (const [phone, recipient] of [
      [first, "2"],
      [second, "3"],
    ] as const) {
      const stored = await phone.evaluate(() =>
        Object.keys(sessionStorage).map((key) => {
          const value: unknown = JSON.parse(sessionStorage.getItem(key) ?? "null");
          return value !== null && typeof value === "object" && "playerId" in value
            ? value.playerId
            : null;
        }),
      );
      expect(stored).toEqual([recipient]);
    }
    const commit = (phone: Page) => phone.getByRole("button", { name: "Commit move", exact: true });
    const waiting = async (phone: Page) => {
      const rack = phone.getByRole("list", { name: "Your rack", exact: true });
      // Decision 2.8: a waiting player may arrange a private pre-move but never submit it.
      await expect(rack).toHaveAttribute("aria-disabled", "false");
      await expect(rack.locator("button:disabled")).toHaveCount(0);
      await expect(commit(phone)).toBeDisabled();
      await expect(phone.getByRole("button", { name: "Pass turn", exact: true })).toBeDisabled();
      await expect(
        phone.getByRole("button", { name: "Exchange tiles", exact: true }),
      ).toBeDisabled();
    };
    await expect(commit(second)).toBeDisabled();
    await waiting(second);
    // Traverse the actual tab order; never programmatically focus or click gameplay controls.
    const tabTo = async (phone: Page, target: Locator) => {
      for (let index = 0; index < 30; index++) {
        if (await target.evaluate((element) => element === document.activeElement)) {
          return;
        }
        await phone.keyboard.press("Tab");
      }
      throw new Error("Keyboard could not reach gameplay control");
    };
    const place = async (phone: Page, letter: string, column: number) => {
      const rackTile = phone
        .getByRole("list", { name: "Your rack", exact: true })
        .getByRole("button", { name: new RegExp(`^${letter},`) })
        .first();
      await tabTo(phone, rackTile);
      await phone.keyboard.press("Enter");
      const region = phone.getByRole("region", { name: "Move editor", exact: true });
      const square = region.locator("[data-square-index][tabindex='0']");
      await tabTo(phone, square);
      const index = Number(await square.getAttribute("data-square-index"));
      const row = Math.floor(index / 15);
      const currentColumn = index % 15;
      for (let step = 0; step < Math.abs(row - 7); step++) {
        await phone.keyboard.press(row > 7 ? "ArrowUp" : "ArrowDown");
      }
      for (let step = 0; step < Math.abs(currentColumn - (column - 1)); step++) {
        await phone.keyboard.press(currentColumn >= column ? "ArrowLeft" : "ArrowRight");
      }
      await phone.keyboard.press("Enter");
    };
    const commitWithKeyboard = async (phone: Page) => {
      await tabTo(phone, commit(phone));
      await phone.keyboard.press("Enter");
    };
    const converge = async (turn: string, word: string, scores: number[], remaining: number) => {
      await expect
        .poll(() => {
          const board = boardState()?.public;
          return (
            board?.phase.kind === "playing" &&
            board.phase.turn === turn &&
            JSON.stringify(firstState()?.public) === JSON.stringify(board) &&
            JSON.stringify(secondState()?.public) === JSON.stringify(board)
          );
        })
        .toBe(true);
      const board = boardState();
      expect(board?.own_rack.tiles.length).toBe(0);
      expect(board?.public.board.map((tile) => tile.letter).join("")).toBe(word);
      expect(board?.public.players.map((player) => player.score)).toEqual(scores);
      expect(board?.public.remaining_tiles).toBe(remaining);
      expect(board?.own_preview).toBeUndefined();
      for (const phone of [first, second]) {
        await expect(
          phone
            .getByRole("region", { name: "Move editor", exact: true })
            .locator(".committed-square"),
        ).toHaveCount(word.length);
        await expect(
          phone.getByRole("list", { name: "Your rack", exact: true }).getByRole("listitem"),
        ).toHaveCount(7);
        expect(
          await phone
            .getByRole("list", { name: "Players and scores", exact: true })
            .locator("strong")
            .allTextContents(),
        ).toEqual(scores.map(String));
      }
      expect(new Set(rackIds().flat()).size).toBe(14);
    };
    expect(boardState()?.public.dictionary.name).toBe("scrabble-browser-custom");
    expect(boardState()?.public.dictionary.revision).toMatch(/^1\+sha256:[0-9a-f]{64}$/);
    expect(boardState()?.public.ruleset.revision).toMatch(/^1\+dictionary-sha256:[0-9a-f]{64}$/);
    await place(first, "A", 8);
    await place(first, "T", 9);
    await commitWithKeyboard(first);
    const openingEditor = first.getByRole("region", { name: "Move editor", exact: true });
    await expect(openingEditor.getByRole("status")).toContainText("Not in the dictionary: AT.");
    await expect(page.getByRole("cell", { name: /: Committed / })).toHaveCount(0);
    expect(rackIds()).toEqual(initial);
    await openingEditor.getByRole("button", { name: "Cancel move", exact: true }).click();
    // #157: compose the accepted opening by real touch drags from the rack.
    for (const [letter, column] of [
      ["T", 8],
      ["A", 9],
    ] as const) {
      const region = first.getByRole("region", { name: "Move editor", exact: true });
      const target = region.getByRole("button", { name: new RegExp(`^Row 8, column ${column}:`) });
      await target.scrollIntoViewIfNeeded();
      await touchDrag(
        first,
        first
          .getByRole("list", { name: "Your rack", exact: true })
          .getByRole("button", { name: new RegExp(`^${letter},`) })
          .first(),
        target,
      );
      await expect(target).toHaveAccessibleName(new RegExp(`tentative ${letter},`));
    }
    await expect.poll(() => firstState()?.own_preview?.tiles.length).toBe(2);
    await expect(page.locator(".tentative-tile, .tentative-square")).toHaveCount(0);
    await first.getByRole("button", { name: "Hide rack", exact: true }).tap();
    await expect(openingEditor).toBeHidden();
    await expect(first.getByRole("list", { name: "Your rack", exact: true })).toBeHidden();
    await expect(first.getByRole("list", { name: "Players and scores" })).toBeVisible();
    await first.getByRole("button", { name: "Show rack", exact: true }).tap();
    await expect(openingEditor.locator(".tentative-square")).toHaveCount(2);
    await commitWithKeyboard(first);
    await converge("1", "TA", [4, 0], 84);
    await expect(second.getByRole("list", { name: "Your rack", exact: true })).toHaveAttribute(
      "aria-disabled",
      "false",
    );
    await expect(second.getByRole("region", { name: "Move editor", exact: true })).toHaveAttribute(
      "data-input",
      "touch",
    );
    await phoneVisual(second, "phone-live-landscape.png");
    // Landscape preferences float alongside the heading. The privacy button must stay reachable.
    await second.getByRole("button", { name: "Hide rack", exact: true }).tap();
    await expect(second.getByRole("region", { name: "Move editor" })).toBeHidden();
    await second.getByRole("button", { name: "Show rack", exact: true }).tap();
    await expect(second.getByRole("region", { name: "Move editor", exact: true })).toHaveAttribute(
      "data-input",
      "touch",
    );
    expect((await new AxeBuilder({ page: first }).analyze()).violations).toEqual([]);
    expect((await new AxeBuilder({ page: second }).analyze()).violations).toEqual([]);
    for (const phone of [first, second]) {
      expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        phone.viewportSize()?.width ?? 0,
      );
    }
    const afterFirst = rackIds();
    expect(afterFirst[0]?.filter((id) => !initial[0]?.includes(id))).toHaveLength(2);
    expect(afterFirst[1]).toEqual(initial[1]);
    await expect(first.getByText("Waiting for Lin.", { exact: true })).toBeVisible();
    await expect(commit(first)).toBeDisabled();
    await waiting(first);
    await expect(second.getByText("It is your turn.", { exact: true })).toBeVisible();
    await place(second, "C", 7);
    await expect.poll(() => secondState()?.own_preview?.tiles.length).toBe(1);
    await expect(page.locator(".tentative-tile, .tentative-square")).toHaveCount(0);
    await expect(page.getByRole("cell", { name: /Tentative/ })).toHaveCount(0);
    await commitWithKeyboard(second);
    await converge("2", "CTA", [4, 5], 83);
    const afterSecond = rackIds();
    expect(afterSecond[0]).toEqual(afterFirst[0]);
    expect(afterSecond[1]?.filter((id) => !afterFirst[1]?.includes(id))).toHaveLength(1);
    await expect(first.getByText("It is your turn.", { exact: true })).toBeVisible();
    await expect(second.getByText("Waiting for Ada.", { exact: true })).toBeVisible();
    await expect(commit(second)).toBeDisabled();
    await waiting(second);
    await page.reload();
    await expect(page.getByText("Turn 3", { exact: true })).toBeVisible();
    await expect(page.locator(".letter-tile")).toHaveCount(3);
    await expect.poll(() => boardState()?.own_rack.tiles.length).toBe(0);
    const nextTile = first
      .getByRole("list", { name: "Your rack", exact: true })
      .getByRole("button")
      .first();
    const blank = (await nextTile.getAttribute("aria-label"))?.startsWith("Blank tile");
    await nextTile.click();
    const editor = first.getByRole("region", { name: "Move editor", exact: true });
    await editor.getByRole("button", { name: /^Row 7, column 8:/ }).click();
    if (blank) {
      await editor
        .getByRole("group", { name: "Choose blank letter", exact: true })
        .getByRole("button", { name: "A", exact: true })
        .click();
    }
    await expect.poll(() => firstState()?.own_preview?.tiles.length).toBe(1);
    await expect(page.locator(".tentative-tile, .tentative-square")).toHaveCount(0);
    const pass = first.getByRole("button", { name: "Pass turn", exact: true });
    await pass.click();
    const confirmation = first.getByRole("group", { name: "Confirm pass", exact: true });
    await expect(confirmation).toBeVisible();
    expect(boardState()?.public.phase).toMatchObject({ kind: "playing", turn: "2" });
    await confirmation.getByRole("button", { name: "Keep playing", exact: true }).click();
    await expect(confirmation).toHaveCount(0);
    await expect(pass).toBeFocused();
    await expect(editor.locator(".tentative-square")).toHaveCount(1);
    await pass.click();
    await confirmation.getByRole("button", { name: "Confirm pass", exact: true }).click();
    await converge("3", "CTA", [4, 5], 83);
    expect(rackIds()).toEqual(afterSecond);
    await expect.poll(() => firstState()?.own_preview).toBeUndefined();
    await expect(page.locator(".tentative-tile, .tentative-square")).toHaveCount(0);
    await expect(editor.locator(".tentative-square")).toHaveCount(0);
    await waiting(first);
    await expect(second.getByText("It is your turn.", { exact: true })).toBeVisible();
    const secondEditor = second.getByRole("region", { name: "Move editor", exact: true });
    const secondRack = second.getByRole("list", { name: "Your rack", exact: true });
    const selectedIds = afterSecond[1]?.slice(0, 2) ?? [];
    expect(selectedIds).toHaveLength(2);
    const draftTile = secondRack.getByRole("button").first();
    const draftBlank = (await draftTile.getAttribute("aria-label"))?.startsWith("Blank tile");
    await draftTile.click();
    await secondEditor.getByRole("button", { name: /^Row 7, column 8:/ }).click();
    if (draftBlank) {
      await secondEditor
        .getByRole("group", { name: "Choose blank letter", exact: true })
        .getByRole("button", { name: "A", exact: true })
        .click();
    }
    await expect.poll(() => secondState()?.own_preview?.tiles.length).toBe(1);
    await expect(page.locator(".tentative-tile, .tentative-square")).toHaveCount(0);
    const exchange = second.getByRole("button", { name: "Exchange tiles", exact: true });
    await exchange.click();
    const exchangeGroup = second.getByRole("group", { name: "Exchange tiles", exact: true });
    const confirmExchange = exchangeGroup.getByRole("button", {
      name: "Confirm exchange",
      exact: true,
    });
    await expect(confirmExchange).toBeDisabled();
    await expect(secondRack.getByRole("button").first()).toBeFocused();
    await expect.poll(() => secondState()?.own_preview).toBeUndefined();
    await expect(page.locator(".tentative-tile, .tentative-square")).toHaveCount(0);
    for (const id of selectedIds) {
      const tile = secondRack.locator(`[data-tile-id="${id}"]`).getByRole("button");
      await tile.click();
      await expect(tile).toHaveAttribute("aria-pressed", "true");
    }
    const toggleTile = secondRack.getByRole("button").first();
    await toggleTile.click();
    await expect(toggleTile).toHaveAttribute("aria-pressed", "false");
    await toggleTile.click();
    expect(rackIds()).toEqual(afterSecond);
    expect(boardState()?.public.phase).toMatchObject({ kind: "playing", turn: "3" });
    await exchangeGroup.getByRole("button", { name: "Keep playing", exact: true }).click();
    await expect(exchange).toBeFocused();
    await expect(secondEditor.locator(".tentative-square")).toHaveCount(1);
    await expect.poll(() => secondState()?.own_preview?.tiles.length).toBe(1);
    await expect(page.locator(".tentative-tile, .tentative-square")).toHaveCount(0);
    await exchange.click();
    await expect.poll(() => secondState()?.own_preview).toBeUndefined();
    await expect(page.locator(".tentative-tile, .tentative-square")).toHaveCount(0);
    for (const id of selectedIds) {
      await secondRack.locator(`[data-tile-id="${id}"]`).getByRole("button").click();
    }
    await confirmExchange.focus();
    await confirmExchange.press("Enter");
    await converge("4", "CTA", [4, 5], 83);
    const afterExchange = rackIds();
    expect(afterExchange[0]).toEqual(afterSecond[0]);
    expect(afterExchange[1]?.slice(0, 5)).toEqual(afterSecond[1]?.slice(2));
    expect(afterExchange[1]?.filter((id) => !afterSecond[1]?.includes(id))).toHaveLength(2);
    expect(afterExchange[1]?.some((id) => selectedIds.includes(id))).toBe(false);
    await expect(page.locator(".tentative-tile")).toHaveCount(0);
    await expect(secondEditor.locator(".tentative-square")).toHaveCount(0);
    await waiting(second);
    await second.reload();
    await expect
      .poll(() => secondState()?.own_rack.tiles.map((tile) => tile.id))
      .toEqual(afterExchange[1]);
    await expect(second.getByText("Waiting for Ada.", { exact: true })).toBeVisible();
    const remainingValues = [firstState(), secondState()].map(
      (snapshot) =>
        snapshot?.own_rack.tiles.reduce((sum, tile) => {
          const definition = fixtures.ruleset.tiles.find((entry) =>
            entry.face.kind === "blank"
              ? tile.face.kind === "blank"
              : tile.face.kind === "letter" && entry.face.letter === tile.face.letter,
          );
          if (definition === undefined) {
            throw new Error("Unknown rack face");
          }
          return sum + definition.value;
        }, 0) ?? 0,
    );
    const finalScores = [4, 5].map((score, index) => score - (remainingValues[index] ?? 0));
    for (const [index, phone] of [first, second, first, second].entries()) {
      await phone.getByRole("button", { name: "Pass turn", exact: true }).click();
      await phone.getByRole("button", { name: "Confirm pass", exact: true }).click();
      if (index < 3) {
        await converge(String(5 + index), "CTA", [4, 5], 83);
      }
    }
    await expect
      .poll(() => {
        const snapshot = boardState()?.public;
        return (
          snapshot?.phase.kind === "finished" &&
          JSON.stringify(firstState()?.public) === JSON.stringify(snapshot) &&
          JSON.stringify(secondState()?.public) === JSON.stringify(snapshot)
        );
      })
      .toBe(true);
    const highest = Math.max(...finalScores);
    const winners = finalScores.flatMap((score, index) =>
      score === highest ? [String(index + 2)] : [],
    );
    expect(boardState()?.public.phase).toEqual({ kind: "finished", winners });
    expect(boardState()?.public.players.map((player) => player.score)).toEqual(finalScores);
    expect(boardState()?.own_rack.tiles).toEqual([]);
    expect(rackIds()).toEqual(afterExchange);
    expect(boardState()?.own_preview).toBeUndefined();
    await expect(page.getByText("Game finished", { exact: true })).toBeVisible();
    const history = page.getByRole("region", { name: "Turn history", exact: true });
    await expect(history.getByRole("listitem")).toHaveCount(8);
    await expect(history.getByRole("listitem").nth(0)).toContainText("Turn 1: Ada — TA · 4 points");
    await expect(history.getByRole("listitem").nth(1)).toContainText(
      "Turn 2: Lin — CTA · 5 points",
    );
    await expect(history.getByRole("listitem").nth(2)).toContainText("Passed");
    await expect(history.getByRole("listitem").nth(3)).toContainText("Exchanged 2 tiles");
    const publicHistory = boardState()?.public.history;
    expect(publicHistory?.map((entry) => entry.turn)).toEqual(
      Array.from({ length: 8 }, (_, index) => String(index)),
    );
    expect(publicHistory?.[3]?.action).toEqual({ kind: "exchange", tile_count: 2 });

    const finishedPhone = async (phone: Page) => {
      await expect(phone.getByText("Game finished.", { exact: true })).toBeVisible();
      const rack = phone.getByRole("list", { name: "Your rack", exact: true });
      await expect(rack).toHaveAttribute("aria-disabled", "true");
      await expect(rack.getByRole("listitem")).toHaveCount(7);
      await expect(rack.getByRole("button")).toHaveCount(0);
      for (const name of ["Commit move", "Pass turn", "Exchange tiles"]) {
        await expect(phone.getByRole("button", { name, exact: true })).toHaveCount(0);
      }
      expect(
        await phone
          .getByRole("list", { name: "Players and scores", exact: true })
          .locator("strong")
          .allTextContents(),
      ).toEqual(finalScores.map(String));
    };
    for (const phone of [first, second]) {
      await finishedPhone(phone);
    }
    await first.reload();
    await expect.poll(() => firstState()?.public.phase).toEqual({ kind: "finished", winners });
    await finishedPhone(first);
    expect(firstState()?.public.history).toEqual(publicHistory);
    await page.reload();
    await expect.poll(() => boardState()?.public.history).toEqual(publicHistory);
    await expect(
      page.getByRole("region", { name: "Turn history", exact: true }).getByRole("listitem"),
    ).toHaveCount(8);
  } finally {
    await firstContext.close();
    await secondContext.close();
  }
});
