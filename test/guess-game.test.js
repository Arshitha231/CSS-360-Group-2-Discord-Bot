import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import event, {
  normalizeTitle,
  isCorrectGuess,
  isPlayingGuessGame,
  isSafeUrl,
  download,
  parseGuessCommand,
  collectGuesses,
  scores,
  activeGames,
  lastPlayed,
  SOLO,
  GROUP,
} from "../src/events/guess-game.js";

beforeEach(() => {
  scores.clear();
  activeGames.clear();
  lastPlayed.clear();
});

// ----- Fake Discord objects -----

// A fake "/guess" (or any) message.
function createMessage(content, { userId = "user-1", channelId = "chan-1" } = {}) {
  const replies = [];
  return {
    replies,
    content,
    author: { id: userId, bot: false },
    channel: { id: channelId, sendTyping: async () => {} },
    reply: async (r) => replies.push(r),
  };
}

// A fake rules message with buttons. `clicks` is the list of button clicks,
// in order, like { userId: "user-1", customId: "guess-mode:solo" }.
// When the list runs out, it acts like time ran out.
function fakePrompt(clicks) {
  const queue = [...clicks];
  const prompt = {
    edits: [], // changes made with prompt.edit (used when the game is cancelled)
    updates: [], // changes made by clicking a button
    deferred: [], // clicks that were quietly ignored
    privateReplies: [], // should stay empty: ignored clicks get no message
    edit: async (m) => prompt.edits.push(m),
    awaitMessageComponent: async ({ filter }) => {
      while (queue.length > 0) {
        const { userId, customId } = queue.shift();
        const interaction = {
          user: { id: userId },
          customId,
          deferUpdate: async () => prompt.deferred.push(userId),
          reply: async (m) => prompt.privateReplies.push(m),
          update: async (m) => prompt.updates.push(m),
        };
        if (await filter(interaction)) return interaction;
      }
      throw new Error("time ran out");
    },
  };
  return prompt;
}

// Starts "/guess" with a fake rules message. Returns what was sent.
async function startGame(content, clicks) {
  const message = createMessage(content);
  const prompt = fakePrompt(clicks);
  message.reply = async (r) => { message.replies.push(r); return prompt; };
  await event.execute(message);
  return { message, prompt };
}

// A fake channel whose message collector works like Discord's:
// it only collects messages that pass the filter, and it ends
// when stop() is called or time runs out. Like the real one, it can still
// deliver a message that arrives just after it stopped.
function fakeChannel() {
  const channel = {
    createMessageCollector({ filter, time }) {
      const collector = new EventEmitter();
      let ended = false;
      const timer = setTimeout(() => collector.stop("time"), time);
      collector.stop = (reason = "user") => {
        if (ended) return;
        ended = true;
        clearTimeout(timer);
        collector.emit("end", null, reason);
      };
      // Used by the tests to "send" a chat message.
      collector.send = (message) => {
        if (filter(message)) collector.emit("collect", message);
      };
      channel.collector = collector;
      return collector;
    },
  };
  return channel;
}

// A fake chat message (a guess). It remembers the reactions the bot added.
function chat(userId, content, { bot = false } = {}) {
  const message = {
    author: { id: userId, bot },
    content,
    reactions: [],
    react: async (emoji) => message.reactions.push(emoji),
  };
  return message;
}

// Reactions are added in the background, so wait a moment before checking them.
const nextTick = () => new Promise((resolve) => setImmediate(resolve));

// ----- Checking guesses -----

test("normalizeTitle ignores case, punctuation and extras in brackets", () => {
  assert.equal(normalizeTitle("Blinding Lights"), "blinding lights");
  assert.equal(normalizeTitle("Don't Stop Me Now!"), "dont stop me now");
  assert.equal(normalizeTitle("Levitating (feat. DaBaby)"), "levitating");
  assert.equal(normalizeTitle("Here Comes the Sun - Remastered 2019"), "here comes the sun");
  assert.equal(normalizeTitle("Café"), "cafe");
});

