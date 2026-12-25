// blackjack/BlackjackActionComponent.ts
import { MessageFlags, type MessageComponentInteraction } from "discord.js";
import type { TFunction } from "i18next";
import type { BotClient } from "#bot";
import { BaseComponent } from "#core";
import {BLACKJACK_ACTIONS, BlackjackGame} from "./BlackjackManager.js"; //

export type BlackjackAction = keyof typeof BLACKJACK_ACTIONS; // "hit" | "stand" | "double" | "split"

export abstract class BlackjackActionComponent extends BaseComponent {
    protected constructor(private readonly blackjackAction: BlackjackAction) {
        super({ customId: BLACKJACK_ACTIONS[blackjackAction] });
    }

    async execute(
        interaction: MessageComponentInteraction<"cached">,
        t: TFunction,
        client: BotClient,
    ): Promise<void> {
        const { blackjack } = client;
        const userId = interaction.user.id;
        const guildId = interaction.guild.id;

        const game = blackjack.getGame(userId, guildId);

        if (!game) {
            return this.replyError(interaction, t("economy.blackjack.errors.noActiveGame"));
        }

        if (game.messageId !== interaction.message.id) {
            return this.replyError(interaction, t("economy.blackjack.errors.sessionExpired"));
        }

        try {
            const updatedGame: BlackjackGame = await blackjack[this.blackjackAction](userId, guildId);
            console.log("updatedGame", updatedGame);
            const render = await blackjack.renderBlackjackMessage(
                updatedGame,
                t,
                interaction.locale,
            );
            await interaction.update(render);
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