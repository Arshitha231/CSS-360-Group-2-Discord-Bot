
import {
  Client,
  GatewayIntentBits,
  Partials,
} from "discord.js";

import event from "./messageCreate.js";
import deployCommands from "../deploy-commands.js";
import "dotenv/config";
import interactionEvent from "./interactionCreate.js";
import { handlePlaylistReactionRemove } from "./playlist-player.js";

const client = new Client({
  intents: [
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates,

    // Required for emoji reaction controls
    GatewayIntentBits.GuildMessageReactions,
  ],

  partials: [
    Partials.Message,
    Partials.Channel,
    Partials.Reaction,
  ],
});

client.once("clientReady", async () => {
  console.log(`✅ ${client.user.tag} is online!`);

  try {
    await deployCommands(client);
  } catch (error) {
    console.error("Failed to register slash commands:", error);
  }
});

client.on(event.name, (...args) => event.execute(...args));

client.on(interactionEvent.name, (...args) =>
  interactionEvent.execute(...args)
);

client.on("messageReactionRemove", async (reaction, user) => {
  if (user.bot) return;

  await handlePlaylistReactionRemove(reaction, user);
});

client.login(process.env.DISCORD_TOKEN);
