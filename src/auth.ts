import "dotenv/config";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import type { DiscordProfile } from "better-auth/social-providers";
import { prisma } from "./db.js";
interface DiscordGuildMember {
	roles: string[];
}

class DiscordUserInfoProvider {
	private static readonly API_URL = "https://discord.com/api";
	private static readonly TIMEOUT_MS = 5_000;

	private readonly guildId: string;
	private readonly roleId: string;

	constructor(guildId: string, roleId: string) {
		this.guildId = guildId;
		this.roleId = roleId;
	}

	async getUserInfo(token: { accessToken?: string | undefined }) {
		const { accessToken } = token;
		if (!accessToken) {
			throw new Error("Discord did not return an access token");
		}

		const user = await this.fetchUser(accessToken);
		await this.assertGuildAccess(accessToken);

		return this.toUserInfo(user);
	}

	private async fetchUser(accessToken: string): Promise<DiscordProfile> {
		const res = await this.request("/users/@me", accessToken);
		if (!res.ok) {
			throw new Error(`Failed to fetch Discord user (${res.status})`);
		}

		const body = (await this.readJson(res)) as Partial<DiscordProfile> | null;
		if (typeof body?.id !== "string" || typeof body.username !== "string") {
			throw new Error("Unexpected Discord user payload");
		}
		return body as DiscordProfile;
	}

	private async assertGuildAccess(accessToken: string): Promise<void> {
		const res = await this.request(
			`/users/@me/guilds/${this.guildId}/member`,
			accessToken,
		);
		if (res.status === 404) {
			throw new Error("User is not a member of the required guild");
		}
		if (!res.ok) {
			throw new Error(`Failed to fetch Discord guild member (${res.status})`);
		}

		const body = (await this.readJson(
			res,
		)) as Partial<DiscordGuildMember> | null;
		if (
			!Array.isArray(body?.roles) ||
			!body.roles.every((role) => typeof role === "string")
		) {
			throw new Error("Unexpected Discord guild member payload");
		}
		if (!body.roles.includes(this.roleId)) {
			throw new Error("User does not have the required role");
		}
	}

	private request(path: string, accessToken: string): Promise<Response> {
		return fetch(`${DiscordUserInfoProvider.API_URL}${path}`, {
			headers: { Authorization: `Bearer ${accessToken}` },
			signal: AbortSignal.timeout(DiscordUserInfoProvider.TIMEOUT_MS),
		});
	}

	private readJson(res: Response): Promise<unknown> {
		return res.json().catch(() => null);
	}

	private toUserInfo(user: DiscordProfile) {
		return {
			user: {
				name: user.global_name ?? user.username,
				email: `${user.id}@discord.skyndalex.com`,
				image: user.avatar
					? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png`
					: undefined,
				emailVerified: true,
				discordId: user.id,
			},
			data: user,
		};
	}
}

class Auth {
	private static readonly STATIC_ORIGINS = [
		"https://beta.skyndalex.com",
		"https://skyndalex.com",
		"https://api.skyndalex.com",
	];

	private readonly env: NodeJS.ProcessEnv;

	constructor(env: NodeJS.ProcessEnv = process.env) {
		this.env = env;
	}

	create() {
		const isProd = this.env.NODE_ENV === "production";
		this.requireEnv("DATABASE_URL");
		const discord = new DiscordUserInfoProvider(
			this.requireEnv("DISCORD_REQUIRED_GUILD_ID"),
			this.requireEnv("DISCORD_REQUIRED_ROLE_ID"),
		);

		return betterAuth({
			database: prismaAdapter(prisma, {
				provider: "postgresql",
			}),
			emailAndPassword: {
				enabled: false,
			},
			socialProviders: {
				discord: {
					clientId: this.requireEnv("CLIENT_ID"),
					clientSecret: this.requireEnv("CLIENT_SECRET"),
					disableDefaultScope: true,
					scope: ["identify", "guilds", "guilds.members.read"],
					getUserInfo: (token) => discord.getUserInfo(token),
				},
				huggingface: {
					clientId: this.requireEnv("HF_CLIENT_ID"),
					clientSecret: this.requireEnv("HF_APP_SECRET"),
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
				useSecureCookies: isProd,
				crossSubDomainCookies: {
					enabled: isProd,
					domain: isProd ? this.requireEnv("OAUTH_DOMAIN") : undefined,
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
			baseURL: this.requireEnv("BACKEND_URL"),
			trustedOrigins: this.getTrustedOrigins(),
		});
	}

	private getTrustedOrigins(): string[] {
		return [
			this.env.FRONTEND_URL,
			this.env.FRONTEND_DEV,
			...Auth.STATIC_ORIGINS,
		].filter((origin): origin is string => Boolean(origin));
	}

	private requireEnv(name: string): string {
		const value = this.env[name];
		if (!value?.trim()) {
			throw new Error(`Missing required environment variable: ${name}`);
		}
		return value;
	}
}

export const auth = new Auth().create();
