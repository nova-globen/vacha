/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Delimiters the CSV preview tells apart, in order of preference on a tie. */
const CANDIDATES = [',', ';', '\t', '|'];

/**
 * The delimiter of a delimited text: tab for `.tsv` / `.tab`, otherwise the candidate
 * that splits the first lines (outside quotes) into the most columns, the same number each time.
 */
export function detectDelimiter(text: string, extension?: string): string {
	const ext = extension?.toLowerCase();
	if (ext === '.tsv' || ext === '.tab') {
		return '\t';
	}
	if (ext === '.psv') {
		return '|';
	}
	const sample = text.slice(0, 64 * 1024);
	let best = ',';
	let bestScore = -1;
	for (const candidate of CANDIDATES) {
		const counts = countPerLine(sample, candidate, 20);
		if (!counts.length || counts[0] === 0) {
			continue;
		}
		const consistent = counts.filter(c => c === counts[0]).length;
		const score = consistent * 1000 + counts[0];
		if (score > bestScore) {
			bestScore = score;
			best = candidate;
		}
	}
	return best;
}

function countPerLine(text: string, delimiter: string, maxLines: number): number[] {
	const counts: number[] = [];
	let count = 0;
	let quoted = false;
	for (let i = 0; i < text.length && counts.length < maxLines; i++) {
		const ch = text[i];
		if (ch === '"') {
			quoted = !quoted;
		} else if (!quoted && ch === delimiter) {
			count++;
		} else if (!quoted && ch === '\n') {
			counts.push(count);
			count = 0;
		}
	}
	return counts;
}

export interface ICsvTable {
	readonly rows: string[][];
	/** Most cells in any row. */
	readonly columns: number;
	/** True when parsing stopped at `maxRows`. */
	readonly truncated: boolean;
}

/**
 * Parses RFC 4180 style delimited text: quoted fields may hold the delimiter, line
 * breaks and doubled quotes (`""`). Lines end in LF or CRLF; a final empty line is dropped.
 */
export function parseCsv(text: string, delimiter: string, maxRows = Number.MAX_SAFE_INTEGER): ICsvTable {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = '';
	let quoted = false;
	let columns = 0;
	let i = text.charCodeAt(0) === 0xFEFF ? 1 : 0;
	const d = delimiter.charCodeAt(0);
	const endRow = () => {
		row.push(field);
		field = '';
		columns = Math.max(columns, row.length);
		rows.push(row);
		row = [];
	};
	for (; i < text.length; i++) {
		const c = text.charCodeAt(i);
		if (quoted) {
			if (c === 34 /* " */) {
				if (text.charCodeAt(i + 1) === 34) {
					field += '"';
					i++;
				} else {
					quoted = false;
				}
			} else {
				field += text[i];
			}
		} else if (c === 34 && field === '') {
			quoted = true;
		} else if (c === d) {
			row.push(field);
			field = '';
		} else if (c === 10 /* \n */ || c === 13 /* \r */) {
			if (c === 13 && text.charCodeAt(i + 1) === 10) {
				i++;
			}
			endRow();
			if (rows.length >= maxRows) {
				return { rows, columns, truncated: i + 1 < text.length };
			}
		} else {
			field += text[i];
		}
	}
	if (field !== '' || row.length) {
		endRow();
	}
	return { rows, columns, truncated: false };
}
