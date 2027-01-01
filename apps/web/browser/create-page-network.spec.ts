// Production-bundle network evidence for the create page (#239, #279). The state-graph pilot
// saw two `503 Failed to load resource` lines per create-page load on a dev build: the account
// check reported "no account service here" as an error. This records every failed response
// and console error of one create -> join -> start journey against the built Pages client
// and its isolated native fixture, and expects none.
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

test("built create, join and start journey has no failed request or console error", async ({
  page,
  browser,
}) => {
  const failures: Failure[] = [];
  const consoleErrors: string[] = [];
  record("board", page, failures, consoleErrors);
  const contexts: BrowserContext[] = [];
  try {
    const accountCheck = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/account/session",
    );
    // No selectOpening: its fixed creation request id is idempotent, so reusing it here would
    // hand playable-loop.spec.ts this already-started game on the shared Pages fixture.
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Create game", exact: true })).toBeEnabled();
    // The fixture runs without an account service. The account check says so as a normal
    // answer (docs/specs/account-linking.md) and the page hides its account section.
    const answer = await accountCheck;
    expect(answer.status()).toBe(200);
    expect(await answer.json()).toEqual({ version: 1, state: "off" });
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
    expect(failures).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