test("isCorrectGuess accepts the title written differently", () => {
  assert.equal(isCorrectGuess("blinding lights", "Blinding Lights"), true);
  assert.equal(isCorrectGuess("  LEVITATING ", "Levitating (feat. DaBaby)"), true);
  assert.equal(isCorrectGuess("rock and roll", "Rock & Roll"), true);
});

test("isCorrectGuess rejects wrong or partial answers", () => {
  assert.equal(isCorrectGuess("blinding", "Blinding Lights"), false);
  assert.equal(isCorrectGuess("", "Blinding Lights"), false);
  assert.equal(isCorrectGuess("anything", "(Intro)"), false);
});

test("isCorrectGuess works for titles that are not in English letters", () => {
  assert.equal(isCorrectGuess("다이너마이트", "다이너마이트"), true);
});

// ----- Which messages count as guesses -----

test("solo: only the starter's messages count as guesses", () => {
  activeGames.set("chan-1", { starterId: "user-1", mode: SOLO });
  assert.equal(isPlayingGuessGame(createMessage("x")), true);
  assert.equal(isPlayingGuessGame(createMessage("x", { userId: "user-2" })), false);
  assert.equal(isPlayingGuessGame(createMessage("x", { channelId: "chan-2" })), false);
});

test("with others: anyone's messages in that channel count as guesses", () => {
  activeGames.set("chan-1", { starterId: "user-1", mode: GROUP });
  assert.equal(isPlayingGuessGame(createMessage("x", { userId: "user-2" })), true);
  assert.equal(isPlayingGuessGame(createMessage("x", { userId: "user-2", channelId: "chan-2" })), false);
});

test("while the starter is still picking, only they are treated as playing", () => {
  activeGames.set("chan-1", { starterId: "user-1", mode: null });
  assert.equal(isPlayingGuessGame(createMessage("x")), true);
  assert.equal(isPlayingGuessGame(createMessage("x", { userId: "user-2" })), false);
});

test("commands, empty messages and missing games never count as guesses", () => {
  assert.equal(isPlayingGuessGame(createMessage("x")), false); // no game
  assert.equal(isPlayingGuessGame({ content: "x", author: {}, channel: {} }), false);

  activeGames.set("chan-1", { starterId: "user-1", mode: GROUP });
  assert.equal(isPlayingGuessGame(createMessage("/song hello")), false); // a command
  assert.equal(isPlayingGuessGame(createMessage("   ")), false); // no text
});

// ----- Reading the command -----

test("parseGuessCommand reads the mode and genre", () => {
  assert.deepEqual(parseGuessCommand(""), { mode: null, genre: null });
  assert.deepEqual(parseGuessCommand(" rock "), { mode: null, genre: "rock" });
  assert.deepEqual(parseGuessCommand("solo"), { mode: SOLO, genre: null });
  assert.deepEqual(parseGuessCommand("group hip hop"), { mode: GROUP, genre: "hip hop" });
  assert.deepEqual(parseGuessCommand("SOLO Rock"), { mode: SOLO, genre: "rock" });
});

// ----- Setting up a game -----

test("/guess refuses to start a second game in the same channel", async () => {
  activeGames.set("chan-1", { starterId: "user-2", mode: GROUP });
  const message = createMessage("/guess");
  await event.execute(message);
  assert.match(message.replies[0], /already running/);
});

test("/guess shows the rules and mode buttons, and cancels if nobody picks", async () => {
  const { message, prompt } = await startGame("/guess", []);

  const first = message.replies[0];
  assert.match(first.embeds[0].data.title, /How to play/);
  assert.match(first.embeds[0].data.description, /2 guesses per round/);
  assert.match(first.content, /How do you want to play/);
  assert.equal(first.components[0].components.length, 2); // Solo + With others

  assert.match(prompt.edits[0].content, /cancelled/);
  assert.deepEqual(prompt.edits[0].components, []); // buttons removed
  assert.equal(activeGames.has("chan-1"), false); // channel is free again
});

