import { describe, expect, it } from 'vitest';
import { PieceTreeTextBuffer } from '../../../src/core/buffer/PieceTreeTextBuffer';
import { Position } from '../../../src/core/model/Position';
import { SnippetParser } from '../../../src/core/suggest/SnippetParser';
import { SnippetSession } from '../../../src/core/suggest/SnippetSession';

describe('SnippetParser & SnippetSession', () => {
  it('parses $0, $1, ${1:placeholder}, ${1|a,b|}, and escaped characters', () => {
    const parser = new SnippetParser();
    const parsed = parser.parseToStops(
      'function ${1:name}(${2|req,ctx,err|}) {\n  return \\$value + $1;\n}$0'
    );

    expect(parsed.text).toBe('function name(req) {\n  return $value + name;\n}');
    expect(parsed.tabStops.map(s => [s.index, s.offset, s.length])).toEqual([
      [1, 9, 4],
      [1, 39, 4],
      [2, 14, 3],
      [0, 46, 0]
    ]);
    expect(parsed.tabStops[2].choices).toEqual(['req', 'ctx', 'err']);
  });

  it('navigates Tab / Shift+Tab through stops and exits on $0', () => {
    const buffer = new PieceTreeTextBuffer('  ');
    const session = new SnippetSession();
    const prepared = session.prepareInsert(
      'if (${1:cond}) {\n  $0\n}',
      '  ',
      '  ',
      '\n'
    );

    buffer.insert(2, prepared.text);
    const sel1 = session.activate(2, prepared, buffer);

    expect(buffer.getText()).toBe('  if (cond) {\n    \n  }');
    expect(sel1.startLineNumber).toBe(1);
    expect(sel1.startColumn).toBe(7);
    expect(sel1.endColumn).toBe(11);
    expect(session.isActive).toBe(true);

    const sel0 = session.nextTabStop(buffer);
    expect(sel0).not.toBeNull();
    expect(sel0!.startLineNumber).toBe(2);
    expect(sel0!.startColumn).toBe(5);
    expect(session.isActive).toBe(false);
  });

  it('supports Shift+Tab back to previous stop and linked placeholder mirroring', () => {
    const buffer = new PieceTreeTextBuffer('');
    const session = new SnippetSession();
    const prepared = session.prepareInsert('const ${1:item} = ${2:val}; log($1);', '');
    buffer.insert(0, prepared.text);

    const sel1 = session.activate(0, prepared, buffer);
    expect(buffer.getValueInRange(sel1)).toBe('item');

    // Replace "item" with "user" at offset 6..10
    buffer.delete(6, 4);
    buffer.insert(6, 'user');
    const mirrors = session.onBufferEdit(6, 4, 4, buffer);
    for (const mirror of mirrors) {
      buffer.delete(mirror.offset, mirror.oldText.length);
      buffer.insert(mirror.offset, mirror.newText);
    }
    expect(buffer.getText()).toBe('const user = val; log(user);');

    const sel2 = session.nextTabStop(buffer);
    expect(sel2).not.toBeNull();
    expect(buffer.getValueInRange(sel2!)).toBe('val');

    const backTo1 = session.prevTabStop(buffer);
    expect(backTo1).not.toBeNull();
    expect(buffer.getValueInRange(backTo1!)).toBe('user');
  });

  it('cancels session when editing outside snippet bounds', () => {
    const buffer = new PieceTreeTextBuffer('prefix \n');
    const session = new SnippetSession();
    const prepared = session.prepareInsert('fn(${1:x})', '');
    const baseOffset = buffer.getOffsetAt(new Position(2, 1));
    buffer.insert(baseOffset, prepared.text);
    session.activate(baseOffset, prepared, buffer);

    expect(session.isActive).toBe(true);
    session.onBufferEdit(0, 0, 1, buffer);
    expect(session.isActive).toBe(false);
  });
});
