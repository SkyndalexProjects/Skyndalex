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
import path from "path";
const ignored = new Set(["node_modules", "dist", "build", ".git", "coverage"]);
const extensions = new Set([".ts", ".tsx"]);

export class BotClient extends Client {
	readonly i18n = new I18n();
	readonly economy = new EconomyService();
	readonly blackjack = new BlackjackManager(this);
	readonly cooldowns = new CooldownManager();
	readonly modules = new ModuleHandler(this.i18n, this.cooldowns);
	readonly dashboard = new DashboardServer(this);
	readonly events = new EventHandler();
	codeStats = { total: 0, files: 0 };

	errors = new ErrorHandler(this, {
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
		console.log(`📊 \x1b[1mProject\x1b[0m │ ${files} files · ${total.toLocaleString("en-US")} lines`);
		this.codeStats = { total, files };

		this.errors = new ErrorHandler(this, {
			verbose: process.env.NODE_ENV !== "production",
			devChannelId: process.env.ERROR_CHANNEL_ID,
		});
		await this.login(token);
	}

	private countLines(dir: string) {
		const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true })
			.filter(e => !e.isDirectory() && extensions.has(path.extname(e.name)))
			.map(e => path.join(e.parentPath, e.name))
			.filter(p => !path.relative(dir, p).split(path.sep).slice(0, -1).some(d => ignored.has(d)));

		const total = files.reduce((sum, p) =>
			sum + fs.readFileSync(p, "utf8").replace(/(\r?\n|\r)$/, "").split(/\r?\n|\r/).length, 0);

		return { total, files: files.length };
	}
}