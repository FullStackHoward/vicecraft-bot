# Phase 0 spike findings

Fill this in as the spike runs. S3 (chat) and S4 (removal) were dropped on 2026-12-02 along with player removal and account linking. Raw samples live in `test/fixtures/`; redacted logs in `spike/out/` (not committed). Spec reference: section 4 of `vice-realm-bot-spec.md`.

Run details: date ______  Node version ______  host (prod server / dev PC) ______  bedrock-protocol 3.61.0  protocol version negotiated ______

## S1: Can a bot client join and stay over NetherNet?
Question: Does a free secondary account join the Realm with `realms.realmInvite` on `bedrock-protocol@3.61.0`, and stay 30 minutes, including after a network cut?
Backend that worked (werift / wrtc / auto): 
Minecraft ownership required: 
Used a player slot (see S7): 
Join ms / spawn ms: 
Memory (first and last rss, heap): 
Reconnect after network cut: 
Result:
Evidence (fixture file): `spike/out/s1-join-*.jsonl` (not committed); paste the summary block here.
Decision impact:

## S2: Does the roster include gamertag and XUID for other players? (Mode A)
Question: Is `xbox_user_id` filled in `player_list` add records for other players? What is the join latency, the `build_platform` values, and the exact order of events at connect?
Result:
Evidence (fixture file): `test/fixtures/realm/player_list-add.json`, `player_list-remove.json`, `connect-order.json`
Baseline boundary (which records arrive before `start_game` / `spawn`):
Decision impact:

## S5a: Is the feed readable through the Realm's Xbox club?
Question: Does the Realm have a `clubId`, and do the clubhub and avty endpoints return Realm Events, text posts and screenshot posts for the observer's token?
Run: 2026-12-03, prod server, `node spike/s5a-club-feed.js --as owner --feed-as observer --items 20`.
clubId found via: `getRealm` as owner. The observer's `getRealm` returns the same `clubId` (S6).
clubhub HTTP status / contract version: 200 / 2, about 750 ms. Club keys include `name`, `ownerXuid`, `membersCount`, `clubPresenceCount`, `roster` and `settings`.
feed HTTP status / contract version: 200 / 13, about 240 ms, read with the **observer's** Xbox token. The body is `{ numItems, activityItems, pollingToken, pollingIntervalSeconds, contToken }`. The server suggests `pollingIntervalSeconds: "900"` (a string), and `contToken` is there for paging.
Kinds seen: **Realm Events only.** There were 7 items going back to the Realm's creation on 2026-11-14, and no member text posts or screenshots.
- Every item has `activityItemType: "TextPost"` and `contentType: "System"`.
- The text is always the same English sentence, "There was a Realm Event. Check out the Story Feed in Minecraft to see what happened.", followed by an **event code** as the last word. `itemText`, `description` and `ugcCaption` are identical, and `shortDescription` is always "said this".
- Event codes seen: `RealmCreated`, `NewMember` (2), `FirstAbandonedMineshaftFound`, `FirstMushroomFieldFound` (2), `FirstDiamondFound`. The same code can appear more than once.
- Each item has an author: `userXuid`, and `authorInfo` with `modernGamertag`, `name`, `imageUrl` and `authorType: "User"`. **The author is not always the player the event is about.** The `NewMember` posted when the observer account joined on 2026-12-03 has the Realm owner as its author. Use the author only as "reported by", or leave the player out.
- `postContentLocators` is one `{ locatorType: "MinecraftContent", locatorUri: <GUID> }` per item. The real Story (its details and any picture) lives in Minecraft's own Stories service, which this feed doesn't return.
- The only URLs are `authorInfo.imageUrl` (the gamer picture) and `timeline.timelineImage` (the club picture). Both are on `images-eds-ssl.xboxlive.com`, with `url` and `format` query parameters.
Result: **Partly works.** The club feed is readable with the observer's token and gives Realm Events: event type, time, and a reporting player. It gave no member posts or screenshots. Either there were none, or they aren't mirrored to the club feed. Checking that needs a test post in Realms Stories followed by a rerun of S5a; if the post doesn't appear, S5b is needed for those kinds.
**Rerun with a screenshot post (2026-12-03, 21:05 UTC).** Howard posted a screenshot with a short caption to the Realm's Story Feed in Minecraft, then S5a ran again. The first capture is kept in `test/fixtures/feed-run1/`.
- The feed had 8 items, one new. The new item is the post, but **only its caption came through: there was no image.**
- The post is also `activityItemType: "TextPost"`, `contentType: "System"` and `hasUgc: true`, exactly like a Realm Event. Its `itemText`, `description` and `ugcCaption` are the caption, and `shortDescription` is "said this".
- It is credited to the account that posted it (one sample).
- It has **no `postContentLocators`**, and no image URL anywhere; the only URLs are the gamer picture and the club picture. So a post can be told from a Realm Event only by having no locator and no Realm Event sentence. The only id it has is `feedItemId`.
- The live bot (club-feed) skipped it and logged its shape to staff, once per restart, because it has no locator to dedupe on. Since the feed stays on Realm Events only, the bot now skips these posts quietly: a System `TextPost` with no locator and no Realm Event sentence.

