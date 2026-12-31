import { Events, Interaction } from "discord.js";
import { BaseEvent } from "#core";
import type { BotClient, ModuleInteraction } from "#bot";

export default class InteractionCreateEvent extends BaseEvent<
	Events.InteractionCreate,
	BotClient
> {
	constructor() {
		super(Events.InteractionCreate);
	}

	async execute(
		client: BotClient,
		interaction: Interaction<"cached">,
	): Promise<void> {
		if (
			!interaction.isChatInputCommand() &&
			!interaction.isMessageComponent() &&
			!interaction.isModalSubmit()
		) {
			return;
		}

		try {
			await client.modules.execute(interaction, client);
		} catch (error) {
			await client.errors.handle(error, interaction);
		}
	}
}
