import type {
	MessageComponentInteraction,
	ModalSubmitInteraction,
} from "discord.js";
import type { TFunction } from "i18next";
import ms from "ms";
import type { BotClient } from "#bot";
import type { Duration } from "./BaseCommand.js";

export type ComponentInteraction =
	| MessageComponentInteraction
	| ModalSubmitInteraction;

export interface ComponentOptions {
	customId: string;
	cooldown?: Duration;
}

export abstract class BaseComponent {
	readonly customId: string;
	readonly cooldownMs: number;

	protected constructor({ customId, cooldown }: ComponentOptions) {
		this.customId = customId;
		this.cooldownMs =
			typeof cooldown === "string" ? ms(cooldown) : (cooldown ?? 0);
	}

	abstract execute(
		interaction: ComponentInteraction,
		client: BotClient,
	): Promise<void>;
}
