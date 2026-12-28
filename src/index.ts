/**
 * read_pdf — a Pi tool that opens PDF files page by page.
 *
 * Mode "image" (default) renders every page to PNG so a vision-capable model
 * sees layout, tables, signatures and figures as they appear. Mode "text"
 * returns only the embedded text layer. Mode "auto" renders pages without a
 * usable text layer (scans, image-dominant pages) and returns text for the
 * rest. The built-in `read` tool is untouched.
 *
 * Output is bounded like the built-in `read`: a call returns whole pages until
 * either the text budget or the rendered-image budget is reached, and a
 * truncated result names the exact `pages` value that continues it.
 *
 * Session-scoped env knobs:
 * - `PI_PDF_READER_MAX_IMAGES` — rendered images per call (default 8)
 * - `PI_PDF_READER_MAX_EDGE`   — longest side of a rendered page in px (default 1600)
 */

import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { extractText, getDocumentProxy, inspectPages } from "unpdf";
import { pageNeedsImage } from "./classify.ts";
import { parsePageRange, pageRange } from "./range.ts";
import { imagePixelBudgetFor, renderPagePng, type OpenPdf } from "./render.ts";

const DEFAULT_IMAGE_LIMIT = 8;
const MAX_FILE_BYTES = 200 * 1024 * 1024;
/** Text budget per call, close to built-in read's 50KB. */
const MAX_TEXT_CHARS = 48_000;

const schema = Type.Object({
	path: Type.String({ description: "PDF file path, absolute or relative to the session directory" }),
	pages: Type.Optional(
		Type.String({
			description:
				'Pages to read: "4", "1-8", "9-", "-3", or comma-separated like "2,5-7". Default: every page, until the output bounds are reached.',
		}),
	),
	mode: Type.Optional(
		Type.Union([Type.Literal("image"), Type.Literal("text"), Type.Literal("auto")], {
			description:
				'How to return pages: "image" (default) renders every page as a picture; "text" returns only the text layer; "auto" renders pages with no usable text layer and returns text for the rest.',
		}),
	),
	title: Type.Optional(Type.String({ description: "Optional short label for the call (client metadata, not used by the tool)." })),
});

type ReadMode = "image" | "text" | "auto";

interface ReadPdfArgs {
	path: string;
	pages?: string;
	mode?: ReadMode;
	title?: string;
}

interface ReadPdfDetails {
	totalPages: number;
	pagesShown: number;
	imagePages: number;
	imagesRendered: number;
}

interface ModelLike {
	provider?: string;
	id?: string;
	name?: string;
	baseUrl?: string;
	input?: readonly string[];
}

function envNumber(name: string, fallback: number, min: number, max: number): number {
	const raw = process.env[name];
	if (raw === undefined || raw.trim() === "") return fallback;
	const value = Number(raw);
	if (!Number.isFinite(value)) return fallback;
	return Math.min(max, Math.max(min, Math.floor(value)));
}

function textOnly(text: string, details: ReadPdfDetails, isError = false) {
	return { content: [{ type: "text" as const, text }], details, ...(isError ? { isError: true } : {}) };
}

function isPasswordError(error: unknown): boolean {
	return error instanceof Error && (error.name === "PasswordException" || /password/i.test(error.message));
}

function modelSeesImages(ctx: { model?: ModelLike } | undefined): boolean {
	const input = ctx?.model?.input;
	if (!input) return true;
	return input.includes("image");
}

function formatPages(pages: number[]): string {
	if (pages.length === 0) return "(none)";
	const parts: string[] = [];
	let start = pages[0]!;
	let prev = pages[0]!;
	for (let i = 1; i <= pages.length; i++) {
		const cur = pages[i];
		if (cur === prev + 1) {
			prev = cur;
			continue;
		}
		parts.push(start === prev ? `${start}` : `${start}-${prev}`);
		if (cur === undefined) break;
		start = cur;
		prev = cur;
	}
	return parts.join(", ");
}

