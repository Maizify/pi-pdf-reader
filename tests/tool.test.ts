import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createCanvas } from "@napi-rs/canvas";
import { PDFDocument, StandardFonts } from "pdf-lib";

import pdfReader from "../src/index.ts";
import { DEEPSEEK_IMAGE_PIXELS } from "../src/render.ts";

type Tool = {
	name: string;
	parameters: { properties: Record<string, unknown>; required?: string[] };
	execute: (...args: any[]) => Promise<{ content: any[]; details: any; isError?: boolean }>;
};

function loadTool(): Tool {
	const tools = new Map<string, Tool>();
	pdfReader({
		registerTool(tool: Tool) {
			tools.set(tool.name, tool);
		},
	} as never);
	const tool = tools.get("read_pdf");
	assert.ok(tool, "read_pdf is registered");
	return tool;
}

const VISION_CTX = { cwd: "", model: { input: ["text", "image"] } };

async function makeFixture(dir: string): Promise<string> {
	const doc = await PDFDocument.create();
	const font = await doc.embedFont(StandardFonts.Helvetica);

	const textPage = doc.addPage([595, 842]);
	textPage.drawText("First page heading", { x: 50, y: 780, size: 18, font });
	textPage.drawText("Body text on page one.", { x: 50, y: 740, size: 12, font });

	const canvas = createCanvas(64, 64);
	const g = canvas.getContext("2d");
	g.fillStyle = "#3366aa";
	g.fillRect(0, 0, 64, 64);
	const png = canvas.toBuffer("image/png");

	const imagePage = doc.addPage([595, 842]);
	const embedded = await doc.embedPng(png);
	imagePage.drawImage(embedded, { x: 0, y: 0, width: 595, height: 842 });

	const third = doc.addPage([595, 842]);
	third.drawText("Page number three.", { x: 50, y: 780, size: 12, font });

	const bytes = await doc.save();
	const file = join(dir, "fixture.pdf");
	writeFileSync(file, bytes);
	return file;
}

