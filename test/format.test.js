'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const f = require('../lib/discord/format.js');

const ZW = '​';
const HOSTILE = ['@everyone', '@here', '<@123>', '<@!123>', '<@&456>', '<#789>', '</cmd:1>'];
const FORBIDDEN = ['@everyone', '@here', '<@', '<@&', '<#'];

function assertSafe(out, label) {
  for (const bad of FORBIDDEN) assert.ok(!out.includes(bad), `${label}: "${bad}" survived in ${JSON.stringify(out)}`);
  assert.ok(!out.includes('</'), `${label}: "</" survived`);
}

const ALL = [
  (s) => f.neutralizeMentions(s),
  (s) => f.sanitizeName(s),
  (s) => f.sanitizeMemberText(s),
  (s) => f.sanitizeMemberText(s, { allowLinks: true }),
];

test('hostile mentions do not survive any sanitizer', () => {
  for (const h of HOSTILE) for (const fn of ALL) assertSafe(fn(h), h);
});

test('zero-width / bidi pre-splitting does not defeat neutralization', () => {
  const splitters = ['​', '‌', '‍', '‎', '‏', '‪', '‮', '⁠', '⁩', '﻿'];
  for (const z of splitters) {
    for (const h of HOSTILE) {
      const split = h.split('').join(z);
      for (const fn of ALL) assertSafe(fn(split), `${JSON.stringify(split)}`);
    }
  }
});

test('mentions inside markdown and mixed text', () => {
  const cases = [
    '**@everyone**', '||@here||', '`@everyone`', '```\n<@123>\n```', '> <@&456>', '# <#789>',
    '[x](<@123>)', '_@here_ and <@!123>', 'a@everyone', '<<@123>>', '<@<@123>>', '@@everyone', '\\@everyone',
  ];
  for (const c of cases) for (const fn of ALL) assertSafe(fn(c), c);
});

test('mentions at truncation boundaries', () => {
  for (let pad = 0; pad < 12; pad++) {
    const text = 'x'.repeat(10 + pad) + ' @everyone <@123> <@&456> <#789> @here';
    for (let max = 5; max < text.length; max++) {
      assertSafe(f.sanitizeMemberText(text, { maxChars: max }), `max=${max}`);
    }
  }
});

test('bare @ is neutralized and no mention substring survives', () => {
  const out = f.neutralizeMentions('hi @ there');
  assert.equal(out, `hi @${ZW} there`);
  assert.equal(f.neutralizeMentions('@everyone'), `@${ZW}everyone`);
  assert.equal(f.neutralizeMentions('<@123>'), `<${ZW}@${ZW}123>`);
});

