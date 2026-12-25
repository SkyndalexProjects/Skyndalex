import { SlashCommandBuilder } from "discord.js";
import { GambleCommand } from "#core";

export default class Work extends GambleCommand {
	protected readonly action = "work";
	protected readonly successChance = 0.75;

	constructor() {
		super({
			data: new SlashCommandBuilder()
				.setName("work")
				.setDescription("Work to earn (or lose) some money!"),
			cooldown: "24h",
		});
	}
}
