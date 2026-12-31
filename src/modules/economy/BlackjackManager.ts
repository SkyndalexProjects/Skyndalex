import { randomInt } from "node:crypto";
import {
	ActionRowBuilder,
	type ApplicationEmoji,
	ButtonBuilder,
	ButtonStyle,
	type Collection,
} from "discord.js";
import type { TFunction } from "i18next";
import type { BotClient } from "#bot";
import { EmbedBuilder } from "#builders";

const CARD_RANKS = [
	"A",
	"2",
	"3",
	"4",
	"5",
	"6",
	"7",
	"8",
	"9",
	"10",
	"J",
	"Q",
	"K",
];
const SUIT_SYMBOLS = { heart: "♥", diamond: "♦", spade: "♠", club: "♣" };

export interface Card {
	rank: (typeof CARD_RANKS)[number];
	suit: `${keyof typeof SUIT_SYMBOLS}s`;
}

export type HandStatus =
	| "playing"
	| "stood"
	| "busted"
	| "won"
	| "lost"
	| "push";
export type GamePhase = "playing" | "resolved";

export const BLACKJACK_ACTIONS = {
	hit: "blackjack:hit",
	stand: "blackjack:stand",
	double: "blackjack:double",
	split: "blackjack:split",
};

const EMBED_COLORS = {
	playing: 0x3498db,
	lost: 0xe74c3c,
	push: 0xf1c40f,
	won: 0x2ecc71,
	mixed: 0xe67e22,
} as const;
const GAME_IDLE_TTL_MS = 5 * 60 * 1000;
const GAME_SWEEP_INTERVAL_MS = 30 * 1000;

export class BlackjackError extends Error {
	override name = "BlackjackError";

	constructor(public readonly key: string) {
		super(key);
	}
}

const fail = (error: string) =>
	new BlackjackError(`economy.blackjack.errors.${error}`);

export class BlackjackHand {
	status: HandStatus = "playing";
	fromSplit = false;

	constructor(
		public cards: Card[],
		public bet: number,
	) {}

	static getCardValue({ rank }: Card): number {
		if (rank === "A") return 11;
		return Number(rank) || 10;
	}

	getValue(): number {
		let total = this.cards.reduce(
			(sum, card) => sum + BlackjackHand.getCardValue(card),
			0,
		);
		let aces = this.cards.filter((card) => card.rank === "A").length;
		for (; total > 21 && aces > 0; aces--) total -= 10;
		return total;
	}

	isBlackjack(): boolean {
		return this.cards.length === 2 && this.getValue() === 21;
	}

	canDouble(): boolean {
		return (
			this.status === "playing" && !this.fromSplit && this.cards.length === 2
		);
	}

	settle(dealerValue: number): number {
		if (this.status === "busted") return 0;
		const margin = dealerValue > 21 ? 1 : this.getValue() - dealerValue;
		this.status = margin > 0 ? "won" : margin < 0 ? "lost" : "push";
		return margin > 0 ? this.bet * 2 : margin < 0 ? 0 : this.bet;
	}
}

export class BlackjackGame {
	phase: GamePhase = "playing";
	dealerRevealed = false;
	activeHandIndex = 0;
	lastActivityAt = Date.now();
	messageId = "";
	channelId = "";

	constructor(
		public readonly userId: string,
		public readonly guildId: string,
		public readonly bet: number,
		public deck: Card[],
		public hands: BlackjackHand[],
		public dealerHand: BlackjackHand,
	) {}

	get activeHand(): BlackjackHand {
		const hand = this.hands[this.activeHandIndex];
		if (!hand) throw fail("noActiveHand");
		return hand;
	}

	allHandsBusted(): boolean {
		return this.hands.every((hand) => hand.status === "busted");
	}

	canSplit(): boolean {
		const { status, cards } = this.activeHand;
		return (
			this.hands.length === 1 &&
			status === "playing" &&
			cards.length === 2 &&
			cards[0].rank === cards[1].rank
		);
	}

	drawCard(): Card {
		const card = this.deck.pop();
		if (!card) throw fail("emptyDeck");
		return card;
	}
}

export class CardRenderer {
	constructor(private readonly emojis: Collection<string, ApplicationEmoji>) {}

	renderMany(cards: readonly Card[]): string {
		return cards
			.map(({ rank, suit }) => {
				const prefix = suit.slice(0, -1) as keyof typeof SUIT_SYMBOLS;
				const emoji = this.emojis.find(
					({ name }) => name === `${prefix}${rank}`,
				);
				return emoji?.toString() ?? `${rank}${SUIT_SYMBOLS[prefix]}`;
			})
			.join(" ");
	}
}

export class BlackjackManager {
	private readonly games = new Map<string, BlackjackGame>();
	private readonly pending = new Set<string>();
	private sweepTimer: NodeJS.Timeout | undefined;
	private expiryHandler?: (game: BlackjackGame) => void | Promise<void>;

	constructor(private readonly client: BotClient) {}

	onGameExpired(handler: (game: BlackjackGame) => void | Promise<void>): void {
		this.expiryHandler = handler;
	}

