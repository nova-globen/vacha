/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/csvPreview.css';
import * as dom from '../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { KeyChord, KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { DisposableStore, IReference } from '../../../../base/common/lifecycle.js';
import { basename, extname, isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IResolvedTextEditorModel, ITextModelService } from '../../../../editor/common/services/resolverService.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IWorkbenchContribution, WorkbenchPhase, registerWorkbenchContribution2 } from '../../../common/contributions.js';
import { ActiveEditorContext } from '../../../common/contextkeys.js';
import { EditorExtensions, EditorInputCapabilities, IEditorFactoryRegistry, IEditorOpenContext, IEditorSerializer, IUntypedEditorInput, Verbosity } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorResolverService, RegisteredEditorPriority } from '../../../services/editor/common/editorResolverService.js';
import { ACTIVE_GROUP, IEditorService, SIDE_GROUP } from '../../../services/editor/common/editorService.js';
import { detectDelimiter, ICsvTable, parseCsv } from '../common/csv.js';

const CSV_PREVIEW_EDITOR_ID = 'vacha.csvPreview';
const CSV_PREVIEW_INPUT_ID = 'vacha.csvPreview.input';
const CSV_GLOB = '**/*.{csv,tsv,tab,psv,CSV,TSV}';
const CSV_EXTENSION = ContextKeyExpr.regex('resourceExtname', /^\.(csv|tsv|tab|psv)$/i);

/** Rows parsed at most; the rest of a longer file is left to the text editor. */
const MAX_ROWS = 1_000_000;
/** Rows measured to size the columns. */
const MEASURE_ROWS = 500;
const ROW_HEIGHT = 22;
/** Rows drawn beyond the visible ones, above and below. */
const OVERSCAN = 10;
const CHAR_WIDTH = 7.8;
const COLUMN_MIN = 40;
const COLUMN_MAX = 360;

/**
 * A read-only table view of a CSV or TSV file. It shows the file's text model, so
 * unsaved edits in the text editor appear in the preview as they are typed.
 */
export class CsvPreviewInput extends EditorInput {

	static readonly ID = CSV_PREVIEW_INPUT_ID;

	constructor(
		readonly resource: URI,
		@ILabelService private readonly labelService: ILabelService,
	) {
		super();
	}

	override get typeId(): string { return CsvPreviewInput.ID; }
	override get editorId(): string { return CSV_PREVIEW_EDITOR_ID; }
	override get capabilities(): EditorInputCapabilities { return EditorInputCapabilities.Readonly; }

	override getName(): string {
		return localize('csvPreview.name', "Preview {0}", basename(this.resource));
	}

	override getDescription(_verbosity?: Verbosity): string | undefined {
		return this.labelService.getUriLabel(this.resource, { relative: true });
	}

	override getTitle(_verbosity?: Verbosity): string {
		return localize('csvPreview.title', "{0} (preview)", this.labelService.getUriLabel(this.resource));
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		if (super.matches(other)) {
			return true;
		}
		return other instanceof CsvPreviewInput && isEqual(other.resource, this.resource);
	}

	override toUntyped(): IUntypedEditorInput {
		return { resource: this.resource, options: { override: CSV_PREVIEW_EDITOR_ID } };
	}
}

class CsvPreviewEditor extends EditorPane {

	static readonly ID = CSV_PREVIEW_EDITOR_ID;

	private root!: HTMLElement;
	private info!: HTMLElement;
	private headerCheck!: HTMLInputElement;
	private header!: HTMLElement;
	private body!: HTMLElement;
	private spacer!: HTMLElement;
	private rowsHost!: HTMLElement;

