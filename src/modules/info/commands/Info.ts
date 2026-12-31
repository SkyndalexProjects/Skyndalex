import os from "node:os";
import * as process from "node:process";
import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	type ChatInputCommandInteraction,
	ContainerBuilder,
	MessageFlags,
	SeparatorBuilder,
	SeparatorSpacingSize,
	SlashCommandBuilder,
	TextDisplayBuilder,
	version,
} from "discord.js";
import type { BotClient } from "#bot";
import { BaseCommand } from "#core";

export default class Info extends BaseCommand {
	constructor() {
		super({
			data: new SlashCommandBuilder()
				.setName("info")
				.setDescription("Information about the bot")
				.setIntegrationTypes([0, 1])
				.setContexts([0, 1, 2]),
		});
	}

	async execute(
		interaction: ChatInputCommandInteraction,
		client: BotClient,
	): Promise<void> {
		const locale = interaction.locale ?? "en-US";
		const t = client.i18n.getT(locale);
		const formatNumber = (num: number) => num.toLocaleString(locale);
		const text = (content: string) =>
			new TextDisplayBuilder().setContent(content);

		const botUptimeTimestamp = `<t:${Math.round(
			(client.readyTimestamp ?? Date.now()) / 1000,
		)}:R>`;
		const serverUptimeTimestamp = `<t:${Math.floor(
			Date.now() / 1000 - os.uptime(),
		)}:R>`;

		const cacheStatsTitle = text(t("info.cache_stats_title"));
		const cacheStats = text(
			t("info.cache_stats", {
				guilds: formatNumber(client.guilds.cache.size),
				users: formatNumber(client.users.cache.size),
				channels: formatNumber(client.channels.cache.size),
				emojis: formatNumber(client.emojis.cache.size),
			}),
		);

		const { codeStats } = client;
		const codeStatsTitle = text(t("info.code_stats_title"));
		const codeStatsText = text(
			t("info.code_stats", {
				lines: formatNumber(codeStats.total),
				files: formatNumber(codeStats.files),
			}),
		);

		const memUsage = process.memoryUsage();
		const heapUsedMB = Math.round(memUsage.heapUsed / 1024 / 1024);
		const heapTotalMB = Math.round(memUsage.heapTotal / 1024 / 1024);
		const rssMB = Math.round(memUsage.rss / 1024 / 1024);
		const externalMB = Math.round(memUsage.external / 1024 / 1024);

		const totalSystemMemMB = Math.round(os.totalmem() / 1024 / 1024);
		const freeSystemMemMB = Math.round(os.freemem() / 1024 / 1024);
		const usedSystemMemMB = totalSystemMemMB - freeSystemMemMB;

		const systemStatsTitle = text(t("info.system_stats_title"));
		const systemStats = text(
			t("info.system_stats", {
				heapUsed: heapUsedMB,
				heapTotal: heapTotalMB,
				heapBar: this.buildResourceBar(heapUsedMB, heapTotalMB),
				rss: rssMB,
				external: externalMB,
				usedMem: Math.round(usedSystemMemMB / 1024),
				totalMem: Math.round(totalSystemMemMB / 1024),
				memBar: this.buildResourceBar(usedSystemMemMB, totalSystemMemMB),
				freeMem: Math.round(freeSystemMemMB / 1024),
				botUptime: botUptimeTimestamp,
				serverUptime: serverUptimeTimestamp,
				interpolation: { escapeValue: false },
			}),
		);

		const packagesVersionTitle = text(t("info.packages_version_title"));
		const packagesVersion = text(
			t("info.packages_version", {
				discordjs: version,
				nodejs: process.versions.node,
				osName: os.platform() === "win32" ? "Windows" : os.platform(),
				osVersion: os.release(),
				interpolation: { escapeValue: false },
			}),
		);

		const addButton = new ButtonBuilder()
			.setLabel(t("info.buttons.add"))
			.setStyle(ButtonStyle.Link)
			.setURL(process.env.APP_DIRECTORY || "https://default-invite-url.com");

		const websiteButton = new ButtonBuilder()
			.setLabel(t("info.buttons.website"))
			.setStyle(ButtonStyle.Link)
			.setURL(process.env.FRONTEND_URL || "https://default-website-url.com");

		const dashboardButton = new ButtonBuilder()
			.setLabel(t("info.buttons.dashboard"))
			.setStyle(ButtonStyle.Link)
			.setURL(process.env.FRONTEND_URL || "https://default-dashboard-url.com");

		const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
			addButton,
			websiteButton,
			dashboardButton,
		);

		const separator = new SeparatorBuilder().setSpacing(
			SeparatorSpacingSize.Large,
		);

		const container = new ContainerBuilder()
			.addTextDisplayComponents(cacheStatsTitle)
			.addSeparatorComponents(separator)
			.addTextDisplayComponents(cacheStats)
			.addSeparatorComponents(separator)
			.addTextDisplayComponents(codeStatsTitle, codeStatsText)
			.addSeparatorComponents(separator)
			.addTextDisplayComponents(systemStatsTitle, systemStats)
			.addTextDisplayComponents(packagesVersionTitle, packagesVersion)
			.addSeparatorComponents(separator)
			.addActionRowComponents(actionRow);

		await interaction.reply({
			flags: MessageFlags.IsComponentsV2,
			components: [container],
		});
	}

	private buildResourceBar(used: number, total: number): string {
		const percentage = Math.round((used / total) * 100);
		const barLength = 10;
		const filledLength = Math.round((percentage / 100) * barLength);
		const bar = "█".repeat(filledLength) + "░".repeat(barLength - filledLength);
		return `${bar} ${percentage}%`;
	}
}