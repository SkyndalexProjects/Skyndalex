import { randomInt } from "node:crypto";
import {
	ActionRowBuilder,
	ApplicationEmoji,
	ButtonBuilder,
	ButtonStyle,
	Collection,
} from "discord.js";
import { EmbedBuilder } from "#builders";
import type { TFunction } from "i18next";
import type { BotClient } from "#bot";

export interface Card {
	rank:
		| "A"
		| "2"
		| "3"
		| "4"
		| "5"
		| "6"
		| "7"
		| "8"
		| "9"
		| "10"
		| "J"
		| "Q"
		| "K";
	suit: "hearts" | "diamonds" | "spades";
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
} as const;

const SUIT_CONFIG = {
	hearts: { emojiPrefix: "heart", symbol: "♥" },
	diamonds: { emojiPrefix: "diamond", symbol: "♦" },
	spades: { emojiPrefix: "spade", symbol: "♠" },
} as const satisfies Record<
	Card["suit"],
	{ emojiPrefix: string; symbol: string }
>;

const CARD_RANKS: readonly Card["rank"][] = [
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

const EMBED_COLORS = {
	playing: 0x3498db,
	lost: 0xe74c3c,
	push: 0xf1c40f,
	won: 0x2ecc71,
	mixed: 0xe67e22,
} as const;

const GAME_IDLE_TTL_MS = 5 * 60 * 1000;

const GAME_SWEEP_INTERVAL_MS = 30 * 1000;

type RenderResult = {
	embeds: EmbedBuilder[];
	components: Array<ActionRowBuilder<ButtonBuilder>>;
};

type RenderContext = {
	renderer: CardRenderer;
	t: TFunction;
};

export class BlackjackError extends Error {
	constructor(public readonly key: string) {
		super(key);
		this.name = "BlackjackError";
	}
}

export class BlackjackHand {
	status: HandStatus = "playing";
	doubled = false;
	fromSplit = false;
	splitAces = false;

	constructor(
		public cards: Card[],
		public bet: number,
	) {}

	static getCardValue(card: Card): number {
		if (card.rank === "A") return 11;
		if (card.rank === "J" || card.rank === "Q" || card.rank === "K") return 10;
		return Number(card.rank);
	}

	getValue(): number {
		let total = 0;
		let aces = 0;

		for (const card of this.cards) {
			total += BlackjackHand.getCardValue(card);
			if (card.rank === "A") aces++;
		}

		while (total > 21 && aces > 0) {
			total -= 10;
			aces--;
		}

		return total;
	}

	isBlackjack(): boolean {
		return this.cards.length === 2 && this.getValue() === 21;
	}

	canHit(): boolean {
		return this.status === "playing" && !this.splitAces;
	}

	canDouble(): boolean {
		return (
			this.status === "playing" &&
			!this.doubled &&
			this.cards.length === 2 &&
			!this.splitAces
		);
	}

	canSplit(): boolean {
		return (
			this.status === "playing" &&
			!this.fromSplit &&
			this.cards.length === 2 &&
			this.cards[0].rank === this.cards[1].rank
		);
	}
}

export class BlackjackGame {
	phase: GamePhase = "playing";
	dealerRevealed = false;
	lastActivityAt = Date.now();

	constructor(
		public readonly userId: string,
		public guildId: string,
		public readonly bet: number,
		public messageId = "",
		public channelId = "",
		public deck: Card[] = [],
		public hands: BlackjackHand[] = [],
		public activeHandIndex = 0,
		public dealerHand: BlackjackHand = new BlackjackHand([], 0),
	) {}

	touch(): void {
		this.lastActivityAt = Date.now();
	}

	get activeHand(): BlackjackHand {
		const hand = this.hands[this.activeHandIndex];

		if (!hand) {
			throw new BlackjackError("economy.blackjack.errors.noActiveHand");
		}

		return hand;
	}

	allHandsBusted(): boolean {
		return (
			this.hands.length > 0 &&
			this.hands.every((hand) => hand.status === "busted")
		);
	}

	allHandsFinished(): boolean {
		return this.hands.every((hand) => hand.status !== "playing");
	}

	nextPlayableHandIndex(): number {
		for (
			let index = this.activeHandIndex + 1;
			index < this.hands.length;
			index++
		) {
			if (this.hands[index]?.status === "playing") {
				return index;
			}
		}

		return -1;
	}
}

export class CardRenderer {
	private readonly emojiByName = new Map<string, string>();

	constructor(emojis: Collection<string, ApplicationEmoji>) {
		for (const emoji of emojis.values()) {
			if (emoji.name) {
				this.emojiByName.set(emoji.name, emoji.toString());
			}
		}
	}

	render(card: Card): string {
		const { emojiPrefix, symbol } = SUIT_CONFIG[card.suit];
		return (
			this.emojiByName.get(`${emojiPrefix}${card.rank}`) ??
			`${card.rank}${symbol}`
		);
	}

	renderMany(cards: readonly Card[]): string {
		return cards.map((card) => this.render(card)).join(" ");
	}
}

export class BlackjackManager {
	private readonly games = new Map<string, BlackjackGame>();

	private readonly pending = new Set<string>();
	private readonly allowResplit = false;
	private readonly allowDoubleAfterSplit = true;
	private readonly splitAcesReceiveOnlyOneCard = true;

	constructor(private readonly client: BotClient) {}

	hasActiveGame(userId: string, guildId: string): boolean {
		return this.getGame(userId, guildId) !== undefined;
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

		if (this.pending.has(key)) {
			throw new BlackjackError("economy.blackjack.errors.actionInProgress");
		}

		this.pending.add(key);

		try {
			return await action();
		} finally {
			this.pending.delete(key);
		}
	}

	private sweepTimer: NodeJS.Timeout | undefined;
	private expiryHandler:
		| ((game: BlackjackGame) => void | Promise<void>)
		| undefined;


	onGameExpired(handler: (game: BlackjackGame) => void | Promise<void>): void {
		this.expiryHandler = handler;
	}

	dispose(): void {
		if (this.sweepTimer) {
			clearInterval(this.sweepTimer);
			this.sweepTimer = undefined;
		}
	}
	private ensureSweeper(): void {
		if (this.sweepTimer) {
			return;
		}

		this.sweepTimer = setInterval(
			() => this.sweepExpiredGames(),
			GAME_SWEEP_INTERVAL_MS,
		);
		this.sweepTimer.unref();
	}

	private sweepExpiredGames(now = Date.now()): void {
		for (const [key, game] of this.games) {
			if (this.pending.has(key)) {
				continue;
			}

			if (game.phase === "resolved") {
				this.games.delete(key);
				continue;
			}

			if (now - game.lastActivityAt >= GAME_IDLE_TTL_MS) {
				this.forfeitGame(key, game);
			}
		}

		if (this.games.size === 0) {
			this.dispose();
		}
	}

	private forfeitGame(key: string, game: BlackjackGame): void {
		for (const hand of game.hands) {
			if (hand.status !== "busted") {
				hand.status = "lost";
			}
		}

		game.dealerRevealed = true;
		game.phase = "resolved";
		this.games.delete(key);

		const handler = this.expiryHandler;

		if (handler) {
			void (async () => {
				try {
					await handler(game);
				} catch (error) {
					await this.client.errors.handleGlobal(error, "unhandledRejection");
				}
			})();
		}
	}

	getGame(userId: string, guildId: string): BlackjackGame | undefined {
		const key = this.gameKey(userId, guildId);
		const game = this.games.get(key);

		if (!game) return undefined;

		if (game.phase === "resolved") {
			this.games.delete(key);
			return undefined;
		}

		return game;
	}

	bindMessage(game: BlackjackGame, messageId: string, channelId: string): void {
		if (game.phase === "resolved") {
			return;
		}

		game.messageId = messageId;
		game.channelId = channelId;
	}

	startGame(
		userId: string,
		guildId: string,
		bet: number,
	): Promise<BlackjackGame> {
		return this.withLock(userId, guildId, () =>
			this.performStartGame(userId, guildId, bet),
		);
	}
	private act(
		userId: string,
		guildId: string,
		handler: (game: BlackjackGame, hand: BlackjackHand) => Promise<BlackjackGame>,
	): Promise<BlackjackGame> {
		return this.withLock(userId, guildId, async () => {
			const game = this.requirePlayingGame(userId, guildId);
			return handler(game, game.activeHand);
		});
	}

	private async performStartGame(
		userId: string,
		guildId: string,
		bet: number,
	): Promise<BlackjackGame> {
		this.assertValidBet(bet);

		if (this.hasActiveGame(userId, guildId)) {
			throw new BlackjackError("economy.blackjack.errors.gameAlreadyActive");
		}

		await this.client.economy.withdrawMoney(userId, guildId, bet);

		const deck = this.shuffleDeck(this.createDeck());
		const playerHand = new BlackjackHand(
			[this.drawCard(deck), this.drawCard(deck)],
			bet,
		);
		const dealerHand = new BlackjackHand(
			[this.drawCard(deck), this.drawCard(deck)],
			0,
		);
		const game = new BlackjackGame(
			userId,
			guildId,
			bet,
			"",
			"",
			deck,
			[playerHand],
			0,
			dealerHand,
		);
		this.games.set(this.gameKey(userId, guildId), game);
		this.ensureSweeper();

		if (playerHand.isBlackjack() || dealerHand.isBlackjack()) {
			game.dealerRevealed = true;
			await this.resolveGame(game);
		}

		return game;
	}

	hit(userId: string, guildId: string): Promise<BlackjackGame> {
		return this.act(userId, guildId, async (game, hand) => {
			if (!hand.canHit()) {
				throw new BlackjackError("economy.blackjack.errors.cannotHit");
			}

			hand.cards.push(this.drawCard(game.deck));
			const value = hand.getValue();

			if (value > 21) hand.status = "busted";
			else if (value === 21) hand.status = "stood";

			return this.advanceOrResolve(game);
		});
	}

	stand(userId: string, guildId: string): Promise<BlackjackGame> {
		return this.act(userId, guildId, async (game, hand) => {
			if (hand.status !== "playing") {
				throw new BlackjackError("economy.blackjack.errors.cannotStand");
			}

			hand.status = "stood";
			return this.advanceOrResolve(game);
		});
	}


	doubleDown(userId: string, guildId: string): Promise<BlackjackGame> {
		return this.act(userId, guildId, async (game, hand) => {
			if (!hand.canDouble()) {
				throw new BlackjackError("economy.blackjack.errors.cannotDouble");
			}

			if (hand.fromSplit && !this.allowDoubleAfterSplit) {
				throw new BlackjackError(
					"economy.blackjack.errors.doubleAfterSplitNotAllowed",
				);
			}

			await this.client.economy.withdrawMoney(userId, guildId, hand.bet);
			hand.bet *= 2;
			hand.doubled = true;
			hand.cards.push(this.drawCard(game.deck));
			hand.status = hand.getValue() > 21 ? "busted" : "stood";

			return this.advanceOrResolve(game);
		});
	}

	split(userId: string, guildId: string): Promise<BlackjackGame> {
		return this.act(userId, guildId, async (game, hand) => {
			if (!this.canSplit(game, hand)) {
				throw new BlackjackError("economy.blackjack.errors.cannotSplit");
			}

			await this.client.economy.withdrawMoney(userId, guildId, hand.bet);

			const [firstCard, secondCard] = hand.cards;

			const firstHand = new BlackjackHand(
				[firstCard, this.drawCard(game.deck)],
				hand.bet,
			);
			const secondHand = new BlackjackHand(
				[secondCard, this.drawCard(game.deck)],
				hand.bet,
			);
			const splitHands = [firstHand, secondHand];

			for (const splitHand of splitHands) {
				splitHand.fromSplit = true;
			}

			if (firstCard.rank === "A" || secondCard.rank === "A") {
				for (const splitHand of splitHands) {
					splitHand.splitAces = true;
				}
			}

			for (const splitHand of splitHands) {
				const finishedByRule =
					this.splitAcesReceiveOnlyOneCard && splitHand.splitAces;

				if (finishedByRule || splitHand.getValue() === 21) {
					splitHand.status = "stood";
				}
			}

			game.hands.splice(game.activeHandIndex, 1, firstHand, secondHand);

			return this.advanceOrResolve(game);
		});
	}

	async playDealerTurn(game: BlackjackGame): Promise<void> {
		if (game.phase === "resolved") {
			return;
		}

		game.dealerRevealed = true;

		while (game.dealerHand.getValue() < 17) {
			game.dealerHand.cards.push(this.drawCard(game.deck));
		}

		game.dealerHand.status =
			game.dealerHand.getValue() > 21 ? "busted" : "stood";
	}

	async resolveGame(game: BlackjackGame): Promise<BlackjackGame> {
		if (game.phase === "resolved") {
			return game;
		}

		const allBusted = game.allHandsBusted();

		if (!allBusted && !game.dealerRevealed) {
			await this.playDealerTurn(game);
		}

		const payout = allBusted ? 0 : this.settleHands(game);

		if (payout > 0) {
			await this.client.economy.addMoney(game.userId, game.guildId, payout);
		}

		game.phase = "resolved";
		this.games.delete(this.gameKey(game.userId, game.guildId));
		return game;
	}

	private settleHands(game: BlackjackGame): number {
		const dealerValue = game.dealerHand.getValue();
		const dealerBusted = dealerValue > 21;
		let payout = 0;

		for (const hand of game.hands) {
			if (hand.status === "busted") {
				continue;
			}

			const value = hand.getValue();

			if (dealerBusted || value > dealerValue) {
				hand.status = "won";
				payout += hand.bet * 2;
			} else if (value < dealerValue) {
				hand.status = "lost";
			} else {
				hand.status = "push";
				payout += hand.bet;
			}
		}

		return payout;
	}

	private async advanceOrResolve(game: BlackjackGame): Promise<BlackjackGame> {
		if (game.phase === "resolved") {
			return game;
		}

		if (game.hands[game.activeHandIndex]?.status === "playing") {
			return game;
		}

		if (game.allHandsFinished()) {
			return this.resolveGame(game);
		}

		const nextIndex = game.nextPlayableHandIndex();
		if (nextIndex >= 0) {
			game.activeHandIndex = nextIndex;
		}

		return game;
	}

	private requirePlayingGame(userId: string, guildId: string): BlackjackGame {
		const game = this.getGame(userId, guildId);

		if (!game) {
			throw new BlackjackError("economy.blackjack.errors.noActiveGame");
		}

		if (game.phase !== "playing") {
			throw new BlackjackError("economy.blackjack.errors.gameEnded");
		}

		game.touch();

		return game;
	}

	private canSplit(game: BlackjackGame, hand?: BlackjackHand): boolean {
		if (!hand || !hand.canSplit()) {
			return false;
		}

		return this.allowResplit || game.hands.length === 1;
	}

	async renderBlackjackMessage(
		game: BlackjackGame,
		t: TFunction,
		locale: string,
	): Promise<RenderResult> {
		if (!this.client.application) {
			throw new Error("Application not available");
		}

		const emojis = await this.client.application.emojis.fetch();
		const ctx: RenderContext = { renderer: new CardRenderer(emojis), t };

		const balance = await this.client.economy
			.getBalance(game.userId, game.guildId)
			.catch(() => ({ wallet: 0, bank: 0 }));

		const embed = new EmbedBuilder(this.client, locale)
			.setTitle("economy.blackjack.embed.title")
			.setColor(this.getEmbedColor(game))
			.setDescription(this.getSummaryText(game, t))
			.addFields(
				{
					name: "economy.blackjack.embed.playerHand",
					value: this.formatPlayerHand(game, ctx),
					inline: true,
				},
				{
					name: "economy.blackjack.embed.dealerHand",
					value: this.formatDealerHand(game, ctx),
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
			components: [this.buildActionRow(game, t, <number>balance.wallet)],
		};
	}

	private buildActionRow(
		game: BlackjackGame,
		t: TFunction,
		wallet: number,
	): ActionRowBuilder<ButtonBuilder> {
		const activeHand = game.hands[game.activeHandIndex];
		const canAct = game.phase === "playing" && activeHand?.status === "playing";
		const canAfford = wallet >= (activeHand?.bet ?? 0);

		return new ActionRowBuilder<ButtonBuilder>().addComponents(
			new ButtonBuilder()
				.setCustomId(BLACKJACK_ACTIONS.hit)
				.setLabel(t("economy.blackjack.buttons.hit"))
				.setStyle(ButtonStyle.Primary)
				.setDisabled(!canAct || !activeHand?.canHit()),
			new ButtonBuilder()
				.setCustomId(BLACKJACK_ACTIONS.stand)
				.setLabel(t("economy.blackjack.buttons.stand"))
				.setStyle(ButtonStyle.Secondary)
				.setDisabled(!canAct),
			new ButtonBuilder()
				.setCustomId(BLACKJACK_ACTIONS.double)
				.setLabel(t("economy.blackjack.buttons.double"))
				.setStyle(ButtonStyle.Success)
				.setDisabled(!canAct || !activeHand?.canDouble() || !canAfford),
			new ButtonBuilder()
				.setCustomId(BLACKJACK_ACTIONS.split)
				.setLabel(t("economy.blackjack.buttons.split"))
				.setStyle(ButtonStyle.Danger)
				.setDisabled(!canAct || !this.canSplit(game, activeHand) || !canAfford),
		);
	}

	private getSummaryText(game: BlackjackGame, t: TFunction): string {
		if (game.phase !== "resolved") {
			return t("economy.blackjack.embed.playingSummary", { bet: game.bet });
		}

		if (game.allHandsBusted()) {
			return t("economy.blackjack.embed.allHandsBusted");
		}

		const count = (...statuses: HandStatus[]) =>
			game.hands.filter((hand) => statuses.includes(hand.status)).length;

		return t("economy.blackjack.embed.resolvedSummary", {
			wins: count("won"),
			pushes: count("push"),
			losses: count("lost", "busted"),
		});
	}

	private getEmbedColor(game: BlackjackGame): number {
		if (game.phase !== "resolved") {
			return EMBED_COLORS.playing;
		}

		if (game.allHandsBusted()) {
			return EMBED_COLORS.lost;
		}

		if (game.hands.every((hand) => hand.status === "push")) {
			return EMBED_COLORS.push;
		}

		if (game.hands.some((hand) => hand.status === "won")) {
			return EMBED_COLORS.won;
		}

		return EMBED_COLORS.mixed;
	}

	private formatHand(
		cards: readonly Card[],
		value: number | string,
		{ renderer, t }: RenderContext,
	): string {
		return `${renderer.renderMany(cards)}\n\n${t("economy.blackjack.embed.value", { value })}`;
	}

	private formatPlayerHand(game: BlackjackGame, ctx: RenderContext): string {
		return game.hands
			.map((hand) => this.formatHand(hand.cards, hand.getValue(), ctx))
			.join("\n\n");
	}

	private formatDealerHand(game: BlackjackGame, ctx: RenderContext): string {
		const { dealerHand, dealerRevealed } = game;

		if (dealerRevealed) {
			return this.formatHand(dealerHand.cards, dealerHand.getValue(), ctx);
		}

		return this.formatHand(dealerHand.cards.slice(0, 1), "?", ctx);
	}

	private assertValidBet(bet: number): void {
		if (!Number.isInteger(bet) || bet <= 0) {
			throw new BlackjackError("economy.blackjack.errors.invalidBet");
		}
	}

	private createDeck(): Card[] {
		const suits = Object.keys(SUIT_CONFIG) as Card["suit"][];
		const deck: Card[] = [];

		for (const suit of suits) {
			for (const rank of CARD_RANKS) {
				deck.push({ suit, rank });
			}
		}

		return deck;
	}

	private shuffleDeck(deck: Card[]): Card[] {
		for (let index = deck.length - 1; index > 0; index--) {
			const swapIndex = randomInt(index + 1);
			[deck[index], deck[swapIndex]] = [deck[swapIndex], deck[index]];
		}

		return deck;
	}

	private drawCard(deck: Card[]): Card {
		if (deck.length === 0) {
			deck.push(...this.shuffleDeck(this.createDeck()));
		}

		const card = deck.pop();

		if (!card) {
			throw new BlackjackError("economy.blackjack.errors.emptyDeck");
		}

		return card;
	}
}