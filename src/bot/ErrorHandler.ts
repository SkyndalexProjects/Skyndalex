import { inspect } from "node:util";
import {
	bold,
	codeBlock,
	Colors,
	ContainerBuilder,
	DiscordAPIError,
	escapeCodeBlock,
	heading,
	HeadingLevel,
	inlineCode,
	MessageFlags,
	quote,
	RESTJSONErrorCodes,
	subtext,
	type ChatInputCommandInteraction,
	type MessageComponentInteraction,
	type ModalSubmitInteraction,
} from "discord.js";
import type { BotClient } from "./BotClient.js";
import { SystemError, UserError, type ErrorParams } from "../errors/index.js";

export type ErrorTarget =
	| ChatInputCommandInteraction
	| ModalSubmitInteraction
	| MessageComponentInteraction;

export interface ErrorHandlerOptions {
	verbose?: boolean;
	devChannelId?: string;
}

type Translate = (key: string, params?: ErrorParams) => string;

export class ErrorHandler {
	constructor(
		private readonly client: BotClient,
		private readonly options: ErrorHandlerOptions = {},
	) {}

	async handle(error: unknown, interaction: ErrorTarget): Promise<void> {
		const source = this.describeSource(interaction);

		if (error instanceof UserError) {
			if (this.options.verbose) {
				console.debug(`[user-error] ${source} → ${error.key}`);
			}
			await this.send(interaction, this.userContainer(error, interaction));
			return;
		}

		const systemError = this.log(error, source);
		const t = this.client.i18n.getT(interaction.locale);

		await this.send(
			interaction,
			this.errorContainer(
				Colors.Red,
				`🛠️ ${t("errors.system.title")}`,
				this.details(systemError, source, interaction, this.options.verbose),
			),
		);
		await this.report(systemError, source, interaction);
	}

	async handleGlobal(error: unknown, origin: string): Promise<void> {
		const source = `global:${origin}`;
		await this.report(this.log(error, source), source);
	}

	private log(error: unknown, source: string): SystemError {
		const systemError = SystemError.from(error);
		console.error(`[${systemError.id}] ${source}`, systemError.origin);
		if (this.hasContext(systemError)) {
			console.error(systemError.context);
		}
		return systemError;
	}

	private userContainer(error: UserError, { locale }: ErrorTarget) {
		const t = this.client.i18n.getT(locale) as unknown as Translate;
		const { key, params, hint } = error;

		const container = new ContainerBuilder()
			.setAccentColor(0xffb347)
			.addTextDisplayComponents((text) =>
				text.setContent(quote(t(key, params))),
			);

		if (hint) {
			container
				.addSeparatorComponents((separator) => separator.setDivider(false))
				.addTextDisplayComponents((text) =>
					text.setContent(subtext(`💡 ${t(hint, params)}`)),
				);
		}
		return container;
	}

	private async send(interaction: ErrorTarget, container: ContainerBuilder) {
		const payload = {
			components: [container],
			allowedMentions: { parse: [] },
			flags: MessageFlags.IsComponentsV2 as const,
		};

		try {
			if (interaction.replied) await interaction.followUp(payload);
			else if (interaction.deferred) await interaction.editReply(payload);
			else await interaction.reply(payload);
		} catch (sendError) {
			const expired =
				sendError instanceof DiscordAPIError &&
				sendError.code === RESTJSONErrorCodes.UnknownInteraction;
			if (!expired) {
				console.error("[ErrorHandler] Couldn't send an error:", sendError);
			}
		}
	}

	private async report(
		error: SystemError,
		source: string,
		interaction?: ErrorTarget,
	) {
		const { devChannelId } = this.options;
		if (!devChannelId) return;

		try {
			const channel = await this.client.channels.fetch(devChannelId);
			if (!channel?.isSendable()) return;

			await channel.send({
				components: [
					this.errorContainer(
						Colors.DarkRed,
						`🚨 Unhandled error ${inlineCode(error.id)}`,
						this.details(error, source, interaction, true),
					),
				],
				allowedMentions: { parse: [] },
				flags: MessageFlags.IsComponentsV2,
			});
		} catch (reportError) {
			console.error("[ErrorHandler] Sending report failed:", reportError);
		}
	}

	private errorContainer(color: number, title: string, body: string) {
		return new ContainerBuilder()
			.setAccentColor(color)
			.addTextDisplayComponents((text) =>
				text.setContent(heading(title, HeadingLevel.Three)),
			)
			.addSeparatorComponents((separator) => separator)
			.addTextDisplayComponents((text) => text.setContent(body));
	}

	private details(
		error: SystemError,
		source: string,
		interaction?: ErrorTarget,
		verbose = false,
	): string {
		const { id, origin, context } = error;
		const field = (label: string, value: string) =>
			`${bold(label)} ${inlineCode(value)}`;
		const blocks = [field("ID", id), field("Source", source)];

		if (!verbose) return blocks.join("\n");

		blocks.push(field("Error", origin.name));
		if (interaction) {
			blocks.push(
				field("User", interaction.user.id),
				field("Guild", interaction.guildId ?? "DM"),
			);
		}
		blocks.push(
			this.safeBlock("", origin.message, 200),
			this.safeBlock("js", this.formatStack(origin.stack), 1200),
		);
		if (this.hasContext(error)) {
			blocks.push(this.safeBlock("js", inspect(context, { depth: 3 }), 500));
		}
		return blocks.join("\n");
	}

	private hasContext({ context }: SystemError): boolean {
		return Object.keys(context).length > 0;
	}

	private safeBlock(language: string, content: string, max: number) {
		const safe = escapeCodeBlock(content || "(empty)");
		return codeBlock(
			language,
			safe.length > max ? `${safe.slice(0, max - 1)}…` : safe,
		);
	}

	formatStack(stack = ""): string {
		return stack
			.replaceAll(process.cwd(), ".")
			.split("\n")
			.filter((line) => !/node_modules|node:internal/.test(line))
			.join("\n");
	}

	describeSource(i: ErrorTarget): string {
		if (i.isChatInputCommand()) {
			const path = [
				i.commandName,
				i.options.getSubcommandGroup(false),
				i.options.getSubcommand(false),
			];
			return `/${path.filter(Boolean).join(" ")}`;
		}
		return `${i.isModalSubmit() ? "modal" : "component"}:${i.customId}`;
	}
}