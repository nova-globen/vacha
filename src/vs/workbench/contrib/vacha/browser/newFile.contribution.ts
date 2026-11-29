/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { Schemas } from '../../../../base/common/network.js';
import { isAbsolute } from '../../../../base/common/path.js';
import { basename, dirname, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { PLAINTEXT_LANGUAGE_ID } from '../../../../editor/common/languages/modesRegistry.js';
import { localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { InputFocusedContextKey } from '../../../../platform/contextkey/common/contextkeys.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { KeybindingsRegistry, KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { ActiveEditorGroupEmptyContext } from '../../../common/contextkeys.js';
import { EditorResourceAccessor, SideBySideEditor } from '../../../common/editor.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { IUntitledTextEditorService } from '../../../services/untitled/common/untitledTextEditorService.js';

/**
 * What the New Text File prompt (Ctrl+N) was given.
 * - `path`: has a folder separator, a drive letter or `~`; the file is created (if missing) and opened.
 * - `name`: a file name such as `notes.md` or `Dockerfile`; an untitled file of that name, not saved.
 * - `extension`: anything else, such as `json` or `.json`; an untitled file in that language.
 */
export type NewFileRequest =
	| { readonly kind: 'none' }
	| { readonly kind: 'path'; readonly path: string }
	| { readonly kind: 'name'; readonly name: string }
	| { readonly kind: 'extension'; readonly extension: string };

/**
 * Sorts what the user typed. `isKnownFileName` tells whether a bare word without a dot
 * is a file name some language claims (`Dockerfile`, `Makefile`).
 */
export function classifyNewFileInput(value: string, isKnownFileName: (name: string) => boolean): NewFileRequest {
	let text = value.trim();
	if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
		text = text.slice(1, -1).trim();
	}
	if (!text) {
		return { kind: 'none' };
	}
	if (/[\\/]/.test(text) || /^[a-zA-Z]:/.test(text) || text === '~') {
		return { kind: 'path', path: text };
	}
	const dot = text.lastIndexOf('.');
	if (dot > 0 && dot < text.length - 1) {
		return { kind: 'name', name: text };
	}
	const extension = text.replace(/^\.+/, '').replace(/\.+$/, '');
	if (!extension) {
		return { kind: 'none' };
	}
	if (isKnownFileName(text)) {
		return { kind: 'name', name: text };
	}
	return { kind: 'extension', extension };
}

/** The untitled text file Vacha opens today: no name, plain text. */
async function openPlainUntitled(editorService: IEditorService): Promise<void> {
	await editorService.openEditor({ resource: undefined, options: { pinned: true } });
}

/**
 * Vacha: Ctrl+N (New Text File) asks what to create first. Esc, or Enter on an empty box,
 * opens a plain untitled file as before. Called by the command only when it has no arguments,
 * so callers that pass a language or editor type keep their behaviour.
 */
export async function promptForNewFile(accessor: ServicesAccessor): Promise<void> {
	const editorService = accessor.get(IEditorService);
	const quickInputService = accessor.get(IQuickInputService);
	const languageService = accessor.get(ILanguageService);
	const untitledService = accessor.get(IUntitledTextEditorService);
	const fileService = accessor.get(IFileService);
	const fileDialogService = accessor.get(IFileDialogService);
	const contextService = accessor.get(IWorkspaceContextService);
	const pathService = accessor.get(IPathService);
	const notificationService = accessor.get(INotificationService);

	const value = await quickInputService.input({
		title: localize('vacha.newFile.title', "New File"),
		placeHolder: localize('vacha.newFile.placeholder', "Extension (e.g. json), a file name, or a path. Esc for a plain text file."),
		prompt: localize('vacha.newFile.prompt', "An extension or a name opens an unsaved file; a path creates the file there."),
		// Stays open until Enter or Esc: a double-click that opened it would otherwise close it at once.
		ignoreFocusLost: true,
	});

	// A name no language claims comes back as 'unknown' (or plain text): count it as no language.
	const languageOf = (name: string) => {
		const languageId = languageService.guessLanguageIdByFilepathOrFirstLine(URI.file(`/${name}`));
		return !languageId || languageId === 'unknown' || languageId === PLAINTEXT_LANGUAGE_ID ? null : languageId;
	};
	// A name some language claims by itself (`Dockerfile`, `.gitignore`), not only through
	// its extension: `.json` is the JSON extension, `.gitignore` is a file name.
	const isKnownFileName = (name: string) => {
		const byName = languageOf(name);
		return !!byName && byName !== languageOf(`file.${name.replace(/^\.+/, '')}`);
	};
	const request = value === undefined ? { kind: 'none' } as const : classifyNewFileInput(value, isKnownFileName);

	switch (request.kind) {
		case 'none':
			return openPlainUntitled(editorService);

		case 'extension': {
			const languageId = languageOf(`file.${request.extension}`)
				?? (languageService.isRegisteredLanguageId(request.extension.toLowerCase()) ? request.extension.toLowerCase() : null);
			if (languageId) {
				await editorService.openEditor({ resource: undefined, languageId, options: { pinned: true } });
				return;
			}
			// No language knows it: name the file so that saving keeps the extension.
			let n = 1;
			let resource = URI.from({ scheme: Schemas.untitled, path: `Untitled-${n}.${request.extension}` });
			while (untitledService.get(resource)) {
				resource = URI.from({ scheme: Schemas.untitled, path: `Untitled-${++n}.${request.extension}` });
			}
			await editorService.openEditor({ resource, options: { pinned: true } });
			return;
		}

		case 'name': {
			const resource = URI.from({ scheme: Schemas.untitled, path: request.name });
			await editorService.openEditor({ resource, languageId: languageOf(request.name) ?? undefined, options: { pinned: true } });
			return;
		}

		case 'path': {
			let target: URI;
			const typed = request.path;
			if (typed === '~' || typed.startsWith('~/') || typed.startsWith('~\\')) {
				target = joinPath(await pathService.userHome(), typed.slice(1).replace(/^[\\/]+/, ''));
			} else if (isAbsolute(typed) || /^[a-zA-Z]:/.test(typed)) {
				target = URI.file(typed);
			} else {
				// Relative: next to the active file, else in the first folder, else in the default folder.
				const active = EditorResourceAccessor.getOriginalUri(editorService.activeEditor, { supportSideBySide: SideBySideEditor.PRIMARY });
				const base = active?.scheme === Schemas.file ? dirname(active)
					: contextService.getWorkspace().folders[0]?.uri ?? await fileDialogService.defaultFilePath();
				target = joinPath(base, typed.replace(/\\/g, '/'));
			}
			if (/[\\/]$/.test(typed) || !basename(target)) {
				notificationService.warn(localize('vacha.newFile.folder', "'{0}' is a folder. Type a file name at the end of the path.", typed));
				return;
			}
			try {
				const stat = await fileService.stat(target).catch(() => undefined);
				if (stat?.isDirectory) {
					notificationService.warn(localize('vacha.newFile.isFolder', "'{0}' is a folder. Type a file name at the end of the path.", target.fsPath));
					return;
				}
				if (!stat) {
					// Creates any missing folders on the way; an existing file is opened as it is.
					await fileService.createFile(target, undefined, { overwrite: false });
				}
				await editorService.openEditor({ resource: target, options: { pinned: true } });
			} catch (error) {
				notificationService.error(localize('vacha.newFile.failed', "Could not create '{0}': {1}", target.fsPath, error instanceof Error ? error.message : String(error)));
			}
			return;
		}
	}
}

/**
 * Vacha: paste with no file open in the editor area opens a new untitled file with the
 * clipboard's text, waiting to be saved. Inputs, lists and the terminal keep their own paste.
 */
KeybindingsRegistry.registerCommandAndKeybindingRule({
	id: 'vacha.pasteIntoNewFile',
	weight: KeybindingWeight.WorkbenchContrib,
	when: ContextKeyExpr.and(
		ActiveEditorGroupEmptyContext,
		ContextKeyExpr.not(InputFocusedContextKey),
		ContextKeyExpr.not('listFocus'),
		ContextKeyExpr.not('terminalFocus'),
	),
	primary: KeyMod.CtrlCmd | KeyCode.KeyV,
	win: { primary: KeyMod.CtrlCmd | KeyCode.KeyV, secondary: [KeyMod.Shift | KeyCode.Insert] },
	linux: { primary: KeyMod.CtrlCmd | KeyCode.KeyV, secondary: [KeyMod.Shift | KeyCode.Insert] },
	handler: async (accessor: ServicesAccessor) => {
		const editorService = accessor.get(IEditorService);
		const text = await accessor.get(IClipboardService).readText();
		if (!text) {
			return;
		}
		await editorService.openEditor({ resource: undefined, contents: text, options: { pinned: true } });
	}
});
