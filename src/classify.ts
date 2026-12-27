/** Decisions about which PDF pages need a picture instead of plain text. */

import type { PageInspection } from "unpdf";

/** Below this many characters a page with large images is assumed to be a scan with a little overlay text. */
const SMALL_TEXT = 200;
/** Image area covering at least this share of the page counts as picture-dominant. */
const IMAGE_SHARE = 0.5;

export function pageNeedsImage(info: PageInspection): boolean {
	if (info.textLength === 0) return true;
	return info.imageCount > 0 && info.imageCoverage >= IMAGE_SHARE && info.textLength < SMALL_TEXT;
}
