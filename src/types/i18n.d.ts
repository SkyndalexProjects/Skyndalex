import type enResponses from "../locales/en/responses.json";

declare module "i18next" {
	interface CustomTypeOptions {
		resources: { responses: typeof enResponses };
		defaultNS: "responses";
	}
}
