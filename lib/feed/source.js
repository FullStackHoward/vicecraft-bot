'use strict'

// Where Realm Feed items come from (spec 5.3 "Source"). Read only: nothing
// under lib/feed/ may post, comment, join or change club membership
// (acceptance check 5a).
//
// Interface:
//   fetchSince(cursor) -> Promise<{ items: FeedItem[], cursor }>
//   authHeader()       -> Promise<string>   (only if images need the token, S5d)
//
// The concrete source is chosen by FEED_SOURCE. Empty means the feed is off.
//   club-feed: Realm Events (first joins, milestones) from the Realm's Xbox
//              club feed, read with the observer's token (spike S5a). No member
//              posts or screenshots were seen there, so none are produced.

const { FeedAuthError } = require('../core/feed')
const { createClubFeedSource } = require('./clubFeed')

// deps: { authflow (observer), getClubId: async () => clubId, onUnknownCode }
function createFeedSource (cfg, deps = {}) {
  switch (cfg.feedSource) {
    case '':
      return null
    case 'club-feed':
      if (!deps.authflow || !deps.getClubId) throw new Error('FEED_SOURCE=club-feed needs the observer sign-in and REALM_ID')
      return createClubFeedSource(deps)
    default:
      throw new Error(`Unknown FEED_SOURCE "${cfg.feedSource}"`)
  }
}

module.exports = { createFeedSource, FeedAuthError }
