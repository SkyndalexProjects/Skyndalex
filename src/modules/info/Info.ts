import {
    SlashCommandBuilder,
    type ChatInputCommandInteraction,
} from "discord.js";
import type { TFunction } from "i18next";
import { BaseCommand } from "#core";

export default class Info extends BaseCommand {
    constructor() {
        super({
            data: new SlashCommandBuilder()
                .setName("info")
                .setDescription("Check bot latency."),
            cooldown: "5s",
        });
    }

    async execute(
        interaction: ChatInputCommandInteraction,
        t: TFunction,
    ): Promise<void> {

    }
}
