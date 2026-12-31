import { MessageFlags, type MessageComponentInteraction } from "discord.js";
import type { TFunction } from "i18next";
import type { BotClient } from "#bot";
import { BaseComponent } from "#core";
import { BLACKJACK_ACTIONS } from "./BlackjackManager.js";

export type BlackjackAction = keyof typeof BLACKJACK_ACTIONS;

export abstract class BlackjackActionComponent extends BaseComponent {
	protected constructor(private readonly blackjackAction: BlackjackAction) {
		super({ customId: BLACKJACK_ACTIONS[blackjackAction] });
	}

	async execute(
		interaction: MessageComponentInteraction<"cached">,
		client: BotClient,
	): Promise<void> {
		const { blackjack } = client;
		const userId = interaction.user.id;
		const guildId = interaction.guild.id;

		const game = blackjack.getGame(userId, guildId);

		if (!game) {
			return this.replyError(
				interaction,
				client.i18n.getT(interaction.locale)(
					"economy.blackjack.errors.noActiveGame",
				),
			);
		}

		if (game.messageId !== interaction.message.id) {
			return this.replyError(
				interaction,
				client.i18n.getT(interaction.locale)(
					"economy.blackjack.errors.sessionExpired",
				),
			);
		}

		try {
			await interaction.deferUpdate();

			const updatedGame = await blackjack[this.blackjackAction](
				userId,
				guildId,
			);

			const render = await blackjack.renderBlackjackMessage(
				updatedGame,
				client.i18n.getT(interaction.locale),
				interaction.locale,
			);
			await interaction.editReply(render);
		} catch (error) {
			await client.errors.handle(error, interaction);
		}
	}

	private async replyError(
		interaction: MessageComponentInteraction<"cached">,
		content: string,
	): Promise<void> {
		await interaction.reply({ content, flags: MessageFlags.Ephemeral });
	}
}
