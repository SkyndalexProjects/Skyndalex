import { spawn } from "node:child_process";
import { once } from "node:events";
import { lstat, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { UserError } from "#errors";
import {
	ApplicationIntegrationType,
	InteractionContextType,
	MediaGalleryBuilder,
	MessageFlags,
	SlashCommandBuilder,
	TextDisplayBuilder,
	escapeMarkdown,
	type ChatInputCommandInteraction,
	type InteractionEditReplyOptions,
} from "discord.js";
import type { TFunction } from "i18next";
import { BaseCommand } from "#core";
type Mode = "video" | "audio";
interface Media {
	kind: Mode | "photos";
	paths: string[];
	title: string;
	bytes: number;
	omitted?: number;
}
class ExitError extends Error {
	constructor(readonly stderr: string) {
		super("Process failed");
	}
}
export default class Download extends BaseCommand {
	private static readonly MiB = 1024 * 1024;
	private static readonly MAX_BYTES = 25 * Download.MiB;
	private static readonly MAX_SECONDS = 600;
	private static readonly TIMEOUT_MS = 120_000;
	private static readonly MAX_CONCURRENT = 2; // Per bot process.
	private static readonly MAX_URL_LENGTH = 1500;
	private static readonly MAX_IMAGES = 10; // Discord's gallery and attachment limit.
	private static readonly YTDLP = process.env.YTDLP_PATH || "yt-dlp";
	private static readonly GALLERY_DL =
		process.env.GALLERYDL_PATH || "gallery-dl";
	private static readonly DOMAINS = [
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
	private static readonly IMAGE_EXTENSIONS = new Set([
		".jpg",
		".jpeg",
		".png",
		".webp",
		".gif",
		".heic",
		".avif",
	]);
	private static readonly PHOTO_FALLBACK_KEYS = new Set(
		["noFormat", "unavailable", "notSingle", "incompatible"].map(
			(name) => `commands.download.${name}`,
		),
	);
	private readonly activeUsers = new Set<string>();
	constructor() {
		super({
			data: new SlashCommandBuilder()
				.setName("download")
				.setDescription("Download video, audio or photos from a link.")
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
						.setMaxLength(Download.MAX_URL_LENGTH),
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
	async execute(interaction: ChatInputCommandInteraction): Promise<void> {
		const userId = interaction.user.id;
		if (
			this.activeUsers.has(userId) ||
			this.activeUsers.size >= Download.MAX_CONCURRENT
		) {
			await interaction.reply({
				content: "A download is already in progress. Please try again shortly.",
				allowedMentions: { parse: [] },
			});
			return;
		}
		this.activeUsers.add(userId);
		let directory: string | undefined;
		try {
			await interaction.deferReply();
			const url = this.parseUrl(interaction.options.getString("url", true));
			const mode: Mode =
				interaction.options.getString("type") === "audio" ? "audio" : "video";
			const height = interaction.options.getInteger("quality") ?? 720;
			const discordLimit = interaction.attachmentSizeLimit;
			if (!Number.isFinite(discordLimit) || discordLimit <= 0) {
				throw new UserError(
					"Discord did not provide an attachment-size limit. Please try again.",
				);
			}
			const limit = Math.floor(
				Math.min(Download.MAX_BYTES, discordLimit) * 0.95,
			);
			directory = await mkdtemp(join(tmpdir(), "discord-download-"));
			const startedAt = performance.now();
			const media = await this.download(url, mode, height, limit, directory);
			const seconds = (performance.now() - startedAt) / 1000;
			const uploadStart = performance.now();
			await interaction.editReply(this.buildReply(media, url, seconds));
			const uploadSeconds = (performance.now() - uploadStart) / 1000;
			console.info("[download] timings", {
				kind: media.kind,
				files: media.paths.length,
				downloadAndProcessingSeconds: seconds,
				uploadSeconds,
				totalSeconds: seconds + uploadSeconds,
			});
		} catch (error) {
			console.error("[download]", error);
			const content =
				error instanceof UserError
					? error.message
					: "The file could not be prepared or uploaded. Please try again shortly.";
			const allowedMentions = { parse: [] };
			await (interaction.deferred || interaction.replied
				? interaction.editReply({
						content,
						components: [],
						attachments: [],
						allowedMentions,
					})
				: interaction.reply({ content, allowedMentions })
			).catch((replyError) => console.error("[download] reply:", replyError));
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
	private parseUrl(input: string): string {
		const href = input.trim();
		if (!URL.canParse(href)) {
			throw new UserError(
				"Please provide a valid HTTPS link to the media.",
			);
		}
		const url = new URL(href);
		const supported = Download.DOMAINS.some(
			(domain) =>
				url.hostname === domain || url.hostname.endsWith(`.${domain}`),
		);
		if (
			!supported ||
			url.protocol !== "https:" ||
			url.username ||
			url.password ||
			url.port ||
			url.href.length > Download.MAX_URL_LENGTH
		) {
			throw new UserError(
				"Please provide an HTTPS link from a supported media service.",
			);
		}
		url.hash = "";
		return url.href;
	}
	private async download(
		url: string,
		mode: Mode,
		height: number,
		limit: number,
		directory: string,
	): Promise<Media> {
		const { hostname, pathname } = new URL(url);
		const tiktok =
			hostname === "tiktok.com" || hostname.endsWith(".tiktok.com");
		const photoLink = tiktok && /\/photo\//i.test(pathname);
		if (photoLink) {
			try {
				return await this.downloadPhotos(url, limit, directory);
			} catch (error) {
				if (error instanceof UserError) throw error;
				console.error("[download] photos:", error);
				if (mode === "video") throw this.photoError(error);
				await this.clearDirectory(directory);
			}
		}
		try {
			return await this.downloadWithYtdlp(url, mode, height, limit, directory);
		} catch (error) {
			if (
				!tiktok ||
				photoLink ||
				!(error instanceof UserError) ||
				!Download.PHOTO_FALLBACK_KEYS.has(error.key)
			) {
				throw error;
			}
			await this.clearDirectory(directory);
			try {
				return await this.downloadPhotos(url, limit, directory);
			} catch (photoFailure) {
				if (
					photoFailure instanceof UserError &&
					photoFailure.key === "commands.download.tooLarge"
				) {
					throw photoFailure;
				}
				console.error("[download] photos:", photoFailure);
				throw error;
			}
		}
	}
	private photoError(error: unknown): UserError {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			console.error(
				`[download] gallery-dl executable not found ("${Download.GALLERY_DL}"). Install it (pip install gallery-dl) or set GALLERYDL_PATH.`,
			);
			return new UserError(
				"Photo posts are not available: gallery-dl is not installed on the bot host.",
			);
		}
		return new UserError(
			"The photos could not be downloaded. The post may be private or removed, or TikTok may be blocking the request.",
		);
	}
	private async clearDirectory(directory: string): Promise<void> {
		for (const name of await readdir(directory)) {
			await rm(join(directory, name), { recursive: true, force: true });
		}
	}
	private buildFormat(
		mode: Mode,
		height: number,
		limit: number,
		transcode: boolean,
	): string {
		const size = (share: number) => {
			const bytes = Math.floor(limit * share);
			return `[filesize<=?${bytes}][filesize_approx<=?${bytes}]`;
		};
		if (mode === "audio") {
			return ["[ext=m4a]", "[ext=mp3]", ""]
				.map((ext) => `bestaudio${ext}${size(1)}`)
				.join("/");
		}
		const best = "best[format_id!=download]";
		const video = "bestvideo[format_id!=download]";
		const h264 = "[vcodec~='^(avc|h264)']";
		const aac = "[acodec~='^(mp4a|aac)']";
		const any = "[vcodec!=none]";
		const perDimension = (build: (dim: string) => string) =>
			["height", "width"].map((side) => build(`[${side}<=?${height}]`));
		const formats = [
			...perDimension((d) => `${best}[ext=mp4]${d}${h264}${aac}${size(1)}`),
			...perDimension(
				(d) =>
					`${video}[ext=mp4]${d}${h264}${size(0.8)}+bestaudio[ext=m4a]${aac}${size(0.15)}`,
			),
		];
		if (transcode) {
			formats.push(
				...perDimension((d) => `${best}[ext=mp4]${d}${any}${size(1)}`),
				...perDimension(
					(d) => `${video}${d}${any}${size(0.8)}+bestaudio${size(0.15)}`,
				),
				...perDimension((d) => `${best}${d}${any}${size(1)}`),
			);
		}
		return formats.join("/");
	}
	private buildArgs(
		url: string,
		mode: Mode,
		height: number,
		limit: number,
		transcode: boolean,
	): string[] {
		// prettier-ignore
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
			"8",
			"--match-filters",
			`!is_live & !is_upcoming & duration <=? ${Download.MAX_SECONDS}`,
			"--max-filesize",
			String(limit),
			"--no-js-runtimes",
			"--js-runtimes",
			`node:${process.execPath}`,
			"--format",
			this.buildFormat(mode, height, limit, transcode),
			"--output",
			"media.%(ext)s",
			"--print",
			"after_move:%(.{title,filepath})j",
		];
		if (process.env.FFMPEG_PATH) {
			args.push("--ffmpeg-location", process.env.FFMPEG_PATH);
		}
		if (mode === "video") {
			args.push("--merge-output-format", "mp4");
			if (transcode) args.push("--recode-video", "mp4");
		} else if (transcode) {
			args.push("--extract-audio", "--audio-format", "best");
		}
		return [...args, "--", url];
	}
	private async downloadWithYtdlp(
		url: string,
		mode: Mode,
		height: number,
		limit: number,
		directory: string,
	): Promise<Media> {
		const attempt = async (transcode: boolean) => {
			const args = this.buildArgs(url, mode, height, limit, transcode);
			try {
				return (await this.run(Download.YTDLP, args, directory, limit)).stdout;
			} catch (error) {
				throw error instanceof ExitError
					? this.ytdlpError(error.stderr)
					: error;
			}
		};
		let output: string;
		try {
			output = await attempt(false);
		} catch (error) {
			if (
				!(error instanceof UserError) ||
				error.key !== "commands.download.noFormat"
			) {
				throw error;
			}
			await this.clearDirectory(directory);
			output = await attempt(true);
		}
		const lines = output.trim().split(/\r?\n/).filter(Boolean);
		if (lines.length !== 1) {
			throw new UserError(
				"A single media item was not downloaded. Use a link to a recording up to 10 minutes long, not a live stream.",
			);
		}
		const result = JSON.parse(lines[0]!);
		if (typeof result?.filepath !== "string") {
			throw new Error("yt-dlp returned invalid metadata");
		}
		const path = await this.validateOutput(result.filepath, directory);
		const file = await lstat(path);
		if (!file.isFile() || file.size === 0) {
			throw new Error("Empty or invalid output");
		}
		if (file.size > limit) {
			throw new UserError(
				`The file exceeds the ${(limit / Download.MiB).toFixed(1)} MiB limit. Choose 360p, audio, or a shorter media item.`,
			);
		}
		if (mode === "video" && extname(path).toLowerCase() !== ".mp4") {
			throw new UserError(
				"This media item does not provide a compatible MP4 file.",
			);
		}
		return {
			kind: mode,
			paths: [path],
			title:
				typeof result.title === "string" ? result.title : "Downloaded media",
			bytes: file.size,
		};
	}
	private ytdlpError(stderr: string): UserError {
		console.error("[download] yt-dlp:", stderr);
		if (/Requested format is not available/i.test(stderr)) {
			return new UserError(
				"No compatible format is available within the size limit. Try audio or a shorter recording.",
			);
		}
		if (/larger than max-filesize|File is larger/i.test(stderr)) {
			return new UserError(
				"The file is too large. Try 360p or audio.",
			);
		}
		return new UserError(
			"The service did not provide the media. The link may require a login, or the service may be temporarily blocking downloads.",
		);
	}
	private async downloadPhotos(
		url: string,
		limit: number,
		directory: string,
	): Promise<Media> {
		const args = [
			"--config-ignore",
			"--no-input",
			"--quiet",
			"--no-mtime",
			"--directory",
			directory,
			"--filename",
			"{num:>02}.{extension}",
			"--filter",
			"type == 'image'",
			"--range",
			`1-${Download.MAX_IMAGES * 2}`,
			"--filesize-max",
			String(limit),
		];
		if (process.env.GALLERYDL_COOKIES) {
			args.push("--cookies", process.env.GALLERYDL_COOKIES);
		}
		args.push("--", url);
		const { stderr } = await this.run(
			Download.GALLERY_DL,
			args,
			directory,
			limit,
		);
		if (stderr.trim()) console.warn("[download] gallery-dl:", stderr.trim());
		const names = (await readdir(directory))
			.filter((name) =>
				Download.IMAGE_EXTENSIONS.has(extname(name).toLowerCase()),
			)
			.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
		const paths: string[] = [];
		let bytes = 0;
		let omitted = 0;
		for (const name of names) {
			const path = await this.validateOutput(name, directory);
			const file = await lstat(path);
			if (!file.isFile() || file.size === 0) continue;
			if (paths.length >= Download.MAX_IMAGES || bytes + file.size > limit) {
				omitted++;
				continue;
			}
			paths.push(path);
			bytes += file.size;
		}
		if (paths.length === 0) {
			if (omitted === 0) throw new Error("No photos were downloaded");
			throw new UserError(
				`The photos exceed the ${(limit / Download.MiB).toFixed(1)} MiB limit.`,
			);
		}
		return {
			kind: "photos",
			paths,
			title: "TikTok photo post",
			bytes,
			omitted,
		};
	}
	private async run(
		executable: string,
		args: string[],
		directory: string,
		limit: number,
	): Promise<{ stdout: string; stderr: string }> {
		const child = spawn(executable, args, {
			cwd: directory,
			windowsHide: true,
			detached: process.platform !== "win32",
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		let failure: Error | undefined;
		let stopping: Promise<unknown> | undefined;
		let closed = false;
		const stop = (error: Error) => {
			if (closed || failure || !child.pid) return;
			failure = error;
			stopping = this.killTree(child.pid).catch((killError) => {
				console.error("[download] kill process tree:", killError);
				child.kill("SIGKILL");
			});
		};
		child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
			stdout += chunk;
			if (stdout.length > 65_536) stop(new Error("Too much process output"));
		});
		child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
			stderr = (stderr + chunk).slice(-16_384);
		});
		const timeout = setTimeout(
			() =>
				stop(
					new UserError(
						"The download took too long. Try a shorter media item.",
					),
				),
			Download.TIMEOUT_MS,
		);
		const maxDiskBytes = limit * Download.MAX_IMAGES * 2 + 8 * Download.MiB;
		const quota = setInterval(async () => {
			try {
				let total = 0;
				for (const name of await readdir(directory)) {
					total += await lstat(join(directory, name)).then(
						(file) => file.size,
						(error) => {
							if (error.code === "ENOENT") return 0;
							throw error;
						},
					);
				}
				if (total > maxDiskBytes) {
					stop(
						new UserError(
							"The media item is too large. Choose a lower quality or audio.",
						),
					);
				}
			} catch (error) {
				stop(error as Error);
			}
		}, 1000);
		try {
			const [code] = await once(child, "close");
			closed = true;
			await stopping;
			if (failure) throw failure;
			if (code !== 0) throw new ExitError(stderr);
			return { stdout, stderr };
		} finally {
			closed = true;
			clearTimeout(timeout);
			clearInterval(quota);
		}
	}
	private async validateOutput(filepath: string, directory: string) {
		const path = await realpath(resolve(directory, filepath));
		if (dirname(path) !== (await realpath(directory))) {
			throw new Error("Output escaped its temporary directory");
		}
		return path;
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
		const killer = spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
			windowsHide: true,
			stdio: "ignore",
		});
		const [code] = await once(killer, "close");
		if (code !== 0 && code !== 128)
			throw new Error(`taskkill exit code: ${code}`);
	}
	private buildReply(
		media: Media,
		url: string,
		seconds: number,
	): InteractionEditReplyOptions {
		const title = escapeMarkdown(
			media.title.replace(/[\u0000-\u001f]/g, " ").slice(0, 180),
		);
		const count = media.paths.length;
		const kind = {
			video: "Video",
			audio: "Audio",
			photos: `${count} ${count === 1 ? "photo" : "photos"}`,
		}[media.kind];
		const lines = [
			`**${title}**`,
			`${(media.bytes / Download.MiB).toFixed(1)} MiB · ${kind} · ${seconds.toFixed(1)} s`,
		];
		if (media.omitted) {
			lines.push(`${media.omitted} more not included (count or size limit).`);
		}
		lines.push(`Source: <${url}>`);
		const text = lines.join("\n");
		const options = { files: media.paths, allowedMentions: { parse: [] } };
		if (media.kind !== "photos") return { ...options, content: text };
		const gallery = new MediaGalleryBuilder().addItems(
			media.paths.map((path) => ({
				media: { url: `attachment://${basename(path)}` },
			})),
		);
		return {
			...options,
			components: [new TextDisplayBuilder().setContent(text), gallery],
			flags: MessageFlags.IsComponentsV2,
		};
	}
}
