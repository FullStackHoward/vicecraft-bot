> **Scope change, 2026-12-02:** R2/F2 (removing Realm joiners who are not linked to a Discord member) and all Discord account linking are dropped. Players join with a Microsoft account that may not belong to anyone in our Discord. The bot only watches the Realm. Sections below on enforcement, linking, reconcile, and spike steps S3 and S4 are kept for history only. See README.md for the current scope.
>
> **Scope change, 2026-12-02 (D2):** the bot serves the Vice Gamers server only. `ALLOWED_GUILD_IDS` is replaced by a single `GUILD_ID`. Vice Creators is out of scope.

# Vice Realm Bot: Minecraft Realm to Discord bridge and gatekeeper

Claude Code hand-off spec for a new standalone Discord bot, separate from the Vice Verify Bot and the Vice Arcade bot. "Vice Realm Bot" is a placeholder name (decision D1).

**Status:** draft for Howard's review, 2026-11-30. **Revision 3 (same day):** (a) Howard confirmed Realm Events is on, named event types he has seen (diamonds, mushroom fields), and asked for member-written posts and screenshots to be posted too. (b) I found that Bedrock moved Realm joins from RakNet to NetherNet in late October 2026. The library version this spec first pinned cannot join such a Realm, so sections 1, 2.3, 3, 4 and 9 changed and a REST-only fallback (Mode B) was added. (c) The capture step S5b now fits an intermittent Windows PC. Sections 5.3, 6, 7, 8, 10 to 15 changed for the feed scope. **Revision 2:** Howard clarified that R3 means the Realm Feed (now called Realms Stories), not Xbox achievements. Spec only. No repo was created, no patch files were written, nothing was pushed. The packages used to read code and protocol data were installed in a throwaway scratch folder and are not part of this spec.

**Labels used in this document**
- [Verified in package] = read from installed package code, typings, or protocol data this session. The version is named on the line.
- [Reported by source] = stated by a web page fetched this session. The source is named. Not independently confirmed.
- [Reported in project] = stated in this project's docs or memory.
- [Inference] = reasoned, not confirmed.
- [Unverified] = no reliable source yet. Every one has a spike step in section 4 or an input in section 12.

This document mixes verified facts, sourced claims, and design recommendations. Treat the whole of it as [Inference] unless a line carries a stronger tag. Mojang does not document the Realms service for bots, so any behavior described here can change without notice.

---

## 1. Short answer

| Requirement | Feasible? | Route | Biggest open risk |
|---|---|---|---|
| R1. Announce in #minecraft when someone is playing, no mentions | Likely, with more risk than first thought [Inference] | Mode A: a bot-controlled Minecraft client sits in the Realm and reads the player list. Mode B fallback: poll the Realms REST player list | Realm joins moved to NetherNet in late October 2026 and the bot library added support only recently. Whether it can join this Realm is [Unverified] (S1). In Mode A the bot occupies one of the 50 player slots [Inference] |
| R2. Remove Realm joiners who are not in our Discord | Likely yes [Inference] | Link gamertag to Discord member, then remove unlinked players through the Realms REST endpoints. Removal does not depend on the join transport [Inference] | Which account is allowed to call the removal endpoints (owner only, or operator too) is [Unverified] |
| R3. Post Realm Events (first joins, diamonds, mushroom fields and similar), member-written posts, and screenshots in #minecraft, no mentions | Possible, route unconfirmed | Read the feed from outside the game. Best guess is the Realm's Xbox Live club feed. See sections 2.5 and 5.3 | Whether Realm Events, posts and screenshots are stored where an outside account can read them is [Unverified] |

Recommendation: build it, but start with a short spike (section 4) that answers the [Unverified] items before any production code is written. The spike has two gates. First, can a bot client join this Realm over NetherNet (S1)? That decides Mode A (in-game observer) or Mode B (REST polling) for R1 and R2. Second, where does the feed data live (S5)? That decides R3, kind by kind.

---

## 2. Findings that shape the design

### 2.1 The Realm
- The ViceCraft server is a Bedrock Realm, up to 50 players at once. [Reported in project: `claude/vicegamers-minecraft-page-redesign-spec.md`, quoting live page copy]
- Realms Pro is Bedrock only and allows 50 simultaneous players. [Reported by source: minecraft.net "Introducing Realms Pro"] A third-party blog dates the launch to 2026-11-09. [Reported by source: gamertagmythras.com]
- The owner can always join regardless of the player limit, and the limit is set per Realm from 1 to 50 "besides you". [Reported by source: minecraft.net Realms Pro store page] If the bot takes a normal member slot, humans get 49. [Inference]

### 2.2 There is no console, and in-world scripts cannot call out
- The `@minecraft/server-net` HTTP module works on Bedrock Dedicated Server only, not Realms. [Reported by source: feedback.minecraft.net post, and the Script API platform table at jaylydev.github.io]
- The `@minecraft/server-admin` module is disabled on Realms. [Reported by source: Script API docs v26.30 at jaylydev.github.io]
- So there is no add-on route that posts to a webhook. The bot must observe the Realm from outside. [Inference]