test("other people's clicks are quietly ignored, with no message", async () => {
  const { prompt } = await startGame("/guess", [
    { userId: "someone-else", customId: "guess-mode:group" },
  ]);

  assert.deepEqual(prompt.deferred, ["someone-else"]); // acknowledged silently
  assert.equal(prompt.privateReplies.length, 0); // no "this isn't your game" message
  assert.equal(prompt.updates.length, 0); // nothing changed
  assert.match(prompt.edits[0].content, /cancelled/); // the starter never picked
});

test("picking a mode moves the same message on to the genre buttons", async () => {
  const { prompt } = await startGame("/guess", [
    { userId: "user-1", customId: "guess-mode:group" },
  ]);

  const genreStep = prompt.updates[0];
  assert.match(genreStep.content, /Pick a genre/);
  assert.equal(genreStep.components.length, 2); // 9 genre buttons -> 2 rows
  assert.match(genreStep.embeds[0].data.fields[0].value, /anyone in this channel/);
  assert.match(prompt.edits[0].content, /cancelled/); // then no genre was picked
});

test("/guess rock only asks for the mode", async () => {
  const { message } = await startGame("/guess rock", []);
  const first = message.replies[0];
  assert.match(first.content, /How do you want to play/);
  assert.equal(first.embeds[0].data.fields[0].value, "Rock"); // genre already shown
});

test("/guess solo only asks for the genre", async () => {
  const { message } = await startGame("/guess solo", []);
  const first = message.replies[0];
  assert.match(first.content, /Pick a genre/);
  assert.match(first.embeds[0].data.fields[0].value, /Solo/);
});

// ----- Safety limits (from the threat model) -----

test("a player can't run two games at once in different channels", async () => {
  activeGames.set("other-channel", { starterId: "user-1", mode: SOLO });
  const message = createMessage("/guess");
  await event.execute(message);
  assert.match(message.replies[0], /already playing/);
});

test("no new games start when the bot is at its limit", async () => {
  for (let i = 0; i < 5; i++) {
    activeGames.set(`chan-${i + 10}`, { starterId: `player-${i}`, mode: SOLO });
  }
  const message = createMessage("/guess");
  await event.execute(message);
  assert.match(message.replies[0], /Too many games/);
});

test("a player has to wait a few seconds between games", async () => {
  lastPlayed.set("user-1", Date.now()); // their last game just ended
  const message = createMessage("/guess");
  await event.execute(message);
  assert.match(message.replies[0], /play again in \d+ seconds/);
});

test("the cooldown starts when a game ends", async () => {
  await startGame("/guess", []); // nobody picks, so the game ends
  assert.ok(lastPlayed.has("user-1"));
});

test("isSafeUrl only allows https links", () => {
  assert.equal(isSafeUrl("https://audio-ssl.itunes.apple.com/song.m4a"), true);
  assert.equal(isSafeUrl("http://example.com/song.m4a"), false);
  assert.equal(isSafeUrl("file:///etc/passwd"), false);
  assert.equal(isSafeUrl("not a link"), false);
  assert.equal(isSafeUrl(undefined), false);
});

test("download refuses anything that isn't an https link", async () => {
  await assert.rejects(download("http://example.com/song.m4a"), /https/);
  await assert.rejects(download("file:///etc/passwd"), /https/);
});

// ----- Collecting guesses during a round -----


const TITLE = "Blinding Lights";

test("the first correct guess wins, and later guesses are ignored", async () => {
  const channel = fakeChannel();
  const round = collectGuesses(channel, { starterId: "a", mode: GROUP }, TITLE, 1000);

  const wrong = chat("b", "levitating");
  const first = chat("a", "blinding lights");
  const second = chat("b", "Blinding Lights");
  channel.collector.send(wrong);
  channel.collector.send(first);
  channel.collector.send(second); // arrives just after the round ended

  const { winner, reason } = await round;
  await nextTick();
  assert.equal(winner, first);
  assert.equal(reason, "correct");
  assert.deepEqual(wrong.reactions, ["❌"]);
  assert.deepEqual(first.reactions, ["✅"]);
  assert.deepEqual(second.reactions, []);
});

