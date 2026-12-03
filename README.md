# ViceCraft Bot

A Discord bot for the ViceCraft Minecraft Bedrock Realm, used in the **Vice Gamers** Discord server only. It is separate from the Vice Verify Bot and the Vice Arcade bot. It watches the Realm and reports what happens there. It never changes the Realm.

## Features

**Realm activity in Discord**
- **Join announcements:** when someone joins the Realm, #minecraft gets a line with their gamertag. Joins that land within a few seconds of each other share one line. Players who rejoin within 2 minutes are not announced again. Leave messages are off by default (`ANNOUNCE_LEAVES`).
- **Live player list** (optional): one message in a channel you choose, edited in place, showing who is on and how long ago each player joined.
- **Realms Stories feed:** Realm Events (first joins, milestones), member text posts and screenshots are reposted into #minecraft. Not live yet: it waits on spike S5a.

**Commands for everyone**
- `/mc online`: who is on the Realm right now.
- `/mc lastseen player:<gamertag>`: whether a player is on now, or when they last left.
- `/mc playtime player:<gamertag>`: time on the Realm in the last 7 days and in total.

**Staff tools**
- `/mc status`: connection mode, Realm connection, uptime, database health, and whether the feed is on.
- `/mc feed`: feed poller status.
- **Staff log channel:** a startup message, plus alerts when the Realm is out of sight for more than 5 minutes, the feed keeps failing, the player list can't be posted, or a command errors.
- **Feed review** (optional): with `FEED_REVIEW_MEMBER_POSTS=true`, member posts wait in the staff log for Approve or Reject.

**How it reads the Realm**
- **Mode B, REST polling** (the launch mode): asks Realms for the player list every 30 seconds, so announcements can be up to 30 seconds late. Waiting on spike S6 to confirm which account can read the list.
- **Mode A, in-game observer** (later): a bot account sits in the Realm and sees joins instantly. Not built yet: it waits on spikes S1 and S2.

**Safety**
- Read-only toward the Realm: it never removes, bans, invites, opens or closes anything.
- Never pings anyone: every message blocks @everyone, @here, role and user mentions.
- Gamertags and member text are sanitized before posting. Images come only from allowed hosts and are size-limited.
- Only the non-privileged `Guilds` gateway intent is used.

## Not in scope

- **Removing or banning Realm players, and Discord account linking.** Dropped on 2026-12-02. Players join with a Microsoft account that may or may not belong to anyone in our Discord, so a link can't be required.
- **Other Discord servers.** The bot is set up for Vice Gamers only (`GUILD_ID`). Vice Creators is out of scope.
- **Realm chat relay, Realm management and moderation commands.**

[docs/spec.md](docs/spec.md) is the original spec. Ignore its sections on enforcement, linking, multiple servers and spikes S3 and S4.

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

Fill in `.env`, never `.env.example`. `.env.example` is the committed template in a public repo. `.env` is git-ignored and holds the bot token. The minimum is `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `GUILD_ID` (the Vice Gamers server id), `MINECRAFT_CHANNEL_ID`, `STAFF_LOG_CHANNEL_ID`, `DB_PATH`, and, for Mode B, `BOT_MODE=rest` and `REALM_ID`.

**Discord application:** Guild Install only, Public Bot off, all privileged intents off. Invite the bot to Vice Gamers with the `bot` and `applications.commands` scopes and permissions 117760: View Channels, Send Messages, Embed Links, Attach Files and Read Message History.

**Why `--ignore-scripts`:** `bedrock-protocol` depends on `raknet-native`, a native RakNet addon that needs CMake to build. Realms now join over NetherNet, so the bot never loads it, and skipping install scripts avoids the build. `better-sqlite3` is then rebuilt on its own.

**On the server:** use PM2 with Node 24: `VICECRAFT_NODE="$(nvm which 24)" pm2 start ecosystem.config.js && pm2 save`. Keep the repo, `.env`, the auth caches and the database outside `public_html` (spec section 8 item 5). The Deploy workflow in GitHub Actions runs only when started by hand.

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

## Playtime and last seen

`/mc lastseen` and `/mc playtime` autocomplete from gamertags the bot has seen. They count only time the bot was watching. While it is stopped or cut off from the Realm nothing is recorded, so totals are a minimum. If the bot crashes, open sessions are closed at its last heartbeat (written every minute), so downtime is never counted as playtime.

Staff are members with Manage Server, or with a role in `STAFF_ROLE_IDS`.

## Live player list

Set `PLAYERLIST_CHANNEL_ID` to a channel (for example #players-online) and the bot keeps one message there listing who is on, with how long ago each player joined. It edits the same message on every join and leave, at most once every 5 seconds, and checks it every 10 minutes. If someone deletes the message, the next update posts a new one. The message id is stored in the database, so restarts keep editing the same message. Give the bot View Channel, Send Messages and Embed Links there, and make the channel read-only for members so the list stays visible. Don't use #minecraft for the list: join announcements would push it out of view.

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

- F2 (removal), account linking, the daily reconcile, and their settings, tables and commands are gone (see Not in scope).
- One Discord server: `ALLOWED_GUILD_IDS` became `GUILD_ID`. The bot won't start if the old setting is still set or `GUILD_ID` holds a list.
- Added beyond the spec: the live player list and `/mc lastseen` and `/mc playtime`.
- Players already online when the bot connects are recorded but not announced.
- `REST_CREDENTIAL` picks which account reads the player list in Mode B (spike S6). `FEED_IMAGE_AUTH_HOSTS` lists image hosts that need the observer's token (S5d).
- Member posts are reposted from any author, since only Realm members can post in Realms Stories. `FEED_REVIEW_MEMBER_POSTS=true` puts staff in the loop instead.
