import { randomBytes } from "node:crypto";
import Fastify, {
	type FastifyInstance,
	type FastifyReply,
	type FastifyRequest,
} from "fastify";
import { BotClient } from "#bot";
import fastifyCors from "@fastify/cors";
import fastifyCookie from "@fastify/cookie";
import { fromNodeHeaders } from "better-auth/node";
import { auth } from "../../auth.js";

declare module "fastify" {
	interface FastifyRequest {
		client: BotClient;
		user?: { id: string };
	}
}

export class DashboardServer {
	private static readonly SKIPPED_RESPONSE_HEADERS = new Set([
		"set-cookie",
		"content-length",
		"transfer-encoding",
		"connection",
	]);

	readonly app: FastifyInstance;
	private readonly client: BotClient;
	private readonly isProduction: boolean;
	private readonly allowedOrigins: string[];
	private readonly publicOrigin: string;
	private readonly apiPort: number;

	constructor(client: BotClient) {
		this.client = client;
		this.isProduction = process.env.NODE_ENV === "production";
		this.allowedOrigins = DashboardServer.buildAllowedOrigins(
			this.isProduction,
		);
		this.publicOrigin = process.env.BACKEND_URL || "http://localhost:3000";
		this.apiPort = Number(process.env.BACKEND_PORT || "3001");
		this.app = Fastify({
			logger: {
				transport: {
					target: "pino-pretty",
					options: {
						translateTime: "HH:MM:ss Z",
						ignore: "pid,hostname",
						colorize: true,
					},
				},
			},
			trustProxy: process.env.TRUST_PROXY ?? "127.0.0.1",
		});
	}

	readonly authenticate = async (
		request: FastifyRequest,
		reply: FastifyReply,
	) => {
		const session = await auth.api.getSession({
			headers: fromNodeHeaders(request.headers),
		});
		if (!session) {
			return reply
				.status(401)
				.send({ error: "Unauthorized", code: "UNAUTHENTICATED" });
		}
		request.user = { id: session.user.id };
	};

	async init() {
		const app = this.app;

		const cookieSecret = this.resolveCookieSecret();

		await app.register(fastifyCors, {
			origin: this.allowedOrigins,
			credentials: true,
		});

		await app.register(fastifyCookie, {
			secret: cookieSecret,
			parseOptions: {
				secure: this.isProduction,
				sameSite: "lax",
				httpOnly: true,
			},
		});

		await app.register(import("@fastify/rate-limit"), {
			max: 100,
			timeWindow: "1 minute",
		});

		app.addHook("preHandler", async (request: FastifyRequest) => {
			request.client = this.client;
		});

		app.addHook(
			"preHandler",
			async (request: FastifyRequest, reply: FastifyReply) => {
				if (request.method === "OPTIONS") return;

				const rawOrigin = request.headers.origin;
				if (!rawOrigin) return;

				let origin: string | null = null;
				try {
					origin = new URL(rawOrigin).origin;
				} catch {
					origin = null;
				}

				if (!origin || !this.allowedOrigins.includes(origin)) {
					request.log.warn({ origin: rawOrigin }, "Blocked origin");
					return reply.status(403).send({ error: "Forbidden origin" });
				}
			},
		);

		await this.registerAuthRoutes();

		await app.listen({
			port: this.apiPort,
			host: "127.0.0.1",
		});
	}

	private async registerAuthRoutes(): Promise<void> {
		await this.app.register(async (scope) => {
			scope.removeAllContentTypeParsers();
			scope.addContentTypeParser(
				"*",
				{ parseAs: "buffer" },
				(_request, body, done) => done(null, body),
			);

			scope.route({
				method: ["GET", "POST"],
				url: "/auth/*",
				handler: async (request: FastifyRequest, reply: FastifyReply) => {
					try {
						request.log.debug(
							{ method: request.method, url: request.url },
							"Forwarding request to better-auth",
						);

						const url = new URL(request.url, this.publicOrigin);
						const raw = request.body;
						const payload =
							Buffer.isBuffer(raw) &&
							raw.length > 0 &&
							request.method !== "GET" &&
							request.method !== "HEAD"
								? new Uint8Array(raw)
								: undefined;

						const authRequest = new Request(url, {
							method: request.method,
							headers: fromNodeHeaders(request.headers),
							body: payload,
						});

						const response = await auth.handler(authRequest);
						const responseBody = response.body
							? Buffer.from(await response.arrayBuffer())
							: null;

						this.copyFetchResponseHeaders(reply, response.headers);
						return reply.status(response.status).send(responseBody);
					} catch (error) {
						request.log.error({ err: error }, "Authentication error");
						return reply.status(500).send({
							error: "Internal authentication error",
							code: "AUTH_FAILURE",
						});
					}
				},
			});
		});
	}

	private resolveCookieSecret(): string {
		const secret = process.env.COOKIE_SECRET;
		if (secret) return secret;

		const env = process.env.NODE_ENV;
		if (env === "development" || env === "test") {
			this.app.log.warn(
				"COOKIE_SECRET is not set; using a random per-process secret (dev/test only)",
			);
			return randomBytes(32).toString("hex");
		}

		throw new Error(
			"COOKIE_SECRET must be set (only NODE_ENV=development or NODE_ENV=test may omit it)",
		);
	}

	private static buildAllowedOrigins(isProduction: boolean): string[] {
		const candidates = [
			process.env.BACKEND_URL,
			process.env.FRONTEND_URL,
			process.env.FRONTEND_DEV,
			...(process.env.DASHBOARD_ORIGINS?.split(",") ?? []),
			...(isProduction
				? []
				: ["http://localhost:3000", "http://localhost:5173"]),
		];

		const origins = new Set<string>();
		for (const candidate of candidates) {
			const value = candidate?.trim();
			if (!value) continue;
			try {
				origins.add(new URL(value).origin);
			} catch {
				throw new Error(`Invalid origin in configuration: "${value}"`);
			}
		}
		return [...origins];
	}

	copyFetchResponseHeaders(reply: FastifyReply, headers: Headers) {
		const headersWithSetCookie = headers as Headers & {
			getSetCookie?: () => string[];
		};

		const setCookies = headersWithSetCookie.getSetCookie?.() ?? [];

		headers.forEach((value, key) => {
			if (!DashboardServer.SKIPPED_RESPONSE_HEADERS.has(key.toLowerCase())) {
				reply.header(key, value);
			}
		});

		if (setCookies.length > 0) {
			reply.header("set-cookie", setCookies);
			return;
		}

		const fallbackSetCookie = headers.get("set-cookie");

		if (fallbackSetCookie) {
			reply.header("set-cookie", fallbackSetCookie);
		}
	}
}
