import {
	SlashCommandBuilder,
	type ChatInputCommandInteraction,
} from "discord.js";
import type { TFunction } from "i18next";
import { BaseCommand } from "#core";
import { BotClient } from "#bot";
import { EmbedBuilder } from "#builders";

export default class Balance extends BaseCommand {
	constructor() {
		super({
			data: new SlashCommandBuilder()
				.setName("balance")
				.setDescription("Check your balance."),
		});
	}

	async execute(
		interaction: ChatInputCommandInteraction<"cached">,
		t: TFunction,
		client: BotClient,
	): Promise<void> {
		const balance = await client.economy.getBalance(
			interaction.user.id,
			interaction.guild.id,
		);
		const embed = new EmbedBuilder(client, interaction.locale)
			.setAuthor({
				name: interaction.user.username,
				iconURL: interaction.user.avatarURL() ?? undefined,
			})
			.addFields([
				{
					name: "economy.balance.embed.wallet",
					value: `${balance.wallet}`,
					inline: true,
				},
			])
			.addFields([
				{
					name: "economy.balance.embed.bank",
					value: `${balance.bank}`,
					inline: true,
				},
			])
			.addFields([
				{
					name: "economy.balance.embed.balance",
					value: `${balance.wallet + balance.bank}`,
					inline: true,
				},
			])
			.setColor("Blue")
			.setTimestamp();

		await interaction.reply({ embeds: [embed] });
	}
}