test('markdown cannot create headings, quotes, lists, formatting, code or masked links', () => {
  const heading = f.sanitizeMemberText('# Heading\n## Two\n-# small\n> quote\n- item\n1. one');
  for (const line of heading.split('\n')) {
    assert.ok(!/^\s*(#|-|>|\d+\.)/.test(line), `line starts a construct: ${JSON.stringify(line)}`);
  }
  assert.equal(f.escapeMarkdown('# Heading'), '\\# Heading');
  assert.equal(f.escapeMarkdown('-# small'), '\\-# small');
  assert.equal(f.escapeMarkdown('> quote'), '\\> quote');
  assert.equal(f.escapeMarkdown('- item'), '\\- item');
  assert.equal(f.escapeMarkdown('**bold**'), '\\*\\*bold\\*\\*');
  assert.equal(f.escapeMarkdown('||spoiler||'), '\\|\\|spoiler\\|\\|');
  assert.equal(f.escapeMarkdown('~~s~~ __u__ _i_'), '\\~\\~s\\~\\~ \\_\\_u\\_\\_ \\_i\\_');
  assert.equal(f.escapeMarkdown('```js\ncode\n```'), '\\`\\`\\`js\ncode\n\\`\\`\\`');
  assert.equal(f.escapeMarkdown('[click](https://evil)'), '\\[click\\]\\(https://evil\\)');
  // unescaped, only-after-backslash characters: every markdown char is preceded by a backslash
  const out = f.escapeMarkdown('*_~|`[]()\\');
  assert.equal(out, '\\*\\_\\~\\|\\`\\[\\]\\(\\)\\\\');
});

test('masked links lose the URL in member text', () => {
  const out = f.sanitizeMemberText('[click](https://evil.example/x)');
  assert.ok(!out.includes('evil'));
  assert.ok(!/(^|[^\\])\]\(/.test(out));
});

test('over-long text is cut with an ellipsis, before escaping', () => {
  const out = f.sanitizeMemberText('a'.repeat(900));
  assert.equal(out, 'a'.repeat(499) + '…');
  assert.equal(Array.from(f.sanitizeMemberText('a'.repeat(900), { maxChars: 100 })).length, 100);
  assert.equal(f.sanitizeMemberText('short'), 'short');
  // escaping must not be cut in half: a run of * cut at the limit stays well-formed
  const stars = f.sanitizeMemberText('*'.repeat(600), { maxChars: 11 });
  assert.equal(stars, '\\*'.repeat(10) + '…');
});

test('result never ends in a lone backslash', () => {
  for (const t of ['\\', 'abc\\', 'abc\\\\', '\\\\\\', 'x'.repeat(600) + '\\']) {
    const out = sanitizeEnd(f.sanitizeMemberText(t));
    assert.equal(out % 2, 0, JSON.stringify(t));
    const n = sanitizeEnd(f.sanitizeName(t));
    assert.equal(n % 2, 0, JSON.stringify(t));
  }
  function sanitizeEnd(s) { return /\\*$/.exec(s)[0].length; }
});

test('control characters are stripped, newlines kept in member text', () => {
  assert.equal(f.sanitizeMemberText('a\u0000b\u0007c\r\nd'), 'abc\nd');
  assert.equal(f.sanitizeMemberText('a‮b​c'), 'abc');
});

test('links and invites become [link removed]', () => {
  for (const u of [
    'https://x.y/z', 'http://example.com', 'HTTPS://EVIL.COM/a?b=c', 'www.evil.com', 'discord.gg/abc',
    'discord.com/invite/x', 'dsc.gg/foo', 'https://discord.gg/abc', 'steamcommunity.com/id/foo', 'evil.example.org/path?q=1',
  ]) {
    assert.equal(f.removeLinks(u), '[link removed]', u);
    assert.equal(f.removeLinks(`see ${u} now`), 'see [link removed] now', u);
  }
  assert.equal(f.removeLinks('d​iscord.gg/abc'), '[link removed]');
});

test('sanitizeMemberText removes links and keeps the marker readable', () => {
  const out = f.sanitizeMemberText('join discord.gg/abc or https://x.y/z or www.evil.com');
  assert.equal(out, 'join [link removed] or [link removed] or [link removed]');
  assert.ok(f.sanitizeMemberText('see https://x.y/z', { allowLinks: true }).includes('x.y'));
});

test('sanitizeName', () => {
  assert.equal(f.sanitizeName('Steve'), 'Steve');
  assert.equal(f.sanitizeName('Line\nBreak\tTab'), 'Line Break Tab');
  assert.equal(f.sanitizeName('a'.repeat(100), 10), 'a'.repeat(9) + '…');
  assert.equal(f.sanitizeName('__Cool__*Guy*'), '\\_\\_Cool\\_\\_\\*Guy\\*');
  assertSafe(f.sanitizeName('@everyone\n<@123>'), 'name');
  assert.ok(!f.sanitizeName('a\nb').includes('\n'));
});

test('formatJoinLine', () => {
  assert.equal(f.formatJoinLine([]), null);
  assert.equal(f.formatJoinLine(['A']), 'A joined the Realm');
  assert.equal(f.formatJoinLine(['A', 'B']), 'A and B joined the Realm');
  assert.equal(f.formatJoinLine(['A', 'B', 'C']), 'A, B and C joined the Realm');
  assert.equal(f.formatJoinLine(['A', 'B', 'C', 'D']), 'A, B and 2 others joined the Realm');
  assert.equal(f.formatJoinLine(['A', 'B', 'C', 'D', 'E']), 'A, B and 3 others joined the Realm');
});

test('NO_MENTIONS is frozen and empty-parse', () => {
  assert.deepEqual(f.NO_MENTIONS, { parse: [] });
  assert.ok(Object.isFrozen(f.NO_MENTIONS));
});
