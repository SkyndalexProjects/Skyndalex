import type {
	ChatInputCommandInteraction,
	SlashCommandBuilder,
	SlashCommandOptionsOnlyBuilder,
} from "discord.js";
import ms from "ms";
import type { BotClient } from "#bot";

export type CommandData = SlashCommandBuilder | SlashCommandOptionsOnlyBuilder;
export type Duration = number | ms.StringValue;

export interface CommandOptions {
	data: CommandData;
	cooldown?: Duration;
}

export abstract class BaseCommand {
	readonly data: CommandData;
	readonly cooldownMs: number;

	protected constructor({ data, cooldown }: CommandOptions) {
		this.data = data;
		this.cooldownMs =
			typeof cooldown === "string" ? ms(cooldown) : (cooldown ?? 0);
	}

	abstract execute(
		interaction: ChatInputCommandInteraction,
		client: BotClient,
	): Promise<void>;
}
