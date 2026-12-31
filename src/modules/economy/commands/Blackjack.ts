import {
	MessageFlags,
	SlashCommandBuilder,
	type ChatInputCommandInteraction,
} from "discord.js";
import type { TFunction } from "i18next";
import { BaseCommand } from "#core";
import { BotClient } from "#bot";
import { InteractionContextType } from "discord.js";

export default class Blackjack extends BaseCommand {
	constructor() {
		super({
			data: new SlashCommandBuilder()
				.setName("blackjack")
				.setDescription("Play a game of blackjack.")
				.setContexts(InteractionContextType.Guild)
				.addIntegerOption((option) =>
					option
						.setName("bet")
						.setDescription("The amount of money to bet.")
						.setMinValue(1)
						.setRequired(true),
				),
		});
	}

	async execute(
		interaction: ChatInputCommandInteraction<"cached">,
		client: BotClient,
	): Promise<void> {
		const bet = interaction.options.getInteger("bet", true);

		try {
			await interaction.deferReply();

			const game = await client.blackjack.startGame(
				interaction.user.id,
				interaction.guild.id,
				bet,
			);
			const render = await client.blackjack.renderBlackjackMessage(
				game,
				client.i18n.getT(interaction.locale),
				interaction.locale,
			);
			const message = await interaction.editReply(render);

			client.blackjack.bindMessage(game, message.id, message.channelId);
		} catch (error) {
			await client.errors.handle(error, interaction);
		}
	}
}
