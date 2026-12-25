export interface BaseModule {
	readonly name: string;

	load(): Promise<void> | void;
	unload(): Promise<void> | void;
}
