import {
	Colors,
	ContainerBuilder,
	DiscordAPIError,
	MessageFlags,
	RESTJSONErrorCodes,
	SeparatorBuilder,
	SeparatorSpacingSize,
	TextDisplayBuilder,
	type ChatInputCommandInteraction,
	type MessageComponentInteraction,
	type ModalSubmitInteraction,
} from "discord.js";
import type { BotClient } from "./BotClient.js";
import { SystemError, UserError, type ErrorParams } from "../errors/index.js";
import {I18n} from "../i18n.js";

export type ErrorTarget =
	| ChatInputCommandInteraction
	| ModalSubmitInteraction
	| MessageComponentInteraction;

export interface ErrorHandlerOptions {
	verbose?: boolean;
	devChannelId?: string;
}

const USER_COLOR = 0xffb347;

export class ErrorHandler {
	constructor(
		private readonly client: BotClient,
		private readonly i18n: I18n,
		private readonly options: ErrorHandlerOptions = {},
	) {}

	async handle(error: unknown, interaction: ErrorTarget): Promise<void> {
		console.log("[ErrorHandler.handle]", error instanceof Error ? error.name : typeof error);

		if (error instanceof UserError) {
			if (this.options.verbose) {
				console.debug(`[user-error] ${this.describeSource(interaction)} → ${error.key}`);
			}
			await this.send(interaction, this.userContainer(error, interaction));
			return;
		}

		const systemError = SystemError.from(error);
		const source = this.describeSource(interaction);

		this.log(systemError, source);
		await this.send(
			interaction,
			this.systemContainer(systemError, source, interaction),
		);
		await this.report(systemError, source, interaction);
	}

	async handleGlobal(error: unknown, origin: string): Promise<void> {
		const systemError = SystemError.from(error);
		const source = `global:${origin}`;
		this.log(systemError, source);
		await this.report(systemError, source);
	}


	private userContainer(error: UserError, interaction: ErrorTarget) {
		const { locale } = interaction;
		const container = new ContainerBuilder()
			.setAccentColor(USER_COLOR)
			.addTextDisplayComponents(
				new TextDisplayBuilder().setContent("> " + this.t(error.key, locale, error.params),),
			);

		if (error.hint) {
			container
				.addSeparatorComponents(
					new SeparatorBuilder()
						.setDivider(false)
						.setSpacing(SeparatorSpacingSize.Small),
				)
				.addTextDisplayComponents(
					new TextDisplayBuilder().setContent(
						`-# 💡 ${this.t(error.hint, locale, error.params)}`,
					),
				);
		}
		return container;
	}

	private systemContainer(
		error: SystemError,
		source: string,
		interaction: ErrorTarget,
	) {
		const { locale } = interaction;
		return new ContainerBuilder()
			.setAccentColor(Colors.Red)
			.addTextDisplayComponents(
				new TextDisplayBuilder().setContent(
					`### 🛠️ ${this.t("errors.system.title", locale)}\n`
				),
			)
			.addSeparatorComponents(
				new SeparatorBuilder()
					.setDivider(true)
					.setSpacing(SeparatorSpacingSize.Small),
			)
			.addTextDisplayComponents(
				new TextDisplayBuilder().setContent(
					this.details(error, source, interaction, this.options.verbose ?? false),
				),
			);
	}

	private details(
		error: SystemError,
		source: string,
		interaction: ErrorTarget | undefined,
		detailed: boolean,
	): string {
		const origin = error.origin;
		const rows = [
			row("ID", `${ansi.cyan}${error.id}${ansi.reset}`),
			row("Source", source),
		];

		if (detailed) {
			rows.push(
				row("Error", `${ansi.red}${origin.name}${ansi.reset}: ${truncate(origin.message, 200)}`),
			);
			if (interaction) {
				rows.push(
					row("User", interaction.user.id),
					row("Guild", interaction.guildId ?? "DM"),
				);
			}
		}

		const blocks = [codeBlock("ansi", rows.join("\n"))];

		if (detailed) {
			blocks.push(codeBlock("js", this.formatStack(origin.stack)));
			if (Object.keys(error.context).length > 0) {
				blocks.push(
					codeBlock("json", truncate(JSON.stringify(error.context, bigintSafe, 2), 500)),
				);
			}
		}
		return blocks.join("\n");
	}


