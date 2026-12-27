import assert from "node:assert/strict";
import { test } from "node:test";

import { headPages, parsePageRange } from "../src/range.ts";

test("parses single pages, ranges, open ranges and lists", () => {
	assert.deepEqual(parsePageRange("3", 10), { ok: true, pages: [3] });
	assert.deepEqual(parsePageRange("2-4", 10), { ok: true, pages: [2, 3, 4] });
	assert.deepEqual(parsePageRange("8-", 10), { ok: true, pages: [8, 9, 10] });
	assert.deepEqual(parsePageRange("-3", 10), { ok: true, pages: [1, 2, 3] });
	assert.deepEqual(parsePageRange("2, 5-6, 9-", 10), { ok: true, pages: [2, 5, 6, 9, 10] });
});

test("dedupes and drops pages past the document end", () => {
	assert.deepEqual(parsePageRange("2,2,3-4", 3), { ok: true, pages: [2, 3] });
	const pastEnd = parsePageRange("99", 3);
	assert.equal(pastEnd.ok, false);
	assert.match(pastEnd.ok ? "" : pastEnd.reason, /no page/);
});

test("rejects malformed expressions", () => {
	for (const bad of ["", " ", "a", "1..3", "5-2", "1-2-3"]) {
		const result = parsePageRange(bad, 10);
		assert.equal(result.ok, false, `expected "${bad}" to fail`);
	}
});

test("headPages takes at most the document length", () => {
	assert.deepEqual(headPages(3, 10), [1, 2, 3]);
	assert.deepEqual(headPages(10, 2), [1, 2]);
});
