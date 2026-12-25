import { Prisma, PrismaClient } from "@prisma/client";
import { UserError } from "../../errors/index.js";

export interface Balance {
	wallet: bigint;
	bank: bigint;
}

export interface GambleResult {
	isSuccess: boolean;
	amount: bigint;
	balance: Balance;
}

export type EconomyTransactionType =
	| "CREDIT"
	| "DEBIT"
	| "GAMBLE_WIN"
	| "GAMBLE_LOSS";

export interface TransactionMeta {
	type: EconomyTransactionType;
	reason?: string;
}

export class EconomyService {
	constructor(private readonly prisma: PrismaClient) {}

	private toAmount(value: number | bigint): bigint {
		if (typeof value === "bigint") {
			if (value < 0n) throw new UserError("economy.errors.invalidAmount");
			return value;
		}
		if (!Number.isSafeInteger(value) || value < 0) {
			throw new UserError("economy.errors.invalidAmount");
		}
		return BigInt(value);
	}

	async getBalance(userId: string, guildId: string): Promise<Balance> {
		const eco = await this.prisma.economy.findUnique({
			where: { guildId_userId: { guildId, userId } },
			select: { wallet: true, bank: true },
		});

		return eco ?? { wallet: 0n, bank: 0n };
	}

	async addMoney(
		userId: string,
		guildId: string,
		value: number | bigint,
		meta: TransactionMeta = { type: "CREDIT" },
	): Promise<Balance> {
		const amount = this.toAmount(value);
		if (amount === 0n) return this.getBalance(userId, guildId);

		return this.prisma.$transaction(async (tx) => {
			const row = await tx.economy.upsert({
				where: { guildId_userId: { guildId, userId } },
				create: { guildId, userId, wallet: amount },
				update: { wallet: { increment: amount } },
				select: { id: true, wallet: true, bank: true },
			});

			await tx.economyTransaction.create({
				data: {
					economyId: row.id,
					amount,
					type: meta.type,
					reason: meta.reason,
				},
			});

			return { wallet: row.wallet, bank: row.bank };
		});
	}

	async withdrawMoney(
		userId: string,
		guildId: string,
		value: number | bigint,
		meta: TransactionMeta = { type: "DEBIT" },
	): Promise<Balance> {
		const amount = this.toAmount(value);
		if (amount === 0n) return this.getBalance(userId, guildId);

		return this.prisma.$transaction(async (tx) => {
			try {
				const row = await tx.economy.update({
					where: {
						guildId_userId: { guildId, userId },
						wallet: { gte: amount },
					},
					data: { wallet: { decrement: amount } },
					select: { id: true, wallet: true, bank: true },
				});

				await tx.economyTransaction.create({
					data: {
						economyId: row.id,
						amount: -amount,
						type: meta.type,
						reason: meta.reason,
					},
				});

				return { wallet: row.wallet, bank: row.bank };
			} catch (error) {
				if (
					error instanceof Prisma.PrismaClientKnownRequestError &&
					error.code === "P2025"
				) {
					throw new UserError(
						"economy.errors.insufficientWalletBalance",
						{
							params: { needed: amount.toString() },
							hint: "economy.hints.checkBalance",
						},
					);
				}
				throw error;
			}
		});
	}

	async gamble(
		userId: string,
		successChance: number,
		guildId: string,
	): Promise<GambleResult> {
		if (!(successChance >= 0 && successChance <= 1)) {
			throw new UserError("economy.errors.invalidChance");
		}

		const isSuccess = Math.random() < successChance;
		const rolled = BigInt(Math.floor(Math.random() * 100) + 1);

		if (isSuccess) {
			const balance = await this.addMoney(userId, guildId, rolled, {
				type: "GAMBLE_WIN",
			});
			return { isSuccess, amount: rolled, balance };
		}

		const current = await this.getBalance(userId, guildId);
		const amount = current.wallet < rolled ? current.wallet : rolled;
		if (amount === 0n) return { isSuccess, amount, balance: current };

		const balance = await this.withdrawMoney(userId, guildId, amount, {
			type: "GAMBLE_LOSS",
		});
		return { isSuccess, amount, balance };
	}
}