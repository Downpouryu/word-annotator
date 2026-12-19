import { describe, expect, it } from 'vitest';
import {
  AnnotationStore,
  computeBBox,
  normalizePressure,
  parseAnnotationText,
  pressureFactor,
  strokeContains,
  type AnnotationFile,
  type Point,
} from '../../src/renderer/annotations';

function strokeInput(points: Point[], color = '#dc2626', width = 4, tool: 'pen' | 'highlighter' = 'pen') {
  return { color, width, tool, points };
}

function validFile(): AnnotationFile {
  return {
    version: 1,
    docHash: 'abc123',
    pages: [
      { pageIndex: 0, strokes: [{ color: '#dc2626', width: 4, points: [[10, 20, 0.5], [40, 50, 0.7]] }] },
      { pageIndex: 2, strokes: [{ color: '#f59e0b', width: 8.8, points: [[1, 2, 0.5]], tool: 'highlighter' }] },
    ],
  };
}

describe('annotation file validation', () => {
  it('accepts the documented sidecar shape and preserves strokes', () => {
    const parsed = parseAnnotationText(JSON.stringify(validFile()));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.file.version).toBe(1);
    expect(parsed.file.docHash).toBe('abc123');
    expect(parsed.file.pages[0].strokes[0].points[1][2]).toBe(0.7);
    expect(parsed.file.pages[1].strokes[0].tool).toBe('highlighter');
  });

  it('rejects wrong versions, malformed points, bad colours and empty point arrays', () => {
    expect(parseAnnotationText('not json')).toMatchObject({ ok: false });
    expect(parseAnnotationText(JSON.stringify({ version: 2, docHash: 'a', pages: [] }))).toMatchObject({ ok: false });
    expect(parseAnnotationText(JSON.stringify({ version: 1, docHash: 'a' }))).toMatchObject({ ok: false });
    const badColor = JSON.stringify({ version: 1, docHash: 'a', pages: [{ pageIndex: 0, strokes: [{ color: 'red', width: 4, points: [[0, 0, 0.5]] }] }] });
    expect(parseAnnotationText(badColor)).toMatchObject({ ok: false });
    const nanPoint = JSON.stringify({ version: 1, docHash: 'a', pages: [{ pageIndex: 0, strokes: [{ color: '#112233', width: 4, points: [[0, null, 0.5]] }] }] });
    expect(parseAnnotationText(nanPoint)).toMatchObject({ ok: false });
    const noPoints = JSON.stringify({ version: 1, docHash: 'a', pages: [{ pageIndex: 0, strokes: [{ color: '#112233', width: 4, points: [] }] }] });
    expect(parseAnnotationText(noPoints)).toMatchObject({ ok: false });
  });

  it('fills a missing pressure with 0.5 and clamps out-of-range pressure', () => {
    const parsed = parseAnnotationText(JSON.stringify({ version: 1, docHash: 'a', pages: [{ pageIndex: 0, strokes: [{ color: '#112233', width: 4, points: [[1, 2], [3, 4, 9]] }] }] }));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.file.pages[0].strokes[0].points.map((p) => p[2])).toEqual([0.5, 1]);
  });
});

