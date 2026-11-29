/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Vacha: the little of `gulp-sourcemaps` that `optimize.ts` uses. That package is
// unmaintained and pulls in `css`, `source-map-resolve` and PostCSS 7, all with open
// advisories. Here the source map always comes from esbuild (`file.sourceMap`), so
// `init` only passes files on and `write` writes the external `.map` next to each file.

import path from 'path';
import es from 'event-stream';
import VinylFile from 'vinyl';

export interface WriteOptions {
	addComment?: boolean;
	includeContent?: boolean;
	sourceRoot?: string;
	sourceMappingURL?: (file: VinylFile) => string;
}

interface SourceMap {
	file?: string;
	sources: string[];
	sourcesContent?: (string | null)[];
	sourceRoot?: string;
}

function init(_options?: { loadMaps?: boolean }): NodeJS.ReadWriteStream {
	return es.through();
}

function write(destPath: string, options: WriteOptions = {}): NodeJS.ReadWriteStream {
	return es.through(function (this: { emit(event: string, data: unknown): void }, file: VinylFile & { sourceMap?: SourceMap }) {
		const map = file.sourceMap;
		if (!map || !file.isBuffer()) {
			this.emit('data', file);
			return;
		}
		const sourceMap: SourceMap = { ...map, file: path.basename(file.relative) };
		if (options.includeContent === false) {
			delete sourceMap.sourcesContent;
		}
		if (options.sourceRoot !== undefined) {
			sourceMap.sourceRoot = options.sourceRoot;
		} else {
			delete sourceMap.sourceRoot;
		}

		const mapRelative = path.join(destPath, file.relative + '.map');
		const mapFile = new VinylFile({
			cwd: file.cwd,
			base: file.base,
			path: path.join(file.base, mapRelative),
			contents: Buffer.from(JSON.stringify(sourceMap)),
		});

		if (options.addComment !== false) {
			const url = options.sourceMappingURL
				? options.sourceMappingURL(file)
				: path.relative(path.dirname(file.path), mapFile.path).replace(/\\/g, '/');
			const comment = path.extname(file.path) === '.css'
				? `\n/*# sourceMappingURL=${url} */\n`
				: `\n//# sourceMappingURL=${url}\n`;
			file.contents = Buffer.concat([file.contents, Buffer.from(comment)]);
		}

		this.emit('data', file);
		this.emit('data', mapFile);
	});
}

export default { init, write };
