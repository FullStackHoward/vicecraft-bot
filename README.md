# ViceCraft Bot

A Discord bot for the ViceCraft Minecraft Bedrock Realm. It is a standalone bot, separate from the Vice Verify Bot and the Vice Arcade bot. The full spec is in [docs/spec.md](docs/spec.md).

- **F1:** when someone joins the Realm, it posts their gamertag in #minecraft. No one is mentioned.
- **F2:** it removes Realm joiners who are not linked to a member of our Discord servers. It has several safety rails, and enforcement is `off` by default.
- **F3:** it reposts Realm Events, member posts and screenshots from Realms Stories into #minecraft.

## Status

| Part | State |
|---|---|
| Phase 0 spike scripts (`spike/`) | Written, never run against a live Realm. See [spike/README.md](spike/README.md) |
| Core: roster, linking, enforcement and rails, reconcile, feed pipeline, SQLite | Built and unit tested |
| Discord: slash commands, announcements, staff log, feed rendering | Built, never run against Discord |
| Mode B (REST polling) | Built. Waiting on S4 and S6 to confirm the credential can read the player list |
| Mode A observer (`lib/realm/session.js`) | **Stub.** It needs S1 to S3 to pass |
| Feed source (`lib/feed/source.js`) | **Stub.** It needs S5a or S5b, plus S5c and S5d |

Nothing here has been tested against the live Realm. Run the spike first and fill in [docs/spike-findings.md](docs/spike-findings.md).

## Setup

Node 24 or newer is required by `bedrock-protocol@3.61.0` and `nethernet@1.1.2`.

```bash
nvm use 24
npm ci --ignore-scripts
npm rebuild better-sqlite3
cp .env.example .env && chmod 600 .env
npm run login -- observer
npm test
npm start
```

Why `--ignore-scripts`: `bedrock-protocol` depends on `raknet-native`, a native RakNet addon that needs CMake to build. Realms now join over NetherNet, so the bot never loads it. Skipping install scripts avoids that build. `better-sqlite3` is then rebuilt on its own.

On the server, use PM2: `pm2 start ecosystem.config.js && pm2 save`. Keep the repo, `.env`, the auth caches and the database outside `public_html` (spec section 8 item 5).

## Layout

```
index.js                 boot and wiring
lib/config.js            .env parsing and validation
lib/core/                db, roster, links, enforcer (only removal path), reconcile, feed pipeline, bridge
lib/discord/             format (mention and markdown sanitizer), commands, announcer, staff log, membership, feed publisher
lib/realm/               auth, rest (four allowed Realms calls), poller (Mode B), session (Mode A stub)
lib/feed/                source (stub), media (the only image downloader)
spike/                   Phase 0 scripts, not deployed
```

## Safety checks

Run these from the repo root. They are acceptance checks 1, 2, 3, 5a and 5b in spec section 13.

```bash
grep -rn "removePlayerFromRealm\|banPlayerFromRealm" lib/
grep -rn "\.removePlayer(\|\.banPlayer(" lib/
grep -rn "deleteRealm\|resetRealm\|changeRealmState\|opRealmPlayer\|deopRealmPlayer" lib/
grep -rn "allowedMentions" lib/ index.js
grep -rn -E "post\(|method: '(POST|PUT|DELETE)'" lib/feed/
grep -rn "fetch(\|fetchImpl(" lib/ | grep -v "members.fetch\|channels.fetch\|users.fetch"
```

The first two checks differ from the spec's wording. The library methods `removePlayerFromRealm` and `banPlayerFromRealm` each appear once, inside the wrapper `lib/realm/rest.js`. The wrapper's own `removePlayer` and `banPlayer` are called only from `lib/core/enforcer.js`.

## Differences from the spec

- The `bot_state` table stores the enforcement mode and the circuit-breaker state, so `/mc enforcement` and a breaker trip survive a restart. If the database file was created on this start, enforcement never starts stricter than `dry-run`, because a fresh database could mean the old one was lost.
- Players already online when the bot connects are not announced, but enforcement still evaluates them. Without this, an unlinked player could stay through a bot restart.
- New settings: `REST_CREDENTIAL` (D7), `EXEMPT_XUIDS`, and `FEED_IMAGE_AUTH_HOSTS` (S5d).
- `/mc enforcement` takes a `mode` option. It is `/mc enforcement mode:on`, not a subcommand group.
