export type ErrorParams = Record<string, string | number>;

export class BotError extends Error {
	protected constructor(message: string, options?: { cause?: unknown }) {
		super(
			message,
			options?.cause !== undefined ? { cause: options.cause } : undefined,
		);
		this.name = new.target.name;
	}
}
