// Production-bundle network evidence for the create page (#239). The state-graph pilot saw
// two `503 Failed to load resource` lines per create-page load on a dev build; this records
// every failed response and console error of one create -> join -> start journey against
// the built Pages client and its isolated native fixture.
import { expect, test, type BrowserContext, type Page } from "./fixtures";

type Failure = { page: string; method: string; path: string; status: number };

function record(name: string, page: Page, failures: Failure[], consoleErrors: string[]) {
  page.on("response", (response) => {
    if (response.status() >= 400) {
      const request = response.request();
      // Paths only: queries may carry a match id or capability.
      failures.push({
        page: name,
        method: request.method(),
        path: new URL(response.url()).pathname,
        status: response.status(),
      });
    }
  });
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(`${name}: ${message.text()}`);
    }
  });
}

test("built create page fails only the unconfigured account check", async ({ page, browser }) => {
  const failures: Failure[] = [];
  const consoleErrors: string[] = [];
  record("board", page, failures, consoleErrors);
  const contexts: BrowserContext[] = [];
  try {
    // No selectOpening: its fixed creation request id is idempotent, so reusing it here would
    // hand playable-loop.spec.ts this already-started game on the shared Pages fixture.
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Create game", exact: true })).toBeEnabled();
    // The account check has settled to "off": its section is hidden, not shown as failing.
    await expect.poll(() => failures.length).toBe(1);
    await expect(page.getByRole("region", { name: "Moenarch account", exact: true })).toHaveCount(
      0,
    );
    await page.getByRole("button", { name: "Create game", exact: true }).click();
    const href = await page
      .getByRole("link", { name: "Join this game", exact: true })
      .getAttribute("href");
    if (href === null) {
      throw new Error("Missing invite");
    }
    for (const name of ["Ada", "Lin"]) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
      contexts.push(context);
      const phone = await context.newPage();
      record(name, phone, failures, consoleErrors);
      await phone.goto(href);
      await phone.getByLabel("Player name", { exact: true }).fill(name);
      await phone.getByRole("button", { name: "Join game", exact: true }).click();
      await expect(phone.getByRole("heading", { name, exact: true })).toBeVisible();
    }
    await page.getByRole("button", { name: "Start game", exact: true }).click();
    await expect(page.getByRole("button", { name: "Start game", exact: true })).toHaveCount(0);
    console.log("SCRABBLE_CREATE_PAGE_EVIDENCE " + JSON.stringify({ failures, consoleErrors }));
    // The fixture runs without an account service, so the account check gets the documented
    // `503 accounts-unavailable` (docs/specs/account-linking.md) and the page hides its account
    // section. That is the only failed request; a dev build shows it twice because StrictMode
    // runs the effect twice. Phones, invites, joins and start add none.
    expect(failures).toEqual([
      { page: "board", method: "POST", path: "/account/session", status: 503 },
    ]);
    expect(consoleErrors).toEqual([
      "board: Failed to load resource: the server responded with a status of 503 (Service Unavailable)",
    ]);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