	private readonly inputDisposables = this._register(new DisposableStore());
	private modelRef: IReference<IResolvedTextEditorModel> | undefined;
	private table: ICsvTable = { rows: [], columns: 0, truncated: false };
	private delimiter = ',';
	private widths: number[] = [];
	private numberWidth = 40;
	private firstRowIsHeader = true;
	private drawn = { first: -1, last: -1 };
	private readonly reparse = this._register(new RunOnceScheduler(() => this.parse(), 300));

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@ITextModelService private readonly textModelService: ITextModelService,
	) {
		super(CsvPreviewEditor.ID, group, telemetryService, themeService, storageService);
	}

	protected createEditor(parent: HTMLElement): void {
		this.root = dom.append(parent, dom.$('.vacha-csv', { tabindex: '0', role: 'grid' }));
		const bar = dom.append(this.root, dom.$('.vacha-csv-bar'));
		this.info = dom.append(bar, dom.$('span.vacha-csv-info'));
		const label = dom.append(bar, dom.$('label.vacha-csv-option'));
		this.headerCheck = dom.append(label, dom.$<HTMLInputElement>('input', { type: 'checkbox' }));
		this.headerCheck.checked = true;
		dom.append(label, document.createTextNode(localize('csvPreview.headerRow', "First row is the header")));
		this._register(dom.addDisposableListener(this.headerCheck, 'change', () => {
			this.firstRowIsHeader = this.headerCheck.checked;
			this.refresh();
		}));

		this.header = dom.append(this.root, dom.$('.vacha-csv-header', { role: 'row' }));
		this.body = dom.append(this.root, dom.$('.vacha-csv-body'));
		this.spacer = dom.append(this.body, dom.$('.vacha-csv-spacer'));
		this.rowsHost = dom.append(this.spacer, dom.$('.vacha-csv-rows'));
		this._register(dom.addDisposableListener(this.body, 'scroll', () => {
			this.header.scrollLeft = this.body.scrollLeft;
			this.draw();
		}));
	}

	override async setInput(input: EditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		this.releaseModel();
		if (!(input instanceof CsvPreviewInput)) {
			return;
		}
		const ref = await this.textModelService.createModelReference(input.resource);
		if (token.isCancellationRequested || this.input !== input) {
			ref.dispose();
			return;
		}
		this.modelRef = ref;
		const model = ref.object.textEditorModel;
		this.inputDisposables.add(model.onDidChangeContent(() => this.reparse.schedule()));
		this.delimiter = detectDelimiter(model.getValue(), extname(input.resource));
		this.body.scrollTop = 0;
		this.body.scrollLeft = 0;
		this.parse();
	}

	override clearInput(): void {
		this.releaseModel();
		this.table = { rows: [], columns: 0, truncated: false };
		dom.clearNode(this.rowsHost);
		dom.clearNode(this.header);
		super.clearInput();
	}

	override layout(dimension: dom.Dimension): void {
		this.root.style.width = `${dimension.width}px`;
		this.root.style.height = `${dimension.height}px`;
		this.drawn = { first: -1, last: -1 };
		this.draw();
	}

	override focus(): void {
		super.focus();
		this.body?.focus();
	}

	private releaseModel(): void {
		this.reparse.cancel();
		this.inputDisposables.clear();
		this.modelRef?.dispose();
		this.modelRef = undefined;
	}

	private parse(): void {
		const model = this.modelRef?.object.textEditorModel;
		if (!model) {
			return;
		}
		this.table = parseCsv(model.getValue(), this.delimiter, MAX_ROWS);
		this.measure();
		this.refresh();
	}

	private measure(): void {
		const { rows, columns } = this.table;
		const longest = new Array<number>(columns).fill(1);
		const measureRow = (row: string[]) => {
			for (let c = 0; c < row.length; c++) {
				longest[c] = Math.max(longest[c], row[c].length);
			}
		};
		// The first and last rows, and rows spread evenly between them: values often grow down the file.
		const step = Math.max(1, Math.floor(rows.length / MEASURE_ROWS));
		for (let r = 0; r < rows.length; r += r < MEASURE_ROWS || r >= rows.length - MEASURE_ROWS ? 1 : step) {
			measureRow(rows[r]);
		}
		this.widths = longest.map(n => Math.round(Math.min(COLUMN_MAX, Math.max(COLUMN_MIN, n * CHAR_WIDTH + 16))));
		this.numberWidth = Math.round(String(rows.length).length * CHAR_WIDTH + 20);
	}

	private get dataStart(): number {
		return this.firstRowIsHeader && this.table.rows.length ? 1 : 0;
	}

	private refresh(): void {
		const { rows, columns, truncated } = this.table;
		const dataRows = rows.length - this.dataStart;
		const names: Record<string, string> = { ',': localize('comma', "comma"), ';': localize('semicolon', "semicolon"), '\t': localize('tab', "tab"), '|': localize('pipe', "pipe") };
		this.info.textContent = truncated
			? localize('csvPreview.infoTruncated', "First {0} rows, {1} columns, {2}-separated. Open the file in the text editor for the rest.", dataRows.toLocaleString(), columns, names[this.delimiter])
			: localize('csvPreview.info', "{0} rows, {1} columns, {2}-separated", dataRows.toLocaleString(), columns, names[this.delimiter]);
		this.root.setAttribute('aria-rowcount', String(rows.length));
		this.root.setAttribute('aria-colcount', String(columns));

		const totalWidth = this.numberWidth + this.widths.reduce((a, b) => a + b, 0);
		this.spacer.style.height = `${Math.max(0, dataRows) * ROW_HEIGHT}px`;
		this.spacer.style.width = `${totalWidth}px`;

		dom.clearNode(this.header);
		const headerRow = dom.append(this.header, dom.$('.vacha-csv-row'));
		headerRow.style.width = `${totalWidth}px`;
		this.cell(headerRow, '', this.numberWidth, 'vacha-csv-num');
		const first = this.firstRowIsHeader ? rows[0] ?? [] : [];
		for (let c = 0; c < columns; c++) {
			this.cell(headerRow, first[c] ?? columnName(c), this.widths[c], undefined, 'columnheader');
		}
		this.header.scrollLeft = this.body.scrollLeft;
		this.drawn = { first: -1, last: -1 };
		this.draw();
	}

	private draw(): void {
		if (!this.body) {
			return;
		}
		const dataRows = this.table.rows.length - this.dataStart;
		const height = this.body.clientHeight || 600;
		const first = Math.max(0, Math.floor(this.body.scrollTop / ROW_HEIGHT) - OVERSCAN);
		const last = Math.min(dataRows, Math.ceil((this.body.scrollTop + height) / ROW_HEIGHT) + OVERSCAN);
		if (first === this.drawn.first && last === this.drawn.last) {
			return;
		}
		this.drawn = { first, last };
		const fragment = document.createDocumentFragment();
		const totalWidth = this.spacer.style.width;
		for (let i = first; i < last; i++) {
			const row = this.table.rows[i + this.dataStart];
			const el = dom.$('.vacha-csv-row', { role: 'row', 'aria-rowindex': String(i + this.dataStart + 1) });
			el.style.top = `${i * ROW_HEIGHT}px`;
			el.style.width = totalWidth;
			this.cell(el, String(i + 1), this.numberWidth, 'vacha-csv-num');
			for (let c = 0; c < this.table.columns; c++) {
				this.cell(el, row[c] ?? '', this.widths[c]);
			}
			fragment.appendChild(el);
		}
		dom.clearNode(this.rowsHost);
		this.rowsHost.appendChild(fragment);
	}

	private cell(row: HTMLElement, text: string, width: number, className?: string, role = 'gridcell'): void {
		const el = dom.append(row, dom.$(className ? `.vacha-csv-cell.${className}` : '.vacha-csv-cell', { role }));
		el.style.width = `${width}px`;
		el.textContent = text;
		if (text.length * CHAR_WIDTH > width - 12) {
			el.title = text;
		}
	}
}

