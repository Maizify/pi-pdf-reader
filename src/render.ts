/** Renders one PDF page to PNG bytes at a bounded pixel size. */

import { renderPageAsImage } from "unpdf";

export type OpenPdf = Awaited<ReturnType<typeof import("unpdf").getDocumentProxy>>;

interface ModelLike {
	provider?: string;
	id?: string;
	name?: string;
	baseUrl?: string;
}

/** Upper bound for the rendered page's longest side, in pixels. */
export const DEFAULT_MAX_EDGE = 1600;
/** Pages smaller than this on their longest side are never enlarged past this factor. */
const MAX_ENLARGE = 2;
/**
 * DeepSeek shrinks every input image to roughly 1300x1300 total pixels before
 * tokenizing (1024 visual tokens max per image). Rendering above that only
 * wastes bytes; see https://api-docs.deepseek.com/zh-cn/guides/vision/.
 */
export const DEEPSEEK_IMAGE_PIXELS = 1300 * 1300;

/** Total-pixel budget implied by the current model family, when it has one. */
export function imagePixelBudgetFor(model: ModelLike | undefined): number | undefined {
	const label = [model?.provider, model?.id, model?.name, model?.baseUrl].filter(Boolean).join(" ");
	return /deepseek/i.test(label) ? DEEPSEEK_IMAGE_PIXELS : undefined;
}

export async function renderPagePng(
	pdf: OpenPdf,
	pageNumber: number,
	maxEdge: number = DEFAULT_MAX_EDGE,
	maxPixels?: number,
): Promise<Buffer> {
	const page = await pdf.getPage(pageNumber);
	const plain = page.getViewport({ scale: 1 });
	const longest = Math.max(plain.width, plain.height);
	const area = plain.width * plain.height;
	const pixelScale = maxPixels !== undefined && area > 0 ? Math.sqrt(maxPixels / area) : Infinity;
	const scale = Math.min(maxEdge / longest, pixelScale, MAX_ENLARGE);
	const png = await renderPageAsImage(pdf, pageNumber, {
		scale,
		canvasImport: () => import("@napi-rs/canvas"),
	});
	return Buffer.from(png);
}
