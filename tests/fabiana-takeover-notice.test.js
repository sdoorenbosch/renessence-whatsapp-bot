// Fabiana, Dec 2026: when the team took over a chat, guests got "You're now
// speaking with a real person … How can we help you?" and thought we hadn't
// read their messages, so they explained everything again. The notice now says
// we are already reviewing their request.

const fs = require('fs');
const path = require('path');
const { TAKEOVER_TEXT, isTakeoverNotice, colleagueThread } = require('../src/agents/team-context');

const OLD_EN = 'Thank you for your patience! You\'re now speaking with a real person from the Renessence team 🌿 How can we help you?';
const OLD_NL = 'Bedankt voor je geduld! Je spreekt nu met een echt persoon uit het Renessence-team 🌿 Waarmee kunnen we je helpen?';

test('the new wording, no "how can we help" question', () => {
  expect(TAKEOVER_TEXT.en).toBe('Thank you for your patience! We are reviewing your request and will be with you in just a moment. 🌿');
  expect(TAKEOVER_TEXT.nl).toBe('Bedankt voor je geduld! We bekijken je verzoek en zijn zo bij je. 🌿');
  for (const t of Object.values(TAKEOVER_TEXT)) expect(t).not.toMatch(/help|helpen|\?/);
});

test('the pause button sends it', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/routes/dashboard.routes.js'), 'utf8');
  expect(src).toMatch(/TAKEOVER_TEXT\[lang\] \|\| TAKEOVER_TEXT\.en/);
  expect(src).not.toMatch(/speaking with a real person/);
});

test('old and new notices are both recognised, so old chats keep working', () => {
  for (const t of [TAKEOVER_TEXT.en, TAKEOVER_TEXT.nl, OLD_EN, OLD_NL]) expect(isTakeoverNotice(t)).toBe(true);
  expect(isTakeoverNotice('Could you send us your email?')).toBe(false);
});

test('the new notice alone is never a colleague question waiting for an answer', () => {
  const now = new Date('2026-12-21T12:00:00');
  const last = { role: 'team', content: TAKEOVER_TEXT.en, created_at: '2026-12-21T11:00:00', guest_replies_after: 0, previous: null };
  expect(colleagueThread(last, now)?.question || null).toBeNull();
});
