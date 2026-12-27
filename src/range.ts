/** Page expression parser for the read_pdf tool. */

const MAX_TERMS = 64;
const MAX_SPAN = 5000;

export type PageRange =
	| { ok: true; pages: number[] }
	| { ok: false; reason: string };

const SINGLE = /^(\d+)$/;
const BOTH = /^(\d+)\s*-\s*(\d+)$/;
const OPEN_END = /^(\d+)\s*-\s*$/;
const OPEN_START = /^\s*-\s*(\d+)$/;

/**
 * Turn user text like `"2, 5-7, 9-"` into 1-indexed page numbers clamped to the document.
 * Duplicates collapse to the first occurrence; numbers past the last page are dropped.
 */
export function parsePageRange(spec: string, totalPages: number): PageRange {
	const terms = spec.split(",").map((part) => part.trim());
	if (terms.length === 0 || terms.every((part) => part.length === 0)) {
		return { ok: false, reason: "pages is empty; use forms like \"3\", \"1-8\", \"9-\", \"-3\", or \"2,5-7\"" };
	}
	if (terms.length > MAX_TERMS) {
		return { ok: false, reason: `pages has too many comma-separated entries (limit ${MAX_TERMS})` };
	}

	const ordered: number[] = [];
	const seen = new Set<number>();
	const add = (page: number) => {
		if (page < 1 || page > totalPages || seen.has(page)) return;
		seen.add(page);
		ordered.push(page);
	};

	for (const term of terms) {
		if (term === "") continue;

		const one = SINGLE.exec(term);
		if (one) {
			add(Number(one[1]));
			continue;
		}

		const both = BOTH.exec(term);
		if (both) {
			const from = Number(both[1]);
			const to = Number(both[2]);
			if (from > to) return { ok: false, reason: `pages term "${term}" counts down; write the smaller number first` };
			if (to - from + 1 > MAX_SPAN) return { ok: false, reason: `pages term "${term}" spans more than ${MAX_SPAN} pages` };
			for (let page = from; page <= to; page++) add(page);
			continue;
		}

		const toEnd = OPEN_END.exec(term);
		if (toEnd) {
			const from = Number(toEnd[1]);
			if (totalPages - from + 1 > MAX_SPAN) return { ok: false, reason: `pages term "${term}" spans more than ${MAX_SPAN} pages` };
			for (let page = from; page <= totalPages; page++) add(page);
			continue;
		}

		const fromStart = OPEN_START.exec(term);
		if (fromStart) {
			const to = Math.min(Number(fromStart[1]), totalPages);
			if (to > MAX_SPAN) return { ok: false, reason: `pages term "${term}" spans more than ${MAX_SPAN} pages` };
			for (let page = 1; page <= to; page++) add(page);
			continue;
		}

		return { ok: false, reason: `cannot parse pages term "${term}"; use forms like "3", "1-8", "9-", "-3", or "2,5-7"` };
	}

	if (ordered.length === 0) {
		return { ok: false, reason: `no page in "${spec}" exists in this ${totalPages}-page document` };
	}
	return { ok: true, pages: ordered };
}

/** First `count` pages of a document, in ascending order. */
export function headPages(totalPages: number, count: number): number[] {
	const end = Math.min(totalPages, count);
	const pages: number[] = [];
	for (let page = 1; page <= end; page++) pages.push(page);
	return pages;
}