/** A, B, ... Z, AA, AB, ... as in a spreadsheet, for files without a header row. */
function columnName(index: number): string {
	let name = '';
	for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
		name = String.fromCharCode(65 + (n - 1) % 26) + name;
	}
	return name;
}

class CsvPreviewInputSerializer implements IEditorSerializer {
	canSerialize(editorInput: EditorInput): boolean {
		return editorInput instanceof CsvPreviewInput;
	}
	serialize(editorInput: EditorInput): string | undefined {
		return editorInput instanceof CsvPreviewInput ? JSON.stringify({ resource: editorInput.resource.toString() }) : undefined;
	}
	deserialize(instantiationService: IInstantiationService, serialized: string): EditorInput | undefined {
		try {
			return instantiationService.createInstance(CsvPreviewInput, URI.parse(JSON.parse(serialized).resource));
		} catch {
			return undefined;
		}
	}
}

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(CsvPreviewEditor, CsvPreviewEditor.ID, localize('csvPreview', "CSV Preview")),
	[new SyncDescriptor(CsvPreviewInput)]
);
Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(CsvPreviewInput.ID, CsvPreviewInputSerializer);

/** "Reopen Editor With..." offers the preview for CSV and TSV files; the text editor stays the default. */
class CsvPreviewContribution implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.vachaCsvPreview';
	constructor(
		@IEditorResolverService editorResolverService: IEditorResolverService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		editorResolverService.registerEditor(
			CSV_GLOB,
			{ id: CSV_PREVIEW_EDITOR_ID, label: localize('csvPreview', "CSV Preview"), priority: RegisteredEditorPriority.option },
			{},
			{ createEditorInput: ({ resource }) => ({ editor: instantiationService.createInstance(CsvPreviewInput, resource) }) }
		);
	}
}
registerWorkbenchContribution2(CsvPreviewContribution.ID, CsvPreviewContribution, WorkbenchPhase.BlockStartup);

