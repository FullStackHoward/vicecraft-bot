# Phase 0 spike (throwaway)

Feasibility scripts for spec section 4. **S3 and S4 are no longer needed**: the bot never removes players and has no chat-code linking (decided 2026-12-02). The remaining steps are S0, S1, S2, S5, S6 and S7. Not deployed, not part of the bot. Output goes to `docs/spike-findings.md` (template provided) and raw samples to `test/fixtures/`.

**Run so far (2026-12-03, production server): S0, S5a, S6 and S6b**, all read-only REST or Xbox calls. The game-client scripts (S1, S2, S7) have not been run; nobody has joined a Realm with them yet.

## Setup

```sh
export PATH="$HOME/.nvm/versions/node/v24.22.3/bin:$PATH"   # Node 24+ is required (default node here is 22)
node -v                                                     # must print v24.x
cp spike/.env.example spike/.env                            # then fill it in
chmod 600 spike/.env
```

Git ignore: the main `.gitignore` is handled elsewhere, but make sure it contains `spike/out/` and `spike/.env`. The JSONL logs in `spike/out/` are redacted but may hold gamertags, XUIDs and chat, so keep them out of git. Auth cache dirs (the `*_AUTH_DIR` values) must live outside the repo and outside any web root.

Tokens are never logged: `redact()` in `spike/lib.js` strips Authorization headers, `XBL3.0` values, JWTs, long base64-like blobs and signed-URL query values before anything is written or printed.

