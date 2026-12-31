import {
	SlashCommandBuilder,
	type ChatInputCommandInteraction,
} from "discord.js";
import type { TFunction } from "i18next";
import { BaseCommand } from "#core";
import { BotClient } from "#bot";

export default class Ping extends BaseCommand {
	constructor() {
		super({
			data: new SlashCommandBuilder()
				.setName("ping")
				.setDescription("Check bot latency."),
		});
	}

	async execute(
		interaction: ChatInputCommandInteraction,
		client: BotClient,
	): Promise<void> {
		await interaction.reply({
			content: client.i18n.getT(interaction.locale)("ping.reply", {
				ms: interaction.client.ws.ping,
			}),
		});
	}
}
