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

		console.log(`Logged in as ${readyClient.user.tag}!`);
	}
}
