# CLAUDE.md

Guidance for Claude Code working in this repo, most often on the production Linux server, where Howard sets up and runs the bot. Read [README.md](README.md) first for features and layout.

## What this is

ViceCraft Bot is a Discord bot for the ViceCraft Minecraft Bedrock Realm. It **only watches** the Realm:

- It announces joins in #minecraft.
- It keeps a live player list, pinned and resurfaced daily in the same window as the Realm post (`lib/discord/playerlist.js`).
- It answers `/mc online`, `/mc lastseen` and `/mc playtime`.
- It posts Realm Events from the Realm's Xbox club feed.
- It keeps a pinned "how to join the Realm" post, resurfaced daily, in the channel set in Django admin (`lib/discord/realmPost.js`, settings from `lib/botConfig.js`). Moved from the Vice Verify Bot on 2026-12-03; the Verify Bot no longer has it.

Settled scope (do not reopen unless Howard brings it up):

- **No removing, banning or inviting players, and no Discord account linking.** Dropped 2026-12-02: players join with Microsoft accounts that may not belong to anyone in our Discord.
- **One Discord server: Vice Gamers** (`GUILD_ID`). Vice Creators is out of scope. Don't add multi-server support.
- **`docs/spec.md` is the original spec.** Its sections on enforcement, linking, multiple servers and spikes S3/S4 are history only.

## Server facts

| What | Where |
|---|---|
| Repo | `~/apps/vicecraft-bot` (outside `public_html`) |
| Data: database and sign-in caches | `~/apps/vicecraft-bot-data/` (`vicecraft.sqlite`, `auth/observer`, `auth/owner`) |
| Node | 24 (v24.23.0) through nvm, installed 2026-12-03. Run `source ~/.nvm/nvm.sh && nvm use 24` first; non-interactive shells don't load nvm. Check with `node -v`. **nvm's default alias is `system` (Node 20) on purpose**, so the other PM2 bots keep their Node. Don't change it. |
| OS | CloudLinux / cPanel EL8: glibc 2.28, `python3` is 3.6, gcc 8.5. Newer tools: `/usr/bin/python3.12`, `/opt/rh/gcc-toolset-14` |
| Process manager | PM2, process name `vicecraft-bot`. It runs with Node 24 via `VICECRAFT_NODE` (saved in the PM2 dump) |
| Deploys | Every push to `main` deploys here through GitHub Actions: `git pull --ff-only`, then `npm ci` and the better-sqlite3 build below only when `package-lock.json` changed, then `npm test` and `pm2 restart vicecraft-bot`. Don't edit tracked files on the server: a local change makes the next deploy fail. |

**PM2 also runs other bots, such as the Vice Verify Bot.** Only ever touch the `vicecraft-bot` process. Never run `pm2 update`, `pm2 kill`, `pm2 delete all`, `pm2 restart all` or `pm2 stop all`. Start this bot with:

```bash
VICECRAFT_NODE="$(nvm which 24)" pm2 start ecosystem.config.js && pm2 save
```

Install or update the code:

```bash
source ~/.nvm/nvm.sh && nvm use 24 && npm ci --ignore-scripts
cd node_modules/better-sqlite3 && \
  PYTHON=/usr/bin/python3.12 CC=/opt/rh/gcc-toolset-14/root/usr/bin/gcc CXX=/opt/rh/gcc-toolset-14/root/usr/bin/g++ \
  PATH="$(dirname "$(nvm which 24)")/../lib/node_modules/npm/bin/node-gyp-bin:$PATH" npm run build-release && \
  cd ../.. && npm test
```

Then restart only this bot: `pm2 restart vicecraft-bot`.

