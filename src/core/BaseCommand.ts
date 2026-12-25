import type {
	ChatInputCommandInteraction,
	SlashCommandBuilder,
	SlashCommandOptionsOnlyBuilder,
} from "discord.js";
import type { TFunction } from "i18next";
import type { BotClient } from "#bot";

export type CommandData = SlashCommandBuilder | SlashCommandOptionsOnlyBuilder;

export interface CommandOptions {
	data: CommandData;
	cooldown?: Duration;
}

type Duration = number | `${number}${"s" | "m" | "h" | "d"}`;

const UNITS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };

export abstract class BaseCommand {
	readonly data: CommandData;
	readonly cooldownMs: number;

	protected constructor({ data, cooldown }: CommandOptions) {
		this.data = data;
		this.cooldownMs = cooldown ? this.parseDuration(cooldown) : 0;
	}

	abstract execute(
		interaction: ChatInputCommandInteraction,
		t: TFunction,
		client: BotClient,
	): Promise<void>;

	parseDuration(value: Duration): number {
		if (typeof value === "number") return value;

		const match = /^(\d+)([smhd])$/.exec(value);
		if (!match) throw new Error(`Invalid duration "${value}"`);

		return Number(match[1]) * UNITS[match[2] as keyof typeof UNITS];
	}
}
