import dotenv from "dotenv";
import { BotClient } from "#bot";

const botToken = process.env.BOT_TOKEN;

if (!botToken) {
	throw new Error("BOT_TOKEN is not defined in the environment variables.");
}
new BotClient().start(botToken).catch((error) => {
	console.error("Failed to start the bot:", error);
});
