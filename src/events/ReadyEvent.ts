import { Events, type Client } from "discord.js";
import { BaseEvent } from "#core";
import type { BotClient } from "#bot";

export default class ReadyEvent extends BaseEvent<
	Events.ClientReady,
	BotClient
> {
	constructor() {
		super(Events.ClientReady, true);
	}

	async execute(bot: BotClient, readyClient: Client<true>): Promise<void> {
		await readyClient.application.commands.set(bot.modules.getDefinitions());
		await readyClient?.application?.emojis.fetch();

		console.log(`🤖 \x1b[1m${"Bot".padEnd(7)}\x1b[0m │ online as \x1b[36m${readyClient.user.tag}\x1b[0m`);
	}
}
