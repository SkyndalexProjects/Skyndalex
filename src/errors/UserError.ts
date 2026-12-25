import { BotError, type ErrorParams } from "./BotError.js";

export interface UserErrorOptions {
    params?: ErrorParams;
    hint?: string;
    cause?: unknown;
}

export class UserError extends BotError {
    readonly params: ErrorParams;
    readonly hint?: string;

    constructor(
        readonly key: string,
        options: UserErrorOptions = {},
    ) {

        super(key, { cause: options.cause });
        this.params = options.params ?? {};
        this.hint = options.hint;
    }
}