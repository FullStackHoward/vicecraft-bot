# Phase 0 spike (throwaway)

Feasibility scripts for spec section 4 (S1-S7). Not deployed, not part of the bot. Output goes to `docs/spike-findings.md` (template provided) and raw samples to `test/fixtures/`.

**Not yet run against a live Realm.** The scripts were syntax-checked and the option names were verified against the installed packages, but nobody has joined a Realm with them.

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
| observer | dedicated bot Microsoft account, invited to the Realm | S1, S2, S3, S4 (a), S5a, S6, S7 |
| owner | Howard's Realm owner account | S4 (c), S5a/S6 fallback. Only the S4 script and read-only lookups touch it |
| test | optional third account used by the bot side | any script via `--as test` |

The human "test player" in S2/S3/S4/S5 is a real Minecraft client (a phone, console or PC) logged into a different account than the observer. That is not a script.

## Scripts

| Script | Step | Command |
|---|---|---|
| `s0-find-realm.js` | S0 (helper) | `node spike/s0-find-realm.js --as owner` (or `--as observer` to look up the invite code without accepting it) |
| `s1-join.js` | S1 | `node spike/s1-join.js --backend werift --minutes 30` |
| `s2s3-observe.js` | S2, S3, S7 | `node spike/s2s3-observe.js --minutes 10 --say "hello from the bot" --count-as owner` |
| `s4-remove.js` | S4 | `node spike/s4-remove.js --as observer --xuid <xuid>` (dry), add `--really` to act |
| `s5a-club-feed.js` | S5a | `node spike/s5a-club-feed.js --as owner --feed-as observer --items 20` |
| `s6-getrealm.js` | S6 | `node spike/s6-getrealm.js --as observer` |

Common flags: `--as observer|owner|test`, `--realm <id>` (overrides `REALM_ID`), `--backend werift|wrtc|auto`, `--version 1.26.60`. The default protocol version is the library's `1.26.60`; no discovery happens for Realms, which use NetherNet services signalling.

## What Howard does at each step (H)

### S0 (find REALM_ID)
S4, S5a and S6 need `REALM_ID`. Run `node spike/s0-find-realm.js --as owner`, sign in as the Realm owner, and copy the `REALM_ID=` line for the ViceCraft Realm into `spike/.env`. It only reads; it never accepts an invite or changes the Realm.

### S1 (run on the production server, not only a laptop)
1. (H) Create a free secondary Microsoft account for the bot. Do not buy Minecraft for it yet; record whether it can join without ownership.
2. (H) Invite it to the Realm (Realm settings, invite link or Xbox friend invite) and copy the invite code into `REALM_INVITE_CODE`. Set `REALM_ID` too.
3. Run `node spike/s1-join.js --backend werift --minutes 30`. Complete the device-code login. If it fails, retry with `--backend wrtc`; that needs `npm i @roamhq/wrtc` into a scratch location (do not edit `package.json`; ask first).
4. (H) Reconnect test: run a second S1 on your Mac (not the server) and, about 10 minutes in, turn Wi-Fi off for ~30 seconds. Watch for `reconnect_wait`, then a new `spawn`. Never take a network interface down on the server over SSH: it cuts off your own session.
5. Ctrl-C at the end for the summary. Record: working backend, join and spawn ms, memory trend, whether Minecraft ownership was needed, and whether the bot used a player slot (see S7).

### S2 and S3
1. Run `node spike/s2s3-observe.js --minutes 10 --say "hello from the bot"`.
2. (H) A test account joins the Realm, types a message, then leaves. Also try a death and a join/leave to see which come as `text` packets.
3. Read the log: `MARK_start_game` and `MARK_spawn` lines separate the baseline snapshot (records logged before them) from live events. Check `xbox_user_id` (S2), and `xuid` or `source_name` in `text` (S3). The script saves the first of each kind to `test/fixtures/realm/` (`player_list-add.json`, `player_list-remove.json`, `text-chat.json`, `text-<type>.json`, `connect-order.json`).

### S7
Run S2/S3 with `--count-as owner` (or observer). The log has an `s7_count` line before the bot connects and then one every 30 seconds. Compare `online` with and without the bot. Realm "online" counts can lag, so wait a minute each way.

### S4 (order matters; use a throwaway test account as the target)
1. (a) Observer as plain member, expect denial: `node spike/s4-remove.js --as observer --xuid <testXuid> --really`.
2. (b) (H) Promote the observer to operator in Realm settings, then repeat the same command and `s6-getrealm.js --as observer`.
3. (c) `--as owner` the same way.
4. (d) In game as operator, `/kick` is not a script here; try it by hand or via a text/command packet in a later spike if (a) to (c) all fail.
5. (H) Have the test player be online during a successful remove. Note what the player sees, then confirm the invite link still lets them back in. `--ban` and `--unban` work the same way behind `--really`.

The script never calls `deleteRealm`, `resetRealm`, `changeRealmState`, `opRealmPlayer` or `deopRealmPlayer`, and refuses the Realm owner's XUID.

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

### S6
`node spike/s6-getrealm.js --as observer` (then `--as owner`). Prints `maxPlayers`, the player-entry keys, `online` values and how many names are empty. Saves `test/fixtures/realm/getRealm.json`.

## Decision gate (spec section 4)

Howard picks the credential model (D7), the run mode (D13), which feed kinds to post (D6) and the moderation defaults (D12).

- S1 fails because no free account can join: buy Minecraft for the bot account, or reconsider the build.
- S1 fails because no library backend can join a NetherNet Realm: run in Mode B. Mode B needs a credential that can read the player list (S4, S6). If that also fails, R1 and R2 cannot be built on this stack and the build should be reconsidered.
- S5a and S5b both fail: F3 cannot be built from outside the game. The fallback is first-time joins generated by the bot itself from `roster_seen` (a player whose XUID it has never seen), with the table seeded silently from the Realm's member list first. Diamonds, other milestones, member posts and screenshots would not be available.
- Each feed kind is judged on its own. If Realm Events can be read but posts cannot (or the reverse), ship what works and set `FEED_KINDS` to match.

Pass criteria per step are in spec section 4; the findings template in `docs/spike-findings.md` mirrors them.
