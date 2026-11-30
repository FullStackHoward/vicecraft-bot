# Phase 0 spike findings

Fill this in as the spike runs. Raw samples live in `test/fixtures/`; redacted logs in `spike/out/` (not committed). Spec reference: section 4 of `vice-realm-bot-spec.md`.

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

## S3: Does chat expose a trustworthy sender? (Mode A)
Question: Is `xuid` filled in `text` packets, or does `source_name` match the roster username? Do join, leave and death messages arrive as `text` packets? Did the bot's own `--say` line appear?
Result:
Evidence (fixture file): `test/fixtures/realm/text-chat.json` (and `text-<type>.json`)
Decision impact:

## S4: Who can remove a player?
Question: Which of these work: (a) observer as plain member, (b) observer as operator, (c) owner token, (d) in-game `/kick` by an operator observer? Does REMOVE kick a live player, what does the player see, and does the invite link still work afterward?
(a) member: HTTP status / body: 
(b) operator: 
(c) owner: 
(d) /kick: 
Player experience and invite-link-after-removal: 
Result:
Evidence (fixture file): `spike/out/s4-remove-*.jsonl` (not committed); paste status lines here.
Decision impact:

## S5a: Is the feed readable through the Realm's Xbox club?
Question: Does the Realm have a `clubId`, and do the clubhub and avty endpoints return Realm Events, text posts and screenshot posts for the observer's token?
clubId found via: 
clubhub HTTP status / contract version: 
feed HTTP status / contract version: 
Kinds seen (Realm Events, text post, screenshot post): 
Result:
Evidence (fixture file): `test/fixtures/feed/clubhub.json`, `feed-page1.json`, `item-*.json`, `summary.json`
Decision impact:

## S5b: If not, where does the data live?
Question: Which hostnames, paths and auth header type does Realms Stories use, and does it need the owner's or a member's game token? (No tokens recorded here.)
Result:
Evidence (fixture file): 
Decision impact:

## S5c: Can items be classified and deduped?
Question: How are first-join, diamond and other milestone items identified (a type field, or text only), and what makes an item id stable?
Rule (item -> `kind`):
Stable unique id field:
Result:
Evidence (fixture file): 
Decision impact:

## S5d: Can screenshots be fetched safely?
Question: Which image hosts appear, does the URL work with the observer's token or with no token, does it expire, which content types and sizes are seen, and what does a post look like with an empty description?
Hosts: 
Token needed: 
URL lifetime: 
Content types / sizes: 
Empty-description shape: 
Result:
Evidence (fixture file): 
Decision impact:

## S6: Does the REST read path work on Realms Pro?
Question: Does `getRealm` succeed with an approved credential? What are `maxPlayers`, the `players` entry shape, the `online` values, and are names empty?
Result:
Evidence (fixture file): `test/fixtures/realm/getRealm.json`
Decision impact (also decides whether Mode B is possible):

## S7: Slot cost (Mode A)
Question: Compare the Realm's online count with and without the observer connected. Does the bot use 1 slot or 0?
Online before / with the bot: 
Result:
Evidence (fixture file): `s7_count` lines in `spike/out/s2s3-observe-*.jsonl`
Decision impact:

## Decision gate
- D6 (which feed kinds to post; sets `FEED_KINDS`): 
- D7 (credential model: observer only, observer as operator, or owner via REST wrapper): 
- D12 (moderation defaults): 
- D13 (run mode: A = in-game observer, B = REST only): 
- `FEED_IMAGE_HOST_ALLOWLIST` value: 

Fallbacks triggered (see spec section 4 decision gate):
