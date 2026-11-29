/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { classifyNewFileInput } from '../../browser/newFile.contribution.js';

suite('Vacha New File prompt', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const known = (name: string) => ['Dockerfile', 'Makefile', '.gitignore'].includes(name);
	const classify = (value: string) => classifyNewFileInput(value, known);

	test('empty input keeps the plain untitled file', () => {
		assert.deepStrictEqual(classify(''), { kind: 'none' });
		assert.deepStrictEqual(classify('   '), { kind: 'none' });
		assert.deepStrictEqual(classify('.'), { kind: 'none' });
	});

	test('an extension, with or without the dot', () => {
		assert.deepStrictEqual(classify('json'), { kind: 'extension', extension: 'json' });
		assert.deepStrictEqual(classify('.md'), { kind: 'extension', extension: 'md' });
		assert.deepStrictEqual(classify(' py '), { kind: 'extension', extension: 'py' });
		assert.deepStrictEqual(classify('.Dockerfile'), { kind: 'extension', extension: 'Dockerfile' });
	});

	test('a file name', () => {
		assert.deepStrictEqual(classify('notes.md'), { kind: 'name', name: 'notes.md' });
		assert.deepStrictEqual(classify('archive.tar.gz'), { kind: 'name', name: 'archive.tar.gz' });
		assert.deepStrictEqual(classify('Dockerfile'), { kind: 'name', name: 'Dockerfile' });
		assert.deepStrictEqual(classify('.gitignore'), { kind: 'name', name: '.gitignore' });
		assert.deepStrictEqual(classify('.editorconfig'), { kind: 'extension', extension: 'editorconfig' });
	});

	test('a path', () => {
		assert.deepStrictEqual(classify('C:\\temp\\a.txt'), { kind: 'path', path: 'C:\\temp\\a.txt' });
		assert.deepStrictEqual(classify('sub/a.txt'), { kind: 'path', path: 'sub/a.txt' });
		assert.deepStrictEqual(classify('"C:\\my files\\a.txt"'), { kind: 'path', path: 'C:\\my files\\a.txt' });
		assert.deepStrictEqual(classify('~/notes.md'), { kind: 'path', path: '~/notes.md' });
		assert.deepStrictEqual(classify('\\\\server\\share\\a.txt'), { kind: 'path', path: '\\\\server\\share\\a.txt' });
	});
});
