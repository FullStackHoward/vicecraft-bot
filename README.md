# ViceCraft Bot

A Discord bot for the ViceCraft Minecraft Bedrock Realm, used in the **Vice Gamers** Discord server only. It is separate from the Vice Verify Bot and the Vice Arcade bot. It watches the Realm and reports what happens there. It never changes the Realm.

## Features

**Realm activity in Discord**
- **Join announcements:** when someone joins the Realm, #minecraft gets a line with their gamertag. Joins that land within a few seconds of each other share one line. Players who rejoin within 2 minutes are not announced again. Leave messages are off by default (`ANNOUNCE_LEAVES`).
- **Live player list** (optional): one pinned message in a channel you choose (`PLAYERLIST_CHANNEL_ID`), edited in place, showing who is on and how long ago each player joined. Like the Realm post, it is posted again at the bottom of its channel once a day (18:00 to 21:59 Eastern, `REALM_POST_HOUR`, `REALM_POST_TZ`), and the old copy is deleted. The bot needs **Manage Messages** in that channel to pin it; without it the list still updates, unpinned, and the staff log says so once.
- **Realm Events feed** (`FEED_SOURCE=club-feed`): Realm Events from Realms Stories are posted into #minecraft in the bot's own words, for example "A new player joined the Realm for the first time." or "A player found their first diamond! 💎". They come from the Realm's Xbox club feed (spike S5a). No player is named, because the feed's author isn't always the player the event is about. Member text posts and screenshots weren't in that feed, so they aren't reposted. If an item of another kind ever shows up, the staff log notes it once.
- **Realm post:** a pinned "Want to Join our Minecraft Realm?" message with the invite link, in the channel set in Django admin. It is edited in place when the link changes and posted again at the bottom of the channel once a day (18:00 Eastern). Moved from the Vice Verify Bot on 2026-12-03. See [Realm post](#realm-post).

**Commands for everyone**
- `/mc online`: who is on the Realm right now.
- `/mc lastseen player:<gamertag>`: whether a player is on now, or when they last left.
- `/mc playtime player:<gamertag>`: time on the Realm in the last 7 days and in total.

**Staff tools**
- `/mc status`: connection mode, Realm connection, uptime, database health, and whether the feed is on.
- `/mc feed`: feed poller status.
- **Staff log channel:** a startup message, plus alerts when the Realm is out of sight for more than 5 minutes, the feed keeps failing, the player list can't be posted, the Realm post can't be posted, pinned or configured, api.vicers.net is unreachable for over an hour, or a command errors.
- **Feed review** (optional): with `FEED_REVIEW_MEMBER_POSTS=true`, member posts wait in the staff log for Approve or Reject.

**How it reads the Realm**
- **Mode B, REST polling** (live since 2026-12-03): asks Realms for the player list every 30 seconds, so announcements can be up to 30 seconds late. The bot's own Microsoft account reads the list as a plain Realm member; it doesn't need to be Operator or be in the world (spike S6). Realms returns XUIDs but no names, so gamertags are looked up from Xbox with the same account and cached (spike S6b).
- **Mode A, in-game observer** (later): a bot account sits in the Realm and sees joins instantly. Not built yet: it waits on spikes S1 and S2.

**Safety**
- Read-only toward the Realm: it never removes, bans, invites, opens or closes anything.
- Never pings anyone: every message blocks @everyone, @here, role and user mentions.
- Gamertags and member text are sanitized before posting. Images come only from allowed hosts and are size-limited.
- Only the non-privileged `Guilds` gateway intent is used.
- The only Discord messages it deletes are its own: its previous Realm post, its previous player list, and its own "pinned a message" notices.

## Not in scope

- **Removing or banning Realm players, and Discord account linking.** Dropped on 2026-12-02. Players join with a Microsoft account that may or may not belong to anyone in our Discord, so a link can't be required.
- **Other Discord servers.** The bot is set up for Vice Gamers only (`GUILD_ID`). Vice Creators is out of scope.
- **Realm chat relay, Realm management and moderation commands.**

[docs/spec.md](docs/spec.md) is the original spec. Ignore its sections on enforcement, linking, multiple servers and spikes S3 and S4.

## Status

| Part | State |
|---|---|
| Phase 0 spike scripts (`spike/`) | S0, S6 and S6b run against the live Realm on 2026-12-03. S1, S2, S5 and S7 not run yet. See [spike/README.md](spike/README.md) |
| Core: roster, join announcements, playtime and last seen, feed pipeline, SQLite | Built, unit tested, running in production |
| Discord: slash commands, announcements, staff log, live player list | Running in Vice Gamers since 2026-12-03. Feed rendering not used yet |
| Mode B (REST polling, with Xbox gamertag lookup) | **Live** since 2026-12-03, `REST_CREDENTIAL=observer` |
| Mode A observer (`lib/realm/session.js`) | **Stub.** It needs S1 and S2 to pass |
| Feed source (`lib/feed/clubFeed.js`) | Realm Events built from S5a and S5c, and unit tested. Member posts and screenshots: not built (not seen in the club feed; S5b and S5d) |

Spike results are in [docs/spike-findings.md](docs/spike-findings.md).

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

**Discord application:** Guild Install only, Public Bot off, all privileged intents off. Invite the bot to Vice Gamers with the `bot` and `applications.commands` scopes and permissions 117760: View Channels, Send Messages, Embed Links, Attach Files and Read Message History. For the [Realm post](#realm-post), also give it Manage Messages in that one channel, so it can pin.

**Why `--ignore-scripts`:** `bedrock-protocol` depends on `raknet-native`, a native RakNet addon that needs CMake to build. Realms now join over NetherNet, so the bot never loads it, and skipping install scripts avoids the build. `better-sqlite3` is then rebuilt on its own.

**Older Linux (glibc below 2.29, such as EL8 / CloudLinux 8):** `better-sqlite3` 13 ships a prebuilt Linux binary that needs glibc 2.29, and `npm rebuild better-sqlite3` doesn't compile anything (the package has no install script). `npm test` then fails with `ERR_DLOPEN_FAILED ... GLIBC_2.29 not found`. Compile it yourself after every `npm ci`. You need Python 3.8 or newer and a gcc that supports Node 24's headers. The paths below are the production server's; see [CLAUDE.md](CLAUDE.md).

```bash
cd node_modules/better-sqlite3
PYTHON=/usr/bin/python3.12 CC=/opt/rh/gcc-toolset-14/root/usr/bin/gcc CXX=/opt/rh/gcc-toolset-14/root/usr/bin/g++ \
  PATH="$(dirname "$(nvm which 24)")/../lib/node_modules/npm/bin/node-gyp-bin:$PATH" npm run build-release
cd ../.. && npm test
```

The result goes to `build/Release/`, which `better-sqlite3` loads ahead of its prebuilt binary.

**On the server:** use PM2 with Node 24: `VICECRAFT_NODE="$(nvm which 24)" pm2 start ecosystem.config.js && pm2 save`. Keep the repo, `.env`, the auth caches and the database outside `public_html` (spec section 8 item 5). Every push to `main` runs the Deploy workflow in GitHub Actions: tests on GitHub, then on the server `git pull`, a reinstall and better-sqlite3 build when `package-lock.json` changed, `npm test` and `pm2 restart vicecraft-bot`. It needs the `SSH_HOST`, `SSH_USER` and `SSH_PRIVATE_KEY` repository secrets, the same ones the other Vice projects use.

## Layout

```
index.js                 boot and wiring
lib/config.js            .env parsing and validation
lib/botConfig.js         reads the Realm post settings from Django admin (api.vicers.net/api/bot-config/)
lib/realmPost/           Realm post words and decisions (pure)
lib/core/                db, roster, activity (playtime, last seen), feed pipeline, bridge
lib/discord/             format (mention and markdown sanitizer), commands, announcer, live player list, staff log, feed publisher, Realm post
lib/realm/               auth, rest (one read-only Realms call), poller (Mode B), gamertags (Xbox XUID-to-gamertag lookup), session (Mode A stub)
lib/feed/                source (picks FEED_SOURCE), clubFeed (Realm Events from the Xbox club feed), media (the only image downloader)
spike/                   Phase 0 scripts, not deployed
```

## Playtime and last seen

`/mc lastseen` and `/mc playtime` autocomplete from gamertags the bot has seen. They count only time the bot was watching. While it is stopped or cut off from the Realm nothing is recorded, so totals are a minimum. If the bot crashes, open sessions are closed at its last heartbeat (written every minute), so downtime is never counted as playtime.

Staff are members with Manage Server, or with a role in `STAFF_ROLE_IDS`.

## Live player list

Set `PLAYERLIST_CHANNEL_ID` to a channel (for example #players-online) and the bot keeps one message there listing who is on, with how long ago each player joined. It edits the same message on every join and leave, at most once every 5 seconds, and checks it every 10 minutes. If someone deletes the message, the next update posts a new one. The message id is stored in the database, so restarts keep editing the same message. Give the bot View Channel, Send Messages and Embed Links there, and make the channel read-only for members so the list stays visible. Don't use #minecraft for the list: join announcements would push it out of view.

## Realm Events feed

Turn it on in `.env` and restart the bot:

```
FEED_SOURCE=club-feed
FEED_POLL_SECONDS=300
FEED_KINDS=first_join,milestone
```

- The feed is read with the observer's Xbox token, the same sign-in Mode B uses. The club id comes from `getRealm`.
- The first poll after the feed is turned on posts nothing; it only records what is already there. Set `FEED_BACKFILL_COUNT` to repost the latest few.
- Xbox suggests polling every 900 seconds. 300 is a reasonable middle ground, and 30 is the minimum.
- Event codes are turned into sentences in `lib/feed/clubFeed.js`.
  - `NewMember` is posted as a first join, `First…Found` codes as milestones, and `RealmCreated` is skipped.
  - An unknown code is posted with a title built from the code, and the staff log names it once, so it can be added to the table.

## Realm post

One message telling people how to join the Realm, kept pinned. Admins manage it in Django admin under **Minecraft Realm posts** (the Vice Gamers row):

| Field | Effect |
|---|---|
| Channel id | Where the post lives. Blank turns it off and leaves any existing post alone. Changing it posts in the new channel and removes the old post. |
| Invite link | The `https://` Realm invite link. A new link edits the post in place. Blank (with the switch off) leaves the post as it is. |
| Link not working | Swaps the link for "This link is not working right now. Admins will update it soon." Untick after pasting a new link. |

- The bot reads these every 10 minutes, so changes reach Discord within about 10 minutes with no restart.
- Once a day, between 18:00 and 21:59 Eastern (`REALM_POST_HOUR`, `REALM_POST_TZ`), the post is posted again at the bottom of the channel, pinned, and the old copy deleted. If it is already the newest message, nothing changes. If staff delete it, the next check posts it again.
- Bad values in Django admin (a malformed channel id or a non-`https` link) never reach the channel: the bot keeps the last good value and tells staff.
- If api.vicers.net is down, the bot keeps going on the last good copy, which is saved in the database. Staff are told after an hour, then at most every 6 hours.
- Setup: put the Vice Verify Bot's `BOT_API_SECRET` in `.env` (empty turns the Realm post off) and give the bot **Manage Messages** in the post's channel so it can pin. Without it the post still goes up, unpinned, and the staff log says so.

## Safety checks

Run these from the repo root. Each should print nothing except where noted.

```bash
grep -rn "removePlayer\|banPlayer\|unbanPlayer\|inviteP\|deleteRealm\|resetRealm\|changeRealmState\|opRealmPlayer\|deopRealmPlayer\|close()\|open()" lib/realm/
grep -rn -E "post\(|method: '(POST|PUT|DELETE)'" lib/feed/
grep -rn "fetch(\|fetchImpl(" lib/ | grep -v "channels.fetch\|messages.fetch"   # prints exactly four lines: lib/botConfig.js, lib/feed/clubFeed.js, lib/feed/media.js, lib/realm/gamertags.js
grep -rn "allowedMentions" lib/ index.js        # should print many lines: every send blocks mentions
```

The first check covers the bot's promise to never change the Realm: `lib/realm/rest.js` is the only file that loads `prismarine-realms`, and it exposes `getRealm` and nothing else. The other three are acceptance checks 5a, 5b and 3 from spec section 13. In the third, `lib/feed/media.js` is the only image downloader, and `lib/feed/clubFeed.js` sends a single GET to `avty.xboxlive.com` (the club activity feed). `lib/realm/gamertags.js` sends one request type: a POST to Xbox's `profile.xboxlive.com/users/batch/profile/settings`, which reads gamertags and changes nothing. `lib/botConfig.js` sends a single GET to `api.vicers.net/api/bot-config/` for the Realm post settings.

## Differences from the spec

- F2 (removal), account linking, the daily reconcile, and their settings, tables and commands are gone (see Not in scope).
- One Discord server: `ALLOWED_GUILD_IDS` became `GUILD_ID`. The bot won't start if the old setting is still set or `GUILD_ID` holds a list.
- Added beyond the spec: the live player list, `/mc lastseen` and `/mc playtime`, and the Realm post (moved from the Vice Verify Bot).
- Players already online when the bot connects are recorded but not announced.
- `REST_CREDENTIAL` picks which account reads the player list in Mode B (spike S6). Mode B gets gamertags from Xbox, because Realms returns none (S6b). `FEED_IMAGE_AUTH_HOSTS` lists image hosts that need the observer's token (S5d).
- Member posts are reposted from any author, since only Realm members can post in Realms Stories. `FEED_REVIEW_MEMBER_POSTS=true` puts staff in the loop instead.
