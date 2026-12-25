import type {
	MessageComponentInteraction,
	ModalSubmitInteraction,
} from "discord.js";
import type { TFunction } from "i18next";
import type { BotClient } from "#bot";

export type ComponentInteraction =
	| MessageComponentInteraction
	| ModalSubmitInteraction;

export interface ComponentOptions {
	customId: string;
	cooldown?: Duration;
}

type Duration = number | `${number}${"s" | "m" | "h" | "d"}`;

const UNITS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };

export abstract class BaseComponent {
	readonly customId: string;
	readonly cooldownMs: number;

	protected constructor({ customId, cooldown }: ComponentOptions) {
		this.customId = customId;
		this.cooldownMs = cooldown ? this.parseDuration(cooldown) : 0;
	}

	abstract execute(
		interaction: ComponentInteraction,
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
