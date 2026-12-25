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
				.addNumberOption((option) =>
					option
						.setName("bet")
						.setDescription("The amount of money to bet.")
						.setRequired(true),
				),
		});
	}

	async execute(
		interaction: ChatInputCommandInteraction<"cached">,
		t: TFunction,
		client: BotClient,
	): Promise<void> {
		const bet = interaction.options.getNumber("bet", true);

		try {
			const game = await client.blackjack.startGame(
				interaction.user.id,
				interaction.guild.id,
				bet,
			);
			const render = await client.blackjack.renderBlackjackMessage(
				game,
				t,
				interaction.locale,
			);
			await interaction.reply(render);
			const message = await interaction.fetchReply();

			if (game.phase === "playing") {
				client.blackjack.bindMessage(game, message.id, message.channelId);
			}
		} catch (error) {
			await client.errors.handle(error, interaction);
		}
	}
}
