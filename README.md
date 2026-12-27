# pi-pdf-reader

A Pi extension that gives the agent a dedicated `read_pdf` tool for local PDF files.

- Text pages come back as plain text.
- Pages without a usable text layer (scans, image-only pages) are rendered to PNG and attached as images, so a vision-capable model can read them.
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
| `pages` | no | `"4"`, `"1-8"`, `"9-"`, `"-3"`, or comma-separated `"2,5-7"`. Default: first 15 pages |
| `title` | no | Optional short label for the call (client metadata, passed through, not used by the tool) |

Behaviour:

- Pages are classified from the PDF itself (text length, image count, image coverage). Text-only pages are returned as text; image-dominant pages are rendered.
- Rendered pages are capped at 8 per call (`PI_PDF_READER_MAX_IMAGES`) and at 1600 px on the longest side (`PI_PDF_READER_MAX_EDGE`).
- When the current model has no image input, image-only pages are reported instead of rendered, with an OCR hint.
- Password-protected PDFs return an actionable error; so do missing files and unparseable ranges.

## Development

```bash
npm install --include=dev
npm test
npm run typecheck
```
