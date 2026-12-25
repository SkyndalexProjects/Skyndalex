import "dotenv/config";
import { betterAuth } from "better-auth";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { prismaAdapter } from "better-auth/adapters/prisma";

interface DiscordUser {
	id: string;
	username: string;
	discriminator: string;
	global_name: string | null;
	avatar: string | null;
	bot?: boolean;
	system?: boolean;
	mfa_enabled?: boolean;
	banner?: string | null;
	accent_color?: number | null;
	locale?: string;
	verified?: boolean;
	email?: string | null;
	flags?: number;
	premium_type?: number;
	public_flags?: number;
	avatar_decoration_data?: {
		asset: string;
		sku_id: string;
	} | null;
}

interface DiscordGuildMember {
	user?: DiscordUser;
	nick?: string | null;
	avatar?: string | null;
	banner?: string | null;
	roles: string[];
	joined_at: string; // ISO8601
	premium_since?: string | null;
	deaf: boolean;
	mute: boolean;
	flags: number;
	pending?: boolean;
	permissions?: string;
	communication_disabled_until?: string | null;
}

interface DiscordUserInfo {
	user: {
		name: string;
		email: string;
		image: string | undefined;
		emailVerified: boolean;
		discordId: string;
	};
	data: DiscordUser;
}
class ConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ConfigError";
	}
}

class DiscordApiError extends Error {
	readonly status: number | undefined;

	constructor(message: string, status?: number) {
		super(message);
		this.name = "DiscordApiError";
		this.status = status;
	}
}

class AccessDeniedError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "AccessDeniedError";
	}
}

class AuthConfig {
	private static readonly STATIC_ORIGINS = [
		"https://beta.skyndalex.com",
		"https://skyndalex.com",
		"https://api.skyndalex.com",
	];

	readonly isProd: boolean;
	readonly databaseUrl: string;
	readonly backendUrl: string;
	readonly oauthDomain: string | undefined;
	readonly trustedOrigins: string[];
	readonly discord: {
		clientId: string;
		clientSecret: string;
		requiredGuildId: string;
		requiredRoleId: string;
	};
	readonly huggingface: {
		clientId: string;
		clientSecret: string;
	};

	constructor(source: NodeJS.ProcessEnv = process.env) {
		const need = (name: string) => AuthConfig.require(source, name);

		this.isProd = source.NODE_ENV === "production";
		this.databaseUrl = need("DATABASE_URL");
		this.backendUrl = need("BACKEND_URL");
		this.oauthDomain = this.isProd ? need("OAUTH_DOMAIN") : undefined;

		this.discord = {
			clientId: need("CLIENT_ID"),
			clientSecret: need("CLIENT_SECRET"),
			requiredGuildId: need("DISCORD_REQUIRED_GUILD_ID"),
			requiredRoleId: need("DISCORD_REQUIRED_ROLE_ID"),
		};
		this.huggingface = {
			clientId: need("HF_CLIENT_ID"),
			clientSecret: need("HF_APP_SECRET"),
		};

		this.trustedOrigins = [
			source.FRONTEND_URL,
			source.FRONTEND_DEV,
			...AuthConfig.STATIC_ORIGINS,
		].filter((o): o is string => Boolean(o));
	}

	private static require(source: NodeJS.ProcessEnv, name: string): string {
		const value = source[name];
		if (!value || value.trim() === "") {
			throw new ConfigError(`Missing required environment variable: ${name}`);
		}
		return value;
	}
}

class DiscordClient {
	private readonly baseUrl: string;
	private readonly timeoutMs: number;

	constructor(baseUrl = "https://discord.com/api", timeoutMs = 5_000) {
		this.baseUrl = baseUrl;
		this.timeoutMs = timeoutMs;
	}

	async getCurrentUser(accessToken: string): Promise<DiscordUser> {
		const res = await this.request("/users/@me", accessToken);
		if (!res.ok) {
			throw new DiscordApiError(
				`Failed to fetch Discord user (${res.status})`,
				res.status,
			);
		}
		const body = await DiscordClient.readJson(res);
		if (!DiscordClient.isUser(body)) {
			throw new DiscordApiError("Unexpected Discord user payload");
		}
		return body;
	}

	async getGuildMember(
		accessToken: string,
		guildId: string,
	): Promise<DiscordGuildMember | null> {
		const res = await this.request(
			`/users/@me/guilds/${guildId}/member`,
			accessToken,
		);
		if (res.status === 404) return null;
		if (!res.ok) {
			throw new DiscordApiError(
				`Failed to fetch Discord guild member (${res.status})`,
				res.status,
			);
		}
		const body = await DiscordClient.readJson(res);
		if (!DiscordClient.isGuildMember(body)) {
			throw new DiscordApiError("Unexpected Discord guild member payload");
		}
		return body;
	}