test("a third guess gets 🚫 and doesn't count, even if it's right", async () => {
  const channel = fakeChannel();
  const round = collectGuesses(channel, { starterId: "a", mode: GROUP }, TITLE, 50);

  const guesses = [chat("b", "one"), chat("b", "two"), chat("b", "blinding lights")];
  guesses.forEach((g) => channel.collector.send(g));

  const { winner, reason } = await round;
  await nextTick();
  assert.equal(winner, null);
  assert.equal(reason, "time");
  assert.deepEqual(guesses.map((g) => g.reactions[0]), ["❌", "❌", "🚫"]);
});

test("with others: one player running out doesn't end the round for everyone", async () => {
  const channel = fakeChannel();
  const round = collectGuesses(channel, { starterId: "a", mode: GROUP }, TITLE, 1000);

  channel.collector.send(chat("a", "wrong one"));
  channel.collector.send(chat("a", "wrong two")); // "a" is out of guesses
  const late = chat("b", "blinding lights"); // but "b" can still win
  channel.collector.send(late);

  const { winner } = await round;
  assert.equal(winner, late);
});

test("solo: other people are ignored, and 2 wrong guesses end the round", async () => {
  const channel = fakeChannel();
  const round = collectGuesses(channel, { starterId: "a", mode: SOLO }, TITLE, 1000);

  const stranger = chat("b", "blinding lights");
  channel.collector.send(stranger); // not their game
  channel.collector.send(chat("a", "wrong one"));
  channel.collector.send(chat("a", "wrong two"));

  const { winner, reason } = await round;
  await nextTick();
  assert.equal(winner, null);
  assert.equal(reason, "out-of-guesses");
  assert.deepEqual(stranger.reactions, []); // ignored completely
});

test("commands and bot messages don't use up guesses", async () => {
  const channel = fakeChannel();
  const round = collectGuesses(channel, { starterId: "a", mode: GROUP }, TITLE, 1000);

  channel.collector.send(chat("a", "/song hello"));
  channel.collector.send(chat("bot", "blinding lights", { bot: true }));
  channel.collector.send(chat("a", "wrong one"));
  const win = chat("a", "blinding lights"); // still their 2nd guess, so it counts
  channel.collector.send(win);

  const { winner } = await round;
  assert.equal(winner, win);
});

test("the round ends when time runs out, and late guesses are ignored", async () => {
  const channel = fakeChannel();
  const { winner, reason } = await collectGuesses(
    channel, { starterId: "a", mode: GROUP }, TITLE, 20
  );
  assert.equal(winner, null);
  assert.equal(reason, "time");

  const late = chat("a", "blinding lights"); // arrives just after time ran out
  channel.collector.send(late);
  await nextTick();
  assert.deepEqual(late.reactions, []); // no misleading ✅
});

// ----- Leaderboard -----

test("/leaderboard says when there are no scores", async () => {
  const message = createMessage("/leaderboard");
  await event.execute(message);
  assert.match(message.replies[0], /No scores yet/);
});

test("/leaderboard lists players from highest to lowest", async () => {
  scores.set("low", 1);
  scores.set("high", 6);
  const message = createMessage("/leaderboard");
  await event.execute(message);
  const text = message.replies[0].content;
  assert.ok(text.indexOf("<@high>") < text.indexOf("<@low>"));
  assert.deepEqual(message.replies[0].allowedMentions, { parse: [] });
});

test("other messages are ignored", async () => {
  const message = createMessage("hello");
  await event.execute(message);
  assert.equal(message.replies.length, 0);
});