export type StrokeTool = 'pen' | 'highlighter';
export type Point = [number, number, number];

export interface SerializedStroke {
  color: string;
  width: number;
  points: Point[];
  tool?: StrokeTool;
}

export interface AnnotationPage {
  pageIndex: number;
  strokes: SerializedStroke[];
}

export interface AnnotationFile {
  version: 1;
  docHash: string;
  pages: AnnotationPage[];
}

export interface StrokeBBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface Stroke {
  id: string;
  color: string;
  width: number;
  tool: StrokeTool;
  points: Point[];
  bbox: StrokeBBox;
}

export interface StrokeInput {
  color: string;
  width: number;
  tool: StrokeTool;
  points: Point[];
}

export const ANNOTATION_VERSION = 1;
export const WIDTH_MIN = 1;
export const WIDTH_MAX = 20;
export const HIGHLIGHTER_SCALE = 2.2;

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const EMPTY_STROKES: readonly Stroke[] = Object.freeze([]);

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const result = Math.round(value * factor) / factor;
  return Object.is(result, -0) ? 0 : result;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function computeBBox(points: readonly Point[]): StrokeBBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    if (point[0] < minX) minX = point[0];
    if (point[1] < minY) minY = point[1];
    if (point[0] > maxX) maxX = point[0];
    if (point[1] > maxY) maxY = point[1];
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  return { minX, minY, maxX, maxY };
}

export function pressureFactor(pressure: number): number {
  return clamp(0.55 + 0.9 * pressure, 0.55, 1.6);
}

/** Pressure is normalized so 0.5 (mouse/touch default) gives the chosen pen width. */
export function normalizePressure(pointerType: string, pressure: number): number {
  if (pointerType !== 'pen') return 0.5;
  if (!Number.isFinite(pressure) || pressure <= 0) return 0.05;
  return clamp(pressure, 0.05, 1);
}

export function serializeStroke(stroke: Stroke): SerializedStroke {
  const out: SerializedStroke = {
    color: stroke.color,
    width: roundTo(stroke.width, 2),
    points: stroke.points.map(([x, y, p]) => [roundTo(x, 2), roundTo(y, 2), roundTo(p, 3)] as Point),
  };
  if (stroke.tool === 'highlighter') out.tool = 'highlighter';
  return out;
}

export function serializeFile(file: AnnotationFile): string {
  return JSON.stringify(file);
}

export function canonicalFile(docHash: string, pages: ReadonlyMap<number, readonly Stroke[]>): AnnotationFile {
  const outPages: AnnotationPage[] = [];
  const indices = Array.from(pages.keys()).sort((a, b) => a - b);
  for (const pageIndex of indices) {
    const strokes = pages.get(pageIndex) ?? [];
    if (strokes.length === 0) continue;
    outPages.push({ pageIndex, strokes: strokes.map(serializeStroke) });
  }
  return { version: ANNOTATION_VERSION, docHash, pages: outPages };
}

export type ParseAnnotationsResult =
  | { ok: true; file: AnnotationFile }
  | { ok: false; error: string };

export function parseAnnotationText(text: string): ParseAnnotationsResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: '批注文件不是有效的 JSON 文本' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '批注文件顶层必须是对象' };
  }
  const root = raw as Record<string, unknown>;
  if (root.version !== ANNOTATION_VERSION) {
    return { ok: false, error: '不支持的批注文件版本（仅支持 version: 1）' };
  }
  if (typeof root.docHash !== 'string') {
    return { ok: false, error: '批注文件缺少 docHash' };
  }
  if (!Array.isArray(root.pages)) {
    return { ok: false, error: '批注文件缺少 pages 数组' };
  }
  const merged = new Map<number, SerializedStroke[]>();
  for (let pi = 0; pi < root.pages.length; pi++) {
    const page = root.pages[pi];
    if (!page || typeof page !== 'object' || Array.isArray(page)) {
      return { ok: false, error: 'pages[' + pi + '] 格式无效' };
    }
    const p = page as Record<string, unknown>;
    if (!Number.isInteger(p.pageIndex) || (p.pageIndex as number) < 0) {
      return { ok: false, error: 'pages[' + pi + '].pageIndex 必须是非负整数' };
    }
    if (!Array.isArray(p.strokes)) {
      return { ok: false, error: 'pages[' + pi + '].strokes 必须是数组' };
    }
    const pageIndex = p.pageIndex as number;
    const target = merged.get(pageIndex) ?? [];
    for (let si = 0; si < p.strokes.length; si++) {
      const rawStroke = p.strokes[si];
      if (!rawStroke || typeof rawStroke !== 'object' || Array.isArray(rawStroke)) {
        return { ok: false, error: '第 ' + (pageIndex + 1) + ' 页第 ' + (si + 1) + ' 笔格式无效' };
      }
      const s = rawStroke as Record<string, unknown>;
      if (typeof s.color !== 'string' || !HEX_COLOR.test(s.color)) {
        return { ok: false, error: '第 ' + (pageIndex + 1) + ' 页第 ' + (si + 1) + ' 笔颜色无效' };
      }
      if (!isFiniteNumber(s.width) || s.width <= 0 || s.width > 200) {
        return { ok: false, error: '第 ' + (pageIndex + 1) + ' 页第 ' + (si + 1) + ' 笔粗细无效' };
      }
      if (!Array.isArray(s.points) || s.points.length === 0) {
        return { ok: false, error: '第 ' + (pageIndex + 1) + ' 页第 ' + (si + 1) + ' 笔缺少采样点' };
      }
      const points: Point[] = [];
      for (const rawPoint of s.points) {
        if (!Array.isArray(rawPoint) || rawPoint.length < 2 || !isFiniteNumber(rawPoint[0]) || !isFiniteNumber(rawPoint[1])) {
          return { ok: false, error: '第 ' + (pageIndex + 1) + ' 页第 ' + (si + 1) + ' 笔包含无效采样点' };
        }
        const pressure = rawPoint.length >= 3 && isFiniteNumber(rawPoint[2]) ? clamp(rawPoint[2], 0, 1) : 0.5;
        points.push([rawPoint[0], rawPoint[1], pressure]);
      }
      const tool: StrokeTool = s.tool === 'highlighter' ? 'highlighter' : 'pen';
      target.push({ color: s.color.toLowerCase(), width: s.width, points, tool });
    }
    merged.set(pageIndex, target);
  }
  const pages: AnnotationPage[] = Array.from(merged.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([pageIndex, strokes]) => ({ pageIndex, strokes }));
  return { ok: true, file: { version: ANNOTATION_VERSION, docHash: root.docHash, pages } };
}

