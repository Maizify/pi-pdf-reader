/** Renders one PDF page to PNG bytes at a bounded pixel size. */

import { renderPageAsImage } from "unpdf";

export type OpenPdf = Awaited<ReturnType<typeof import("unpdf").getDocumentProxy>>;

/** Upper bound for the rendered page's longest side, in pixels. */
export const DEFAULT_MAX_EDGE = 1600;
/** Pages smaller than this on their longest side are never enlarged past this factor. */
const MAX_ENLARGE = 2;

export async function renderPagePng(pdf: OpenPdf, pageNumber: number, maxEdge: number = DEFAULT_MAX_EDGE): Promise<Buffer> {
	const page = await pdf.getPage(pageNumber);
	const plain = page.getViewport({ scale: 1 });
	const longest = Math.max(plain.width, plain.height);
	const scale = Math.min(maxEdge / longest, MAX_ENLARGE);
	const png = await renderPageAsImage(pdf, pageNumber, {
		scale,
		canvasImport: () => import("@napi-rs/canvas"),
	});
	return Buffer.from(png);
}
