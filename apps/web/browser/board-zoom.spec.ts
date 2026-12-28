import { test, expect, type Locator, type Page } from "./fixtures";

import data from "../src/fixtures/private-rack.json" with { type: "json" };
import { playerSnapshot, ruleset } from "../src/public-state";

const rules = ruleset.parse(data.ruleset);
const playing = playerSnapshot.parse(data.snapshots.playing);
const letter = playing.own_rack.tiles.find((tile) => tile.face.kind === "letter");

async function showEditor(page: Page) {
  await page.goto("./?fixture=lobby");
  await page.evaluate(
    async ({ snapshot, rules }) => {
      const path = "/scrabble/browser/editor-fixture.tsx";
      const { showEditor } = (await import(path)) as typeof import("./editor-fixture");
      showEditor(snapshot, rules);
    },
    { snapshot: playing, rules },
  );
  return page.getByRole("region", { name: "Move editor", exact: true });
}
async function box(locator: Locator) {
  const bounds = await locator.boundingBox();
  if (bounds === null) {
    throw new Error("Element is not rendered");
  }
  return bounds;
}
const centre = (bounds: { x: number; y: number; width: number; height: number }) => ({
  x: bounds.x + bounds.width / 2,
  y: bounds.y + bounds.height / 2,
});

/** Trusted two-finger gesture around `middle`; the finger distance goes from `from` to `to`. */
async function pinch(page: Page, middle: { x: number; y: number }, from: number, to: number) {
  const cdp = await page.context().newCDPSession(page);
  const fingers = (distance: number) => [
    { x: middle.x - distance / 2, y: middle.y, id: 0 },
    { x: middle.x + distance / 2, y: middle.y, id: 1 },
  ];
  const [first] = fingers(from);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [first!] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: fingers(from) });
  for (let step = 1; step <= 6; step += 1) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: fingers(from + ((to - from) * step) / 6),
    });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

for (const viewport of [
  { width: 390, height: 844 },
  { width: 844, height: 390 },
]) {
  test(`two fingers zoom the board at ${viewport.width}px and keep the tile and page still`, async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport, hasTouch: true, reducedMotion: "reduce" });
    const page = await context.newPage();
    try {
      const editor = await showEditor(page);
      const board = editor.getByRole("region", { name: "Placement board", exact: true });
      const square = editor.locator('[data-square-index="112"]');
      const rackTile = editor.locator(`.phone-rack li[data-tile-id="${letter?.id}"] button`);
      await rackTile.tap();
      const before = await box(square);
      const rack = await box(editor.locator(".phone-rack"));

      // Zoom in around the square between the fingers: it grows and stays under them.
      const point = centre(before);
      await pinch(page, point, 80, 140);
      const larger = await box(square);
      expect(larger.width / before.width).toBeCloseTo(140 / 80, 1);
      expect(Math.abs(centre(larger).x - point.x)).toBeLessThanOrEqual(2);
      expect(Math.abs(centre(larger).y - point.y)).toBeLessThanOrEqual(2);

      // Zoom out as far as it goes: the whole board fits.
      await pinch(page, centre(await box(board)), 240, 20);
      const region = await box(board);
      for (const index of [0, 224]) {
        const corner = await box(editor.locator(`[data-square-index="${index}"]`));
        expect(corner.x).toBeGreaterThanOrEqual(region.x);
        expect(corner.y).toBeGreaterThanOrEqual(region.y);
        expect(corner.x + corner.width).toBeLessThanOrEqual(region.x + region.width);
        expect(corner.y + corner.height).toBeLessThanOrEqual(region.y + region.height);
      }

      // Neither the selection, the rack nor the browser's own zoom changed.
      expect(await box(editor.locator(".phone-rack"))).toEqual(rack);
      expect(await page.evaluate(() => window.visualViewport?.scale)).toBe(1);
      await expect(rackTile).toHaveAttribute("aria-pressed", "true");
      await square.tap();
      await expect(square).toHaveClass(/tentative-square/);

      // A pinch that starts on a placed tile zooms and does not drag the tile away.
      await pinch(
        page,
        { ...centre(await box(square)), x: centre(await box(square)).x + 40 },
        80,
        160,
      );
      await expect(square).toHaveClass(/tentative-square/);
      await expect(editor.locator(".drag-ghost")).toBeHidden();
      expect((await box(square)).width).toBeGreaterThan(before.width / 2);
    } finally {
      await context.close();
    }
  });
}

test("scrolling the board keeps the selected tile", async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  const page = await context.newPage();
  try {
    const editor = await showEditor(page);
    const board = editor.getByRole("region", { name: "Placement board", exact: true });
    const rackTile = editor.locator(`.phone-rack li[data-tile-id="${letter?.id}"] button`);
    await rackTile.tap();
    const start = centre(await box(board));
    const scrolled = await board.evaluate((element) => element.scrollLeft);
    const cdp = await context.newCDPSession(page);
    await cdp.send("Input.synthesizeScrollGesture", { ...start, xDistance: -60 });
    await expect
      .poll(() => board.evaluate((element) => element.scrollLeft))
      .toBeGreaterThan(scrolled);
    await expect(rackTile).toHaveAttribute("aria-pressed", "true");
  } finally {
    await context.close();
  }
});

test("plus and minus zoom around the focused square, and squares show no coordinates", async ({
  page,
}) => {
  const editor = await showEditor(page);
  const square = editor.locator('[data-square-index="112"]');
  await square.focus();
  const before = await box(square);
  await page.keyboard.press("+");
  expect((await box(square)).width).toBeGreaterThan(before.width);
  await page.keyboard.press("-");
  expect((await box(square)).width).toBeCloseTo(before.width, 1);
  await expect(square).toBeFocused();
  await expect(square).toHaveText("★");
  await expect(square).toHaveAccessibleName("Row 8, column 8: center, ★");
});
