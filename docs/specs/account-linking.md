# Linking guest libraries to a Moenarch account

Issue #132, Decision 1.46. A player may link guest-owned word lists (#97), private
tile profiles (#100) and square/hex board layouts (#101) to the **shared Moenarch
account**. Scrabble does not authenticate anyone itself. It depends on the account
service (repository `moenarch.com`, `services/accounts`) only through that
service's HTTP session contract:

- The browser carries an opaque session token in the `moenarch_session` cookie.
- The Scrabble API verifies it with `POST <SCRABBLE_ACCOUNTS_URL>v1/sessions/verify
  {token}` → `{account_id, display_name, session_id, expires_at}` or `401`.
- Positive answers are cached for up to 60 seconds, so a sign-out or a revoked
  device takes effect within a minute. The browser never names an account id.

Scrabble stays the authority for the libraries, their permissions and sharing.
Linking records the verified `account_id` as the original's linked owner. It does
not move data out of Scrabble or change started matches, replays or recipient copies.

## Behaviour

- **Guest use is unchanged.** Without sign-in, or when the account service is not
  configured, every library works with its browser-held owner capability. If the
  service is unset, the account check answers `state: "off"` and the page shows
  no account section.
- **Account check** (`POST /account/session {version}`). The create page asks on
  every load who the browser's session belongs to. Each expected outcome is a `200`
  with a `state` (#279), so a guest's page load has no failed request:

  | `state`     | When                                                                     | Other fields               | The page                  |
  | ----------- | ------------------------------------------------------------------------ | -------------------------- | ------------------------- |
  | `off`       | No account service is configured, or the page is on a guest board origin | none                       | shows no account section  |
  | `signedOut` | No session cookie, or the account service does not accept the token      | `signIn`: the account page | offers the sign-in link   |
  | `signedIn`  | The account service verified the session                                 | `accountId`, `displayName` | offers link and reconnect |

  Every answer also carries `version: 1`. The only error status of the check is
  `503 accounts-unavailable`: a service is configured, the browser sent a session
  cookie, and the service could not be reached to verify it. The page then shows
  the account section with "unavailable" instead of hiding it. Without a cookie
  there is nothing to verify, so the check answers `signedOut` even then.

- **Link** (`POST /account/link {version,kind,id,ownerCapability}`). A link needs both
  a verified session and the guest owner capability. The original guest capability
  keeps working afterwards.
- **Duplicate link.** Linking again to the same account is idempotent
  (`linked: "existing"`).
- **Wrong owner.** An original linked to account A is never re-linked to B. That
  answers `409 account-link-conflict`, even when B holds the guest capability.
  Account B cannot reconnect it (`403 account-not-owner`) and does not see it in
  its listing.
- **Reconnect on another device** (`POST /account/libraries`, then
  `POST /account/reconnect {version,kind,id}`). The account's linked originals are
  listed by name. Reconnecting issues a **new device capability** that the browser
  stores like a guest capability. The original capability and earlier devices keep
  working. Each original keeps at most 16 device capabilities, dropping the oldest
  first.
- **Recovery.** The account service keeps the `account_id` across passkey loss
  (an email magic link starts a new session for the same account). Linked libraries
  therefore stay linked and can be reconnected after recovery.
- **Deletion** by any owner device removes the original for every device and from
  the account listing. There is no unlink yet.

`kind` is `wordList`, `tileProfile` or `layout`. Every account route is a JSON
`POST` with `version: 1`. A request without an `Origin` is refused
(`403 origin-rejected`). The routes that act for an account (`link`, `libraries`,
`reconnect`) require the board's own `Origin` and report every refusal as an error
status: `403 guest-origin` from a guest board origin, `503 accounts-unavailable`
when the service is unset or unreachable, and `401 signed-out` with `signIn` (the
account page) when there is no valid session.

## Operation

`SCRABBLE_ACCOUNTS_URL` is the account service's public base URL, for example
`https://moenarch.com/accounts/`; its routes resolve below it. Linking is off when it is unset. Production requires
HTTPS; local mode also accepts `http://` for test doubles. Linked owners and device
verifiers live in the existing library files (`accountId`, `deviceVerifiers`). Files
written before #132 load unchanged.

The browser sends the account cookie only when the page and API are on the same
site as the cookie domain (`moenarch.com`). The account-enabled client is therefore
served at `https://moenarch.com/scrabble/` with its API at
`https://moenarch.com/scrabble-api`, next to the account service at `/accounts/` (#206). The GitHub Pages build is a guest-only
demo: its origin is listed in `SCRABBLE_GUEST_BOARD_ORIGINS`, which admits the game
and library routes but never honours a session cookie. The account check answers it
with `state: "off"`, so the demo shows no account section; the other account routes
answer `403 guest-origin`.

## Tests

`crates/scrabble-server/tests/account_linking.rs` runs the hosted server against a
fake account service that implements the verification contract. It covers all three
kinds, a missing capability, signed out, duplicate link, wrong owner, a second device,
recovery after restart, deletion and an unreachable service. For the account check it
covers all five answers: off without a service, off for a guest origin, signed out,
signed in, and `503` for an unreachable service.
`apps/web/src/account-link.test.ts` covers the browser client.
`apps/web/browser/create-page-network.spec.ts` (Pages run, #239, #279) records every
failed request and console error of a create → join → start journey on the production
bundle and expects none: the account check answers `state: "off"` and the account
section stays hidden.
`apps/web/browser/hosted-account-cookie.spec.ts` (Pages run) serves the production
bundle built from `deploy/client.json` at `https://moenarch.com/scrabble/`. It shows
that the account page's host-only `Path=/` cookie reaches `/scrabble-api/account/session`
and the board shows the account, and that a browser without the cookie is offered the
sign-in link. From the GitHub Pages origin, the same cookie stays behind and the account
section is hidden. Live cross-device acceptance against the
deployed account service is **unverified**: wrong owner, duplicate link, and recovery
with the same `account_id` after passkey loss.