export default function pdfReader(pi: ExtensionAPI): void {
	pi.registerTool({
		name: "read_pdf",
		label: "read_pdf",
		description:
			`Read a PDF file page by page. Mode "image" (default) renders every page to PNG images for vision models, preserving layout and embedded pictures; "text" returns the extracted text layer only; "auto" renders pages without a usable text layer (scans, image-dominant pages) and returns text for the rest. ` +
			`Output is bounded: at most ${DEFAULT_IMAGE_LIMIT} rendered images (\`PI_PDF_READER_MAX_IMAGES\`) and ${MAX_TEXT_CHARS} characters of text per call. ` +
			`Use \`pages\` to pick pages (e.g. "1-8", "9-", "2,5-7"); default is every page. When a result stops early it names the exact pages value that continues it.`,
		parameters: schema,
		async execute(_toolCallId, rawParams, signal, _onUpdate, ctx) {
			const params = rawParams as ReadPdfArgs;
			const mode: ReadMode = params.mode ?? "image";
			const cwd = ctx?.cwd ?? process.cwd();
			const filePath = path.resolve(cwd, params.path);
			const emptyDetails: ReadPdfDetails = { totalPages: 0, pagesShown: 0, imagePages: 0, imagesRendered: 0 };

			let info;
			try {
				info = await stat(filePath);
			} catch {
				return textOnly(`PDF not found: ${filePath}`, emptyDetails, true);
			}
			if (!info.isFile()) return textOnly(`Not a regular file: ${filePath}`, emptyDetails, true);
			if (info.size > MAX_FILE_BYTES) {
				return textOnly(`PDF is ${Math.round(info.size / 1024 / 1024)} MB, over the 200 MB limit: ${filePath}`, emptyDetails, true);
			}

			const bytes = new Uint8Array(await readFile(filePath));
			let pdf: OpenPdf;
			try {
				pdf = await getDocumentProxy(bytes);
			} catch (error) {
				if (isPasswordError(error)) {
					return textOnly(
						`This PDF is password-protected. Decrypt a copy first (for example \`qpdf --decrypt in.pdf out.pdf\`) and read that file.`,
						emptyDetails,
						true,
					);
				}
				return textOnly(`Could not parse PDF: ${filePath} (${error instanceof Error ? error.message : String(error)})`, emptyDetails, true);
			}

			const inspection = mode === "auto" ? await inspectPages(pdf) : undefined;
			const totalPages = inspection?.totalPages ?? pdf.numPages;
			const imageBudget = envNumber("PI_PDF_READER_MAX_IMAGES", DEFAULT_IMAGE_LIMIT, 1, 64);
			const edge = envNumber("PI_PDF_READER_MAX_EDGE", 1600, 400, 4000);
			const vision = modelSeesImages(ctx as { model?: ModelLike } | undefined);
			const pixelBudget = imagePixelBudgetFor(ctx?.model as ModelLike | undefined);

			let requested: number[];
			if (params.pages !== undefined && params.pages.trim() !== "") {
				const parsed = parsePageRange(params.pages, totalPages);
				if (!parsed.ok) return textOnly(`${parsed.reason} (document has ${totalPages} pages)`, { ...emptyDetails, totalPages }, true);
				requested = parsed.pages;
			} else {
				requested = pageRange(1, totalPages);
			}

			const lines: string[] = [];
			const images: Array<{ type: "image"; data: string; mimeType: string }> = [];
			const shown: number[] = [];
			const imageMode = mode === "image" && vision;
			let textChars = 0;
			let imagePages = 0;
			let stopCause: "images" | "text" | undefined;

			if (mode === "image" && !vision) {
				lines.push("(current model has no image input — returning the text layer instead of rendering pages)");
			}

			for (const page of requested) {
				if (signal?.aborted) throw new Error("read_pdf aborted");

				const pageIsImage = mode === "image" ? true : mode === "text" ? false : pageNeedsImage(inspection!.pages[page - 1]!);
				const needText = mode !== "image" || !vision;
				const pageText = needText ? ((await extractText(pdf, { pages: [page], mergePages: false })).text[0] ?? "").trim() : "";

				// Stop at a page boundary when the next page would exceed a budget (same shape as read's line window).
				if (shown.length > 0) {
					if (pageIsImage && vision && images.length >= imageBudget) {
						stopCause = "images";
						break;
					}
					if (needText && textChars + pageText.length > MAX_TEXT_CHARS) {
						stopCause = "text";
						break;
					}
				}

				shown.push(page);
				if (needText) {
					lines.push(`### Page ${page}`);
					if (pageText !== "") {
						const room = MAX_TEXT_CHARS - textChars;
						if (pageText.length > room) {
							lines.push(pageText.slice(0, room));
							textChars = MAX_TEXT_CHARS;
							lines.push(
								`[Page ${page} text cut at ${MAX_TEXT_CHARS} characters. For the rest of this page use bash, e.g. \`pdftotext -f ${page} -l ${page} -layout <file> -\`.]`,
							);
						} else {
							lines.push(pageText);
							textChars += pageText.length;
						}
					}
				}
				if (pageIsImage) {
					imagePages++;
					if (!vision) {
						lines.push("(image-only page — current model has no image input; run OCR first, e.g. `ocrmypdf in.pdf out.pdf`, then read out.pdf)");
					} else {
						if (!imageMode) lines.push("(image-only page — rendered below)");
						const png = await renderPagePng(pdf, page, edge, pixelBudget);
						images.push({ type: "image", data: png.toString("base64"), mimeType: "image/png" });
					}
				} else if (needText && pageText === "") {
					lines.push("(no text layer on this page)");
				}
				if (needText) lines.push("");
			}

			if (imageMode && shown.length > 0) {
				lines.push(`Rendered as page images below, in page order: ${formatPages(shown)}.`);
			}

			const remaining = requested.slice(shown.length);
			const heading = `PDF ${path.basename(filePath)}: ${totalPages} page${totalPages === 1 ? "" : "s"}; showing page${shown.length === 1 ? "" : "s"} ${formatPages(shown)}.`;
			const body = [heading, "", ...lines];
			if (remaining.length > 0) {
				const cause = stopCause === "images" ? ` (${imageBudget}-image limit)` : stopCause === "text" ? ` (${MAX_TEXT_CHARS}-character limit)` : "";
				const scope = requested.length === totalPages && requested[0] === 1 ? `${totalPages}` : `${formatPages(requested)} requested`;
				body.push(`[Showing pages ${formatPages(shown)} of ${scope}${cause}. Call read_pdf again with pages="${formatPages(remaining)}" to continue.]`);
				body.push("");
			}

			const details: ReadPdfDetails = {
				totalPages,
				pagesShown: shown.length,
				imagePages,
				imagesRendered: images.length,
			};
			return {
				content: [{ type: "text", text: body.join("\n") }, ...images],
				details,
			};
		},
	});
}
