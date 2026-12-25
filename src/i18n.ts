import i18next, { type i18n, type TFunction } from "i18next";

import enResponses from "./locales/en/responses.json" with { type: "json" };
import plResponses from "./locales/pl/responses.json" with { type: "json" };

export type SupportedLocale = (typeof I18n.supported_locales)[number];

export class I18n {
	static readonly supported_locales = ["en", "pl"] as const;
	static readonly default_locale: SupportedLocale = "en";
	static readonly default_namespace = "responses";

	private readonly instance: i18n = i18next.createInstance();

	async init(): Promise<void> {
		if (this.instance.isInitialized) return;

		await this.instance.init({
			lng: I18n.default_locale,
			fallbackLng: I18n.default_locale,
			supportedLngs: [...I18n.supported_locales],
			load: "languageOnly",
			ns: [I18n.default_namespace],
			defaultNS: I18n.default_namespace,
			resources: {
				en: { [I18n.default_namespace]: enResponses },
				pl: { [I18n.default_namespace]: plResponses },
			},
			interpolation: { escapeValue: false },
		});
	}

	resolveLocale(locale?: string | null): SupportedLocale {
		const lang = locale?.split("-")[0]?.toLowerCase();
		return (I18n.supported_locales as readonly string[]).includes(lang ?? "")
			? (lang as SupportedLocale)
			: I18n.default_locale;
	}

	getT(locale?: string | null): TFunction {
		if (!this.instance.isInitialized) {
			throw new Error("I18n not initialized — call init() first.");
		}
		return this.instance.getFixedT(
			this.resolveLocale(locale),
			I18n.default_namespace,
		);
	}
}