export function strokeContains(stroke: Stroke, x: number, y: number, tolerance: number): boolean {
  const b = stroke.bbox;
  const reach = tolerance + stroke.width * 0.8;
  if (x < b.minX - reach || x > b.maxX + reach || y < b.minY - reach || y > b.maxY + reach) return false;
  const points = stroke.points;
  if (points.length === 1) {
    const dx = x - points[0][0];
    const dy = y - points[0][1];
    return dx * dx + dy * dy <= reach * reach;
  }
  // A generous radius: per-stroke erasing should feel easy on a touch screen at any zoom.
  const hit = tolerance + stroke.width * 0.65;
  const hitSq = hit * hit;
  for (let i = 1; i < points.length; i++) {
    const ax = points[i - 1][0];
    const ay = points[i - 1][1];
    const bx = points[i][0];
    const by = points[i][1];
    const vx = bx - ax;
    const vy = by - ay;
    const lenSq = vx * vx + vy * vy;
    let t = 0;
    if (lenSq > 0) t = clamp(((x - ax) * vx + (y - ay) * vy) / lenSq, 0, 1);
    const px = ax + vx * t - x;
    const py = ay + vy * t - y;
    if (px * px + py * py <= hitSq) return true;
  }
  return false;
}

interface AddAction {
  type: 'add';
  pageIndex: number;
  stroke: Stroke;
}

interface EraseAction {
  type: 'erase';
  pageIndex: number;
  index: number;
  stroke: Stroke;
}

interface ClearAction {
  type: 'clear';
  snapshot: Array<{ pageIndex: number; strokes: Stroke[] }>;
}

type HistoryAction = AddAction | EraseAction | ClearAction;

export interface HistoryChange {
  kind: 'undo' | 'redo';
  actionType: HistoryAction['type'];
  pages: number[];
}

interface HistoryEntry {
  action: HistoryAction;
  token: object;
}

/**
 * In-memory annotation model. It owns strokes per page, the undo/redo history and
 * dirty tracking. Stroke coordinates are always in logical document-page pixels
 * (unzoomed CSS pixels) and never in screen pixels.
 */
export class AnnotationStore {
  readonly docHash: string;
  private readonly pages = new Map<number, Stroke[]>();
  private readonly undoStack: HistoryEntry[] = [];
  private readonly redoStack: HistoryEntry[] = [];
  private baseToken: object = {};
  private currentToken: object;
  private savedToken: object;
  private nextId = 1;

  constructor(docHash: string) {
    this.docHash = docHash;
    this.baseToken = {};
    this.currentToken = this.baseToken;
    this.savedToken = this.baseToken;
  }

  loadFile(file: AnnotationFile | null): void {
    this.pages.clear();
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.nextId = 1;
    const nextBase = {};
    this.baseToken = nextBase;
    if (file) {
      for (const page of file.pages) {
        if (page.strokes.length === 0) continue;
        const list: Stroke[] = [];
        for (const s of page.strokes) {
          const id = 's' + this.nextId++;
          list.push({
            id,
            color: s.color,
            width: s.width,
            tool: s.tool ?? 'pen',
            points: s.points.map(([x, y, p]) => [x, y, p] as Point),
            bbox: computeBBox(s.points),
          });
        }
        this.pages.set(page.pageIndex, list);
      }
    }
    this.currentToken = nextBase;
    this.savedToken = nextBase;
  }

  getPageStrokes(pageIndex: number): readonly Stroke[] {
    return this.pages.get(pageIndex) ?? EMPTY_STROKES;
  }

