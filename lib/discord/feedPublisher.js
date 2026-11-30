'use strict'

// Renders Realm Feed items into #minecraft (spec 5.3). Everything from the
// feed is untrusted: text goes through sanitizeMemberText, names through
// sanitizeName, and every send carries NO_MENTIONS.

const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js')
const { sanitizeName, sanitizeMemberText, NO_MENTIONS } = require('./format')

const EVENT_COLOR = 0xd4a72c
const POST_COLOR = 0x3c8fd4

function eventTitle (item) {
  if (item.kind === 'first_join') return 'First time on the Realm'
  return item.milestone ? sanitizeName(item.milestone, 80) : 'Realm Event'
}

function createFeedPublisher ({ cfg, getChannel, staff }) {
  const textOpts = { maxChars: cfg.feedMaxTextChars, allowLinks: cfg.feedAllowLinks }

  function memberEmbed (item, image) {
    const embed = {
      color: POST_COLOR,
      author: { name: sanitizeName(item.gamertag || 'A Realm member', 64) },
      footer: { text: 'Realms Stories' },
      timestamp: new Date(item.at).toISOString(),
    }
    const text = item.text ? sanitizeMemberText(item.text, textOpts) : ''
    if (text) embed.description = text
    if (image) embed.image = { url: `attachment://${image.filename}` }
    return embed
  }

  async function postEvents (items) {
    const channel = await getChannel()
    const embeds = items.map(item => ({
      color: EVENT_COLOR,
      title: eventTitle(item),
      description: [item.gamertag ? `**${sanitizeName(item.gamertag, 32)}**` : '', item.text ? sanitizeMemberText(item.text, { maxChars: 300, allowLinks: false }) : '']
        .filter(Boolean).join('\n') || undefined,
      footer: { text: 'Realm Events' },
      timestamp: new Date(item.at).toISOString(),
    }))
    const msg = await channel.send({ embeds, allowedMentions: NO_MENTIONS })
    return msg.id
  }

  async function postEventSummary (count) {
    const channel = await getChannel()
    const msg = await channel.send({ content: `…and ${count} more Realm Event${count === 1 ? '' : 's'}.`, allowedMentions: NO_MENTIONS })
    return msg.id
  }

  async function postMember (item, image) {
    const channel = await getChannel()
    const msg = await channel.send({
      embeds: [memberEmbed(item, image)],
      files: image ? [{ attachment: image.buffer, name: image.filename }] : [],
      allowedMentions: NO_MENTIONS,
    })
    return msg.id
  }

  // FEED_REVIEW_MEMBER_POSTS=true: the rendered post goes to staff first.
  async function postForReview (item, image) {
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('feedreview:approve').setLabel('Post to #minecraft').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('feedreview:reject').setLabel('Reject').setStyle(ButtonStyle.Danger),
    )
    const msg = await staff.sendRaw({
      content: 'Realms Stories post waiting for review:',
      embeds: [memberEmbed(item, image)],
      files: image ? [{ attachment: image.buffer, name: image.filename }] : [],
      components: [row],
    })
    return msg.id
  }

  // Copies an approved review message to #minecraft. The attachment URL is
  // Discord's own CDN; discord.js fetches it, not our code.
  async function publishReviewed (reviewMessage) {
    const channel = await getChannel()
    const att = reviewMessage.attachments.first()
    const embed = reviewMessage.embeds[0]?.toJSON?.() ?? {}
    const msg = await channel.send({
      embeds: [embed],
      files: att ? [{ attachment: att.url, name: att.name }] : [],
      allowedMentions: NO_MENTIONS,
    })
    return msg.id
  }

  return { postEvents, postEventSummary, postMember, postForReview, publishReviewed }
}

module.exports = { createFeedPublisher }
