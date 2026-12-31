import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "#db";
export class CooldownManager {
	async claim(
		userId: string,
		guildId: string,
		action: string,
		ms: number,
	): Promise<Date | null> {
		const now = new Date();
		const expiresAt = new Date(now.getTime() + ms);

		if (!guildId) {
			guildId = userId;
		}

		const updated = await prisma.cooldown.updateMany({
			where: { userId, action, guildId, expiresAt: { lte: now } },
			data: { expiresAt },
		});
		if (updated.count > 0) return null;

		try {
			await prisma.cooldown.create({
				data: { userId, guildId, action, expiresAt },
			});
			return null;
		} catch (e) {
			if (
				e instanceof Prisma.PrismaClientKnownRequestError &&
				e.code === "P2002"
			) {
				const row = await prisma.cooldown.findUnique({
					where: { guildId_userId_action: { guildId, userId, action } },
				});
				return row?.expiresAt ?? new Date(now.getTime() + 1_000);
			}
			throw e;
		}
	}

	async release(
		userId: string,
		action: string,
		guildId: string,
	): Promise<void> {
		await prisma.cooldown.deleteMany({
			where: { userId, guildId, action },
		});
	}
}