  allPages(): Array<{ pageIndex: number; strokes: readonly Stroke[] }> {
    return Array.from(this.pages.entries())
      .filter(([, list]) => list.length > 0)
      .sort((a, b) => a[0] - b[0])
      .map(([pageIndex, strokes]) => ({ pageIndex, strokes }));
  }

  get strokeCount(): number {
    let count = 0;
    for (const list of this.pages.values()) count += list.length;
    return count;
  }

  get dirty(): boolean {
    return this.currentToken !== this.savedToken;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  captureSavePoint(): object {
    return this.currentToken;
  }

  /** Pass the token captured before an async write so edits made during the write stay dirty. */
  markSaved(savePoint?: object): void {
    this.savedToken = savePoint ?? this.currentToken;
  }

  toFile(): AnnotationFile {
    return canonicalFile(this.docHash, this.pages);
  }

  serialize(): string {
    return serializeFile(this.toFile());
  }

  private commitAction(action: HistoryAction): void {
    this.redoStack.length = 0;
    const token = {};
    this.currentToken = token;
    this.undoStack.push({ action, token });
  }

  addStroke(pageIndex: number, input: StrokeInput): Stroke {
    const stroke: Stroke = {
      id: 's' + this.nextId++,
      color: input.color.toLowerCase(),
      width: input.width,
      tool: input.tool,
      points: input.points.map(([x, y, p]) => [x, y, p] as Point),
      bbox: computeBBox(input.points),
    };
    const list = this.pages.get(pageIndex);
    if (list) list.push(stroke);
    else this.pages.set(pageIndex, [stroke]);
    this.commitAction({ type: 'add', pageIndex, stroke });
    return stroke;
  }

  eraseStroke(pageIndex: number, strokeId: string): Stroke | null {
    const list = this.pages.get(pageIndex);
    if (!list) return null;
    const index = list.findIndex((s) => s.id === strokeId);
    if (index < 0) return null;
    const [stroke] = list.splice(index, 1);
    if (list.length === 0) this.pages.delete(pageIndex);
    this.commitAction({ type: 'erase', pageIndex, index, stroke });
    return stroke;
  }

  /** Clears every annotation of the whole document; this is one undoable action. */
  clearAll(): boolean {
    if (this.strokeCount === 0) return false;
    const snapshot: ClearAction['snapshot'] = [];
    for (const [pageIndex, strokes] of this.pages.entries()) {
      if (strokes.length > 0) snapshot.push({ pageIndex, strokes: strokes.slice() });
    }
    snapshot.sort((a, b) => a.pageIndex - b.pageIndex);
    this.pages.clear();
    this.commitAction({ type: 'clear', snapshot });
    return true;
  }

  undo(): HistoryChange | null {
    const entry = this.undoStack.pop();
    if (!entry) return null;
    const { action } = entry;
    const pages: number[] = [];
    if (action.type === 'add') {
      const list = this.pages.get(action.pageIndex);
      if (list) {
        const index = list.findIndex((s) => s.id === action.stroke.id);
        if (index >= 0) list.splice(index, 1);
        if (list.length === 0) this.pages.delete(action.pageIndex);
      }
      pages.push(action.pageIndex);
    } else if (action.type === 'erase') {
      const list = this.pages.get(action.pageIndex) ?? [];
      list.splice(Math.min(action.index, list.length), 0, action.stroke);
      this.pages.set(action.pageIndex, list);
      pages.push(action.pageIndex);
    } else {
      for (const group of action.snapshot) {
        const current = this.pages.get(group.pageIndex) ?? [];
        current.push(...group.strokes);
        this.pages.set(group.pageIndex, current);
        pages.push(group.pageIndex);
      }
    }
    this.redoStack.push(entry);
    this.currentToken = this.undoStack.length > 0 ? this.undoStack[this.undoStack.length - 1].token : this.baseToken;
    return { kind: 'undo', actionType: action.type, pages };
  }

  redo(): HistoryChange | null {
    const entry = this.redoStack.pop();
    if (!entry) return null;
    const { action } = entry;
    const pages: number[] = [];
    if (action.type === 'add') {
      const list = this.pages.get(action.pageIndex) ?? [];
      list.push(action.stroke);
      this.pages.set(action.pageIndex, list);
      pages.push(action.pageIndex);
    } else if (action.type === 'erase') {
      const list = this.pages.get(action.pageIndex);
      if (list) {
        const index = list.findIndex((s) => s.id === action.stroke.id);
        if (index >= 0) list.splice(index, 1);
        if (list.length === 0) this.pages.delete(action.pageIndex);
      }
      pages.push(action.pageIndex);
    } else {
      for (const group of action.snapshot) pages.push(group.pageIndex);
      this.pages.clear();
    }
    // Re-applying an undone action restores its original state token, so a
    // redo that returns exactly to the saved state is clean again.
    this.undoStack.push(entry);
    this.currentToken = entry.token;
    return { kind: 'redo', actionType: action.type, pages };
  }
}
