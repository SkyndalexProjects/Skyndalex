import "dotenv/config";
import { BotClient } from "#bot";
const bot = new BotClient();

async function main(): Promise<void> {
	const token = process.env.BOT_TOKEN;

	if (!token) {
		throw new Error("BOT_TOKEN is not defined in the environment variables.");
	}

	await bot.start(token);

	process.on("unhandledRejection", (e) => void bot.errors.handleGlobal(e, "unhandledRejection"));
	process.on("uncaughtException", (e) => void bot.errors.handleGlobal(e, "uncaughtException"));
}

main().catch(async (error) => {
	await bot.errors.handleGlobal(error, "unhandledRejection");
	process.exitCode = 1;
});
