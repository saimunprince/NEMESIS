'use strict';
// The names of the characters, for the memory's records of who said what. All the characters share
// one memory (owner, 21 Dec 2026): every one of them knows the others' conversations, and each line
// says which character was talking. Ready-made roles have fixed names; a character's own name is
// noted when a conversation with it starts (voice-beta/config.js), until the app closes.

const BUILT_IN = Object.freeze({
  male_jarvis: 'Jarvis',
  male_boyfriend: 'Boyfriend',
  male_bro: 'Bro',
  male_mentor: 'Mentor',
  female_girlfriend: 'Girlfriend',
  female_partner: 'Partner',
  female_bestie: 'Best Friend',
  female_assistant: 'Assistant',
  female_listener: 'Listener',
  female_soulmate: 'Companion',
});

const given = new Map();
const MAX = 200;

function clean(name) {
  return String(name || '').replace(/[\r\n\t\[\]]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
}

/** The name a character answers to now (its own name, or the one the user gave a role). */
function noteCharacterName(id, name) {
  const key = String(id || '');
  const shown = clean(name);
  if (!key || !shown || key === 'custom') return;
  given.delete(key);
  given.set(key, shown);
  while (given.size > MAX) given.delete(given.keys().next().value);
}

/** '' when there is no character (a line from before characters, or the app's own work). */
function characterName(id) {
  const key = String(id || '');
  if (!key) return '';
  return given.get(key) || BUILT_IN[key] || 'another character';
}

module.exports = { noteCharacterName, characterName, BUILT_IN };