Device-code login: the first time a role is used, the script prints a box with a URL and a code. Open the URL in a browser, enter the code, and sign in as the account that role is for (observer = the bot account, owner = Howard's owner account, test = the second test account). It is cached afterward.

Fixtures are written to `test/fixtures/realm/` and `test/fixtures/feed/`.

## Roles

| Role | Account | Used for |
|---|---|---|
| observer | dedicated bot Microsoft account, invited to the Realm | S1, S2, S5a, S6, S7 |
| owner | Howard's Realm owner account | S0, S5a and S6 (read-only lookups only) |
| test | optional third account used by the bot side | any script via `--as test` |

The human "test player" in S2 and S5 is a real Minecraft client (a phone, console or PC) logged into a different account than the observer. That is not a script.

## Scripts

| Script | Step | Command |
|---|---|---|
| `s0-find-realm.js` | S0 (helper) | `node spike/s0-find-realm.js --as owner` (or `--as observer` to look up the invite code without accepting it) |
| `s1-join.js` | S1 | `node spike/s1-join.js --backend werift --minutes 30` |
| `s2s3-observe.js` | S2, S7 (its chat logging was for S3, now unused) | `node spike/s2s3-observe.js --minutes 10 --count-as owner` |
| `s5a-club-feed.js` | S5a | `node spike/s5a-club-feed.js --as owner --feed-as observer --items 20` |
| `s6-getrealm.js` | S6 | `node spike/s6-getrealm.js --as observer` |
| `s6b-gamertags.js` | S6b | `node spike/s6b-gamertags.js --as observer` |

Common flags: `--as observer|owner|test`, `--realm <id>` (overrides `REALM_ID`), `--backend werift|wrtc|auto`, `--version 1.26.60`. The default protocol version is the library's `1.26.60`; no discovery happens for Realms, which use NetherNet services signalling.

## What Howard does at each step (H)

### S0 (find REALM_ID)
S5a and S6 need `REALM_ID`. Run `node spike/s0-find-realm.js --as owner`, sign in as the Realm owner, and copy the `REALM_ID=` line for the ViceCraft Realm into `spike/.env`. It only reads; it never accepts an invite or changes the Realm.

### S1 (run on the production server, not only a laptop)
1. (H) Create a free secondary Microsoft account for the bot. Do not buy Minecraft for it yet; record whether it can join without ownership.
2. (H) Invite it to the Realm (Realm settings, invite link or Xbox friend invite) and copy the invite code into `REALM_INVITE_CODE`. Set `REALM_ID` too.
3. Run `node spike/s1-join.js --backend werift --minutes 30`. Complete the device-code login. If it fails, retry with `--backend wrtc`; that needs `npm i @roamhq/wrtc` into a scratch location (do not edit `package.json`; ask first).
4. (H) Reconnect test: run a second S1 on your Mac (not the server) and, about 10 minutes in, turn Wi-Fi off for ~30 seconds. Watch for `reconnect_wait`, then a new `spawn`. Never take a network interface down on the server over SSH: it cuts off your own session.
5. Ctrl-C at the end for the summary. Record: working backend, join and spawn ms, memory trend, whether Minecraft ownership was needed, and whether the bot used a player slot (see S7).

### S2
1. Run `node spike/s2s3-observe.js --minutes 10`.
2. (H) A test account joins the Realm, then leaves a minute later.
3. Read the log: `MARK_start_game` and `MARK_spawn` lines separate the baseline snapshot (records logged before them) from live events. Check that `xbox_user_id` is filled in the add records. The script saves the first of each kind to `test/fixtures/realm/` (`player_list-add.json`, `player_list-remove.json`, `text-chat.json`, `text-<type>.json`, `connect-order.json`).

### S7
Run S2 with `--count-as owner` (or observer). The log has an `s7_count` line before the bot connects and then one every 30 seconds. Compare `online` with and without the bot. Realm "online" counts can lag, so wait a minute each way.

### S5a
1. Run `node spike/s5a-club-feed.js --as owner --feed-as observer`. It finds `clubId` (getRealm, then getRealms, then getRealmFromInvite without accepting any invite), then issues two GET requests with `Authorization: XBL3.0 x=<hash>;<token>`:
   - `https://clubhub.xboxlive.com/clubs/ids(<id>)/decoration/ClubPresence,Roster,Settings` (contract version 2, override `--clubhub-contract`)
   - `https://avty.xboxlive.com/clubs/clubId(<id>)/activity/feed?numItems=<n>` (contract version 13, override `--avty-contract`)
2. (H) Have the test account trigger Realm Events (first join, mine diamonds, find a mushroom field), post one text story and one screenshot story, then run the script again. Compare to the in-game feed.
3. Look at `test/fixtures/feed/` (`clubhub.json`, `feed-page1.json`, `item-<type>.json`, `summary.json`). Image URL query strings are stripped; `summary.json` lists type-like fields, author fields, text fields and image hosts. Try other contract versions with the flags if you get 400/404.

### S5b (manual capture, only if S5a fails or misses kinds)
Windows PC with Minecraft Bedrock, a few minutes, one-off. No tokens stored.
1. Install mitmproxy 10.2 or newer on the Windows PC. Run `mitmweb --mode local:Minecraft.Windows.exe` (local capture mode; run it from an elevated terminal if it asks). Use `--set save_stream_file=` only if you want a file; otherwise just read the flow list.
2. Install the mitmproxy CA (open `http://mitm.it` through the capture, or use the generated cert in `%USERPROFILE%\.mitmproxy`). UWP/GDK games usually need a loopback exemption; Microsoft's Fiddler guide for GDK games lists them (`CheckNetIsolation LoopbackExempt -a -n=<package family name>`).
3. Start Minecraft, open the Realm, open Realms Stories (feed, timeline, members). Let it load, scroll, open a post.
4. In mitmweb, filter by hostnames you do not already know. Write down: hostname, method and path, auth header TYPE only (`XBL3.0`, `MCToken`, `Bearer`, and so on, never the value), request and response shapes, and whether it needs the owner's or a member's token.
5. If the game refuses the proxy (pinned certs), note that and stop. Fallback is the homelab ThinkServer hosting the proxy, which Howard would rather avoid.
6. Delete the capture file when done. Do not paste headers or cookies into the findings file.

### S5c and S5d
Done at the desk from the S5a fixtures. See the templates in `docs/spike-findings.md`: how first-join, diamond and other kinds are identified, what makes an item id stable, image hosts, whether image URLs need a token or expire, content types and sizes, and what an empty description looks like.

### S6 (decides whether Mode B works, and with which account)
Mode B reads the Realm's player list over REST. S6 finds out which account is allowed to.
1. `node spike/s6-getrealm.js --as observer` with the bot as a plain member.
2. If that fails or the `players` list is missing, (H) make the bot account an Operator in Realm settings and run it again.
3. `node spike/s6-getrealm.js --as owner`.
Each run prints `maxPlayers`, the player-entry keys, `online` values and how many names are empty, and saves `test/fixtures/realm/getRealm.json`. Have the test player online during one run so you can see whether `online: true` shows up. The least-privileged account that works becomes `REST_CREDENTIAL`.

## Decision gate (spec section 4)

Howard picks the run mode (D13), which account reads the player list in Mode B (`REST_CREDENTIAL`), and which feed kinds to post (D6).

- S1 fails because no free account can join: buy Minecraft for the bot account, or reconsider the build.
- S1 fails because no library backend can join a NetherNet Realm: run in Mode B. Mode B needs an account that can read the player list (S6). If that also fails, join announcements (R1) cannot be built on this stack.
- S5a and S5b both fail: F3 cannot be built from outside the game. The fallback is first-time joins generated by the bot itself from `roster_seen` (a player whose XUID it has never seen), with the table seeded silently from the Realm's member list first. Diamonds, other milestones, member posts and screenshots would not be available.
- Each feed kind is judged on its own. If Realm Events can be read but posts cannot (or the reverse), ship what works and set `FEED_KINDS` to match.

Pass criteria per step are in spec section 4; the findings template in `docs/spike-findings.md` mirrors them.