Evidence (fixture file): `test/fixtures/feed/clubhub.json`, `feed-page1.json`, `item-textpost.json`, `summary.json` (rerun); `test/fixtures/feed-run1/` (first run)
Decision impact: `club-feed` can be built for the `first_join` and `milestone` kinds. Map the event code to a sentence the bot writes itself; never repost Xbox's text. **Screenshots are not available from the club feed** (rerun above); they would need S5b (Minecraft's own Stories service). A member post's caption is there, but without its picture. Poll every 5–15 minutes, not every 60 seconds (the server suggests 900 s).

## S5b: If not, where does the data live?
Question: Which hostnames, paths and auth header type does Realms Stories use, and does it need the owner's or a member's game token? (No tokens recorded here.)
Result:
Evidence (fixture file): 
Decision impact:

## S5c: Can items be classified and deduped?
Question: How are first-join, diamond and other milestone items identified (a type field, or text only), and what makes an item id stable?
Rule (item -> `kind`), from the S5a sample: `contentType == "System"` and `activityItemType == "TextPost"` means a Realm Event. The event code is the last word of `itemText` (`/\b([A-Z][A-Za-z]+)$/`).
- `NewMember` → `first_join`.
- `First*Found` → `milestone`.
- `RealmCreated` → skip.
- Unknown codes → `milestone` with a generic sentence, plus a staff log note so the mapping can be extended.

Stable unique id field: `postContentLocators[0].locatorUri` (a GUID, different for every item, including repeated event codes). `feedItemId` probably works too, but the spike's redactor blanks most of it in the saved fixtures (`<long-blob-redacted>`), so the bot can't be tested against it.
Result: Partial. It covers Realm Events only, since no member posts or screenshots were seen.
Evidence (fixture file): `test/fixtures/feed/feed-page1.json`
Decision impact: enough to build Realm Events. Repeat this for posts and screenshots if they show up.

## S5d: Can screenshots be fetched safely?
Question: Which image hosts appear, does the URL work with the observer's token or with no token, does it expire, which content types and sizes are seen, and what does a post look like with an empty description?
Not testable from the club feed (2026-12-03): the S5a rerun showed that a screenshot post reaches the club feed as its caption only, with no image URL. The only image URLs were gamer pictures and the club picture, on `images-eds-ssl.xboxlive.com`.
Hosts: 
Token needed: 
URL lifetime: 
Content types / sizes: 
Empty-description shape: 
Result:
Evidence (fixture file): 
Decision impact:

