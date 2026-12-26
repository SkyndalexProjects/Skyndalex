import {
	type ColorResolvable,
	EmbedBuilder as EmbedBuilderBase,
	type RestOrArray,
} from "discord.js";
import type { LocaleFieldOptions } from "../types/discord.js";
import type { BotClient } from "#bot";

export class EmbedBuilder extends EmbedBuilderBase {
	locale: string;
	private translate(key: string, options?: Record<string, unknown>): string {
		return this.client.i18n.getT(this.locale)(
			key,
			options as never,
		) as unknown as string;
	}

	constructor(
		private readonly client: BotClient,
		locale: string,
	) {
		super();
		this.locale = locale;
	}
	protected mapField(field: LocaleFieldOptions) {
		return {
			name:
				field.rawName ??
				(field.name
					? this.translate(field.name, {
							...field.nameArgs,
						})
					: ""),
			value: field.rawValue ?? field.value ?? "",
			inline: field.inline,
		};
	}
	setTitle(title: string, args = {}): this {
		return super.setTitle(this.translate(title, { ...args }));
	}

	setDescription(description: string, args = {}): this {
		super.setDescription(this.translate(description, { ...args }));
		return this;
	}

	setRawDescription(description: string): this {
		super.setDescription(description);
		return this;
	}

	setFooter({
		text,
		textArgs,
		iconURL,
	}: {
		text: string;
		textArgs?: Record<string, string>;
		iconURL?: string;
	}): this {
		return super.setFooter({
			text: this.translate(text, { ...textArgs }),
			iconURL,
		});
	}
	setColor(color: ColorResolvable): this {
		return super.setColor(color);
	}
	addFields(...fields: RestOrArray<LocaleFieldOptions>): this {
		const fieldsArray = (
			Array.isArray(fields[0]) ? fields[0] : fields
		) as LocaleFieldOptions[];
		return super.addFields(...fieldsArray.map((field) => this.mapField(field)));
	}
}
