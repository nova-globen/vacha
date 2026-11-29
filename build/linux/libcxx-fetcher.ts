/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Can be removed once https://github.com/electron/electron-rebuild/pull/703 is available.

import fs from 'fs';
import path from 'path';
import debug from 'debug';
import yauzl from 'yauzl';
import { downloadArtifact } from '@electron/get';

const root = path.dirname(path.dirname(import.meta.dirname));

const d = debug('libcxx-fetcher');

// Vacha: extract-zip has an unfixed symlink path-traversal advisory and no maintainer;
// unpack with yauzl, refusing entries that are links or would land outside dir.
function extract(zipPath: string, options: { dir: string }): Promise<void> {
	const dir = path.resolve(options.dir);
	return new Promise((resolve, reject) => {
		yauzl.open(zipPath, { lazyEntries: true }, (err, zip) => {
			if (err || !zip) {
				return reject(err);
			}
			zip.on('error', reject);
			zip.on('end', () => resolve());
			zip.on('entry', (entry: yauzl.Entry) => {
				const target = path.resolve(dir, entry.fileName);
				if (target !== dir && !target.startsWith(dir + path.sep)) {
					zip.close();
					return reject(new Error(`${entry.fileName} would unpack outside ${dir}`));
				}
				const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
				if (mode === 0o120000) {
					zip.close();
					return reject(new Error(`${entry.fileName} is a symbolic link`));
				}
				if (/\/$/.test(entry.fileName)) {
					fs.mkdirSync(target, { recursive: true });
					return zip.readEntry();
				}
				fs.mkdirSync(path.dirname(target), { recursive: true });
				zip.openReadStream(entry, (err, stream) => {
					if (err || !stream) {
						return reject(err);
					}
					const out = fs.createWriteStream(target);
					out.on('error', reject);
					out.on('close', () => zip.readEntry());
					stream.pipe(out);
				});
			});
			zip.readEntry();
		});
	});
}

export async function downloadLibcxxHeaders(outDir: string, electronVersion: string, lib_name: string): Promise<void> {
	if (await fs.existsSync(path.resolve(outDir, 'include'))) {
		return;
	}
	if (!await fs.existsSync(outDir)) {
		await fs.mkdirSync(outDir, { recursive: true });
	}

	d(`downloading ${lib_name}_headers`);
	const headers = await downloadArtifact({
		version: electronVersion,
		isGeneric: true,
		artifactName: `${lib_name}_headers.zip`,
	});

	d(`unpacking ${lib_name}_headers from ${headers}`);
	await extract(headers, { dir: outDir });
}

export async function downloadLibcxxObjects(outDir: string, electronVersion: string, targetArch: string = 'x64'): Promise<void> {
	if (await fs.existsSync(path.resolve(outDir, 'libc++.a'))) {
		return;
	}
	if (!await fs.existsSync(outDir)) {
		await fs.mkdirSync(outDir, { recursive: true });
	}

	d(`downloading libcxx-objects-linux-${targetArch}`);
	const objects = await downloadArtifact({
		version: electronVersion,
		platform: 'linux',
		artifactName: 'libcxx-objects',
		arch: targetArch,
	});

	d(`unpacking libcxx-objects from ${objects}`);
	await extract(objects, { dir: outDir });
}

async function main(): Promise<void> {
	const libcxxObjectsDirPath = process.env['VSCODE_LIBCXX_OBJECTS_DIR'];
	const libcxxHeadersDownloadDir = process.env['VSCODE_LIBCXX_HEADERS_DIR'];
	const libcxxabiHeadersDownloadDir = process.env['VSCODE_LIBCXXABI_HEADERS_DIR'];
	const arch = process.env['VSCODE_ARCH'];
	const packageJSON = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
	const electronVersion = packageJSON.devDependencies.electron;

	if (!libcxxObjectsDirPath || !libcxxHeadersDownloadDir || !libcxxabiHeadersDownloadDir) {
		throw new Error('Required build env not set');
	}

	await downloadLibcxxObjects(libcxxObjectsDirPath, electronVersion, arch);
	await downloadLibcxxHeaders(libcxxHeadersDownloadDir, electronVersion, 'libcxx');
	await downloadLibcxxHeaders(libcxxabiHeadersDownloadDir, electronVersion, 'libcxxabi');
}

if (import.meta.main) {
	main().catch(err => {
		console.error(err);
		process.exit(1);
	});
}