### 2.3 What an outside observer can see
- **Transport change.** Bedrock 26.60 is reported to have ended RakNet joins for clients on 2026-10-27, moving them to NetherNet, a WebRTC-based connection. [Reported by source: doomhosting.com and space-node.net blog posts quoting GeyserMC and Mojang notes. I did not find a single Mojang page that states it, and one source gives 29 October] A Realm join response can now carry `networkProtocol: 'NETHERNET_JSONRPC'` and a NetherNet id instead of an ip:port address. [Verified in package: bedrock-protocol@3.61.0, src/client/auth.js] [Reported by source: bedrocktool issue #356, which hit this]
- **Correction to earlier revisions.** This spec first pinned `bedrock-protocol@3.59.0`. That version has no NetherNet code (searching the installed source finds none) and its Realm join expects an ip:port address, so it cannot join a NetherNet Realm. [Verified in package: bedrock-protocol@3.59.0] My earlier "Likely yes" for R1 rested on that version's behavior. That was incorrect for current Realms.
- The current npm release is `bedrock-protocol@3.61.0` (modified 2026-10-29). It reads the Realm join response, switches to NetherNet when the response says so, and uses the default signalling host if the regional one does not resolve (the issue #832 problem). [Verified in package: bedrock-protocol@3.61.0, src/client/auth.js, docs/API.md] It and `nethernet@1.1.2` both require Node 24 or newer. [Verified in package: package.json engines]
- Live Realm testing on the default pure-JavaScript WebRTC backend (`werift`) was described as incomplete in the library's pull request thread. A TURN redirect failure on that backend was reported, with a fix in `nethernet@1.1.2` and the native `wrtc` backend as a workaround. [Reported by source: PrismarineJS/bedrock-protocol PR #774 and #820 threads. I did not confirm the final state] Whether the library joins this Realms Pro Realm from the production server is [Unverified]. Spike S1.
- Joining uses `realms.realmId`, `realms.realmInvite`, or `realms.pickRealm`. The account must own the Realm or have been invited. [Verified in package: bedrock-protocol@3.61.0]
- The player-list "add" record carries `username`, `xbox_user_id`, and `build_platform` (device). The "remove" record carries only the `uuid`. [Verified in package: minecraft-data@3.119.0, Bedrock 1.26.60 protocol]
- The text packet carries `type` (chat, translation, system, json, and others), `source_name`, `message`, `parameters`, and `xuid`. [Verified in package: same source]
- Whether the Realm fills `xbox_user_id` and `xuid` for other players is [Unverified]. Spike S2 and S3 test it.
- These packet definitions describe the game protocol. I expect them to be the same whichever transport carries them. [Inference]
- The WebRTC backend is chosen with `nethernet.webrtcBackend`: `werift` (default, pure JavaScript), `wrtc` (needs a separately installed `@roamhq/wrtc`), or `auto`. [Verified in package: bedrock-protocol@3.61.0, docs/API.md] RakNet code is still in the library, but Realms no longer use it. [Inference]

### 2.4 Removing players
- `prismarine-realms@1.6.0` (Bedrock) implements `removePlayerFromRealm` (PUT `/invites/{realmId}/invite/update`, body `{invites: {<xuid>: "REMOVE"}}`), `banPlayerFromRealm` and `unbanPlayerFromRealm` (POST and DELETE `/worlds/{realmId}/blocklist/{xuid}`), `opRealmPlayer`, `deopRealmPlayer`, `getRealm`, `getRealmInvite`, and `refreshRealmInvite`. [Verified in package]
- The same class also exposes `deleteRealm`, `resetRealm`, and `changeRealmState`. [Verified in package] Anything holding a token that can call this class can delete the Realm. This drives the wrapper rule in section 8.
- A community protocol page says reading a Realm's player list (with an `online` flag) is owner only and returns XUIDs with the name field empty. [Reported by source: wiki.vg/Bedrock_Realms, which itself warns it may be inaccurate]
- A removed player can rejoin if they hold the invite link. [Reported by source: a Minecraft help article on removing players that appears to be about Realms, so confirm in S4] A blocklist ban is a separate action. [Reported by source: wiki.vg]
- Whether an operator account (not the owner) can call these endpoints is [Unverified]. Spike S4.

### 2.5 The Realm Feed (Realms Stories) and Realm Events
- "Realm Feed" is the older name. Mojang's feedback team says Realms Stories does everything the Realm Feed did (posts and comments) and adds a Members tab and a Timeline. [Reported by source: feedbackppe.minecraft.net Realms Stories post]
- Realm Events are milestone posts that appear in the Story Feed automatically when a player reaches a milestone. Mojang's examples are defeating the Ender Dragon, diamond mining, mountain climbing, and discovering mineshafts. [Reported by source: minecraft.net "Discover Realms Stories"] Mojang's pages do not list a first-join event or biome discoveries. Howard has seen first joins, diamond finds and mushroom field discoveries in his feed. [Reported in chat] The full list of event types is open until S5c.
- Members can post to the Story Feed. Mojang's help article describes sharing a screenshot with an optional description (Add Story, Add screenshot, Post). [Reported by source: Minecraft help article "Share Screenshots on Minecraft Realms Stories"] A Sportskeeda explainer says text posts are allowed too, and Mojang's feedback post says members can post and comment. [Reported by source: sportskeeda.com; feedbackppe.minecraft.net Realms Stories post] Howard describes member-written posts. [Reported in chat] The Mojang pages I read do not describe moderation, reporting or size limits for posts. A Mojang changelog mentions a "moderation feed options" screen, so some in-game moderation exists. [Reported by source: Mojang 26.60 changelog and preview notes. Details are [Unverified]]
- Realm Events are on by default and can be switched off in the Realms Stories settings. [Reported by source: Minecraft help article on Realm Events not showing up] Howard confirmed it is switched on for ViceCraft. [Reported in chat] See input I6.
- Realms Stories is Bedrock only. Mojang's Realms Pro article says it is available across all Realms tiers, which should include Pro. [Reported by source: minecraft.net "Introducing Realms Pro"]
- Where the data lives is the open question. Realms were given an Xbox Live club automatically, with a feed, and anyone invited to the Realm was added to the club. [Reported by source: Windows Central and Windows Report, written about the older Realms Clubs feature] A community Discord bot's README says each Realm has a one-to-one club. [Reported by source: GitHub, yuisekintv/MinecraftRealmsDiscordBot] The Realm object returned by the Realms API has a `clubId` field. [Verified in package: prismarine-realms@1.6.0]
- A community package reads a club feed from `https://avty.xboxlive.com/clubs/clubId(<id>)/activity/feed?numItems=<n>` and club info from `https://clubhub.xboxlive.com/clubs/ids(<id>)/decoration/ClubPresence,Roster,Settings`. [Verified in package: app-xbox-live source, read only. Not a dependency, because it signs in with an email and password] `prismarine-auth` can mint Xbox tokens for a chosen relying party with `getXboxToken(relyingParty)`. [Verified in package: prismarine-auth@3.1.1]
- Whether Realm Events (a newer Stories feature) are stored in that club feed, or in a separate Mojang service, is [Unverified]. I found no existing bot that posts Realm Events to Discord. [Reported by source: web searches. Finding nothing is not proof that none exists] Spike S5a and S5b. The same question applies to member posts and screenshots, which may or may not live in the same place as Realm Events. Spike S5a and S5d test both.
- Xbox achievements and add-on chat announcements were covered in the first draft of this spec. They are out of scope now.

### 2.6 Account and policy unknowns
- Whether a free Microsoft account without Minecraft ownership can be invited to, and join, a Realm is [Unverified]. Spike S1.
- Whether Mojang permits automated clients on Realms is [Unverified]. Many third-party Realm bots operate openly. [Reported by source: bot listing pages, for example discordbotlist.com shows Realm Bot used in about 11,800 servers] Treat account action against the bot account, or the owner account if its token is used, as a real risk. [Inference]
- Whether the observer account, which is a member and not the owner, may read the Realm's club or feed is [Unverified]. Spike S5a.

### 2.7 Existing Realm bots and what to borrow
All entries are [Reported by source: bot listing and documentation pages]. None of these pages confirm an "unlinked player is removed" rule or Realm Feed posts to Discord.

| Feature | Seen in | Plan |
|---|---|---|
| Join and leave log, live online list, hourly list | Realms Playerlist Bot (Python, AGPL-3.0) | Join announcements in MVP. Live list in v1.1. Reimplement, do not copy code, because of the AGPL license |
| Realm offline notification | Realms Playerlist Bot | v1.1: observer lost connection or Realm closed, post to the staff channel |
| Playtime leaderboard, graphs, per-player sessions | Realms Playerlist Bot | v2. The `sessions` table (section 7) collects the data from day one |
| Kick, ban, unban, invite, lastseen, players, permission | Realm Bot | Staff subset in MVP: assign, unlink, unban, status. `lastseen` in v1.1 |
| Whitelist-style control | Realm Bot | Covered by F2, with Discord membership as the rule |
| Two-way chat relay, deaths, joins, in-game commands from Discord | Realms+, Realm Bot | v1.1 candidate. Adds moderation work (spam, profanity), so decide later |
| Watchlist (alert when a given player joins) | Realms+ | v1.1, cheap |
| Anti-spam, bot mitigation, device filter, alt detection | Realms+, FairplayX | Skip for now |
| Tebex store integration | Realm Bot | Skip |
| Realm Events, member posts and screenshots from Realms Stories posted to Discord | No existing bot found in my searches. [Reported by source: web searches, absence is not proof] | F3 in this spec |

---

## 3. Architecture

One Node.js process under PM2, three internal parts:

```
Discord gateway  <---- discord.js v14 ---->  lib/discord/*   (slash commands, announcements, staff log)
                                                  |
                                           lib/core/*        (roster, links, enforcement, feed items, SQLite)
                                                  |
Minecraft Realm  <-- bedrock-protocol (NetherNet) -->  lib/realm/session.js   (Mode A only: observer client, reconnect, packet parsing)
                 <-- Realms REST ------------------>  lib/realm/rest.js      (wrapper: 4 allowed calls only. Mode B also polls getRealm)
Xbox services    <-- HTTPS, GET only ---------------->  lib/feed/source.js     (Realm Feed poller, source decided by spike S5)
                                                       lib/feed/media.js      (guarded image download, section 8 item 9)
```

- Stack matches the Vice Verify Bot: Node.js, discord.js v14 (14.28.1 was current in the scratch install), PM2. [Reported in project; version Verified in package]
- Libraries: `bedrock-protocol` (3.61.0, needs Node 24 or newer), `nethernet` (1.1.2, comes with it), `prismarine-realms` (1.6.0), `prismarine-auth` (3.1.1). Pin exact versions. [Verified in package] Check for a newer `bedrock-protocol` release when the build starts, because the transport changed once already and the library is moving quickly. [Inference]
- Storage: SQLite (`better-sqlite3`), bot-local. This matches the "bot-local storage over the Django API" lean Howard noted for the LFG work. [Reported in project, marked unconfirmed there] Moving config into the Vicers API is a later option, not part of this build.
- Two run modes, chosen by the spike (D13):
  - **Mode A (observer):** a bot client joins the Realm. This gives near-real-time joins, chat-code linking, and in-game notices.
  - **Mode B (REST only, fallback):** no bot client. The bot polls the Realm player list through the REST wrapper every `ROSTER_POLL_SECONDS` (default 30) and compares it with the last poll. Join announcements arrive up to one poll interval late. There is no Realm chat, so linking is a claim that staff approve, and the in-game notice is not possible. Removal and the feed work the same way as in Mode A. [Inference] Whether a non-owner can read the player list, and whether it carries names, is [Unverified] (S4, S6).
- Two Microsoft identities, kept separate (details in section 8):
  - **Observer account**: a dedicated bot account that joins the Realm as a member or operator and reads packets (Mode A). Its Xbox token is also used, read only, to fetch the Realm Feed (F3).
  - **Owner credential**: used only if spike S4 shows the observer cannot perform removals.

---

## 4. Phase 0: feasibility spike (do this first)

Throwaway scripts under `spike/`, not deployed, not part of the final bot. Output is one findings file, `docs/spike-findings.md`, with raw packet samples saved to `test/fixtures/`. Steps that need Howard's hands are marked (H).

| Step | Question | How | Pass means |
|---|---|---|---|
| S1 | Can a bot client join and stay, over NetherNet? | On Node 24 or newer, on the production server itself and not only a dev PC: (H) create a secondary Microsoft account, run device-code login, invite it to the Realm. Join with `realms.realmInvite` using `bedrock-protocol@3.61.0`. Try `webrtcBackend` `werift`, then `wrtc` if `werift` fails. Stay 30 minutes, then cut the network once and watch the reconnect | Stable session, with the working backend named. Record whether Minecraft ownership was required, whether it used a player slot, the join time, and memory use. If every backend fails, the build switches to Mode B (decision gate) |
| S2 | (Mode A) Does the roster include gamertag and XUID for other players? | (H) a test account joins and leaves. Log every player-list record | `xbox_user_id` is filled. Record join latency, platform values, and the exact order of events at connect (to define the baseline snapshot) |
| S3 | (Mode A) Does chat expose a trustworthy sender? | (H) test account types a message. Log the full text packet. Also have the bot send one chat line | `xuid` is filled, or `source_name` matches the roster username. Record whether join, leave, and death messages arrive as text packets |
| S4 | Who can remove a player? | Try in order: (a) observer as plain member, expect denial. (b) observer promoted to operator in Realm settings (H), call `getRealm` and `removePlayerFromRealm`. (c) owner token. (d) in-game `/kick` sent as a command from an operator observer | Record which paths work. Confirm REMOVE kicks a live player, what the player sees, and that the invite link still works for them afterward |
| S5a | Is the feed readable through the Realm's Xbox club? | Get `clubId` from the Realms API (try `getRealm` with the owner or operator credential, then the joined-Realms list and `getRealmFromInvite` for the member account). With the observer's Xbox token, call the club info and club feed endpoints from section 2.5. (H) Have the test account trigger Realm Events (join for the first time, mine diamonds, find a mushroom field if the test world allows), post one text story and one screenshot story, then read the feed again | Feed items appear that match what the in-game Realms Stories feed shows, for each of: Realm Events, a text post, a screenshot post. Save raw JSON samples of every type to `test/fixtures/` |
| S5b | If not, where does the data live? | (H) One-off capture, a few minutes of play. Run Minecraft Bedrock on Howard's Windows PC with an HTTPS inspection tool, open Realms Stories, and note the hostnames, paths and auth header type it uses. The PC does not need to stay on, because this is a one-off session and not part of the running bot. mitmproxy has a local capture mode for Windows apps. [Reported by source: mitmproxy.org, Windows support from version 10.2] Microsoft's Fiddler guide for GDK games lists loopback exemptions for game packages. [Reported by source: Microsoft Learn] Whether the game accepts a custom certificate authority or pins its certificates is [Unverified]. If the PC alone does not work, the homelab ThinkServer can host the proxy while the PC points at it. Howard would rather not use the homelab, so it is a fallback only. [Reported in chat] Do not store tokens | A documented endpoint, auth type and response shape, and a note on whether it needs the owner's or a member's game token |
| S5c | Can items be classified and deduped? | From the fixtures, record how first-join, diamond and other milestone items are identified (a type field, or text only) and what makes an item's id stable | A rule that maps each item to a `kind` and a stable unique id |
| S5d | Can screenshots be fetched safely? | From the S5a fixtures, record the image host names, whether the image URL works with the observer's token or with no token, whether the URL expires, the content types and sizes seen, and what a post looks like when its description is empty | A host allowlist for `FEED_IMAGE_HOST_ALLOWLIST`, a fetch method, and a note on URL lifetime. If URLs expire, the bot must download and re-upload and not link |
| S6 | Does the REST read path work on Realms Pro? (This also decides whether Mode B is possible.) | With whichever credential S4 approves, call `getRealm`. Record `maxPlayers`, the `players` array shape, `online` values, whether names are empty | The call succeeds and the shape is documented |
| S7 | (Mode A) Slot cost | Compare the Realm's online count with and without the observer connected | Documented: bot uses 1 slot or 0 |

**Decision gate after the spike.** Howard picks the credential model (D7), the run mode (D13), which feed kinds to post (D6), and the moderation defaults (D12).
- If S1 fails because no free account can join, the fallback is buying Minecraft for the bot account or reconsidering the build.
- If S1 fails because no library backend can join a NetherNet Realm, run in Mode B. Mode B needs a credential that can read the player list (S4, S6). If that also fails, R1 and R2 cannot be built on this stack and the build should be reconsidered. [Inference]
- If S5a and S5b both fail, F3 cannot be built from outside the game. The fallback is a smaller feature: first-time joins generated by the bot itself from `roster_seen` (a player whose XUID it has never seen), with the table seeded silently from the Realm's member list first. Diamonds, other milestones, member posts and screenshots would not be available, because the bot cannot generate them. [Inference]
- Each feed kind is judged on its own. If Realm Events can be read but posts cannot (or the reverse), ship what works and set `FEED_KINDS` to match. [Inference]

---

## 5. Features

### 5.1 F1: join announcements (R1)

- **Source:** player-list "add" and "remove" records from the observer. [Verified in package, fields] In Mode B, the difference between two REST player lists replaces them. Howard asked for the post to appear as soon as a player joins. [Reported in chat] Mode A latency is measured in S2. Mode B latency is one poll interval.
- **Baseline snapshot:** records received before the observer finishes spawning, and the full list after every reconnect, seed the in-memory roster silently. Nothing is announced from a baseline. The exact event boundary is set by S2.
- **Ignore:** the observer's own XUID.
- **Quiet period:** a player who leaves and rejoins within `REJOIN_QUIET_SECONDS` (default 120) is not announced again.
- **Batching:** joins are collected for `JOIN_BATCH_SECONDS` (default 3, set 0 to post each join at once), then posted as one message ("Name joined the Realm", "Name and Name joined the Realm", or "Name, Name and 3 others joined the Realm").
- **Format:** a compact embed in `MINECRAFT_CHANNEL_ID`, gamertag as plain text, footer with the online count. Use Discord display names only if D9 says so, and only as plain text.
- **No mentions, three layers:**
  1. Client option `allowedMentions: { parse: [] }`. [Verified in package: discord.js@14.28.1, `ClientOptions.allowedMentions` and `MessageMentionOptions.parse` accept an empty list]
  2. Every send call also passes `allowedMentions: { parse: [] }`.
  3. A formatter strips or escapes `@`, `<@`, `<#`, and `<@&` from any text that originates in Minecraft.
- **Leaves:** off by default (`ANNOUNCE_LEAVES=false`).
- **Unlinked players:** announced only while `ANNOUNCE_UNLINKED=true`. Set it true in phases 1 and 2, false once enforcement is on, so strangers are not named in the channel before they are removed. An unlinked player who links during the grace period is announced at that moment.

### 5.2 F2: remove joiners who are not in our Discord (R2)

**Linking (how a gamertag becomes "a Discord member")**

Primary flow (Mode A), chosen because it needs no Xbox profile lookup and resists impersonation: [Inference]
1. Member runs `/mc link gamertag:<their gamertag>` in Discord. The bot replies privately with a one-time code, valid `LINK_CODE_TTL_MINUTES` (default 10), bound to that Discord user and that claimed gamertag.
2. Member types the code in Realm chat.
3. The observer sees the chat packet. It accepts the code only if the sender matches the claimed gamertag (case-insensitive) and the sender's XUID comes from the packet's `xuid` or from the roster entry with that username. Then it stores the link, confirms in Discord, and posts a one-line confirmation in Realm chat.
4. Because the code is bound to a gamertag, another player who reads it in chat cannot reuse it. A friend sitting next to the member could still type it for them, which is accepted.

Fallbacks:
- `/mc assign user:@member player:<autocomplete from recent roster>` for staff. The roster comes from player-list records, so no Xbox lookup is needed.
- Optional later: Discord's linked Xbox connection through OAuth. [Unverified] details. Not in MVP.
- Mode B: there is no Realm chat to read, so `/mc link` records the claim and posts it to the staff log with Approve and Reject buttons. A staff member who knows the player approves it. This is weaker than the chat-code flow, because nothing proves the claimant owns that gamertag. [Inference]

**Join-time evaluation (in this order)**
1. XUID equals the observer's own: ignore.
2. XUID is in `exempt` (owner, staff, other bots): allow.
3. XUID is linked, and the linked Discord user is a member of any guild in `ALLOWED_GUILD_IDS`: allow. If the membership check cannot be completed (cache miss plus Discord API error or timeout), **allow and alert staff**. A Discord outage must not remove legitimate members.
4. Otherwise start a grace timer of `GRACE_SECONDS` (default 180). If `INGAME_NOTICE=true` (Mode A only), the observer posts one chat line telling the player to run `/mc link` in Discord and type the code, and that the Discord server is where to get it.
5. At the deadline, re-check rules 2 and 3. If still not allowed and still online, act according to `ENFORCEMENT_MODE`.

**Enforcement modes** (`ENFORCEMENT_MODE`): `off` (default), `dry-run` (logs "would remove" to the staff channel and the `actions` table, no REST call), `on`.

**Removal action:** call REMOVE for the XUID, record it, post to the staff log. Blocklist ban only after `BAN_AFTER_REMOVALS` removals of the same XUID within 24 hours (default 3, 0 disables). A first-time removed Discord member can then rejoin through the invite link and link properly. A successful link automatically unbans.

**Triggers besides join**
- `guildMemberRemove`: if the user is no longer in ANY allowed guild, delete the link and remove the XUID from the Realm. Controlled by `REMOVE_ON_LEAVE` (default true). This also covers kicks and bans from Discord.
- Daily reconcile at `RECONCILE_CRON` (default 03:30 server time) and on `/mc audit`: fetch the Realm member list (needs the S4/S6 credential), list members who are not linked. Report only unless `SWEEP_REMOVE=true`.

**Safety rails (all required)**
- Circuit breaker: more than `MAX_REMOVALS_PER_HOUR` (default 8) removals in 60 minutes switches mode to `dry-run`, alerts staff, and needs a human to re-enable.
- Mass-pending guard: if more than `MAX_PENDING_UNLINKED` (default 15) players are in grace at once, skip enforcement and alert. This protects against a lost database or a bad roster.
- Quiet start: no removals until the roster has been stable for `STARTUP_QUIET_SECONDS` (default 20) after every connect.
- Fail closed on its own data: if the SQLite file is missing or unreadable, enforcement does nothing and alerts.
- Never act on `exempt` XUIDs, the observer, or the Realm owner.

### 5.3 F3: Realm Feed to #minecraft (R3)

Goal: Realm Events (first joins, diamond finds, mushroom field discoveries and similar), member-written posts, and screenshots show up in #minecraft shortly after they show up in the in-game Realms Stories feed, with no mentions. Howard confirmed this scope on 2026-11-30. [Reported in chat]

**Kinds** (the `kind` of a feed item)
- `first_join`: the Realm's first-join event.
- `milestone`: any other Realm Event (diamonds, biome discoveries and so on). If S5c shows the event type can be read reliably, it is kept as a sub-field for the embed title.
- `member_post`: a text story written by a member.
- `screenshot`: a story with an image and an optional description.
- Comments and reactions are not posted (D6).

**Source.** One interface, `FeedSource.fetchSince(cursor) -> FeedItem[]`. The first implementation is the Xbox club feed poller, if S5a passes. If S5b finds a different endpoint, that becomes the implementation. The rest of F3 does not change.

```
FeedItem { id, at, xuid?, gamertag?, kind, text, imageUrl?, raw }
```

**Behavior (all kinds)**
- **Polling:** every `FEED_POLL_SECONDS` (default 60, minimum 30) with jitter, one request per poll, GET only. On HTTP 429 or 5xx, back off exponentially. After `FEED_ALERT_AFTER_FAILURES` (default 5) failures in a row, send one staff alert.
- **First run baseline:** the first successful poll marks existing items as seen and posts nothing, so old history is not dumped into the channel. `FEED_BACKFILL_COUNT` (default 0) posts that many recent items instead.
- **Dedupe:** item ids are stored in `feed_items_posted`. The id rule comes from S5c. Items are posted oldest first. A restart does not repost anything.
- **Which items:** `FEED_KINDS` is an allowlist, default `first_join,milestone,member_post,screenshot`. A kind the spike shows cannot be read is left out of the value.
- **No mentions:** the same three layers as F1, applied to every kind, including image descriptions.
- **Unknown shape:** an item with unexpected fields is logged raw to the staff channel once and skipped. It must not crash the poller.
- **Auth failure:** a rejected or expired token raises a staff alert and pauses the poller until the token is refreshed.
- **Read only:** nothing in `lib/feed/` may post, comment, join, or change club membership (check 5a in section 13).

**Realm Events (`first_join`, `milestone`)**
- **Format:** one compact embed per item, titled from `kind`, text taken from the item with Minecraft-origin text sanitized, gamertag as plain text. If many items arrive in one poll, group up to 5 per message. Footer "Realm Events".
- **Flood control:** `FEED_MAX_EVENTS_PER_HOUR` (default 30) applies to Realm Events only. Events over the cap in an hour are rolled into one "and N more Realm Events" line per poll, and are marked `summarized` in the table. Biome discoveries could be frequent in a new world, which is why the cap exists. [Inference]

**Member posts and screenshots (`member_post`, `screenshot`)**

Everything a member writes is untrusted input. Members can type anything and attach any image.
- **Author rule:** with `FEED_MEMBER_POSTS_REQUIRE_LINK=true` (default), an item is posted only if its author's XUID is linked to a Discord member in an allowed guild, or is exempt. Other items are logged to the staff channel as skipped (author, kind, time) and not posted. This relies on the feed item carrying the author's XUID, which is [Unverified] (S5a).
- **Text:** cut at `FEED_MAX_TEXT_CHARS` (default 500). Markdown characters are escaped so a post cannot create headings, hidden links or formatting. With `FEED_ALLOW_LINKS=false` (default), any URL or Discord invite becomes "[link removed]", and the message is sent with embeds suppressed.
- **Images:** the bot downloads the image and re-uploads it as a Discord attachment. It does not hot-link, because URL lifetime and access rules are [Unverified] (S5d), and re-uploading keeps the image visible after a URL expires. [Inference] The guards are in section 8, item 9. The uploaded file name is generated by the bot (random id plus an extension chosen from the file's magic bytes) and never taken from the post.
- **Format:** one embed per item: author gamertag as plain text, sanitized description, image attached. Footer "Realms Stories".
- **Optional staff review:** with `FEED_REVIEW_MEMBER_POSTS=true`, each member post and screenshot goes to the staff log with Approve and Reject buttons, and only approved items reach #minecraft. Default false, because Howard asked for them to be posted. [Reported in chat] Staff can also delete any bot message with normal Discord permissions.
- **Deleted posts:** the bot stores the Discord message id of each copy. A story deleted in the game is not removed from Discord in this build. Syncing deletions is a v1.1 option. Staff delete the Discord copy by hand.
- **Copies leave the Realm.** Realm members' text and images are copied into a Discord channel. Say so in the linking instructions (section 8, item 6).

**Overlap with F1.** A first-time joiner can produce two messages: the F1 join line and the feed's first-join event. The MVP accepts both (D11).

---

## 6. Slash commands

Registered per guild at boot. New `.env` values need a bot restart. [Reported in project: lesson from the Vice Verify Bot]

| Command | Who | What |
|---|---|---|
| `/mc link gamertag` | Any member | Start linking, returns a one-time code (ephemeral). In Mode B it files a claim for staff approval instead |
| `/mc unlink` | Any member | Delete own link and own stored data |
| `/mc online` | Any member | Who is on the Realm now. Plain names, no mentions |
| `/mc status` | Staff | Observer connected, uptime, roster size, enforcement mode, breaker state, last removal |
| `/mc enforcement mode` | Staff | `off`, `dry-run`, `on`. Logged |
| `/mc unlinked` | Staff | Recently seen players with no link, with last seen time |
| `/mc assign user player` | Staff | Link a Discord member to a roster player (autocomplete) |
| `/mc unban player` | Staff | Remove a blocklist entry |
| `/mc audit` | Staff | Run the reconcile now, report unlinked Realm members |
| `/mc feed` | Staff | Feed poller status: last poll time, last item id, failure count, enabled kinds, count of items skipped for unlinked authors |

Staff means `Manage Server` permission or a role in `STAFF_ROLE_IDS`.

---

## 7. Data model (SQLite)

- `links(discord_id PK, xuid UNIQUE, gamertag, linked_at, method, assigned_by)`
- `link_codes(code PK, discord_id, claimed_gamertag, expires_at, used_at)`
- `roster_seen(xuid PK, gamertag, platform, first_seen, last_seen)`
- `sessions(id PK, xuid, joined_at, left_at)`
- `actions(id PK, at, kind, xuid, gamertag, reason, actor, result)` where kind is `remove`, `ban`, `unban`, `dryrun_remove`, `mode_change`, `breaker_trip`
- `exempt(xuid PK, note)`
- `removal_counts(xuid, at)` for the ban threshold
- `feed_items_posted(id PK, kind, item_at, posted_at, author_xuid, discord_message_id, status)` where status is `posted`, `summarized`, `skipped_unlinked`, `pending_review`, `rejected`, or `skipped_media`
- `feed_state(key PK, value)` for the poll cursor and last success time

---

## 8. Security

1. **Two credentials, minimum power.** The observer is a dedicated bot Microsoft account, never Howard's personal account. Try operator for the observer before ever using the owner credential (S4). An operator token has a much smaller blast radius than an owner token. [Inference] If the owner credential is unavoidable, it is used only by the REST wrapper.
2. **REST wrapper allowlist.** `lib/realm/rest.js` exposes exactly four functions: `getRealm`, `removePlayer`, `banPlayer`, `unbanPlayer`. Nothing else from `prismarine-realms` is imported anywhere else in the codebase.
3. **Single call sites.** `removePlayerFromRealm` is called from exactly one place (`lib/core/enforcer.js`), and `banPlayerFromRealm` from exactly one place. This is the same grep-check pattern Howard uses for the purge's kick call. [Reported in project]
4. **Token storage.** The `prismarine-auth` cache and `.env` live outside any web root, mode 700 for the directory and 600 for files, never in git. First login is a one-time device-code flow run by Howard in a terminal (Claude Code cannot complete it). Logs never print tokens.
5. **Server path.** The existing Vice Verify Bot lives under `/home/joshhowa/public_html/`. [Reported in project] If that is a served document root, files there may be reachable by URL. I have not tested this. [Unverified] For this bot, use a directory outside `public_html` (suggested `/home/joshhowa/apps/vice-realm-bot/` with data in `/home/joshhowa/apps/vice-realm-bot-data/`). Howard confirms the path (input I5).
6. **Privacy.** The bot stores Discord ID, gamertag, and XUID. `/mc unlink` deletes the link row. Audit rows keep the XUID and gamertag for moderation history. Realm Events, posts and screenshots from the Realm are copied into Discord, so the linking instructions and the channel topic say so.
7. **Policy risk.** See section 2.6. Keep request volume low, no tight polling loops, one observer connection only.
8. **Xbox token scope.** The feed poller uses the observer's Xbox token for read-only GET calls. It never calls club post, chat, or membership endpoints. A grep check enforces this (section 13, check 5a).
9. **Member content and image fetching.** Stories posts and screenshots are written by other people, so treat them as hostile. `lib/feed/media.js` is the only code that downloads images. It allows https only. It allows only hosts in `FEED_IMAGE_HOST_ALLOWLIST` (filled from S5d) and refuses a redirect to any other host. It sends the Xbox token only to a host that S5d shows needs it. It stops reading at `FEED_MAX_IMAGE_BYTES` (default 8000000, chosen to sit under a typical Discord upload limit, which is [Unverified] for this server) and times out after 15 seconds. It accepts only PNG and JPEG, judged by the file's magic bytes and not the declared content type. It does not decode, resize or convert the image, so no image library is loaded. It names the uploaded file itself. It never logs a URL that carries a signature. An image that fails any check is skipped and logged, and the text part is still posted if there is any.

---

## 9. Operations

- **Process:** PM2 app `vice-realm-bot`, `pm2 save` for startup persistence. [Matches Vice Verify Bot, Reported in project]
- **Deploy:** GitHub Actions with `appleboy/ssh-action`, `script_stop: true`, `npm ci`. Confirm the workflow's target path equals the real live path before the first deploy, because a wrong path caused a weeks-long silent failure on the Vice Verify Bot. [Reported in project]
- **Node version and WebRTC backend:** `bedrock-protocol@3.61.0` and `nethernet@1.1.2` both declare Node 24 or newer. [Verified in package] Node's version on the server is [Unverified], so check `node -v` first. If it is older, running Node 24 for this bot only, beside the Verify Bot's Node, is a hosting question to settle before S1. [Inference] Start with the default `werift` backend (pure JavaScript, nothing to compile). `wrtc` needs a native build, and the server's `/tmp` is noexec, which broke a pyenv install and was solved with `TMPDIR=~/tmp`. [Reported in project] Whether that affects npm native builds here is [Inference]. Set `engines` in `package.json` to match.
- **Reconnects:** exponential backoff from 5 seconds to 5 minutes with jitter. Each reconnect calls the Realm lookup again, so address changes are picked up. [Inference, based on how the `realms` option fetches the address] The library bounds signalling setup per attempt with `nethernet.signallingConnectTimeout` (default 15000 ms). [Verified in package: bedrock-protocol@3.61.0, docs/API.md]
- **Staff alerts** (private channel `STAFF_LOG_CHANNEL_ID`): auth failure or refresh failure, observer down more than 5 minutes, feed polling failing repeatedly or returning an unknown shape, breaker trip, enforcement mode changes, every removal and ban, fail-open events.
- **Discord setup:** Server Members privileged intent is required for membership checks. No Message Content intent is needed. Bot permissions in #minecraft: View Channel, Send Messages, Embed Links.

---

## 10. Config (`.env`, names only)

```
DISCORD_TOKEN=            DISCORD_CLIENT_ID=
ALLOWED_GUILD_IDS=        MINECRAFT_CHANNEL_ID=
STAFF_LOG_CHANNEL_ID=     STAFF_ROLE_IDS=
REALM_ID=                 REALM_INVITE_CODE=
OBSERVER_AUTH_DIR=        OWNER_AUTH_DIR=            # owner dir only if S4 requires it
BOT_MODE=observer         # observer (Mode A) | rest (Mode B)
WEBRTC_BACKEND=auto       # werift | wrtc | auto
ROSTER_POLL_SECONDS=30    # Mode B only
ENFORCEMENT_MODE=off      # off | dry-run | on
GRACE_SECONDS=180         INGAME_NOTICE=true
BAN_AFTER_REMOVALS=3      REMOVE_ON_LEAVE=true       SWEEP_REMOVE=false
MAX_REMOVALS_PER_HOUR=8   MAX_PENDING_UNLINKED=15    STARTUP_QUIET_SECONDS=20
REJOIN_QUIET_SECONDS=120  JOIN_BATCH_SECONDS=3
ANNOUNCE_LEAVES=false     ANNOUNCE_UNLINKED=true
FEED_POLL_SECONDS=60      FEED_KINDS=first_join,milestone,member_post,screenshot
FEED_BACKFILL_COUNT=0     FEED_ALERT_AFTER_FAILURES=5
FEED_SOURCE=              # club-feed, or the endpoint found in S5b
FEED_MAX_EVENTS_PER_HOUR=30
FEED_MEMBER_POSTS_REQUIRE_LINK=true   FEED_REVIEW_MEMBER_POSTS=false
FEED_ALLOW_LINKS=false    FEED_MAX_TEXT_CHARS=500
FEED_MAX_IMAGE_BYTES=8000000
FEED_IMAGE_HOST_ALLOWLIST=   # filled from S5d
LINK_CODE_TTL_MINUTES=10  RECONCILE_CRON=30 3 * * *
DB_PATH=
```

---

## 11. Decisions and defaults

| ID | Decision | Default in this spec |
|---|---|---|
| D1 | Bot name and repo name | "Vice Realm Bot", repo created by Howard |
| D2 | Which Discord servers count as "our Discord" | Vice Gamers and Vice Creators both. [Inference] The Realm link is shared manually to Creators. [Reported in project] |
| D3 | Linking method | Gamertag claim plus chat code, with staff assign as fallback |
| D4 | Grace period before removal | 180 seconds with an in-game notice |
| D5 | Removal versus ban | Remove first, ban after 3 removals in 24 hours, auto-unban on link |
| D6 | Which feed items to post | Realm Events, member-written text posts, and screenshots. Comments and reactions are skipped. Howard confirmed this scope on 2026-11-30. [Reported in chat] Each kind is enabled only if the spike shows it can be read |
| D7 | Credential model | Operator observer first, owner credential only if S4 demands it |
| D8 | Rollout for existing Realm members | Observe, announce a linking campaign in Discord, run dry-run for a set period, then enforce |
| D9 | Announcement style | Joins only, gamertag only, no Discord names |
| D10 | Which v1.1 features to add (section 2.7) | None until MVP is verified |
| D11 | Duplicate message for a first-time joiner (F1 join line plus the feed's first-join event) | Accept both in the MVP |
| D12 | Moderation defaults for member posts and screenshots | Post directly, but only for linked authors, text capped at 500 characters, links removed, images re-uploaded after the safety checks, no staff review step. Turning review on is one setting (`FEED_REVIEW_MEMBER_POSTS`) |
| D13 | Mode A or Mode B | Mode A (in-game observer) if S1 passes. Mode B (REST polling) if S1 fails and S4 and S6 pass |
| D14 | Join announcement timing | Within about 3 seconds of the roster record in Mode A, and within one poll interval in Mode B. Howard asked for something to post "as soon as a user joins the realm". [Reported in chat] I read that as the join announcement (R1). [Inference] |

---

## 12. Inputs needed from Howard

- I1. Create the Discord application, enable the Server Members intent, invite the bot to the allowed server(s).
- I2. IDs: #minecraft channel, private staff log channel, staff role(s).
- I3. A dedicated Microsoft account for the observer, and a second test account (an alt or a willing member) for the spike. (H)
- I4. Promote the observer to operator in Realm settings for S4(b). Join, leave, chat, and trigger Realm Events (first join, mining diamonds), a text story and a screenshot story with the test account during S2, S3, S5. (H)
- I5. Server path decision (section 8, item 5) and the Node version on the server. The Realm library needs Node 24 or newer (section 9).
- I6. Answered on 2026-11-30: Realm Events is on, and Howard has seen diamond finds and mushroom field discoveries. [Reported in chat] Still needed (H): any other event types he sees, so the fixtures can be checked against them.
- I7. Answered on 2026-11-30: a Windows PC is available for the S5b capture but is not always on. [Reported in chat] That is enough, because the capture is one-off. The homelab ThinkServer is a fallback proxy host only, and Howard would rather not use it. [Reported in chat]
- I8. Confirm the moderation defaults (D12) and my reading of "as soon as a user joins" as the join announcement (D14).

---

## 13. Acceptance checks

Run from the repo root.

**Safety**
1. `grep -rn "removePlayerFromRealm" lib/` shows exactly one call site, in `lib/core/enforcer.js`. Same for `banPlayerFromRealm`.
2. `grep -rn "deleteRealm\|resetRealm\|changeRealmState\|opRealmPlayer\|deopRealmPlayer" lib/` returns nothing.
3. `grep -rn "allowedMentions" lib/ index.js` shows the client-level setting and the per-send setting. A unit test formats messages from hostile input (`@everyone`, `<@123>`, `<@&456>`) and asserts none of those strings survive.
4. With `ENFORCEMENT_MODE=dry-run`, a test run produces `dryrun_remove` rows and zero REST removal calls.
5. A test that kills the SQLite file shows enforcement does nothing and alerts.
5a. `grep -rn -E "post\(|method: '(POST|PUT|DELETE)'" lib/feed/` returns nothing. The feed poller is read only.
5b. The HTTP client calls that download images appear only in `lib/feed/media.js`. List the matches for the client in use and confirm.

**Behavior (unit tests using the recorded fixtures from the spike)**
6. Baseline snapshot after connect and after reconnect announces nobody.
7. Rejoin inside the quiet period is not announced twice. A batch of 3 joins produces one message.
8. Linking: correct code from the claimed gamertag links. Same code from a different gamertag is rejected. Expired code is rejected. Code reuse is rejected.
9. Grace timer: link inside the window cancels removal. No link triggers removal at the deadline.
10. Discord API failure during the membership check allows the player and alerts staff.
11. `guildMemberRemove` for the last allowed guild removes the link and the player.
12. Breaker: 9 simulated removals in an hour trips to `dry-run` and alerts.
13. Mass-pending guard: 16 simultaneous unlinked players skips enforcement.

**Feed (unit tests with the fixtures from S5)**
13a. The first poll posts nothing and stores the existing item ids.
13b. The same item seen twice posts once, including after a restart.
13c. An unknown or malformed item is logged and skipped, with no crash.
13d. Hostile text (`@everyone`, `<@123>`, `<@&456>`) inside an item does not survive formatting.
13e. Five poll failures in a row raise one staff alert, not five.
13f. A member post from an unlinked author is skipped, logged to the staff channel, and not posted.
13g. Member text over 500 characters is cut. URLs and Discord invites become "[link removed]". Markdown in the post cannot create headings, mentions or hidden links.
13h. Image checks: wrong magic bytes, a body past the size cap (stream cut at the cap), a redirect to a non-allowlisted host, and a non-image content type are each skipped and logged, and the text is still posted.
13i. More than 30 Realm Events in an hour produce one summary line per poll, not a flood.
13j. With `FEED_REVIEW_MEMBER_POSTS=true`, nothing from a member reaches #minecraft until a staff member approves it.
13k. Mode B: a baseline poll posts nothing, and a second poll with one new player posts one join message.

**Manual (with the test account)**
14. Join, leave, rejoin, and a Realm restart produce the right announcements and no flood.
15. Unlinked test account is removed at the deadline, can rejoin by link, links, and stays.
16. Observer process killed and restarted: reconnects, silent baseline, no duplicate announcements.
17. Auth token expiry produces a staff alert instead of a crash loop.
17a. The test account joins for the first time and mines diamonds. Both appear in #minecraft within two poll intervals, with no mentions.
17b. The test account posts a text story and a screenshot story. Both appear in #minecraft within two poll intervals, the image is re-uploaded, and there are no mentions and no live links.

---

## 14. Rollout and completion

1. **Phase 0:** spike, findings file, decisions D6 and D7.
2. **Phase 1:** observer (Mode A) or REST polling (Mode B) plus F1 live, `ENFORCEMENT_MODE=off`, `ANNOUNCE_UNLINKED=true`.
3. **Phase 2:** linking commands live. Linking campaign in Discord. `dry-run` for the agreed period. Review the "would remove" log.
4. **Phase 3:** `ENFORCEMENT_MODE=on`, `ANNOUNCE_UNLINKED=false`.
5. **Phase 4a:** F3 for Realm Events, per the S5 result.
6. **Phase 4b:** member posts and screenshots, after D12 is confirmed and the image checks (13h) pass.
7. **Completion:** after Howard confirms the bot works in production, draft a reference document for project memory, with the verified behavior, the final config, the credential model, and the incident lessons.

**Out of scope for this build:** comments and reactions on Stories, syncing deleted Stories posts to Discord (a v1.1 option), posting from Discord back into Realms Stories, two-way chat relay, death and skin events, leaderboards and graphs, Tebex, anti-cheat, alt detection, moving config into the Vicers API.

---

## 15. Sources

- minecraft.net, "Introducing Realms Pro", and the Realms Pro store page
- gamertagmythras.com, Realms Pro guide
- wiki.vg/Bedrock_Realms (community-maintained, flagged inaccurate-possible)
- minecraft.net, "Discover Realms Stories" and "Realms Plus upgrades"; feedbackppe.minecraft.net Realms Stories post; Minecraft help article on Realm Events
- Minecraft help article "Share Screenshots on Minecraft Realms Stories"; sportskeeda.com Realms Stories explainer; Mojang Bedrock 26.60 changelog and preview notes
- doomhosting.com and space-node.net posts on Bedrock 26.60 and NetherNet
- GitHub: PrismarineJS/bedrock-protocol issue #832 and pull requests #774, #816, #820; bedrock-tool/bedrocktool issue #356; Kas-tle/ProxyPass README
- mitmproxy.org post on local capture for Windows; Microsoft Learn, "Fiddler with GDK on PC"
- feedback.minecraft.net post on server-net for Realms
- jaylydev.github.io Script API platform tables
- curseforge.com page for ServerTransfer
- Windows Central and Windows Report articles on Realms Clubs; GitHub README for yuisekintv/MinecraftRealmsDiscordBot
- Bot listing pages: Realms Playerlist Bot (top.gg, rpl.astrea.cc, GitHub), Realm Bot (GitHub docs, discordbotlist.com), Realms+ (discordbotlist.com, gitbook docs), FairplayX (mcpedl.com)
- Installed package code read in a scratch folder: bedrock-protocol@3.59.0 and @3.61.0, nethernet@1.1.2, prismarine-realms@1.6.0, prismarine-auth@3.1.1, minecraft-data@3.119.0, discord.js@14.28.1, plus app-xbox-live (source read only, not used as a dependency)
- Project docs: `claude/vicegamers-minecraft-page-redesign-spec.md`, `vicers-ecosystem-technical-reference.md`, `vicers-ecosystem-update-2026-10-10.md`