- `--ignore-scripts` is required: `raknet-native` needs CMake and is never used, because Realms join over NetherNet. Don't remove the flag or edit `package.json` to "fix" it.
- **The better-sqlite3 build has to be redone after every `npm ci`.** Its prebuilt binary needs glibc 2.29 and fails here with `ERR_DLOPEN_FAILED`. Also, `npm rebuild better-sqlite3` compiles nothing (the package has no install script). The build uses Python 3.12 (node-gyp needs 3.8 or newer) and gcc 14 (Node 24's headers need a newer gcc than 8.5).

## Secrets and private data

- **Never print or read out secrets.**
  - Don't `cat`, `grep` or show `.env`, `spike/.env` or anything under the auth folders. That includes `DISCORD_TOKEN`.
  - To check which settings are filled in, show names only:
    ```bash
    sed -E 's/=.+/=(set)/' .env
    ```
- **Howard edits `.env` himself** (`nano .env`). Never ask him to paste the token into chat. If a token shows up in output, tell him to reset it in the Discord Developer Portal.
- **`.env.example` is a committed template in a public repo.** Keep it blank. Real values go only in `.env`, which must be `chmod 600`.
- **Never commit these** (all git-ignored; don't force-add them):
  - `.env` and `spike/.env`
  - the auth folders
  - `*.sqlite`
  - `spike/out/`
  - `test/fixtures/`

  Spike captures contain real gamertags and XUIDs. Put findings in `docs/spike-findings.md` in your own words, with gamertags and XUIDs replaced by placeholders.
- **Commit and push only when Howard asks.**

## The Realm is read-only

- `lib/realm/rest.js` is the only file that loads `prismarine-realms`, and it exposes `getRealm` only. Keep it that way.
- `lib/realm/gamertags.js` makes one call: Xbox's profile batch lookup, which reads gamertags for XUIDs (spike S6b). It uses the observer's Xbox token and changes nothing. Don't add other Xbox calls there.
- Don't write or run anything that:
  - accepts invites;
  - changes Realm settings, members or operators;
  - opens, closes or resets the Realm;
  - removes or bans players.

  If one of those is needed, Howard does it in Minecraft. An accept-invite script was offered but not written; build it only if Howard asks.
- `lib/botConfig.js` makes one call: GET `api.vicers.net/api/bot-config/?community=vicegamers` with `BOT_API_SECRET`. It reads the Realm post settings and changes nothing.
- The Realm post and the player list delete only the bot's own messages: their previous copies and the bot's own pin notices (`lib/discord/pins.js`). Keep it that way.
- Never take a network interface down on the server: it cuts off the SSH session.

## Steps only Howard can do

Tell him exactly what to do, then wait:

- **Microsoft sign-ins (device code).**
  1. You run `npm run login -- observer` (or `owner`), or a spike script that prompts.
  2. It prints a URL and a code.
  3. Howard opens it in a private browser window and signs in as the right account:
     - **observer:** the bot's own Microsoft account.
     - **owner:** Howard's Realm owner account.

  Codes expire in about 15 minutes. Run these in the foreground so he can see the code.
- **The Discord Developer Portal**, and inviting the bot to Vice Gamers.
- **Realm settings:** inviting the bot account, accepting the invite in Minecraft, making it an Operator.
- **Being the test player:** joining and leaving the Realm on another device.
- **Django admin** (Minecraft Realm posts): the Realm post's channel id, invite link and "link not working" switch.
- **Discord channel permissions:** Manage Messages for the bot in the Realm post's channel and the player list's channel, so it can pin.

## Getting to production

Track progress against this list. Steps marked (H) are Howard's.

**Status, 2026-12-03:** steps 1–12 are done. The bot is live under PM2 in Mode B. The Realm Events feed has been on since 2026-12-03 (`FEED_SOURCE=club-feed`, `FEED_POLL_SECONDS=300`, `FEED_KINDS=first_join,milestone`).
- S5a showed that the club feed carries Realm Events (event codes such as `NewMember` and `FirstDiamondFound`), but no member posts or screenshots. Details are in `docs/spike-findings.md`.
- `REALM_ID` is the Realm named "V I C E C R A F T". The owner account also sees an older Realm named "ViceCraft"; that one is not it.
- S6 passed with the observer as a plain member, so `REST_CREDENTIAL=observer`. The observer doesn't need to be Operator or in the world.
- `getRealm` returns no gamertags, so the bot looks them up from Xbox (S6b, `lib/realm/gamertags.js`).
- Results are in `docs/spike-findings.md`.

1. (H) Discord app is set up:
   - Guild Install only.
   - Public Bot off.
   - No privileged intents.
   - Invited to Vice Gamers with permissions 117760.
2. (H) The bot Microsoft account is invited to the Realm and has accepted.
3. Clone the repo to `~/apps/vicecraft-bot` and install (see above).
4. Create the data folder and the settings file:
   ```bash
   mkdir -p ~/apps/vicecraft-bot-data/auth && cp .env.example .env && chmod 600 .env
   ```
   Howard fills in the Discord token, the IDs, and `BOT_MODE=rest`.
5. Spike setup:
   ```bash
   cp spike/.env.example spike/.env && chmod 600 spike/.env
   ```
   Point its `OBSERVER_AUTH_DIR` and `OWNER_AUTH_DIR` at the same folders as `.env` (`/home/joshhowa/apps/vicecraft-bot-data/auth/observer` and `.../owner`). The bot and the spike use the same sign-in settings, so one sign-in serves both.
6. Sign in both accounts: `npm run login -- observer`, then `npm run login -- owner` (set `OWNER_AUTH_DIR` in `.env` first).
7. **S0:** run `node spike/s0-find-realm.js --as owner`. Put the ViceCraft `REALM_ID` in both `.env` and `spike/.env`.
8. **S6**, with the test player online in the Realm:
   - Run `node spike/s6-getrealm.js --as observer`. If the test player shows `online: true`, set `REST_CREDENTIAL=observer`.
   - If not, (H) makes the bot account an Operator, then run it again.
   - If it still fails, run `--as owner`. If that works, set `REST_CREDENTIAL=owner`.
   - If no account shows who is online, stop. Mode B can't work, and the bot needs Mode A (S1, S2) before it can go live. Tell Howard.
9. Optional: run **S5a** (`node spike/s5a-club-feed.js --as owner --feed-as observer --items 20`) and fill in its section of `docs/spike-findings.md`. Leave `FEED_SOURCE` empty; the feed source isn't built yet.
10. First run in the foreground: `node index.js`. The staff log channel should say "ViceCraft Bot started. Mode B (REST polling)…". Then stop it with Ctrl-C.
11. Start under PM2 (command above).
12. Check in Vice Gamers:
    - `/mc online` answers, and `/mc status` works for staff.
    - The live player list message appears.
    - A test join is announced in #minecraft within about 30 seconds.
    - `/mc lastseen` and `/mc playtime` find the player.
13. If anything's wrong, `pm2 logs vicecraft-bot --lines 100` shows the logs, and alerts also go to the staff log channel.

Full spike instructions are in [spike/README.md](spike/README.md). The Mac paths in its Setup section don't apply here; use `nvm use 24`.

**Sign-ins:** Claude's Bash output only shows after a command ends, so Howard can't see a device code from a command Claude runs. Have him run the login himself with the `!` prefix: `! source ~/.nvm/nvm.sh && nvm use 24 && npm run login -- observer`. Afterwards, check that the matching auth folder is no longer empty.

## What's not built yet

- **`lib/realm/session.js`** (Mode A, the in-game observer) is a stub. It's built from S1 and S2 results.
- **Member posts and screenshots in the feed.** `lib/feed/clubFeed.js` (`FEED_SOURCE=club-feed`) handles Realm Events only.
  - The S5a rerun with a test screenshot showed that the club feed carries only a post's caption, with no image.
  - Screenshots would need S5b (Minecraft's own Stories service).
  - Howard decided on 2026-12-03 to leave the feed on Realm Events only. Don't build caption-only member posts or S5b unless he asks.
  - `mapItem` skips those caption posts quietly (System `TextPost`, no locator, no Realm Event sentence). Other odd shapes are still logged to staff.

Build them only from real spike captures written to `docs/spike-findings.md` and `test/fixtures/`, never from guesses about the Realms or Xbox APIs. When adding code, keep `npm test` passing and send every Discord message with `allowedMentions: NO_MENTIONS` (from `lib/discord/format.js`).
