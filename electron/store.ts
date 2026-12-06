import { EventEmitter } from 'node:events';
import { documentSchema, operationSchema, validateDocument, type Activity, type DesignDocument, type EditRequest, type Snapshot } from '../src/shared/model';
import { starterDocument } from '../src/shared/starter';
import { fitCallout } from '../src/shared/annotations';

const signature = (document: DesignDocument) => JSON.stringify({ ...document, revision: 0 });

export class DocumentStore extends EventEmitter {
  private document: DesignDocument;
  private selection: string[] = [];
  private past: DesignDocument[] = [];
  private future: DesignDocument[] = [];
  private activity: Activity[] = [];
  private savedSignature: string;
  private path: string | null = null;
  private nextActivity = 1;

  constructor(document = starterDocument()) {
    super();
    this.document = validateDocument(document);
    this.savedSignature = signature(this.document);
  }

  snapshot(): Snapshot {
    return structuredClone({ document: this.document, selection: this.selection, canUndo: !!this.past.length, canRedo: !!this.future.length, dirty: signature(this.document) !== this.savedSignature, filePath: this.path, activity: this.activity });
  }

  private emitSnapshot() { this.emit('change', this.snapshot()); }
  private record(label: string, actor: 'human' | 'ai') {
    this.activity = [{ id: this.nextActivity++, actor, label: label.slice(0, 160), at: new Date().toISOString() }, ...this.activity].slice(0, 30);
  }

  select(ids: string[]) {
    if (!Array.isArray(ids) || ids.length > 3000 || ids.some(id => typeof id !== 'string')) throw new Error('잘못된 선택입니다.');
    this.selection = [...new Set(ids)].filter(id => this.document.nodes.some(n => n.id === id));
    this.emitSnapshot();
  }

  edit(request: EditRequest, actor: 'human' | 'ai' = 'human'): Snapshot {
    if (request.expectedRevision !== this.document.revision) throw new Error(`문서가 변경되었습니다. 현재 revision은 ${this.document.revision}입니다. 문서를 다시 읽고 요청하세요.`);
    if (typeof request.label !== 'string' || !request.label.trim() || request.label.length > 160) throw new Error('변경 이름이 필요합니다.');
    if (!Array.isArray(request.operations) || !request.operations.length || request.operations.length > 500) throw new Error('한 번에 1~500개의 변경을 적용할 수 있습니다.');
    const operations = request.operations.map(op => operationSchema.parse(op));
    const next = structuredClone(this.document);
    const createdIds = new Set<string>();
    const isLocked = (id: string): boolean => {
      const n = next.nodes.find(n => n.id === id);
      return !!n && (n.locked || (!!n.parentId && isLocked(n.parentId)));
    };
    for (const operation of operations) {
      if (operation.op === 'rename_document') { next.name = operation.name; continue; }
      if (operation.op === 'add') {
        if (next.nodes.some(n => n.id === operation.node.id)) throw new Error(`중복 ID: ${operation.node.id}`);
        let parent = next.nodes.find(n => n.id === operation.node.parentId);
        while (parent) {
          if (parent.locked && !createdIds.has(parent.id)) throw new Error('잠긴 프레임입니다.');
          parent = next.nodes.find(n => n.id === parent!.parentId);
        }
        next.nodes.push(fitCallout(operation.node));
        // Validate after each operation so a temporary cycle can never reach ancestry traversal.
        validateDocument(next);
        createdIds.add(operation.node.id);
        continue;
      }
      const index = next.nodes.findIndex(n => n.id === operation.id);
      if (index < 0) throw new Error(`요소를 찾을 수 없습니다: ${operation.id}`);
      const unlocking = operation.op === 'update' && Object.keys(operation.patch).length === 1 && operation.patch.locked === false;
      if (isLocked(operation.id) && !unlocking) throw new Error('잠긴 요소입니다. 잠금을 먼저 해제하세요.');
      if (operation.op === 'update') {
        Object.assign(next.nodes[index], operation.patch);
        if ('text' in operation.patch || 'width' in operation.patch || 'fontSize' in operation.patch) next.nodes[index] = fitCallout(next.nodes[index]);
        validateDocument(next);
      } else {
        const removed = new Set([operation.id]);
        let changed = true;
        while (changed) {
          changed = false;
          for (const n of next.nodes) if (n.parentId && removed.has(n.parentId) && !removed.has(n.id)) { removed.add(n.id); changed = true; }
        }
        next.nodes = next.nodes.filter(n => !removed.has(n.id));
      }
    }
    next.revision = this.document.revision + 1;
    validateDocument(next);
    if (JSON.stringify(next).length > 32_000_000) throw new Error('문서 크기 제한(32MB)을 초과했습니다.');
    this.past.push(this.document);
    if (this.past.length > 60) this.past.shift();
    this.future = [];
    this.document = next;
    this.selection = this.selection.filter(id => next.nodes.some(n => n.id === id));
    this.record(request.label, actor);
    this.emitSnapshot();
    return this.snapshot();
  }

  undo(actor: 'human' | 'ai' = 'human'): Snapshot {
    const previous = this.past.pop();
    if (!previous) return this.snapshot();
    this.future.push(this.document);
    this.document = { ...previous, revision: this.document.revision + 1 };
    this.selection = this.selection.filter(id => this.document.nodes.some(n => n.id === id));
    this.record('실행 취소', actor); this.emitSnapshot(); return this.snapshot();
  }

  redo(actor: 'human' | 'ai' = 'human'): Snapshot {
    const next = this.future.pop();
    if (!next) return this.snapshot();
    this.past.push(this.document);
    this.document = { ...next, revision: this.document.revision + 1 };
    this.record('다시 실행', actor); this.emitSnapshot(); return this.snapshot();
  }

  load(value: unknown, path: string | null = null, recovered = false) {
    const document = validateDocument(value);
    this.document = { ...document, revision: this.document.revision + 1 }; this.selection = []; this.past = []; this.future = []; this.activity = [];
    this.path = path; this.savedSignature = recovered ? '' : signature(this.document);
    this.emitSnapshot(); return this.snapshot();
  }

  markSaved(path: string, savedDocument: DesignDocument) {
    // A save may finish after another edit; only the written revision is marked saved.
    if (savedDocument.id !== this.document.id) return;
    this.path = path; this.savedSignature = signature(documentSchema.parse(savedDocument)); this.emitSnapshot();
  }
}