describe('AnnotationStore history and dirty tracking', () => {
  it('appends new strokes after loaded history without replacing old ones', () => {
    const store = new AnnotationStore('abc123');
    store.loadFile(validFile());
    expect(store.strokeCount).toBe(2);
    expect(store.dirty).toBe(false);
    const newStroke = store.addStroke(0, strokeInput([[50, 60, 0.5], [70, 80, 0.5]], '#2563eb'));
    expect(store.getPageStrokes(0).map((s) => s.id)).toEqual([store.getPageStrokes(0)[0].id, newStroke.id]);
    expect(store.getPageStrokes(0).length).toBe(2);
    expect(store.getPageStrokes(2).length).toBe(1);
    expect(store.dirty).toBe(true);
    const saved = store.serialize();
    const parsed = JSON.parse(saved);
    expect(parsed.version).toBe(1);
    expect(parsed.docHash).toBe('abc123');
    expect(parsed.pages.map((p: { pageIndex: number }) => p.pageIndex)).toEqual([0, 2]);
    expect(parsed.pages[0].strokes.length).toBe(2);
    expect(parsed.pages[0].strokes[0]).not.toHaveProperty('id');
    expect(parsed.pages[1].strokes[0].tool).toBe('highlighter');
  });

  it('undoes and redoes add, erase and clear and restores stroke order', () => {
    const store = new AnnotationStore('hash');
    store.loadFile(null);
    const a = store.addStroke(0, strokeInput([[0, 0, 0.5], [10, 0, 0.5]], '#111111'));
    const b = store.addStroke(0, strokeInput([[0, 10, 0.5], [10, 10, 0.5]], '#222222'));
    const c = store.addStroke(1, strokeInput([[0, 20, 0.5], [10, 20, 0.5]], '#333333'));
    store.eraseStroke(0, a.id);
    expect(store.getPageStrokes(0).map((s) => s.id)).toEqual([b.id]);
    expect(store.undo()?.actionType).toBe('erase');
    expect(store.getPageStrokes(0).map((s) => s.id)).toEqual([a.id, b.id]);
    expect(store.redo()?.kind).toBe('redo');
    expect(store.getPageStrokes(0).map((s) => s.id)).toEqual([b.id]);
    store.undo();
    expect(store.clearAll()).toBe(true);
    expect(store.strokeCount).toBe(0);
    expect(store.canUndo).toBe(true);
    const cleared = store.undo();
    expect(cleared).toMatchObject({ kind: 'undo', actionType: 'clear' });
    expect(store.getPageStrokes(0).map((s) => s.id)).toEqual([a.id, b.id]);
    expect(store.getPageStrokes(1).map((s) => s.id)).toEqual([c.id]);
    expect(store.canRedo).toBe(true);
    expect(store.redo()).toMatchObject({ kind: 'redo', actionType: 'clear' });
    expect(store.strokeCount).toBe(0);
    expect(store.undo()).not.toBeNull();
    expect(store.strokeCount).toBe(3);
  });

  it('clears redo after a new branch action and handles empty clear', () => {
    const store = new AnnotationStore('h');
    store.loadFile(null);
    expect(store.clearAll()).toBe(false);
    store.addStroke(0, strokeInput([[0, 0, 0.5]]));
    store.undo();
    expect(store.canRedo).toBe(true);
    store.addStroke(0, strokeInput([[5, 5, 0.5]]));
    expect(store.canRedo).toBe(false);
    expect(store.redo()).toBeNull();
  });

  it('tracks dirty exactly relative to the save point', () => {
    const store = new AnnotationStore('h');
    store.loadFile(null);
    expect(store.dirty).toBe(false);
    store.addStroke(0, strokeInput([[0, 0, 0.5]]));
    expect(store.dirty).toBe(true);
    store.markSaved();
    expect(store.dirty).toBe(false);
    store.addStroke(0, strokeInput([[2, 2, 0.5]]));
    expect(store.dirty).toBe(true);
    store.undo();
    expect(store.dirty).toBe(false);
    store.undo();
    expect(store.dirty).toBe(true);
    store.redo();
    expect(store.dirty).toBe(false);
    // Simulate a stroke landing while an async file write is in flight.
    const savePoint = store.captureSavePoint();
    store.addStroke(0, strokeInput([[9, 9, 0.5]]));
    store.markSaved(savePoint);
    expect(store.dirty).toBe(true);
  });

  it('clearing after saving keeps dirty true, and undo can return to the saved state', () => {
    const store = new AnnotationStore('h');
    store.loadFile(null);
    store.addStroke(0, strokeInput([[0, 0, 0.5], [4, 4, 0.5]]));
    store.markSaved();
    expect(store.dirty).toBe(false);
    store.clearAll();
    expect(store.dirty).toBe(true);
    store.undo();
    expect(store.dirty).toBe(false);
    store.redo();
    expect(store.dirty).toBe(true);
  });
});

describe('geometry helpers', () => {
  it('hit-tests a stroke by geometry with zoom-aware tolerance', () => {
    const stroke = {
      id: 's', color: '#111827', width: 4, tool: 'pen' as const,
      points: [[10, 10, 0.5], [100, 10, 0.5]] as Point[],
      bbox: computeBBox([[10, 10, 0.5], [100, 10, 0.5]] as Point[]),
    };
    expect(strokeContains(stroke, 50, 13, 6)).toBe(true);
    expect(strokeContains(stroke, 50, 30, 6)).toBe(false);
    expect(strokeContains(stroke, 5, 10, 6)).toBe(true);
    expect(strokeContains({ ...stroke, points: [[10, 10, 0.5]] as Point[] }, 12, 12, 3)).toBe(true);
  });

  it('keeps mouse/touch pressure neutral and varies pen width by pressure', () => {
    expect(normalizePressure('mouse', 0.5)).toBe(0.5);
    expect(normalizePressure('touch', 0.2)).toBe(0.5);
    expect(normalizePressure('pen', 0)).toBe(0.05);
    expect(normalizePressure('pen', 0.8)).toBe(0.8);
    expect(pressureFactor(0.5)).toBeCloseTo(1);
    expect(pressureFactor(1)).toBeGreaterThan(pressureFactor(0.2));
  });
});
