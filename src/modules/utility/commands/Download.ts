// vibecoded warning
import { spawn } from "node:child_process";
import { lstat, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import {
	ApplicationIntegrationType,
	AttachmentBuilder,
	InteractionContextType,
	MediaGalleryBuilder,
	MediaGalleryItemBuilder,
	MessageFlags,
	SlashCommandBuilder,
	TextDisplayBuilder,
	escapeMarkdown,
	type ChatInputCommandInteraction,
	type InteractionEditReplyOptions,
} from "discord.js";
import type { TFunction } from "i18next";
import { BaseCommand } from "#core";

interface downloadTimings {
	downloadAndProcessingSeconds: number;
}

interface mediaFile {
	path: string;
	bytes: number;
}

type mode = "video" | "audio";
type mediaKind = mode | "photos";

interface downloadedMedia {
	kind: mediaKind;
	files: mediaFile[];
	title: string;
	/** Total size of all files. */
	bytes: number;
	/** Photos that were skipped because of the count or size limit. */
	omitted: number;
	timings: downloadTimings;
}

/**
 * Error whose message is safe to show to the user.
 * `key` is the i18n key, `message` is the fallback text.
 */
class UserError extends Error {
	constructor(
		readonly key: string,
		message: string,
	) {
		super(message);
	}
}

export default class Download extends BaseCommand {
	private static readonly MiB = 1024 * 1024;

	private static readonly config = {
		executable: process.env.YTDLP_PATH || "yt-dlp",
		// gallery-dl is used for TikTok photo posts (slideshows), which yt-dlp cannot download.
		galleryDl: process.env.GALLERYDL_PATH || "gallery-dl",
		// Optional Netscape cookies file; helps when TikTok blocks anonymous requests.
		galleryDlCookies: process.env.GALLERYDL_COOKIES,
		ffmpeg: process.env.FFMPEG_PATH,
		maxBytes: 25 * Download.MiB, // Application limit; Discord's limit is respected as well.
		maxSeconds: 600,
		timeoutMs: 120_000,
		maxConcurrent: 2, // Per bot process.
		concurrentFragments: 8,
		maxUrlLength: 1500,
		maxStdoutBytes: 65_536,
		maxStderrBytes: 16_384,
		maxImages: 10, // Media gallery and attachment limit per message.
	} as const;

	private static readonly availableDomains = [
		"youtube.com",
		"youtu.be",
		"tiktok.com",
		"instagram.com",
		"twitter.com",
		"x.com",
		"reddit.com",
		"redd.it",
		"vimeo.com",
		"twitch.tv",
		"soundcloud.com",
		"facebook.com",
		"fb.watch",
	];

	private static readonly imageExtensions = new Set([
		".jpg",
		".jpeg",
		".png",
		".webp",
		".gif",
		".heic",
		".avif",
	]);

	/** yt-dlp failures after which a TikTok link may still turn out to be a photo post. */
	private static readonly photoFallbackKeys = new Set([
		"commands.download.noFormat",
		"commands.download.unavailable",
		"commands.download.notSingle",
		"commands.download.incompatible",
	]);

	private readonly activeUsers = new Set<string>();

	constructor() {
		super({
			data: new SlashCommandBuilder()
				.setName("download")
				.setDescription("Download video, audio or photos from a link.")
				// User-installed command: no server bot role or permissions needed.
				.setIntegrationTypes([ApplicationIntegrationType.UserInstall])
				.setContexts([
					InteractionContextType.Guild,
					InteractionContextType.BotDM,
					InteractionContextType.PrivateChannel,
				])
				.addStringOption((option) =>
					option
						.setName("url")
						.setDescription("HTTPS link to a single media item.")
						.setRequired(true)
						.setMaxLength(Download.config.maxUrlLength),
				)
				.addStringOption((option) =>
					option
						.setName("type")
						.setDescription("What should be downloaded? Video by default.")
						.addChoices(
							{ name: "MP4 video", value: "video" },
							{ name: "Audio", value: "audio" },
						),
				)
				.addIntegerOption((option) =>
					option
						.setName("quality")
						.setDescription(
							"Maximum video height; lower quality usually means a smaller file.",
						)
						.addChoices(
							{ name: "360p", value: 360 },
							{ name: "480p", value: 480 },
							{ name: "720p", value: 720 },
						),
				),
			cooldown: "10s",
		});
	}

	// ───────────────────────────── Command flow ─────────────────────────────

	async execute(
		interaction: ChatInputCommandInteraction,
		t: TFunction,
	): Promise<void> {
		const userId = interaction.user.id;

		if (
			this.activeUsers.has(userId) ||
			this.activeUsers.size >= Download.config.maxConcurrent
		) {
			await interaction.reply({
				content: t("commands.download.busy", {
					defaultValue:
						"A download is already in progress. Please try again shortly.",
				}),
				allowedMentions: { parse: [] },
			});
			return;
		}

		this.activeUsers.add(userId);
		let directory: string | undefined;

		try {
			// Acknowledge immediately, before any I/O.
			await interaction.deferReply();

			const url = this.parseUrl(interaction.options.getString("url", true));
			const mode: mode =
				interaction.options.getString("type") === "audio" ? "audio" : "video";
			const height = interaction.options.getInteger("quality") ?? 720;
			const limit = this.resolveLimit(interaction.attachmentSizeLimit);

			directory = await mkdtemp(join(tmpdir(), "discord-download-"));

			const media = await this.download(url, mode, height, limit, directory);
			const uploadStartedAt = performance.now();

			await interaction.editReply(this.buildReply(media, url));

			const uploadSeconds = (performance.now() - uploadStartedAt) / 1000;
			console.info("[download] timings", {
				kind: media.kind,
				files: media.files.length,
				downloadAndProcessingSeconds:
					media.timings.downloadAndProcessingSeconds,
				uploadSeconds,
				totalSeconds:
					media.timings.downloadAndProcessingSeconds + uploadSeconds,
			});
		} catch (error) {
			console.error("[download]", error);
			await this.replyWithError(interaction, error, t);
		} finally {
			if (directory) {
				await rm(directory, {
					recursive: true,
					force: true,
					maxRetries: 3,
					retryDelay: 300,
				}).catch((error) => console.error("[download] cleanup:", error));
			}
			this.activeUsers.delete(userId);
		}
	}

	private async replyWithError(
		interaction: ChatInputCommandInteraction,
		error: unknown,
		t: TFunction,
	): Promise<void> {
		const content =
			error instanceof UserError
				? t(error.key, { defaultValue: error.message })
				: t("commands.download.failed", {
						defaultValue:
							"The file could not be prepared or uploaded. Please try again shortly.",
					});

		try {
			if (interaction.deferred || interaction.replied) {
				await interaction.editReply({
					content,
					components: [],
					attachments: [],
					allowedMentions: { parse: [] },
				});
			} else {
				await interaction.reply({
					content,
					allowedMentions: { parse: [] },
				});
			}
		} catch (replyError) {
			console.error("[download] reply:", replyError);
		}
	}

	// ───────────────────────────── Validation ───────────────────────────────

	private parseUrl(input: string): string {
		let url: URL;
		try {
			url = new URL(input.trim());
		} catch {
			throw new UserError(
				"commands.download.invalidUrl",
				"Please provide a valid HTTPS link to the media.",
			);
		}

		const isSupportedHost = Download.availableDomains.some(
			(domain) =>
				url.hostname === domain || url.hostname.endsWith(`.${domain}`),
		);
		const isSafe =
			url.protocol === "https:" &&
			!url.username &&
			!url.password &&
			!url.port &&
			url.href.length <= Download.config.maxUrlLength;

		if (!isSafe || !isSupportedHost) {
			throw new UserError(
				"commands.download.unsupportedUrl",
				"Please provide an HTTPS link from a supported media service.",
			);
		}

		url.hash = "";
		return url.href;
	}

	private resolveLimit(discordLimit: number): number {
		if (!Number.isFinite(discordLimit) || discordLimit <= 0) {
			throw new UserError(
				"commands.download.noLimit",
				"Discord did not provide an attachment-size limit. Please try again.",
			);
		}
		// Keep a 5% safety margin for container overhead.
		return Math.floor(Math.min(Download.config.maxBytes, discordLimit) * 0.95);
	}

	private isTikTok(url: string): boolean {
		const { hostname } = new URL(url);
		return hostname === "tiktok.com" || hostname.endsWith(".tiktok.com");
	}

	// ───────────────────────────── Download orchestration ───────────────────

	/**
	 * Video/audio go through yt-dlp. TikTok photo posts (slideshows) are fetched
	 * with gallery-dl instead of failing: directly for `/photo/` links, and as a
	 * fallback when yt-dlp cannot produce a usable file for any other TikTok link
	 * (short links, `/video/` links that redirect to a photo post, ...).
	 */
	private async download(
		url: string,
		mode: mode,
		height: number,
		limit: number,
		directory: string,
	): Promise<downloadedMedia> {
		const startedAt = performance.now();
		const tiktok = this.isTikTok(url);
		let photosTried = false;

		if (tiktok && /\/photo\//i.test(new URL(url).pathname)) {
			// yt-dlp cannot handle `/photo/` links at all, so report gallery-dl's failure
			// instead of falling through to a misleading yt-dlp error. Only the audio
			// mode may still fall back to yt-dlp (the post's music track).
			photosTried = true;
			try {
				return await this.downloadPhotos(url, limit, directory, startedAt);
			} catch (error) {
				if (error instanceof UserError) throw error;
				console.error("[download] photos:", error);
				if (mode === "video") throw this.photoError(error);
				await this.clearDirectory(directory);
			}
		}

		try {
			return await this.downloadWithYtdlp(
				url,
				mode,
				height,
				limit,
				directory,
				startedAt,
			);
		} catch (error) {
			const canFallBack =
				tiktok &&
				!photosTried &&
				error instanceof UserError &&
				Download.photoFallbackKeys.has(error.key);
			if (!canFallBack) throw error;

			await this.clearDirectory(directory);
			const photos = await this.tryDownloadPhotos(
				url,
				limit,
				directory,
				startedAt,
			);
			if (photos) return photos;

			throw error; // Not a photo post either: report the original yt-dlp error.
		}
	}

	private photoError(error: unknown): UserError {
		if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
			console.error(
				`[download] gallery-dl executable not found ("${Download.config.galleryDl}"). ` +
					"Install it (pip install gallery-dl) or set GALLERYDL_PATH.",
			);
			return new UserError(
				"commands.download.photoToolMissing",
				"Photo posts are not available: gallery-dl is not installed on the bot host.",
			);
		}
		return new UserError(
			"commands.download.photosFailed",
			"The photos could not be downloaded. The post may be private or removed, or TikTok may be blocking the request.",
		);
	}

	private async clearDirectory(directory: string): Promise<void> {
		for (const name of await readdir(directory)) {
			await rm(join(directory, name), { recursive: true, force: true });
		}
	}

	// ───────────────────────────── yt-dlp ───────────────────────────────────

	private buildFormat(
		mode: mode,
		height: number,
		limit: number,
		allowTranscoding: boolean,
	): string {
		const size = (bytes: number) =>
			`[filesize<=?${bytes}][filesize_approx<=?${bytes}]`;

		if (mode === "audio") {
			// Prefer an already compatible audio-only file to avoid unnecessary post-processing.
			return [
				`bestaudio[ext=m4a]${size(limit)}`,
				`bestaudio[ext=mp3]${size(limit)}`,
				`bestaudio${size(limit)}`,
			].join("/");
		}

		const reliable = "[format_id!=download]";
		const h264 = "[vcodec~='^(avc|h264)']";
		const aac = "[acodec~='^(mp4a|aac)']";
		const anyVideo = "[vcodec!=none]";
		const videoBudget = size(Math.floor(limit * 0.8));
		const audioBudget = size(Math.floor(limit * 0.15));
		const full = size(limit);
		const dimensions = [`[height<=?${height}]`, `[width<=?${height}]`];
		const formats: string[] = [];

		// Fast path: choose MP4/H.264/AAC formats that can be muxed without re-encoding.
		for (const dim of dimensions) {
			formats.push(`best${reliable}[ext=mp4]${dim}${h264}${aac}${full}`);
		}
		for (const dim of dimensions) {
			formats.push(
				`bestvideo${reliable}[ext=mp4]${dim}${h264}${videoBudget}` +
					`+bestaudio[ext=m4a]${aac}${audioBudget}`,
			);
		}

		// Only the fallback path permits less compatible codecs and may require FFmpeg transcoding.
		if (allowTranscoding) {
			for (const dim of dimensions) {
				formats.push(`best${reliable}[ext=mp4]${dim}${anyVideo}${full}`);
			}
			for (const dim of dimensions) {
				formats.push(
					`bestvideo${reliable}${dim}${anyVideo}${videoBudget}` +
						`+bestaudio${audioBudget}`,
				);
			}
			for (const dim of dimensions) {
				formats.push(`best${reliable}${dim}${anyVideo}${full}`);
			}
		}

		return formats.join("/");
	}

	private buildArgs(
		url: string,
		mode: mode,
		height: number,
		limit: number,
		allowTranscoding = false,
	): string[] {
		const { config } = Download;
		const args = [
			"--ignore-config",
			"--no-plugin-dirs",
			"--no-playlist",
			"--playlist-items",
			"1",
			"--use-extractors",
			"default,-generic",
			"--no-simulate",
			"--no-progress",
			"--encoding",
			"utf-8",
			"--socket-timeout",
			"15",
			"--retries",
			"1",
			"--fragment-retries",
			"1",
			"--extractor-retries",
			"1",
			"--abort-on-unavailable-fragments",
			"--concurrent-fragments",
			String(config.concurrentFragments),
			"--match-filters",
			`!is_live & !is_upcoming & duration <=? ${config.maxSeconds}`,
			"--max-filesize",
			String(limit),
			"--no-js-runtimes",
			"--js-runtimes",
			`node:${process.execPath}`,
			"--format",
			this.buildFormat(mode, height, limit, allowTranscoding),
			"--output",
			"media.%(ext)s",
			"--print",
			"after_move:%(.{title,filepath})j",
		];

		if (config.ffmpeg) args.push("--ffmpeg-location", config.ffmpeg);

		if (mode === "audio") {
			// Keep the downloaded audio codec when possible. Convert only on the fallback path.
			if (allowTranscoding)
				args.push("--extract-audio", "--audio-format", "best");
		} else {
			args.push("--merge-output-format", "mp4");
			if (allowTranscoding) args.push("--recode-video", "mp4");
		}

		args.push("--", url);
		return args;
	}

	private async downloadWithYtdlp(
		url: string,
		mode: mode,
		height: number,
		limit: number,
		directory: string,
		startedAt: number,
	): Promise<downloadedMedia> {
		let output: string;

		try {
			output = await this.runProcess(
				Download.config.executable,
				this.buildArgs(url, mode, height, limit, false),
				directory,
				limit,
				(stderr) => this.mapYtdlpError(stderr),
			);
			console.log("OUTPUT", output);
		} catch (error) {
			// Retry with FFmpeg conversion only when no fast-path format is available.
			if (
				!(error instanceof UserError) ||
				error.key !== "commands.download.noFormat"
			) {
				throw error;
			}

			await this.clearDirectory(directory);
			output = await this.runProcess(
				Download.config.executable,
				this.buildArgs(url, mode, height, limit, true),
				directory,
				limit,
				(stderr) => this.mapYtdlpError(stderr),
			);
		}

		const result = this.parseMetadata(output);
		const path = await this.validateOutput(result.filepath, directory);
		const file = await lstat(path);

		if (!file.isFile() || file.size === 0) {
			throw new Error("Empty or invalid output");
		}
		if (file.size > limit) {
			throw new UserError(
				"commands.download.tooLarge",
				`The file exceeds the ${(limit / Download.MiB).toFixed(1)} MiB limit. Choose 360p, audio, or a shorter media item.`,
			);
		}
		if (mode === "video" && extname(path).toLowerCase() !== ".mp4") {
			throw new UserError(
				"commands.download.incompatible",
				"This media item does not provide a compatible MP4 file.",
			);
		}

		return {
			kind: mode,
			files: [{ path, bytes: file.size }],
			title: result.title,
			bytes: file.size,
			omitted: 0,
			timings: {
				// yt-dlp CLI timing includes extraction, transfer and post-processing as one measured phase.
				downloadAndProcessingSeconds: (performance.now() - startedAt) / 1000,
			},
		};
	}

	private parseMetadata(output: string): { title: string; filepath: string } {
		const lines = output.trim().split(/\r?\n/).filter(Boolean);
		if (lines.length !== 1) {
			throw new UserError(
				"commands.download.notSingle",
				"A single media item was not downloaded. Use a link to a recording up to 10 minutes long, not a live stream.",
			);
		}

		const result: unknown = JSON.parse(lines[0]!);
		if (
			!result ||
			typeof result !== "object" ||
			!("filepath" in result) ||
			typeof result.filepath !== "string"
		) {
			throw new Error("yt-dlp returned invalid metadata");
		}

		return {
			filepath: result.filepath,
			title:
				"title" in result && typeof result.title === "string"
					? result.title
					: "Downloaded media",
		};
	}

	private async validateOutput(
		filepath: string,
		directory: string,
	): Promise<string> {
		const path = await realpath(resolve(directory, filepath));
		if (dirname(path) !== (await realpath(directory))) {
			throw new Error("Output escaped its temporary directory");
		}
		return path;
	}

	private mapYtdlpError(stderr: string): Error {
		console.error("[download] yt-dlp:", stderr);

		if (/Requested format is not available/i.test(stderr)) {
			return new UserError(
				"commands.download.noFormat",
				"No compatible format is available within the size limit. Try audio or a shorter recording.",
			);
		}
		if (/larger than max-filesize|File is larger/i.test(stderr)) {
			return new UserError(
				"commands.download.fileTooLarge",
				"The file is too large. Try 360p or audio.",
			);
		}
		return new UserError(
			"commands.download.unavailable",
			"The service did not provide the media. The link may require a login, or the service may be temporarily blocking downloads.",
		);
	}

	// ───────────────────────────── gallery-dl (photo posts) ─────────────────

	/** Returns the photos, or `undefined` when the link is not a (downloadable) photo post. */
	private async tryDownloadPhotos(
		url: string,
		limit: number,
		directory: string,
		startedAt: number,
	): Promise<downloadedMedia | undefined> {
		try {
			return await this.downloadPhotos(url, limit, directory, startedAt);
		} catch (error) {
			// Too large is a real answer for the user; anything else means "not a photo post".
			if (
				error instanceof UserError &&
				error.key === "commands.download.tooLarge"
			) {
				throw error;
			}
			console.error("[download] photos:", error);
			return undefined;
		}
	}

	private async downloadPhotos(
		url: string,
		limit: number,
		directory: string,
		startedAt: number,
	): Promise<downloadedMedia> {
		const { config } = Download;

		const args = [
			"--config-ignore",
			"--no-input",
			"--quiet",
			"--no-mtime",
			"--directory",
			directory,
			"--filename",
			"{num:>02}.{extension}",
			// The TikTok extractor also yields the post's music (and videos); photos only.
			"--filter",
			"type == 'image'",
			// Slightly above the gallery cap so we know whether anything was omitted.
			"--range",
			`1-${config.maxImages * 2}`,
			"--filesize-max",
			String(limit),
		];
		if (config.galleryDlCookies)
			args.push("--cookies", config.galleryDlCookies);
		args.push("--", url);

		await this.runProcess(
			config.galleryDl,
			args,
			directory,
			limit,
			(stderr) => {
				console.error("[download] gallery-dl:", stderr);
				return new Error("gallery-dl failed");
			},
			"gallery-dl",
		);

		// gallery-dl may also fetch the post's audio/video; keep only images.
		const names = (await readdir(directory))
			.filter((name) =>
				Download.imageExtensions.has(extname(name).toLowerCase()),
			)
			.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

		const files: mediaFile[] = [];
		let total = 0;
		let omitted = 0;

		for (const name of names) {
			const path = await this.validateOutput(name, directory);
			const stats = await lstat(path);
			if (!stats.isFile() || stats.size === 0) continue;

			// Discord counts the whole upload, so the images share one size budget.
			if (files.length >= config.maxImages || total + stats.size > limit) {
				omitted++;
				continue;
			}
			files.push({ path, bytes: stats.size });
			total += stats.size;
		}

		if (files.length === 0) {
			if (omitted > 0) {
				throw new UserError(
					"commands.download.tooLarge",
					`The photos exceed the ${(limit / Download.MiB).toFixed(1)} MiB limit.`,
				);
			}
			throw new Error("No photos were downloaded");
		}

		return {
			kind: "photos",
			files,
			title: "TikTok photo post",
			bytes: total,
			omitted,
			timings: {
				downloadAndProcessingSeconds: (performance.now() - startedAt) / 1000,
			},
		};
	}

	// ───────────────────────────── Process handling ─────────────────────────

	private runProcess(
		executable: string,
		args: string[],
		directory: string,
		limit: number,
		mapExitError: (stderr: string) => Error,
		/** When set, stderr is logged even on exit code 0 (gallery-dl reports failures there). */
		logStderrAs?: string,
	): Promise<string> {
		const { config } = Download;

		return new Promise(async (accept, reject) => {
			console.log("[download] spawning process:", {
				executable,
				cwd: directory,
				platform: process.platform,
				executableExists:
					executable.includes("\\") || executable.includes("/")
						? await import("node:fs/promises").then(({ access }) =>
								access(executable)
									.then(() => true)
									.catch(() => false),
							)
						: "PATH lookup",
			});

			const child = spawn(executable, args, {
				cwd: directory,
				shell: false,
				windowsHide: true,
				detached: process.platform !== "win32",
				stdio: ["ignore", "pipe", "pipe"],
			});

			let stdout = "";
			let stderr = "";
			let failure: Error | undefined;
			let stopping: Promise<void> | undefined;
			let closed = false;

			const stop = (error: Error) => {
				if (closed || failure) return;
				failure = error;
				if (child.pid) {
					stopping = this.killTree(child.pid).catch((killError) => {
						console.error("[download] kill process tree:", killError);
						child.kill("SIGKILL");
					});
				}
			};

			const timeout = setTimeout(
				() =>
					stop(
						new UserError(
							"commands.download.timeout",
							"The download took too long. Try a shorter media item.",
						),
					),
				config.timeoutMs,
			);
			const quota = this.watchQuota(directory, limit, stop, () => closed);

			child.stdout.setEncoding("utf8");
			child.stderr.setEncoding("utf8");

			child.stdout.on("data", (chunk: string) => {
				if (stdout.length + chunk.length > config.maxStdoutBytes) {
					stop(new Error("Unexpectedly large process stdout"));
				} else {
					stdout += chunk;
				}
			});
			child.stderr.on("data", (chunk: string) => {
				stderr = (stderr + chunk).slice(-config.maxStderrBytes);
			});
			child.once("error", (error) => {
				failure ??= error;
			});
			child.once("close", (code) => {
				closed = true;
				clearTimeout(timeout);
				clearInterval(quota);
				if (logStderrAs && code === 0 && stderr.trim()) {
					console.warn(`[download] ${logStderrAs}:`, stderr.trim());
				}

				void (async () => {
					await stopping;
					if (failure) throw failure;
					if (code !== 0) throw mapExitError(stderr);
					return stdout;
				})().then(accept, reject);
			});
		});
	}

	/** Soft disk-space limit: source files, fragments, and the merged output. */
	private watchQuota(
		directory: string,
		limit: number,
		stop: (error: Error) => void,
		isClosed: () => boolean,
	): NodeJS.Timeout {
		let checking = false;
		// Photo posts download several files, so the budget scales with the gallery size.
		const maxTotal =
			limit * Math.max(3, Download.config.maxImages * 2) + 8 * Download.MiB;

		return setInterval(() => {
			if (checking || isClosed()) return;
			checking = true;

			void (async () => {
				let total = 0;
				for (const name of await readdir(directory)) {
					try {
						total += (await lstat(join(directory, name))).size;
					} catch (error) {
						if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
							throw error;
						}
					}
				}
				if (total > maxTotal) {
					stop(
						new UserError(
							"commands.download.quota",
							"The media item is too large. Choose a lower quality or audio.",
						),
					);
				}
			})()
				.catch((error) =>
					stop(error instanceof Error ? error : new Error(String(error))),
				)
				.finally(() => {
					checking = false;
				});
		}, 1000);
	}

	private async killTree(pid: number): Promise<void> {
		if (process.platform !== "win32") {
			try {
				process.kill(-pid, "SIGKILL");
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
			}
			return;
		}

		await new Promise<void>((accept, reject) => {
			const killer = spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
				windowsHide: true,
				shell: false,
				stdio: "ignore",
			});
			killer.once("error", reject);
			killer.once("close", (code) => {
				// 128 = the process had already exited.
				if (code === 0 || code === 128) accept();
				else reject(new Error(`taskkill exit code: ${code}`));
			});
		});
	}

	// ───────────────────────────── Presentation ─────────────────────────────

	private buildReply(
		media: downloadedMedia,
		url: string,
	): InteractionEditReplyOptions {
		const attachments = media.files.map(
			(file) => new AttachmentBuilder(file.path, { name: basename(file.path) }),
		);

		if (media.kind !== "photos") {
			return {
				content: this.formatResult(media, url),
				files: attachments,
				allowedMentions: { parse: [] },
			};
		}

		// Components V2: text + image gallery; `content` cannot be combined with this flag.
		const gallery = new MediaGalleryBuilder().addItems(
			media.files.map((file) =>
				new MediaGalleryItemBuilder().setURL(
					`attachment://${basename(file.path)}`,
				),
			),
		);

		return {
			components: [
				new TextDisplayBuilder().setContent(this.formatResult(media, url)),
				gallery,
			],
			files: attachments,
			flags: MessageFlags.IsComponentsV2,
			allowedMentions: { parse: [] },
		};
	}

	private formatResult(media: downloadedMedia, url: string): string {
		const title = escapeMarkdown(
			media.title.replace(/[\r\n\u0000-\u001f]/g, " ").slice(0, 180),
		);
		const size = (media.bytes / Download.MiB).toFixed(1);
		const kind =
			media.kind === "video"
				? "Video"
				: media.kind === "audio"
					? "Audio"
					: `${media.files.length} ${media.files.length === 1 ? "photo" : "photos"}`;

		const lines = [
			`**${title}**`,
			`${size} MiB · ${kind} · ${media.timings.downloadAndProcessingSeconds.toFixed(1)} s`,
		];
		if (media.omitted > 0) {
			lines.push(`${media.omitted} more not included (count or size limit).`);
		}
		lines.push(`Source: <${url}>`);
		return lines.join("\n");
	}
}
