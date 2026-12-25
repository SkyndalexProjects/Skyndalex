import { EmbedBuilder, type ChatInputCommandInteraction } from "discord.js";
import type { TFunction } from "i18next";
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
		t: TFunction,
		client: BotClient,
	): Promise<void> {
		const { isSuccess, amount } = await client.economy.gamble(
			interaction.user.id,
			this.successChance,
			interaction.guild.id,
		);

		const status = isSuccess ? "success" : "fail";
		const raw = (t as unknown as (key: string, opts: object) => unknown)(
			`economy.${this.action}.${status}`,
			{ returnObjects: true },
		);
		const messages = Array.isArray(raw) ? (raw as string[]) : [String(raw)];

		const message = messages[
			Math.floor(Math.random() * messages.length)
		].replaceAll("{{amount}}", amount.toString());
		await interaction.reply({
			embeds: [
				new EmbedBuilder()
					.setColor(isSuccess ? "Green" : "Red")
					.setDescription(message),
			],
		});
	}
}