## S6: Does the REST read path work on Realms Pro?
Question: Which account can read the player list with `getRealm`: the observer as a plain member, the observer as operator, or only the owner? What are `maxPlayers`, the `players` entry shape, the `online` values, and are names empty?
Result (2026-12-03, prod server, Node 24.23.0, run `--as observer` with one test player online): **passes for the observer as a plain member.** No operator rights were needed.
- `maxPlayers` is 50. `players` is an array holding every Realm member (4 at the time), not only the ones online. The owner and the observer account are both in it.
- Each entry has these keys: `uuid`, `name`, `operator`, `accepted`, `online`, `permission`, `stories`, `lastLogin`, `role`.
  - `uuid` is a 16-digit string: the XUID.
  - `online` is a real boolean. The test player was `true`; everyone else, including the observer (not connected in-game), was `false`.
  - `permission` is `MEMBER` or `OPERATOR`, and `role` is `Player` or `Owner`. The owner entry is `OPERATOR` / `Owner`.
  - `lastLogin` is a number, and `stories` is a boolean.
- **`name` is `null` for every entry.** The bot can't get gamertags from this call.
- At the Realm level, `owner` (the owner's name) is missing, but `ownerUUID` (the owner's XUID) is set. `clubId` is set (needed for S5a).

Evidence (fixture file): `test/fixtures/realm/getRealm.json`
Decision impact (also decides whether Mode B is possible): Mode B is possible with `REST_CREDENTIAL=observer`. But with names null, join announcements would say "Someone", the player list would say "Unknown", and `/mc lastseen` and `/mc playtime` couldn't match a gamertag. Mode B needs an XUID-to-gamertag lookup before it is useful (see S6b).

More from repeated runs, same day:
- `lastLogin` is in **seconds**, not milliseconds. For a connected player it keeps moving forward, to within seconds of each request, so it acts as a heartbeat. Offline players keep their real last-join time.
- The order of `players` changes between responses. Match players by `uuid`, never by position.

## S6b: Can the observer turn XUIDs into gamertags? (Mode B)
Question: S6 returns `name: null`. Can the observer's Xbox token look up gamertags for the Realm's XUIDs?
Script: `node spike/s6b-gamertags.js --as observer` (read-only: one `getRealm`, one profile lookup).
Result (2026-12-03, prod server): **works.**
- Request: `POST https://profile.xboxlive.com/users/batch/profile/settings` with headers `Authorization: XBL3.0 x=<userHash>;<XSTS>` (from `getXboxToken('http://xboxlive.com')`) and `x-xbl-contract-version: 2`. Body: `{ userIds: [<xuid>, ...], settings: ["Gamertag", "ModernGamertag", "ModernGamertagSuffix", "UniqueModernGamertag"] }`.
- Response: HTTP 200 in about 290 ms for 4 XUIDs, as `{ profileUsers: [{ id, hostId, settings: [{ id, value }], isSponsoredUser }] }`.
  - All 4 XUIDs came back. Each `id` is the XUID as a string, matching the request.
  - `Gamertag` was set for all 4, and `ModernGamertag` was the same as `Gamertag` for all 4.
  - No rate-limit headers were returned.
- The observer reading its own Realm's members is enough; no operator rights were needed.

Evidence (fixture file): `test/fixtures/xbox/profile-settings.json`
Decision impact: Mode B can show real gamertags. The bot should look up XUIDs it hasn't seen (or hasn't refreshed in a while), in batches, and cache the gamertag in `roster_seen`. A failed lookup must not block the join announcement; fall back to the last cached name.

## S7: Slot cost (Mode A)
Question: Compare the Realm's online count with and without the observer connected. Does the bot use 1 slot or 0?
Online before / with the bot: 
Result:
Evidence (fixture file): `s7_count` lines in `spike/out/s2s3-observe-*.jsonl`
Decision impact:

## Decision gate
- D6 (which feed kinds to post; sets `FEED_KINDS`): 
- REST_CREDENTIAL (Mode B only; observer or owner, and whether the observer must be an operator): `observer`, as a plain member, with no operator rights needed (S6, 2026-12-03).
- D13 (run mode: A = in-game observer, B = REST only): 
- `FEED_IMAGE_HOST_ALLOWLIST` value: 

Fallbacks triggered (see spec section 4 decision gate):
