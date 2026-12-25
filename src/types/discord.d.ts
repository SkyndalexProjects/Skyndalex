import "discord.js";
import type { PrismaClient } from "@prisma/client";

declare module "discord.js" {
	interface Client {
		readonly prisma: PrismaClient;
	}
}
export interface LocaleFieldOptions {
	name?: string;
	nameArgs?: Record<string, unknown>;
	value?: string;
	valueArgs?: Record<string, unknown>;
	rawName?: string;
	rawValue?: string;
	inline?: boolean;
}
