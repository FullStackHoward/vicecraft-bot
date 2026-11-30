'use strict';

// Text hygiene for anything that originates outside our control (Minecraft names,
// Realm Stories posts). Layer 3 of the "no mentions" defence (spec 5.1).

const ZWSP = '​';
const LINK_REMOVED = '[link removed]';

// Zero-width and bidi control characters (U+200B-U+200F, U+202A-U+202E, U+2060-U+2069, U+FEFF).
const INVISIBLE_RE = /[​-‏‪-‮⁠-⁩﻿]/g;
// C0/C1 controls except \n (and \t is turned into a space by callers that care).
const CONTROL_RE = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g;

const NO_MENTIONS = Object.freeze({ parse: Object.freeze([]) });

function toStr(text) {
  return text === null || text === undefined ? '' : String(text);
}

function stripInvisible(text) {
  return toStr(text).replace(INVISIBLE_RE, '');
}

// Strip zero-width/bidi characters and controls, keeping newlines.
function stripControls(text) {
  return stripInvisible(text).replace(/\r\n?/g, '\n').replace(CONTROL_RE, '');
}

function neutralizeMentions(text) {
  return stripInvisible(text)
    // "<" that opens a mention, channel, role, slash command, emoji, timestamp or guild-nav token
    .replace(/<(?=[@#/:]|a:|id:|t:)/gi, '<' + ZWSP)
    .replace(/@/g, '@' + ZWSP);
}

const escapeInline = (s) => s.replace(/([\\*_~|`\[\]()>])/g, '\\$1');

function escapeRest(s) {
  // Keep the literal "[link removed]" marker readable (when not followed by "(").
  const marker = /\[link removed\](?!\()/g;
  let result = '';
  let last = 0;
  let m;
  while ((m = marker.exec(s)) !== null) {
    result += escapeInline(s.slice(last, m.index)) + m[0];
    last = m.index + m[0].length;
  }
  return result + escapeInline(s.slice(last));
}

function escapeMarkdown(text) {
  return toStr(text)
    .split('\n')
    .map((line) => {
      // Line-start constructs: headings (#, ##, -#), block quotes (>), lists (- + 1.).
      const lead = /^(\s*)(?:([#\-+>])|(\d+)\.)?/.exec(line);
      let prefix = lead[1];
      if (lead[2]) prefix += '\\' + lead[2];
      else if (lead[3]) prefix += lead[3] + '\\.';
      return prefix + escapeRest(line.slice(lead[0].length));
    })
    .join('\n');
}

const LINK_PATTERNS = [
  /\b(?:https?|ftp):\/\/\S*/gi,
  /\b(?:hxxps?|https?)\s*:\s*\/\s*\/\S*/gi,
  /\bwww\.\S*/gi,
  /\bsteamcommunity\S*/gi,
  /\b(?:discord(?:app)?|dsc|invite)\.(?:gg|com|me|io|li|gift)\S*/gi,
  // bare domain, optionally with path/port/query: example.com, a.b.co/x, foo.gg/abc
  /\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,24}\b(?::\d+)?(?:[/?#]\S*)?/gi,
];

function removeLinks(text) {
  let out = stripInvisible(text);
  for (const re of LINK_PATTERNS) out = out.replace(re, LINK_REMOVED);
  return out;
}

function truncate(text, max) {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  return chars.slice(0, Math.max(0, max - 1)).join('') + '…';
}

function noLoneBackslash(text) {
  const m = /\\+$/.exec(text);
  if (m && m[0].length % 2 === 1) return text.slice(0, -1);
  return text;
}

function sanitizeName(text, max = 64) {
  const flat = stripControls(toStr(text).replace(/\s+/g, ' ')).trim();
  const cut = truncate(flat, max);
  return noLoneBackslash(escapeMarkdown(neutralizeMentions(cut)));
}

function sanitizeMemberText(text, { maxChars = 500, allowLinks = false } = {}) {
  let out = truncate(stripControls(text), maxChars);
  if (!allowLinks) out = removeLinks(out);
  out = escapeMarkdown(out);
  out = neutralizeMentions(out);
  return noLoneBackslash(out);
}

function formatJoinLine(names) {
  if (!Array.isArray(names) || names.length === 0) return null;
  const n = names.length;
  if (n === 1) return `${names[0]} joined the Realm`;
  if (n === 2) return `${names[0]} and ${names[1]} joined the Realm`;
  if (n === 3) return `${names[0]}, ${names[1]} and ${names[2]} joined the Realm`;
  return `${names[0]}, ${names[1]} and ${n - 2} others joined the Realm`;
}

module.exports = {
  neutralizeMentions,
  escapeMarkdown,
  removeLinks,
  sanitizeName,
  sanitizeMemberText,
  formatJoinLine,
  NO_MENTIONS,
};
