import { SlashCommandBuilder } from "discord.js";
import { GambleCommand } from "#core";

export default class Slut extends GambleCommand {
	protected readonly action = "slut";
	protected readonly successChance = 0.75;

	constructor() {
		super({
			data: new SlashCommandBuilder()
				.setName("slut")
				.setDescription(
					"Engage in some risky behavior to earn (or lose) some money!",
				),
			cooldown: "24h",
		});
	}
}