	private async send(interaction: ErrorTarget, container: ContainerBuilder) {
		const components = [container];
		try {
			if (interaction.replied) {
				await interaction.followUp({
					components,
					flags: [MessageFlags.IsComponentsV2],
				});
			} else if (interaction.deferred) {
				await interaction.editReply({
					components,
					flags: MessageFlags.IsComponentsV2,
				});
			} else {
				await interaction.reply({
					components,
					flags: [MessageFlags.IsComponentsV2],
				});
			}
		} catch (sendError) {
			if (
				sendError instanceof DiscordAPIError &&
				sendError.code === RESTJSONErrorCodes.UnknownInteraction
			) {
				return;
			}
			console.error("[ErrorHandler] Couldn't send an error:", sendError);
		}
	}

	private log(error: SystemError, source: string) {
		console.error(`[${error.id}] ${source}`, error.origin);
		if (Object.keys(error.context).length > 0) console.error(error.context);
	}

	private async report(error: SystemError, source: string, interaction?: ErrorTarget) {
		const channelId = this.options.devChannelId;
		if (!channelId) return;

		try {
			const channel = await this.client.channels.fetch(channelId);
			if (!channel?.isSendable()) return;

			await channel.send({
				flags: MessageFlags.IsComponentsV2,
				components: [
					new ContainerBuilder()
						.setAccentColor(Colors.DarkRed)
						.addTextDisplayComponents(
							new TextDisplayBuilder().setContent(`### 🚨 Unhandled error \`${error.id}\``),
						)
						.addSeparatorComponents(new SeparatorBuilder().setDivider(true))
						.addTextDisplayComponents(
							new TextDisplayBuilder().setContent(this.details(error, source, interaction, true)),
						),
				],
			});
		} catch (reportError) {
			console.error("[ErrorHandler] Sending report failed:", reportError);
		}
	}

	private t(key: string, locale: string, params?: ErrorParams): string {
		return (this.i18n.getT(locale) as (k: string, p?: ErrorParams) => string)(key, params);
	}

	formatStack(stack = "", max = 1200): string {
		const cleaned = stack
			.replaceAll(process.cwd(), ".")
			.split("\n")
			.filter((l) => !l.includes("node_modules") && !l.includes("node:internal"))
			.join("\n");
		return truncate(cleaned, max);
	}
	describeSource(i: ErrorTarget): string {
		if (i.isChatInputCommand()) {
			const path = [
				i.commandName,
				i.options.getSubcommandGroup(false),
				i.options.getSubcommand(false),
			]
				.filter(Boolean)
				.join(" ");
			return `/${path}`;
		}
		return `${i.isModalSubmit() ? "modal" : "component"}:${i.customId}`;
	}
}

const FENCE = "`".repeat(3);
const ESC = "\u001b[";
const ansi = {
	reset: `${ESC}0m`,
	gray: `${ESC}1;30m`,
	red: `${ESC}1;31m`,
	cyan: `${ESC}0;36m`,
};

const row = (label: string, value: string) =>
	`${ansi.gray}${label.padEnd(7)}${ansi.reset}${value}`;

const truncate = (text: string, max: number) =>
	text.length > max ? `${text.slice(0, max - 1)}…` : text;

const codeBlock = (lang: string, text: string) =>
	`${FENCE}${lang}\n${text.replace(/`{3}/g, "`\u200b``")}\n${FENCE}`;

const bigintSafe = (_: string, value: unknown) =>
	typeof value === "bigint" ? value.toString() : value;
