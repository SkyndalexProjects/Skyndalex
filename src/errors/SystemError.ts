// src/errors/SystemError.ts
import { randomBytes } from "node:crypto";
import { BotError } from "./BotError.js";

export class SystemError extends BotError {
    readonly id = randomBytes(4).toString("hex"); // np. "a3f9c21e"

    constructor(
        message: string,
        readonly context: Record<string, unknown> = {},
        options?: { cause?: unknown },
    ) {
        super(message, options);
    }

    static from(error: unknown): SystemError {
        if (error instanceof SystemError) return error;
        const message = error instanceof Error ? error.message : String(error);
        return new SystemError(message, {}, { cause: error });
    }

    get origin(): Error {
        return this.cause instanceof Error ? this.cause : this;
    }
}