function pngSize(base64: string): { width: number; height: number } {
	const buf = Buffer.from(base64, "base64");
	assert.deepEqual([...buf.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
	return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

test("registers read_pdf with optional title and mode arguments", () => {
	const tool = loadTool();
	assert.equal(tool.name, "read_pdf");
	assert.ok(tool.parameters.properties.path);
	assert.ok(tool.parameters.properties.pages);
	assert.ok(tool.parameters.properties.mode);
	assert.deepEqual(tool.parameters.properties.title, {
		type: "string",
		description: "Optional short label for the call (client metadata, not used by the tool).",
	});
	assert.deepEqual(tool.parameters.required, ["path"]);
});

test("default image mode renders every page, including born-digital text pages", async () => {
	const tool = loadTool();
	const dir = mkdtempSync(join(tmpdir(), "pi-pdf-reader-"));
	await makeFixture(dir);

	const result = await tool.execute("t1", { path: "fixture.pdf", title: "读取样例 PDF" }, undefined, undefined, {
		...VISION_CTX,
		cwd: dir,
	});
	assert.equal(result.isError, undefined);
	const textBlock = result.content.find((block) => block.type === "text");
	const images = result.content.filter((block) => block.type === "image");
	assert.match(textBlock.text, /3 pages/);
	assert.match(textBlock.text, /Rendered as page images below, in page order: 1-3\./);
	assert.doesNotMatch(textBlock.text, /First page heading/, "image mode does not also send the text layer");
	assert.equal(images.length, 3, "every page is rendered");
	assert.equal(images[0].mimeType, "image/png");
	assert.deepEqual([...Buffer.from(images[0].data, "base64").subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
	assert.equal(result.details.totalPages, 3);
	assert.equal(result.details.imagePages, 3);
	assert.equal(result.details.imagesRendered, 3);
});

test("auto mode returns text for text pages and an image for the image-only page", async () => {
	const tool = loadTool();
	const dir = mkdtempSync(join(tmpdir(), "pi-pdf-reader-"));
	await makeFixture(dir);

	const result = await tool.execute("t2", { path: "fixture.pdf", mode: "auto" }, undefined, undefined, {
		...VISION_CTX,
		cwd: dir,
	});
	assert.equal(result.isError, undefined);
	const textBlock = result.content.find((block) => block.type === "text");
	const images = result.content.filter((block) => block.type === "image");
	assert.match(textBlock.text, /First page heading/);
	assert.match(textBlock.text, /Page number three/);
	assert.equal(images.length, 1, "only the image-only page is rendered");
	assert.equal(images[0].mimeType, "image/png");
	assert.equal(result.details.totalPages, 3);
	assert.equal(result.details.imagePages, 1);
	assert.equal(result.details.imagesRendered, 1);
});

test("text mode returns only the text layer", async () => {
	const tool = loadTool();
	const dir = mkdtempSync(join(tmpdir(), "pi-pdf-reader-"));
	await makeFixture(dir);

	const result = await tool.execute("t3", { path: "fixture.pdf", mode: "text" }, undefined, undefined, {
		...VISION_CTX,
		cwd: dir,
	});
	const textBlock = result.content.find((block) => block.type === "text");
	assert.match(textBlock.text, /First page heading/);
	assert.match(textBlock.text, /Page number three/);
	assert.match(textBlock.text, /no text layer on this page/);
	assert.doesNotMatch(textBlock.text, /rendered below/);
	assert.equal(result.content.filter((block) => block.type === "image").length, 0);
	assert.equal(result.details.imagePages, 0);
	assert.equal(result.details.imagesRendered, 0);
});

test("a pages argument limits the pages shown", async () => {
	const tool = loadTool();
	const dir = mkdtempSync(join(tmpdir(), "pi-pdf-reader-"));
	await makeFixture(dir);

	const firstOnly = await tool.execute("t4", { path: "fixture.pdf", pages: "1", mode: "text" }, undefined, undefined, {
		...VISION_CTX,
		cwd: dir,
	});
	assert.match(firstOnly.content[0].text, /First page heading/);
	assert.equal(firstOnly.content.filter((b: any) => b.type === "image").length, 0);

	const secondOnly = await tool.execute("t5", { path: "fixture.pdf", pages: "2" }, undefined, undefined, {
		...VISION_CTX,
		cwd: dir,
	});
	assert.equal(secondOnly.content.filter((b: any) => b.type === "image").length, 1);
	assert.match(secondOnly.content[0].text, /showing page 2\./);
});

test("models without image input get a note in auto mode and fall back to text in image mode", async () => {
	const tool = loadTool();
	const dir = mkdtempSync(join(tmpdir(), "pi-pdf-reader-"));
	await makeFixture(dir);
	const textOnlyCtx = { cwd: dir, model: { input: ["text"] } };

	const auto = await tool.execute("t6", { path: "fixture.pdf", pages: "2", mode: "auto" }, undefined, undefined, textOnlyCtx);
	assert.equal(auto.content.filter((block) => block.type === "image").length, 0);
	assert.match(auto.content[0].text, /no image input/);

	const fallback = await tool.execute("t7", { path: "fixture.pdf", pages: "1" }, undefined, undefined, textOnlyCtx);
	assert.equal(fallback.content.filter((block) => block.type === "image").length, 0);
	assert.match(fallback.content[0].text, /returning the text layer/);
	assert.match(fallback.content[0].text, /First page heading/);
});

test("reports bad page ranges and missing files as errors", async () => {
	const tool = loadTool();
	const dir = mkdtempSync(join(tmpdir(), "pi-pdf-reader-"));
	await makeFixture(dir);

	const badRange = await tool.execute("t8", { path: "fixture.pdf", pages: "0" }, undefined, undefined, {
		...VISION_CTX,
		cwd: dir,
	});
	assert.equal(badRange.isError, true);

	const missing = await tool.execute("t9", { path: "nope.pdf" }, undefined, undefined, { ...VISION_CTX, cwd: dir });
	assert.equal(missing.isError, true);
	assert.match(missing.content[0].text, /not found/);
});

async function makeImageOnlyPdf(dir: string, pages: number): Promise<string> {
	const doc = await PDFDocument.create();
	const canvas = createCanvas(64, 64);
	const g = canvas.getContext("2d");
	g.fillStyle = "#2266aa";
	g.fillRect(0, 0, 64, 64);
	const embedded = await doc.embedPng(canvas.toBuffer("image/png"));
	for (let i = 0; i < pages; i++) {
		const page = doc.addPage([595, 842]);
		page.drawImage(embedded, { x: 0, y: 0, width: 595, height: 842 });
	}
	const file = join(dir, `scans-${pages}.pdf`);
	writeFileSync(file, await doc.save());
	return file;
}

test("stops at the image budget and names the exact pages value that continues it", async () => {
	const tool = loadTool();
	const dir = mkdtempSync(join(tmpdir(), "pi-pdf-reader-"));
	const file = await makeImageOnlyPdf(dir, 10);

	const first = await tool.execute("t10", { path: file }, undefined, undefined, { ...VISION_CTX, cwd: dir });
	const firstImages = first.content.filter((block) => block.type === "image");
	assert.equal(firstImages.length, 8);
	assert.match(first.content[0].text, /Showing pages 1-8 of 10 \(8-image limit\)\. Call read_pdf again with pages="9-10" to continue\./);
	assert.equal(first.details.pagesShown, 8);

	const second = await tool.execute("t11", { path: file, pages: "9-10" }, undefined, undefined, { ...VISION_CTX, cwd: dir });
	assert.equal(second.content.filter((block) => block.type === "image").length, 2);
	assert.doesNotMatch(second.content[0].text, /to continue/);

	const middle = await tool.execute("t12", { path: file, pages: "5-10" }, undefined, undefined, { ...VISION_CTX, cwd: dir });
	assert.equal(middle.content.filter((block) => block.type === "image").length, 6);
	assert.doesNotMatch(middle.content[0].text, /to continue/);
});

test("DeepSeek renders stay inside the 1300x1300 total-pixel budget", async () => {
	const tool = loadTool();
	const dir = mkdtempSync(join(tmpdir(), "pi-pdf-reader-"));
	await makeFixture(dir);

	const generic = await tool.execute("t13", { path: "fixture.pdf", pages: "1" }, undefined, undefined, {
		...VISION_CTX,
		cwd: dir,
	});
	const genericSize = pngSize(generic.content.find((block: any) => block.type === "image").data);
	assert.ok(genericSize.width * genericSize.height > DEEPSEEK_IMAGE_PIXELS, "generic model renders up to the 1600 edge");

	const deepseekCtx = {
		cwd: dir,
		model: {
			provider: "aiapi-o",
			id: "cmd/deepseek/deepseek-v4.1-flash",
			name: "Deepseek V4.1 Flash (CMD)",
			input: ["text", "image"],
		},
	};
	const deepseek = await tool.execute("t14", { path: "fixture.pdf", pages: "1" }, undefined, undefined, deepseekCtx);
	const deepseekSize = pngSize(deepseek.content.find((block: any) => block.type === "image").data);
	assert.ok(deepseekSize.width * deepseekSize.height <= DEEPSEEK_IMAGE_PIXELS + 1500, `${deepseekSize.width}x${deepseekSize.height} exceeds the budget`);
	assert.equal(Math.max(deepseekSize.width, deepseekSize.height), 1546);
});
