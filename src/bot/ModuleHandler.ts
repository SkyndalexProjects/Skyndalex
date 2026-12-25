import { readdir } from "node:fs/promises";
import {
	Collection,
	MessageFlags,
	type ChatInputCommandInteraction,
	type MessageComponentInteraction,
	type ModalSubmitInteraction, Interaction,
} from "discord.js";
import type { I18n } from "../i18n.js";
import type { BotClient } from "#bot";
import { BaseCommand, BaseComponent, type CooldownManager } from "#core";
import {UserError} from "../errors/index.js";

export type ModuleInteraction =
	| ChatInputCommandInteraction<"cached">
	| MessageComponentInteraction<"cached">
	| ModalSubmitInteraction<"cached">;

export class ModuleHandler {
	private readonly commands = new Collection<string, BaseCommand>();
	private readonly components = new Collection<string, BaseComponent>();

	constructor(
		private readonly i18n: I18n,
		private readonly cooldowns: CooldownManager,
	) {}

	register(module: BaseCommand | BaseComponent): void {
		if (module instanceof BaseCommand) {
			const name = module.data.name;

			if (this.commands.has(name)) {
				throw new Error(`Command "${name}" is already registered.`);
			}

			this.commands.set(name, module);
			return;
		}

		if (module instanceof BaseComponent) {
			const customId = module.customId;

			if (this.components.has(customId)) {
				throw new Error(`Component "${customId}" is already registered.`);
			}

			this.components.set(customId, module);
			return;
		}

		throw new Error("Unsupported module type.");
	}

	async loadModules(directory: URL): Promise<void> {
		const files = await readdir(directory, { recursive: true });

		for (const file of files) {
			const normalized = file.replaceAll("\\", "/");

			if (!/(^|\/)(commands|components)\/[^/]+\.(ts|js)$/.test(normalized)) {
				continue;
			}
			if (normalized.endsWith(".d.ts")) continue;

			const module = await import(new URL(normalized, directory).href);

			if (typeof module.default !== "function") {
				console.warn(`${normalized}: Default export is not a class.`);
				continue;
			}

			this.register(new module.default() as BaseCommand | BaseComponent);
		}
	}
	async execute(
		interaction: Interaction<'cached'>,
		client: BotClient,
	): Promise<void> {
		if (interaction.isChatInputCommand()) {
			await this.executeCommand(interaction, client);
			return;
		}

		if (
			interaction.isMessageComponent() ||
			interaction.isModalSubmit()
		) {
			await this.executeComponent(interaction, client);
		}
	}

	getDefinitions() {
		return this.commands.map((command) => command.data.toJSON());
	}

	private async executeCommand(
		interaction: ChatInputCommandInteraction<"cached">,
		client: BotClient,
	): Promise<void> {
		const command = this.commands.get(interaction.commandName);
		if (!command) throw new UserError("errors.commandNotFound");

		const t = this.i18n.getT(interaction.locale);

		await this.executeWithCooldown(
			interaction,
			command.data.name,
			command.cooldownMs,
			() => command.execute(interaction, t, client),
		);
	}
	private async executeComponent(
		interaction:
			| MessageComponentInteraction<"cached">
			| ModalSubmitInteraction<"cached">,
		client: BotClient,
	): Promise<void> {
		const component = this.components.get(interaction.customId);
		if (!component) throw new UserError("errors.componentNotFound");

		const t = this.i18n.getT(interaction.locale);

		await this.executeWithCooldown(
			interaction,
			component.customId,
			component.cooldownMs,
			() => component.execute(interaction, t, client),
		);
	}

	private async executeWithCooldown(
		interaction: ModuleInteraction,
		key: string,
		cooldownMs: number,
		execute: () => Promise<void>,
	): Promise<void> {
		const userId = interaction.user.id;
		const guildId = interaction.guildId;

		if (cooldownMs > 0) {
			const until = await this.cooldowns.claim(userId, guildId, key, cooldownMs);
			if (until) {
				const ts = Math.floor(until.getTime() / 1000);
				throw new UserError("errors.onCooldown", {
					params: { relative: `<t:${ts}:R>`, full: `<t:${ts}:F>` },
				});
			}
		}

		try {
			await execute();
		} catch (error) {
			// Nieudana komenda nie powinna zjadać cooldownu
			if (cooldownMs > 0) {
				await this.cooldowns.release(userId, key, guildId).catch(() => {});
			}
			throw error; // reszta to robota ErrorHandlera
		}
	}
}
