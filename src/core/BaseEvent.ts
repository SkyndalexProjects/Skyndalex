import type { Client, ClientEvents } from "discord.js";

export abstract class BaseEvent<
	K extends keyof ClientEvents = keyof ClientEvents,
	C extends Client = Client,
> {
	protected constructor(
		readonly name: K,
		readonly once: boolean = false,
	) {}

	abstract execute(client: C, ...args: ClientEvents[K]): Promise<void> | void;
}