	dispose(): void {
		clearInterval(this.sweepTimer);
		this.sweepTimer = undefined;
	}

	getGame(userId: string, guildId: string): BlackjackGame | undefined {
		return this.games.get(this.gameKey(userId, guildId));
	}

	hasActiveGame(userId: string, guildId: string): boolean {
		return this.getGame(userId, guildId) !== undefined;
	}

	bindMessage(game: BlackjackGame, messageId: string, channelId: string): void {
		if (game.phase !== "resolved")
			Object.assign(game, { messageId, channelId });
	}

	startGame(
		userId: string,
		guildId: string,
		bet: number,
	): Promise<BlackjackGame> {
		return this.withLock(userId, guildId, async () => {
			if (!Number.isInteger(bet) || bet <= 0) throw fail("invalidBet");
			if (this.hasActiveGame(userId, guildId)) throw fail("gameAlreadyActive");
			await this.client.economy.withdrawMoney(userId, guildId, bet);

			const game = new BlackjackGame(
				userId,
				guildId,
				bet,
				this.createDeck(),
				[],
				new BlackjackHand([], 0),
			);
			const player = new BlackjackHand([game.drawCard(), game.drawCard()], bet);
			game.hands.push(player);
			game.dealerHand.cards.push(game.drawCard(), game.drawCard());
			this.games.set(this.gameKey(userId, guildId), game);
			this.sweepTimer ??= setInterval(
				() => this.sweepExpiredGames(),
				GAME_SWEEP_INTERVAL_MS,
			).unref();

			if (player.isBlackjack() || game.dealerHand.isBlackjack()) {
				game.dealerRevealed = true;
				await this.resolveGame(game);
			}
			return game;
		});
	}

	hit(userId: string, guildId: string): Promise<BlackjackGame> {
		return this.act(userId, guildId, (game, hand) => {
			if (hand.status !== "playing") throw fail("cannotHit");
			hand.cards.push(game.drawCard());
			const value = hand.getValue();
			if (value >= 21) hand.status = value > 21 ? "busted" : "stood";
		});
	}

	stand(userId: string, guildId: string): Promise<BlackjackGame> {
		return this.act(userId, guildId, (_game, hand) => {
			if (hand.status !== "playing") throw fail("cannotStand");
			hand.status = "stood";
		});
	}

	double(userId: string, guildId: string): Promise<BlackjackGame> {
		return this.act(userId, guildId, async (game, hand) => {
			if (hand.fromSplit) throw fail("doubleAfterSplitNotAllowed");
			if (!hand.canDouble()) throw fail("cannotDouble");
			await this.client.economy.withdrawMoney(userId, guildId, hand.bet);
			hand.bet *= 2;
			hand.cards.push(game.drawCard());
			hand.status = hand.getValue() > 21 ? "busted" : "stood";
		});
	}

	split(userId: string, guildId: string): Promise<BlackjackGame> {
		return this.act(userId, guildId, async (game, hand) => {
			if (!game.canSplit()) throw fail("cannotSplit");
			await this.client.economy.withdrawMoney(userId, guildId, hand.bet);
			game.hands = hand.cards.map((card) => {
				const newHand = new BlackjackHand([card, game.drawCard()], hand.bet);
				newHand.fromSplit = true;
				if (card.rank === "A" || newHand.getValue() === 21)
					newHand.status = "stood";
				return newHand;
			});
		});
	}

	async resolveGame(game: BlackjackGame): Promise<BlackjackGame> {
		if (game.phase === "resolved") return game;

		if (!game.allHandsBusted() && !game.dealerRevealed) {
			game.dealerRevealed = true;
			while (game.dealerHand.getValue() < 17)
				game.dealerHand.cards.push(game.drawCard());
		}

		const dealerValue = game.dealerHand.getValue();
		const payout = game.hands.reduce(
			(sum, hand) => sum + hand.settle(dealerValue),
			0,
		);
		if (payout > 0)
			await this.client.economy.addMoney(game.userId, game.guildId, payout);

		game.phase = "resolved";
		this.games.delete(this.gameKey(game.userId, game.guildId));
		return game;
	}

	async renderBlackjackMessage(
		game: BlackjackGame,
		t: TFunction,
		locale: string,
	) {
		if (!this.client.application) throw new Error("Application not available");
		const { emojis } = this.client.application;
		const renderer = new CardRenderer(
			emojis.cache.size > 0 ? emojis.cache : await emojis.fetch(),
		);
		const { wallet } = await this.client.economy
			.getBalance(game.userId, game.guildId)
			.catch(() => ({ wallet: 0 }));

		const formatHand = (cards: readonly Card[], value: number | string) =>
			`${renderer.renderMany(cards)}\n\n${t("economy.blackjack.embed.value", { value })}`;
		const { dealerHand, dealerRevealed } = game;

		const embed = new EmbedBuilder(this.client, locale)
			.setTitle("economy.blackjack.embed.title")
			.setColor(this.getEmbedColor(game))
			.setDescription(this.getSummaryText(game, t))
			.addFields(
				{
					name: "economy.blackjack.embed.playerHand",
					value: game.hands
						.map((hand) => formatHand(hand.cards, hand.getValue()))
						.join("\n\n"),
					inline: true,
				},
				{
					name: "economy.blackjack.embed.dealerHand",
					value: dealerRevealed
						? formatHand(dealerHand.cards, dealerHand.getValue())
						: formatHand(dealerHand.cards.slice(0, 1), "?"),
					inline: true,
				},
			)
			.setFooter({
				text: t("economy.blackjack.embed.cardsRemaining", {
					remaining: game.deck.length,
				}),
			});

		return {
			embeds: [embed],
			components: [this.buildActionRow(game, t, Number(wallet))],
		};
	}

