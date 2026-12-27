/**
 * read_pdf — a Pi tool that opens PDF files page by page.
 *
 * Text pages come back as text. Pages without a usable text layer (scans,
 * image-only pages) are rendered to PNG and attached as image content, so a
 * vision-capable model can look at them. The built-in `read` tool is untouched.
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
import { parsePageRange, headPages } from "./range.ts";
import { renderPagePng, type OpenPdf } from "./render.ts";

/** Pages shown when the caller gives no `pages` argument. */
const DEFAULT_FIRST_PAGES = 15;
const DEFAULT_IMAGE_LIMIT = 8;
const MAX_FILE_BYTES = 200 * 1024 * 1024;
const MAX_OUTPUT_CHARS = 48_000;

const schema = Type.Object({
	path: Type.String({ description: "PDF file path, absolute or relative to the session directory" }),
	pages: Type.Optional(
		Type.String({
			description: 'Pages to read: "4", "1-8", "9-", "-3", or comma-separated like "2,5-7". Default: first 15 pages.',
		}),
	),
	title: Type.Optional(Type.String({ description: "Optional short label for the call (client metadata, not used by the tool)." })),
});

interface ReadPdfArgs {
	path: string;
	pages?: string;
	title?: string;
}

interface ReadPdfDetails {
	totalPages: number;
	pagesShown: number;
	imagePages: number;
	imagesRendered: number;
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

function formatPages(pages: number[]): string {
	const parts: string[] = [];
	let start = pages[0];
	let prev = pages[0];
	for (let i = 1; i <= pages.length; i++) {
		const cur = pages[i];
		if (cur === prev + 1) {
			prev = cur;
			continue;
		}
		parts.push(start === prev ? `${start}` : `${start}-${prev}`);
		start = cur;
		prev = cur;
	}
	return parts.join(", ");
}

function modelSeesImages(ctx: { model?: { input?: readonly string[] } } | undefined): boolean {
	const input = ctx?.model?.input;
	if (!input) return true;
	return input.includes("image");
}

function capText(text: string, pages: number[]): string {
	if (text.length <= MAX_OUTPUT_CHARS) return text;
	const lastPage = pages[pages.length - 1] ?? 1;
	return `${text.slice(0, MAX_OUTPUT_CHARS)}\n\n[Output cut at ${MAX_OUTPUT_CHARS} characters. Request fewer pages, e.g. pages="1-${Math.max(1, Math.floor(pages.length / 2))}", or a later range starting at ${lastPage}.]`;
}

export default function pdfReader(pi: ExtensionAPI): void {
	pi.registerTool({
		name: "read_pdf",
		label: "read_pdf",
		description:
			"Read a PDF file page by page. Returns each requested page's text layer; pages that carry no usable text layer (scans, image-only pages) are rendered to PNG images and attached for vision models. Use `pages` to pick pages; the default is the first 15 pages.",
		parameters: schema,
		async execute(_toolCallId, rawParams, signal, _onUpdate, ctx) {
			const params = rawParams as ReadPdfArgs;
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

			const inspection = await inspectPages(pdf);
			const totalPages = inspection.totalPages;

			let pages: number[];
			if (params.pages !== undefined && params.pages.trim() !== "") {
				const parsed = parsePageRange(params.pages, totalPages);
				if (!parsed.ok) return textOnly(`${parsed.reason} (document has ${totalPages} pages)`, { ...emptyDetails, totalPages }, true);
				pages = parsed.pages;
			} else {
				pages = headPages(totalPages, DEFAULT_FIRST_PAGES);
			}

			const extracted = await extractText(pdf, { pages, mergePages: false });
			const pageTexts = extracted.text;

			const imagePages: number[] = [];
			for (const page of pages) {
				if (pageNeedsImage(inspection.pages[page - 1])) imagePages.push(page);
			}

			const imageLimit = envNumber("PI_PDF_READER_MAX_IMAGES", DEFAULT_IMAGE_LIMIT, 1, 64);
			const maxEdge = envNumber("PI_PDF_READER_MAX_EDGE", 1600, 400, 4000);
			const vision = modelSeesImages(ctx as { model?: { input?: readonly string[] } } | undefined);
			const renderNow = vision ? imagePages.slice(0, imageLimit) : [];
			const deferred = imagePages.length - renderNow.length;

			const lines: string[] = [
				`PDF ${path.basename(filePath)}: ${totalPages} page${totalPages === 1 ? "" : "s"}; reading page${pages.length === 1 ? "" : "s"} ${formatPages(pages)}.`,
				"",
			];
			pages.forEach((page, index) => {
				lines.push(`### Page ${page}`);
				const body = (pageTexts[index] ?? "").trim();
				const wantsPicture = imagePages.includes(page);
				if (body !== "") lines.push(body);
				if (wantsPicture) {
					if (renderNow.includes(page)) {
						lines.push("(image-only page — rendered below)");
					} else if (!vision) {
						lines.push("(image-only page — current model has no image input; run OCR first, e.g. `ocrmypdf in.pdf out.pdf`, then read out.pdf)");
					} else {
						lines.push("(image-only page — not rendered in this call; request a narrower page range)");
					}
				} else if (body === "") {
					lines.push("(no text layer on this page)");
				}
				lines.push("");
			});
			if (vision && deferred > 0) {
				lines.push(
					`[Rendered ${renderNow.length} of ${imagePages.length} image-only pages (limit ${imageLimit}). Ask again for the remaining pages with a narrower pages range.]`,
				);
				lines.push("");
			}

			const images: Array<{ type: "image"; data: string; mimeType: string }> = [];
			for (const page of renderNow) {
				if (signal?.aborted) throw new Error("read_pdf aborted");
				const png = await renderPagePng(pdf, page, maxEdge);
				images.push({ type: "image", data: png.toString("base64"), mimeType: "image/png" });
			}

			const details: ReadPdfDetails = {
				totalPages,
				pagesShown: pages.length,
				imagePages: imagePages.length,
				imagesRendered: images.length,
			};
			return {
				content: [{ type: "text", text: capText(lines.join("\n"), pages) }, ...images],
				details,
			};
		},
	});
}
