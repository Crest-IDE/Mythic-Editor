import { describe, it, expect } from 'vitest';
import {
  buildInlineUnifiedDiff,
  computeCharDiff,
  computeDiff,
  computeLineDiff
} from '@mythic/core/diff/MyersDiff';

describe('MyersDiff Engine', () => {
  it('returns zero hunks for identical documents', () => {
    const res = computeDiff('const a = 1;\nconst b = 2;', 'const a = 1;\nconst b = 2;');
    expect(res).toEqual({
      changes: [],
      addedLines: 0,
      removedLines: 0,
      hunks: 0
    });
  });

  it('detects pure insertions at start, middle, and end', () => {
    const orig = 'line1\nline2\nline3';
    const mod = 'head\nline1\nline2\nmidA\nmidB\nline3\ntail';
    const res = computeDiff(orig, mod);

    expect(res.hunks).toBe(3);
    expect(res.addedLines).toBe(4);
    expect(res.removedLines).toBe(0);
    expect(res.changes.map(c => c.kind)).toEqual(['insert', 'insert', 'insert']);
    expect(res.changes[0]).toMatchObject({
      kind: 'insert',
      originalStartLineNumber: 0,
      originalEndLineNumber: -1,
      modifiedStartLineNumber: 1,
      modifiedEndLineNumber: 1
    });
    expect(res.changes[1]).toMatchObject({
      kind: 'insert',
      modifiedStartLineNumber: 4,
      modifiedEndLineNumber: 5
    });
    expect(res.changes[2]).toMatchObject({
      kind: 'insert',
      modifiedStartLineNumber: 7,
      modifiedEndLineNumber: 7
    });
  });

  it('detects pure deletions accurately', () => {
    const orig = 'a\nb\nc\nd\ne';
    const mod = 'a\nd\ne';
    const res = computeDiff(orig, mod);

    expect(res.hunks).toBe(1);
    expect(res.removedLines).toBe(2);
    expect(res.addedLines).toBe(0);
    expect(res.changes[0]).toMatchObject({
      kind: 'delete',
      originalStartLineNumber: 2,
      originalEndLineNumber: 3,
      modifiedStartLineNumber: 1,
      modifiedEndLineNumber: 0
    });
  });

  it('detects modify hunks and computes sub-line character diff columns', () => {
    const orig = 'const count = 10;\nreturn count;';
    const mod = 'const count = 42;\nreturn count;';
    const res = computeDiff(orig, mod);

    expect(res.hunks).toBe(1);
    expect(res.changes[0].kind).toBe('modify');
    expect(res.changes[0].charChanges).toBeDefined();
    expect(res.changes[0].charChanges!.length).toBeGreaterThan(0);

    const charSpan = res.changes[0].charChanges![0];
    expect(orig.split('\n')[0].slice(charSpan.originalStartColumn - 1, charSpan.originalEndColumn - 1)).toBe('10');
    expect(mod.split('\n')[0].slice(charSpan.modifiedStartColumn - 1, charSpan.modifiedEndColumn - 1)).toBe('42');
  });

  it('handles computeCharDiff on single lines with prefix/suffix', () => {
    const spans = computeCharDiff('function foo(a, b) {', 'function bar(a, b) {', 3, 3);
    expect(spans).toEqual([
      {
        originalLineNumber: 3,
        originalStartColumn: 10,
        originalEndColumn: 13,
        modifiedLineNumber: 3,
        modifiedStartColumn: 10,
        modifiedEndColumn: 13
      }
    ]);
  });

  it('builds unified inline diff lines preserving context, removed, and added order', () => {
    const orig = ['one', 'two', 'three', 'four'];
    const mod = ['one', 'TWO', 'three', 'inserted', 'four'];
    const diff = computeLineDiff(orig, mod);
    const inline = buildInlineUnifiedDiff(orig, mod, diff.changes);

    expect(inline.map(l => `${l.type}:${l.text}`)).toEqual([
      'context:one',
      'removed:two',
      'added:TWO',
      'context:three',
      'added:inserted',
      'context:four'
    ]);
  });

  it('computes diff on 5,000-line documents with scattered edits cleanly', () => {
    const origLines = Array.from({ length: 5000 }, (_, i) => `const line_${i} = ${i};`);
    const modLines = [...origLines];
    modLines[50] = 'const line_50 = 999;';
    modLines.splice(2500, 0, 'const inserted = true;');
    modLines.splice(4900, 2);

    const res = computeLineDiff(origLines, modLines);
    expect(res.hunks).toBe(3);
    expect(res.addedLines).toBe(2);
    expect(res.removedLines).toBe(3);
  });
});
