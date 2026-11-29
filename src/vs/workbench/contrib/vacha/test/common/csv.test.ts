/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { detectDelimiter, parseCsv } from '../../common/csv.js';

suite('Vacha CSV preview: parsing', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('plain rows, LF and CRLF', () => {
		assert.deepStrictEqual(parseCsv('a,b\r\n1,2\n3,4\n', ',').rows, [['a', 'b'], ['1', '2'], ['3', '4']]);
	});

	test('quoted fields keep delimiters, line breaks and doubled quotes', () => {
		const table = parseCsv('name,note\n"Smith, J","said ""hi""\nthen left"\n', ',');
		assert.deepStrictEqual(table.rows, [['name', 'note'], ['Smith, J', 'said "hi"\nthen left']]);
		assert.strictEqual(table.columns, 2);
	});

	test('ragged rows, empty fields, BOM, no final newline', () => {
		const table = parseCsv('﻿a,b,c\n1,,3\n4', ',');
		assert.deepStrictEqual(table.rows, [['a', 'b', 'c'], ['1', '', '3'], ['4']]);
		assert.strictEqual(table.columns, 3);
	});

	test('stops at maxRows and says so', () => {
		const table = parseCsv('1\n2\n3\n4\n', ',', 2);
		assert.deepStrictEqual(table.rows, [['1'], ['2']]);
		assert.strictEqual(table.truncated, true);
		assert.strictEqual(parseCsv('1\n2\n', ',', 2).truncated, false);
	});

	test('delimiter: by extension, then by the first lines', () => {
		assert.strictEqual(detectDelimiter('a,b\tc', '.tsv'), '\t');
		assert.strictEqual(detectDelimiter('a;b;c\n1;2;3\n', '.csv'), ';');
		assert.strictEqual(detectDelimiter('a,b\n1,2\n', '.csv'), ',');
		assert.strictEqual(detectDelimiter('"x;y",b\n"1;2",3\n', '.csv'), ',');
		assert.strictEqual(detectDelimiter('a|b|c\n1|2|3\n'), '|');
	});
});
