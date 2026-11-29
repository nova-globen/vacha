/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Vacha: replaces the unmaintained `gulp-buffer` 0.0.2 (2014): turns streamed file
// contents into buffers, reading them with 'data' and 'end'.

import es from 'event-stream';
import VinylFile from 'vinyl';

function toBuffer(contents: NodeJS.ReadableStream): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		contents.on('data', (chunk: Buffer | string) => chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk));
		contents.once('error', reject);
		contents.once('end', () => resolve(Buffer.concat(chunks)));
	});
}

export default function buffer(): NodeJS.ReadWriteStream {
	return es.map((file: any, cb) => { // typed like optimize.ts: event-stream's map typing ties the callback to the return value
		if (!file.isStream()) {
			cb(undefined, file); // null and buffer files pass as they are
			return;
		}
		const streamed = file as VinylFile;
		toBuffer(file.contents as NodeJS.ReadableStream).then(contents => {
			streamed.contents = contents;
			cb(undefined, streamed);
		}, cb);
	});
}
