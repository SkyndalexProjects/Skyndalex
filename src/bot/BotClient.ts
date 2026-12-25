import "dotenv/config";
import { Client, GatewayIntentBits } from "discord.js";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { ModuleHandler } from "./ModuleHandler.js";
import { EventHandler } from "./EventHandler.js";
import { I18n } from "../i18n.js";
import { EconomyService, BlackjackManager } from "../modules/economy/index.js";
import { CooldownManager } from "#core";
import { DashboardServer } from "../dashboard/api/index.js";
import { ErrorHandler } from "./ErrorHandler.js";
import fs from "fs";
import path from "path"
const ignored = new Set(["node_modules", "dist", "build", ".git", "coverage"]);
const extensions = new Set([".ts", ".tsx"]);

export class BotClient extends Client {
	readonly i18n = new I18n();
	readonly prisma = new PrismaClient({
		adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
	});
	readonly economy = new EconomyService(this.prisma);
	readonly blackjack = new BlackjackManager(this);
	readonly cooldowns = new CooldownManager(this.prisma);
	readonly modules = new ModuleHandler(this.i18n, this.cooldowns);
	readonly dashboard = new DashboardServer(this);
	readonly events = new EventHandler();

	errors = new ErrorHandler(this, this.i18n, {
		verbose: process.env.NODE_ENV !== "production",
		devChannelId: process.env.ERROR_CHANNEL_ID,
	});

	constructor() {
		super({ intents: [GatewayIntentBits.Guilds] });
	}

	async start(token: string) {
		await this.i18n.init();
		await this.dashboard.init();
		await this.modules.loadModules(new URL("../modules/", import.meta.url));
		await this.events.loadEvents(this, "../events");

		const { total, files } = this.countLines(process.cwd());
		console.log(`📊 Project statistics: Files: ${files}, Lines: ${total.toLocaleString("en-US")}`);

		this.errors = new ErrorHandler(this, this.i18n, {
			verbose: process.env.NODE_ENV !== "production",
			devChannelId: process.env.ERROR_CHANNEL_ID,
		});
		await this.login(token);
	}


	// TODO: im planning to use this function for some statistics in the future, but for now it is kind of useless
	private countLines(dir: string) {
		let total = 0;
		let files = 0;

		const walk = (directory: string): void => {
			for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
				const filePath = path.join(directory, entry.name);

				if (entry.isDirectory()) {
					if (!ignored.has(entry.name)) walk(filePath);
					continue;
				}

				if (!extensions.has(path.extname(entry.name))) continue;

				const content = fs.readFileSync(filePath, "utf8");

				total +=
					content.split(/\r\n|\r|\n/).length -
					(content.endsWith("\n") || content.endsWith("\r") ? 1 : 0);

				files++;
			}
		};

		walk(dir);

		return { total, files };
	}
}
