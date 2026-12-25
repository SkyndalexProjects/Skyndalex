import {
	SlashCommandBuilder,
	type ChatInputCommandInteraction,
} from "discord.js";
import type { TFunction } from "i18next";
import { BaseCommand } from "#core";

export default class Ping extends BaseCommand {
	constructor() {
		super({
			data: new SlashCommandBuilder()
				.setName("ping")
				.setDescription("Check bot latency."),
			cooldown: "24h",
		});
	}

	async execute(
		interaction: ChatInputCommandInteraction,
		t: TFunction,
	): Promise<void> {
		await interaction.reply({
			content: t("ping.reply", { ms: interaction.client.ws.ping }),
		});
	}
}