const previewActive = ActiveEditorContext.isEqualTo(CSV_PREVIEW_EDITOR_ID);

function openPreview(accessor: ServicesAccessor, resource: unknown, toSide: boolean): Promise<unknown> | undefined {
	const editorService = accessor.get(IEditorService);
	const instantiationService = accessor.get(IInstantiationService);
	const target = URI.isUri(resource) ? resource : editorService.activeEditor?.resource;
	if (!target) {
		return undefined;
	}
	return editorService.openEditor(instantiationService.createInstance(CsvPreviewInput, target), { pinned: true }, toSide ? SIDE_GROUP : ACTIVE_GROUP);
}

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'vacha.csvPreview.open',
			title: localize2('csvPreview.open', "Open CSV Preview"),
			f1: true,
			icon: Codicon.openPreview,
			precondition: ContextKeyExpr.and(CSV_EXTENSION, previewActive.negate()),
			keybinding: { primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyV, weight: KeybindingWeight.WorkbenchContrib, when: ContextKeyExpr.and(CSV_EXTENSION, previewActive.negate(), ContextKeyExpr.has('editorTextFocus')) },
		});
	}
	run(accessor: ServicesAccessor, resource?: unknown) {
		return openPreview(accessor, resource, false);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'vacha.csvPreview.openToSide',
			title: localize2('csvPreview.openToSide', "Open CSV Preview to the Side"),
			f1: true,
			icon: Codicon.openPreview,
			precondition: ContextKeyExpr.and(CSV_EXTENSION, previewActive.negate()),
			keybinding: { primary: KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyCode.KeyV), weight: KeybindingWeight.WorkbenchContrib, when: ContextKeyExpr.and(CSV_EXTENSION, previewActive.negate(), ContextKeyExpr.has('editorTextFocus')) },
			menu: { id: MenuId.EditorTitle, group: 'navigation', order: 1, when: ContextKeyExpr.and(CSV_EXTENSION, previewActive.negate()) },
		});
	}
	run(accessor: ServicesAccessor, resource?: unknown) {
		return openPreview(accessor, resource, true);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'vacha.csvPreview.showSource',
			title: localize2('csvPreview.showSource', "Show CSV Source"),
			f1: true,
			icon: Codicon.goToFile,
			precondition: previewActive,
			menu: { id: MenuId.EditorTitle, group: 'navigation', order: 1, when: previewActive },
		});
	}
	run(accessor: ServicesAccessor) {
		const editorService = accessor.get(IEditorService);
		const resource = editorService.activeEditor?.resource;
		return resource ? editorService.openEditor({ resource, options: { pinned: true } }) : undefined;
	}
});
