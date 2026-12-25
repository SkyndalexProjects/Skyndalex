import {
	MessageFlags,
	SlashCommandBuilder,
	type ChatInputCommandInteraction,
} from "discord.js";
import type { TFunction } from "i18next";
import { BaseCommand } from "#core";
import { BotClient } from "#bot";

export default class SlotMachine extends BaseCommand {
	constructor() {
		super({
			data: new SlashCommandBuilder()
				.setName("slot-machine")
				.setDescription("Play a game about slot-machine.")
				.addNumberOption((option) =>
					option
						.setName("bet")
						.setDescription("The amount of money to bet.")
						.setRequired(true),
				),
		});
	}

	async execute(
		interaction: ChatInputCommandInteraction,
		t: TFunction,
		client: BotClient,
	): Promise<void> {
		const bet = interaction.options.getNumber("bet", true);
		const symbols = [
			{ emoji: "🍒", weight: 30, multiplier: 2, name: "Cherry" },
			{ emoji: "🍋", weight: 25, multiplier: 3, name: "Lemon" },
			{ emoji: "🍊", weight: 20, multiplier: 4, name: "Orange" },
			{ emoji: "🍇", weight: 15, multiplier: 5, name: "Grapes" },
			{ emoji: "🔔", weight: 7, multiplier: 10, name: "Bell" },
			{ emoji: "💎", weight: 2, multiplier: 25, name: "Diamond" },
			{ emoji: "7️⃣", weight: 1, multiplier: 50, name: "Seven" },
		];
		const getRandomSymbol = () => {
			const totalWeight = symbols.reduce(
				(sum, symbol) => sum + symbol.weight,
				0,
			);

			let random = Math.random() * totalWeight;

			for (const symbol of symbols) {
				random -= symbol.weight;

				if (random < 0) {
					return symbol;
				}
			}

			return symbols[0];
		};
		const reels = Array.from({ length: 3 }, () =>
			Array.from({ length: 3 }, () => getRandomSymbol()),
		);
		const winLines = [
			[
				[0, 0],
				[0, 1],
				[0, 2],
			],
			[
				[1, 0],
				[1, 1],
				[1, 2],
			],
			[
				[2, 0],
				[2, 1],
				[2, 2],
			],
			[
				[0, 0],
				[1, 0],
				[2, 0],
			],
			[
				[0, 1],
				[1, 1],
				[2, 1],
			],
			[
				[0, 2],
				[1, 2],
				[2, 2],
			],

			[
				[0, 0],
				[1, 1],
				[2, 2],
			],
			[
				[0, 2],
				[1, 1],
				[2, 0],
			],
		];
		const winningLines = winLines
			.map((line) => {
				const lineSymbols = line.map(([row, column]) => reels[row][column]);

				const firstSymbol = lineSymbols[0];

				const isWinning = lineSymbols.every(
					(symbol) => symbol.name === firstSymbol.name,
				);

				if (!isWinning) return null;

				return {
					symbol: firstSymbol,
					multiplier: firstSymbol.multiplier,
					line,
				};
			})
			.filter((line) => line !== null);

		const totalMultiplier = winningLines.reduce(
			(sum, line) => sum + line.multiplier,
			0,
		);

		const winnings = bet * totalMultiplier;
		const embed = {
			title: "🎰 Slot Machine",
			description: [
				"```",
				reels
					.map((row) => row.map((symbol) => symbol.emoji).join("  "))
					.join("\n"),
				"```",
				winningLines.length > 0
					? `🎉 You won **${winnings}**!`
					: "💸 You lost!",
			].join("\n"),
			color: winningLines.length > 0 ? 0x2ecc71 : 0xe74c3c,
		};

		await interaction.reply({
			embeds: [embed],
		});

		//TODO: Add economy logic to deduct bet and add winnings to user's balance
	}
}
