import { EmbedBuilder, type ChatInputCommandInteraction } from "discord.js";
import { BaseCommand, CommandOptions } from "../BaseCommand.js";
import type { BotClient } from "#bot";
export type GambleAction = "work" | "crime" | "slut";

export abstract class GambleCommand extends BaseCommand {
	protected abstract readonly action: GambleAction;
	protected abstract readonly successChance: number;

	protected constructor(options: CommandOptions) {
		super(options);
	}

	async execute(
		interaction: ChatInputCommandInteraction<"cached">,
		client: BotClient,
	): Promise<void> {
		const { isSuccess, amount } = await client.economy.gamble(
			interaction.user.id,
			this.successChance,
			interaction.guild.id,
		);

		const status = isSuccess ? "success" : "fail";
		const t = client.i18n.getT(interaction.locale) as unknown as (
			key: string,
			options: { returnObjects: true; amount: string },
		) => unknown;

		const raw = t(`economy.${this.action}.${status}`, {
			returnObjects: true,
			amount: amount.toString(),
		});
		const messages = Array.isArray(raw) ? raw.map(String) : [String(raw)];
		const message = messages[Math.floor(Math.random() * messages.length)];
		await interaction.reply({
			embeds: [
				new EmbedBuilder()
					.setColor(isSuccess ? "Green" : "Red")
					.setDescription(message),
			],
		});
	}
}
