import assert from "node:assert/strict";
import { test } from "node:test";

import { pageNeedsImage } from "../src/classify.ts";

const info = (over: Partial<Parameters<typeof pageNeedsImage>[0]>) => ({
	textLength: 500,
	invisibleTextLength: 0,
	imageCount: 1,
	imageCoverage: 0.9,
	...over,
});

test("pages without text always need a picture", () => {
	assert.equal(pageNeedsImage(info({ textLength: 0 })), true);
});

test("image-filled pages with only a little text need a picture", () => {
	assert.equal(pageNeedsImage(info({ textLength: 40, imageCoverage: 0.8 })), true);
});

test("born-digital pages stay text-only", () => {
	assert.equal(pageNeedsImage(info({ textLength: 400, imageCoverage: 0.9 })), false);
	assert.equal(pageNeedsImage(info({ textLength: 0, imageCount: 0, imageCoverage: 0 })), true);
	assert.equal(pageNeedsImage(info({ imageCount: 0, imageCoverage: 0 })), false);
	assert.equal(pageNeedsImage(info({ textLength: 300, imageCoverage: 0.2 })), false);
});
