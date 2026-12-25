import { SlashCommandBuilder } from "discord.js";
import { GambleCommand } from "#core";

export default class Crime extends GambleCommand {
	protected readonly action = "crime";
	protected readonly successChance = 0.75;

	constructor() {
		super({
			data: new SlashCommandBuilder()
				.setName("crime")
				.setDescription("Commit a crime to earn (or lose) some money!"),
			cooldown: "24h",
		});
	}
}
