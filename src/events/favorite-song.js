import fs from "node:fs";
const favorites = new Map();
const favoritesFile = new URL(
    process.env.NODE_ENV === "test"
        ? "../../favorites-test.json"
        : "../../favorites.json",
    import.meta.url
);

// Load saved favorites if the JSON file exists
if (fs.existsSync(favoritesFile)) {
  try {
    const data = fs.readFileSync(favoritesFile, "utf8");
    const parsedData = JSON.parse(data);

    for (const [userId, songs] of Object.entries(parsedData)) {
      favorites.set(userId, songs);
    }
  } catch (error) {
    console.error("Failed to load favorite songs:", error);
    throw error;
  }
}

const event = {
  name: "messageCreate",

  async execute(message) {
    if (message.author.bot) return;
    const content = message.content.trim();

    //add the viewFavorites

    if (content === "/viewFavorites") {
      const userId = message.author.id;
      const userFavorites = favorites.get(userId) || [];
      if (userFavorites.length === 0) {
        await message.reply("You have no favorite songs yet!");
        return;
      }

      const list = userFavorites
        .map((song, index) => `${index + 1}. ${song}`)
        .join("\n");

      await message.reply(`Your favorite songs:\n${list}`);
      return;
    }

    //stop the bot if the message is not saveFavorite

    if (content !== "/saveFavorite") return;

    const userId = message.author.id;
    const replyId = message.reference?.messageId;

    if (!replyId) {
      return;
    }
    const originalMessage = await message.channel.messages.fetch(replyId);
    if (!originalMessage.author.bot) {
      return;
    }

    if (originalMessage.author.id !== message.client.user.id) {
      return;
    }
    const song = originalMessage.content;
    if (!song.trim()) {
      return;
    }

    // Only create a favorites list after validating the song
    if (!favorites.has(userId)) {
      favorites.set(userId, []);
    }

    const userFavorites = favorites.get(userId);

    userFavorites.push(song);

    try {
      const favoritesObject = Object.fromEntries(favorites);
      const jsonData = JSON.stringify(favoritesObject);
      fs.writeFileSync(favoritesFile, jsonData);
    } catch (error) {
      userFavorites.pop();
      console.error("Failed to save favorite songs:", error);
      await message.reply("Unable to save your favorite song.");
      return;
    }

    await message.reply("Added to your favorites!");
  },
};

export default event;
export { favorites };
