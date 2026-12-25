import { readdir } from "node:fs/promises";
import { BotClient } from "#bot";
import { BaseEvent } from "#core";

export class EventHandler {
	async loadEvents(client: BotClient, path: string) {
		const files = await readdir(new URL(path, import.meta.url));

		for (const file of files) {
			if (!file.endsWith(".js") && !file.endsWith(".ts")) continue;
			const event = new (
				await import(`../events/${file}`)
			).default() as BaseEvent;
			console.log("event", event);
			client.on(event.name, (...events) => event.execute(client, ...events));
		}
	}
}