	private gameKey(userId: string, guildId: string): string {
		return `${guildId}:${userId}`;
	}

	private async withLock<T>(
		userId: string,
		guildId: string,
		action: () => Promise<T>,
	): Promise<T> {
		const key = this.gameKey(userId, guildId);
		if (this.pending.has(key)) throw fail("actionInProgress");
		this.pending.add(key);
		try {
			return await action();
		} finally {
			this.pending.delete(key);
		}
	}

	private act(
		userId: string,
		guildId: string,
		move: (game: BlackjackGame, hand: BlackjackHand) => void | Promise<void>,
	): Promise<BlackjackGame> {
		return this.withLock(userId, guildId, async () => {
			const game = this.getGame(userId, guildId);
			if (!game) throw fail("noActiveGame");
			game.lastActivityAt = Date.now();
			await move(game, game.activeHand);

			if (game.activeHand.status === "playing") return game;
			const next = game.hands.findIndex((hand) => hand.status === "playing");
			if (next < 0) return this.resolveGame(game);
			game.activeHandIndex = next;
			return game;
		});
	}

	private sweepExpiredGames(now = Date.now()): void {
		for (const [key, game] of this.games) {
			if (this.pending.has(key) || now - game.lastActivityAt < GAME_IDLE_TTL_MS)
				continue;
			for (const hand of game.hands) {
				if (hand.status !== "busted") hand.status = "lost";
			}
			Object.assign(game, { dealerRevealed: true, phase: "resolved" });
			this.games.delete(key);
			void Promise.resolve()
				.then(() => this.expiryHandler?.(game))
				.catch((error) =>
					this.client.errors.handleGlobal(error, "unhandledRejection"),
				);
		}
		if (this.games.size === 0) this.dispose();
	}

	private buildActionRow(game: BlackjackGame, t: TFunction, wallet: number) {
		const hand = game.hands[game.activeHandIndex];
		const canAct = game.phase === "playing" && hand?.status === "playing";
		const canAfford = canAct && wallet >= hand.bet;
		const button = (
			action: keyof typeof BLACKJACK_ACTIONS,
			style: ButtonStyle,
			enabled: boolean,
		) =>
			new ButtonBuilder()
				.setCustomId(BLACKJACK_ACTIONS[action])
				.setLabel(t(`economy.blackjack.buttons.${action}`))
				.setStyle(style)
				.setDisabled(!enabled);

		return new ActionRowBuilder<ButtonBuilder>().addComponents(
			button("hit", ButtonStyle.Primary, canAct),
			button("stand", ButtonStyle.Secondary, canAct),
			button("double", ButtonStyle.Success, canAfford && hand.canDouble()),
			button("split", ButtonStyle.Danger, canAfford && game.canSplit()),
		);
	}

	private getSummaryText(game: BlackjackGame, t: TFunction): string {
		if (game.phase !== "resolved")
			return t("economy.blackjack.embed.playingSummary", { bet: game.bet });
		if (game.allHandsBusted())
			return t("economy.blackjack.embed.allHandsBusted");
		const count = (...statuses: HandStatus[]) =>
			game.hands.filter((hand) => statuses.includes(hand.status)).length;
		return t("economy.blackjack.embed.resolvedSummary", {
			wins: count("won"),
			pushes: count("push"),
			losses: count("lost", "busted"),
		});
	}

	private getEmbedColor({ phase, hands }: BlackjackGame): number {
		if (phase !== "resolved") return EMBED_COLORS.playing;
		if (
			hands.every((hand) => hand.status === "lost" || hand.status === "busted")
		)
			return EMBED_COLORS.lost;
		if (hands.every((hand) => hand.status === "push")) return EMBED_COLORS.push;
		return hands.some((hand) => hand.status === "won")
			? EMBED_COLORS.won
			: EMBED_COLORS.mixed;
	}

	private createDeck(): Card[] {
		const deck = Object.keys(SUIT_SYMBOLS).flatMap((suit) =>
			CARD_RANKS.map((rank) => ({ suit: `${suit}s`, rank }) as Card),
		);
		for (let i = deck.length - 1; i > 0; i--) {
			const j = randomInt(i + 1);
			[deck[i], deck[j]] = [deck[j], deck[i]];
		}
		return deck;
	}
}
