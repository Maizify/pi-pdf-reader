# pi-pdf-reader

A Pi extension that gives the agent a dedicated `read_pdf` tool for local PDF files.

- Default `image` mode renders every page to PNG: layout, tables, signatures, stamps and figures reach the model as they appear.
- `text` mode returns only the embedded text layer; `auto` mode renders pages without a usable text layer (scans, image-dominant pages) and returns text for the rest.
- The built-in `read` tool is left alone: `read_pdf` is a separate tool name and never competes with other extensions that wrap `read`.
- Everything is local: PDF parsing and rendering run in-process through `unpdf` and `@napi-rs/canvas`.

## Install

```bash
pi install ~/Projects/pi-pdf-reader   # local checkout
pi install npm:pi-pdf-reader          # published package
```

## Tool

`read_pdf` parameters:

| Parameter | Required | Meaning |
|---|---|---|
| `path` | yes | PDF path, absolute or relative to the session directory |
| `pages` | no | `"4"`, `"1-8"`, `"9-"`, `"-3"`, or comma-separated `"2,5-7"`. Default: every page, until the output bounds are reached |
| `mode` | no | `"image"` (default), `"text"`, or `"auto"` |
| `title` | no | Optional short label for the call (client metadata, passed through, not used by the tool) |

Behaviour:

- `mode: "image"` renders every requested page; the result carries page images in page order and no duplicate text layer.
- `mode: "auto"` classifies pages from the PDF itself (text length, image count, image coverage). Text pages are returned as text; image-dominant pages are rendered.
- `mode: "text"` extracts the text layer only; pages without text get a note instead of an image.
- Output is bounded per call: whole pages are returned until the image budget (8 rendered pages, `PI_PDF_READER_MAX_IMAGES`) or the text budget (48000 characters) is reached. A result that stops early carries the continuation, in the same spirit as the built-in `read` tool's `offset`: `[Showing pages 1-8 of 10 (8-image limit). Call read_pdf again with pages="9-10" to continue.]`
- Rendered pages are capped at 1600 px on the longest side (`PI_PDF_READER_MAX_EDGE`). For DeepSeek models the render also stays within the ~1300×1300 total-pixel budget the API downscales inputs to (about 1546 px on the longest side for A4), so no bytes are spent on pixels the service discards.
- When the current model has no image input, `image` mode falls back to the text layer; in `auto` mode image pages are reported instead of rendered, with an OCR hint.
- Password-protected PDFs return an actionable error; so do missing files and unparseable ranges.

## Development

```bash
npm install --include=dev
npm test
npm run typecheck
```
