# ViceCraft Bot

A Discord bot for the ViceCraft Minecraft Bedrock Realm. It is a standalone bot, separate from the Vice Verify Bot and the Vice Arcade bot. The full spec is in [docs/spec.md](docs/spec.md).

- **F1:** when someone joins the Realm, it posts their gamertag in #minecraft. No one is mentioned.
- **F3:** it reposts Realm Events, member posts and screenshots from Realms Stories into #minecraft.
- **Live player list** (optional): one message in a channel you choose that always shows who is on the Realm, edited in place.
- **Playtime and last seen:** `/mc playtime` and `/mc lastseen` answer from the bot's own session records.

The bot only watches the Realm. It never removes, bans or invites anyone, and it has no Discord account linking.

**Dropped on 2026-12-02:** F2 (removing Realm joiners who aren't linked to a Discord member) and all account linking. Players join with a Microsoft account, which may or may not belong to someone in our Discord, so a link can't be required. `docs/spec.md` is the original spec and still describes F2; ignore its sections on enforcement, linking and spike S3/S4.

## Status

| Part | State |
|---|---|
| Phase 0 spike scripts (`spike/`) | Written, never run against a live Realm. See [spike/README.md](spike/README.md) |
| Core: roster, join announcements, playtime and last seen, feed pipeline, SQLite | Built and unit tested |
| Discord: slash commands, announcements, staff log, feed rendering | Built, never run against Discord |
| Mode B (REST polling) | Built. Waiting on S6 to confirm which account can read the player list |
| Mode A observer (`lib/realm/session.js`) | **Stub.** It needs S1 and S2 to pass |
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
lib/core/                db, roster, activity (playtime, last seen), feed pipeline, bridge
lib/discord/             format (mention and markdown sanitizer), commands, announcer, live player list, staff log, feed publisher
lib/realm/               auth, rest (one read-only Realms call), poller (Mode B), session (Mode A stub)
lib/feed/                source (stub), media (the only image downloader)
spike/                   Phase 0 scripts, not deployed
```

## Commands

Everyone gets:

- `/mc online`: who is on the Realm right now.
- `/mc lastseen player:<gamertag>`: whether a player is on now, or when they last left.
- `/mc playtime player:<gamertag>`: time on the Realm in the last 7 days and in total.

The `player` option autocompletes from gamertags the bot has seen. Playtime and last seen only cover time the bot was watching: while it is stopped or cut off from the Realm nothing is recorded, so totals are a minimum. If the bot crashes, open sessions are closed at its last heartbeat (written every minute), so downtime is never counted as playtime.

Staff (Manage Server, or a role in `STAFF_ROLE_IDS`) also get `/mc status` and `/mc feed`. When `FEED_REVIEW_MEMBER_POSTS=true`, member posts wait in the staff log for an Approve or Reject button.

## Live player list

Set `PLAYERLIST_CHANNEL_ID` to a channel (for example #players-online) and the bot keeps one message there listing who is on, with how long ago each player joined. It edits the same message on every join and leave, at most once every 5 seconds, and checks it every 10 minutes. If someone deletes the message, the next update posts a new one. The message id is stored in the database, so restarts keep editing the same message. Give the bot View Channel, Send Messages and Embed Links there, and make the channel read-only for members so the list stays at the top.

The bot needs only the `Guilds` gateway intent. It does not need the privileged Server Members intent.

## Safety checks

Run these from the repo root. Each should print nothing except where noted.

```bash
grep -rn "removePlayer\|banPlayer\|unbanPlayer\|inviteP\|deleteRealm\|resetRealm\|changeRealmState\|opRealmPlayer\|deopRealmPlayer\|close()\|open()" lib/realm/
grep -rn -E "post\(|method: '(POST|PUT|DELETE)'" lib/feed/
grep -rn "fetch(\|fetchImpl(" lib/ | grep -v "channels.fetch"
grep -rn "allowedMentions" lib/ index.js        # should print many lines: every send blocks mentions
```

The first check covers the bot's promise to never change the Realm: `lib/realm/rest.js` is the only file that loads `prismarine-realms`, and it exposes `getRealm` and nothing else. The other three are acceptance checks 5a, 5b and 3 from spec section 13.

## Differences from the spec

- F2 (removal), account linking, the daily reconcile, and their settings, tables and commands are gone (see the top of this file).
- Players already online when the bot connects are recorded but not announced.
- `REST_CREDENTIAL` picks which account reads the player list in Mode B (spike S6). `FEED_IMAGE_AUTH_HOSTS` lists image hosts that need the observer's token (S5d).
- Member posts are reposted from any author, since only Realm members can post in Realms Stories. `FEED_REVIEW_MEMBER_POSTS=true` puts staff in the loop instead.