	private request(path: string, accessToken: string): Promise<Response> {
		return fetch(`${this.baseUrl}${path}`, {
			headers: { Authorization: `Bearer ${accessToken}` },
			signal: AbortSignal.timeout(this.timeoutMs),
		});
	}

	private static async readJson(res: Response): Promise<unknown> {
		try {
			return await res.json();
		} catch {
			return null;
		}
	}

	private static isUser(value: unknown): value is DiscordUser {
		if (typeof value !== "object" || value === null) return false;
		const v = value as Partial<DiscordUser>;
		return typeof v.id === "string" && typeof v.username === "string";
	}

	private static isGuildMember(value: unknown): value is DiscordGuildMember {
		if (typeof value !== "object" || value === null) return false;
		const v = value as Partial<DiscordGuildMember>;
		return (
			Array.isArray(v.roles) && v.roles.every((r) => typeof r === "string")
		);
	}
}

class DiscordGuildAccessPolicy {
	private readonly client: DiscordClient;
	private readonly guildId: string;
	private readonly roleId: string;

	constructor(client: DiscordClient, guildId: string, roleId: string) {
		this.client = client;
		this.guildId = guildId;
		this.roleId = roleId;
	}

	async assertAllowed(accessToken: string): Promise<void> {
		const member = await this.client.getGuildMember(accessToken, this.guildId);
		if (!member) {
			throw new AccessDeniedError("User is not a member of the required guild");
		}
		if (!member.roles.includes(this.roleId)) {
			throw new AccessDeniedError("User does not have the required role");
		}
	}
}

class DiscordUserInfoProvider {
	private readonly client: DiscordClient;
	private readonly policy: DiscordGuildAccessPolicy;

	constructor(client: DiscordClient, policy: DiscordGuildAccessPolicy) {
		this.client = client;
		this.policy = policy;
	}

	async getUserInfo(token: {
		accessToken?: string | undefined;
	}): Promise<DiscordUserInfo> {
		const accessToken = token.accessToken;
		if (!accessToken) {
			throw new DiscordApiError("Discord did not return an access token");
		}

		const discordUser = await this.client.getCurrentUser(accessToken);
		await this.policy.assertAllowed(accessToken);

		return DiscordUserInfoProvider.toUserInfo(discordUser);
	}

	private static toUserInfo(u: DiscordUser): DiscordUserInfo {
		return {
			user: {
				name: u.global_name ?? u.username,
				email: `${u.id}@discord.skyndalex.com`,
				image: u.avatar
					? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png`
					: undefined,
				emailVerified: true,
				discordId: u.id,
			},
			data: u,
		};
	}
}

class AuthFactory {
	private readonly config: AuthConfig;
	private readonly prisma: PrismaClient;
	private readonly discordUserInfo: DiscordUserInfoProvider;

	constructor(
		config: AuthConfig,
		prisma: PrismaClient,
		discordUserInfo: DiscordUserInfoProvider,
	) {
		this.config = config;
		this.prisma = prisma;
		this.discordUserInfo = discordUserInfo;
	}

	create() {
		const { config } = this;

		return betterAuth({
			database: prismaAdapter(this.prisma, {
				provider: "postgresql",
			}),
			emailAndPassword: {
				enabled: false,
			},
			socialProviders: {
				discord: {
					clientId: config.discord.clientId,
					clientSecret: config.discord.clientSecret,
					disableDefaultScope: true,
					scope: ["identify", "guilds", "guilds.members.read"],
					// @ts-expect-error
					getUserInfo: (token) => this.discordUserInfo.getUserInfo(token),
				},
				huggingface: {
					clientId: config.huggingface.clientId,
					clientSecret: config.huggingface.clientSecret,
					disableSignUp: true,
				},
			},
			user: {
				additionalFields: {
					discordId: {
						type: "string",
						unique: false,
						required: false,
					},
				},
			},
			account: {
				accountLinking: {
					enabled: true,
					trustedProviders: ["discord"],
					allowDifferentEmails: true,
					updateUserInfoOnLink: true,
				},
			},
			advanced: {
				useSecureCookies: config.isProd,
				crossSubDomainCookies: {
					enabled: config.isProd,
					domain: config.oauthDomain,
				},
				cookiePrefix: "skyndalex",
			},
			session: {
				cookieCache: {
					enabled: true,
					maxAge: 15 * 60,
				},
			},
			basePath: "/auth",
			baseURL: config.backendUrl,
			trustedOrigins: config.trustedOrigins,
		});
	}
}

const config = new AuthConfig();

const prisma = new PrismaClient({
	adapter: new PrismaPg({ connectionString: config.databaseUrl }),
});

const discordClient = new DiscordClient();
const accessPolicy = new DiscordGuildAccessPolicy(
	discordClient,
	config.discord.requiredGuildId,
	config.discord.requiredRoleId,
);
const discordUserInfo = new DiscordUserInfoProvider(discordClient, accessPolicy);

export const auth = new AuthFactory(config, prisma, discordUserInfo).create();