/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Vacha: replaces the deprecated `gulp-vinyl-zip` (which brought vinyl-fs 3 and yauzl 2).
// `src()` turns each zip file in the stream into one file per entry, read with yauzl.
// Entries that are links, or whose names climb out of the archive, are refused.

import path from 'path';
import es from 'event-stream';
import VinylFile from 'vinyl';
import yauzl from 'yauzl';

function readEntries(zip: VinylFile): Promise<VinylFile[]> {
	return new Promise((resolve, reject) => {
		yauzl.fromBuffer(zip.contents as Buffer, { lazyEntries: true }, (err, archive) => {
			if (err || !archive) {
				return reject(err);
			}
			const files: VinylFile[] = [];
			archive.on('error', reject);
			archive.on('end', () => resolve(files));
			archive.on('entry', (entry: yauzl.Entry) => {
				// A backslash is a separator on Windows, so it is one here too
				const name = path.posix.normalize(entry.fileName.replace(/\\/g, '/'));
				if (name === '..' || name.startsWith('../') || path.posix.isAbsolute(name) || /^[a-zA-Z]:/.test(name)) {
					archive.close();
					return reject(new Error(`${zip.path}: ${entry.fileName} would unpack outside the archive`));
				}
				const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
				if (mode === 0o120000) {
					archive.close();
					return reject(new Error(`${zip.path}: ${entry.fileName} is a symbolic link`));
				}
				if (name.endsWith('/')) {
					return archive.readEntry();
				}
				archive.openReadStream(entry, (err, stream) => {
					if (err || !stream) {
						return reject(err);
					}
					const chunks: Buffer[] = [];
					stream.on('data', (chunk: Buffer) => chunks.push(chunk));
					stream.on('error', reject);
					stream.on('end', () => {
						files.push(new VinylFile({
							cwd: process.cwd(),
							base: '.',
							path: name,
							contents: Buffer.concat(chunks),
							stat: { mode: (entry.externalFileAttributes >>> 16) || 0o644, mtime: entry.getLastModDate() } as NonNullable<VinylFile['stat']>,
						}));
						archive.readEntry();
					});
				});
			});
			archive.readEntry();
		});
	});
}

function src(): NodeJS.ReadWriteStream {
	return es.through(function (this: { emit(event: string, data: unknown): void; pause(): void; resume(): void }, zip: VinylFile) {
		this.pause();
		readEntries(zip).then(files => {
			for (const file of files) {
				this.emit('data', file);
			}
			this.resume();
		}, err => this.emit('error', err));
	});
}

export default { src };
