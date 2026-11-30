'use strict'

// Where Realm Feed items come from (spec 5.3 "Source"). Read only: nothing
// under lib/feed/ may post, comment, join or change club membership
// (acceptance check 5a).
//
// Interface:
//   fetchSince(cursor) -> Promise<{ items: FeedItem[], cursor }>
//   authHeader()       -> Promise<string>   (only if images need the token, S5d)
//
// The concrete source is chosen by FEED_SOURCE once spike S5a/S5b says where
// Realm Events, posts and screenshots live. Until then the feed is off.

const { FeedAuthError } = require('../core/feed')

function createFeedSource (cfg) {
  switch (cfg.feedSource) {
    case '':
      return null
    case 'club-feed':
      // Candidate from spec 2.5: GET avty.xboxlive.com/clubs/clubId(<id>)/activity/feed
      // with the observer's Xbox token. Item mapping (kind, stable id, author
      // xuid, image URL) comes from the S5a fixtures in test/fixtures/feed/.
      throw new Error('FEED_SOURCE=club-feed is not implemented yet: it needs the spike S5a fixtures. Leave FEED_SOURCE empty for now.')
    default:
      throw new Error(`Unknown FEED_SOURCE "${cfg.feedSource}"`)
  }
}

module.exports = { createFeedSource, FeedAuthError }
