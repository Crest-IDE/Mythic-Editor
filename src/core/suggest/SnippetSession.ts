/**
 * Mythic Editor - Snippet Tab-Stop Session
 *
 * Grounded in VS Code:
 * - vs/editor/contrib/snippet/browser/snippetSession.ts
 * - vs/editor/contrib/snippet/browser/snippetController2.ts
 */

import { ITextBuffer } from '../buffer/ITextBuffer';
import { Selection } from '../model/Selection';
import {
  IParsedTabStop,
  normalizeSnippetTemplateIndentation,
  SnippetParser
} from './SnippetParser';

export interface ISnippetStopMarker {
  readonly index: number;
  offset: number;
  length: number;
  readonly choices?: string[];
}

export interface IPreparedSnippet {
  readonly text: string;
  readonly tabStops: ISnippetStopMarker[];
  readonly hasActiveStops: boolean;
}

export interface IMirrorEdit {
  readonly offset: number;
  readonly oldText: string;
  readonly newText: string;
}

export class SnippetSession {
  private readonly _parser = new SnippetParser();
  private _markers: ISnippetStopMarker[] = [];
  private _groupIndices: number[] = [];
  private _activeGroupPos = -1;
  private _snippetStartOffset = 0;
  private _snippetEndOffset = 0;

  get isActive(): boolean {
    return this._activeGroupPos >= 0 && this._groupIndices.length > 0;
  }

  get activeTabStopIndex(): number | null {
    if (!this.isActive) {
      return null;
    }
    return this._groupIndices[this._activeGroupPos];
  }

  get activeChoices(): string[] | undefined {
    const groupIdx = this.activeTabStopIndex;
    if (groupIdx === null) {
      return undefined;
    }
    const primary = this._markers.find(m => m.index === groupIdx);
    return primary?.choices;
  }

  get snippetBounds(): { start: number; end: number } | null {
    if (!this.isActive) {
      return null;
    }
    return { start: this._snippetStartOffset, end: this._snippetEndOffset };
  }

  prepareInsert(
    template: string,
    lineIndent: string,
    indentUnit?: string,
    eol = '\n'
  ): IPreparedSnippet {
    const adjustedTemplate = normalizeSnippetTemplateIndentation(template, lineIndent, indentUnit, eol);
    const parsed = this._parser.parseToStops(adjustedTemplate, true);
    const tabStops: ISnippetStopMarker[] = parsed.tabStops.map((stop: IParsedTabStop) => ({
      index: stop.index,
      offset: stop.offset,
      length: stop.length,
      choices: stop.choices
    }));

    return {
      text: parsed.text,
      tabStops,
      hasActiveStops: tabStops.length > 0
    };
  }

  activate(baseOffset: number, prepared: IPreparedSnippet, buffer: ITextBuffer): Selection {
    if (!prepared.hasActiveStops) {
      this.cancel();
      const endPos = buffer.getPositionAt(baseOffset + prepared.text.length);
      return Selection.fromPositions(endPos, endPos);
    }

    this._snippetStartOffset = baseOffset;
    this._snippetEndOffset = baseOffset + prepared.text.length;
    this._markers = prepared.tabStops.map(stop => ({
      index: stop.index,
      offset: baseOffset + stop.offset,
      length: stop.length,
      choices: stop.choices
    }));

    const seen = new Set<number>();
    this._groupIndices = [];
    for (const marker of this._markers) {
      if (!seen.has(marker.index)) {
        seen.add(marker.index);
        this._groupIndices.push(marker.index);
      }
    }

    this._activeGroupPos = 0;
    const selection = this._selectionForGroup(this._groupIndices[0], buffer);

    // If the only stop is $0, exit snippet mode immediately after placing cursor
    if (this._groupIndices.length === 1 && this._groupIndices[0] === 0) {
      this.cancel();
    }

    return selection;
  }

  nextTabStop(buffer: ITextBuffer): Selection | null {
    if (!this.isActive) {
      return null;
    }
    const nextPos = this._activeGroupPos + 1;
    if (nextPos >= this._groupIndices.length) {
      this.cancel();
      return null;
    }

    this._activeGroupPos = nextPos;
    const groupIdx = this._groupIndices[nextPos];
    const selection = this._selectionForGroup(groupIdx, buffer);

    if (groupIdx === 0 || nextPos === this._groupIndices.length - 1 && groupIdx === 0) {
      this.cancel();
    }

    return selection;
  }

  prevTabStop(buffer: ITextBuffer): Selection | null {
    if (!this.isActive) {
      return null;
    }
    const prevPos = this._activeGroupPos - 1;
    if (prevPos < 0) {
      return this._selectionForGroup(this._groupIndices[0], buffer);
    }
    this._activeGroupPos = prevPos;
    return this._selectionForGroup(this._groupIndices[prevPos], buffer);
  }

  cancel(): void {
    this._markers = [];
    this._groupIndices = [];
    this._activeGroupPos = -1;
    this._snippetStartOffset = 0;
    this._snippetEndOffset = 0;
  }

  isOffsetInSnippet(offset: number): boolean {
    if (!this.isActive) {
      return false;
    }
    return offset >= this._snippetStartOffset && offset <= this._snippetEndOffset;
  }

  /**
   * Updates tab-stop markers after a buffer edit and returns any linked-placeholder
   * mirror edits that should be applied in the post-edit buffer.
   */
  onBufferEdit(
    editOffset: number,
    oldLen: number,
    newLen: number,
    buffer: ITextBuffer
  ): IMirrorEdit[] {
    if (!this.isActive) {
      return [];
    }

    const editEnd = editOffset + oldLen;
    if (editOffset < this._snippetStartOffset || editEnd > this._snippetEndOffset) {
      this.cancel();
      return [];
    }

    const delta = newLen - oldLen;
    this._snippetEndOffset += delta;

    const activeGroupIdx = this._groupIndices[this._activeGroupPos];
    let editedActiveMarker: ISnippetStopMarker | undefined;

    for (const marker of this._markers) {
      const markerStart = marker.offset;
      const markerEnd = marker.offset + marker.length;

      if (
        marker.index === activeGroupIdx &&
        editOffset >= markerStart &&
        editEnd <= markerEnd &&
        !editedActiveMarker
      ) {
        editedActiveMarker = marker;
        marker.length = Math.max(0, marker.length + delta);
      } else if (editEnd <= markerStart) {
        marker.offset += delta;
      } else if (editOffset >= markerStart && editEnd <= markerEnd) {
        marker.length = Math.max(0, marker.length + delta);
      } else if (editOffset < markerEnd && editEnd > markerStart) {
        // Edit overlapped a non-active marker boundary -> shrink/adjust safely
        const overlapEnd = Math.min(markerEnd, editEnd);
        const removedFromMarker = Math.max(0, overlapEnd - Math.max(markerStart, editOffset));
        if (editOffset < markerStart) {
          marker.offset = editOffset + newLen;
        }
        marker.length = Math.max(0, marker.length - removedFromMarker);
      }
    }

    if (!editedActiveMarker) {
      return [];
    }

    // Collect mirror edits for any other markers sharing activeGroupIdx
    const linked = this._markers.filter(
      m => m !== editedActiveMarker && m.index === activeGroupIdx
    );
    if (linked.length === 0) {
      return [];
    }

    const fullText = buffer.getText();
    const newValue = fullText.slice(
      editedActiveMarker.offset,
      editedActiveMarker.offset + editedActiveMarker.length
    );

    const mirrorEdits: IMirrorEdit[] = [];
    // Sort descending so applying sequentially doesn't invalidate earlier offsets,
    // and adjust our internal marker offsets as we go.
    const sortedLinked = [...linked].sort((a, b) => b.offset - a.offset);
    for (const target of sortedLinked) {
      const oldValue = fullText.slice(target.offset, target.offset + target.length);
      if (oldValue !== newValue) {
        mirrorEdits.push({
          offset: target.offset,
          oldText: oldValue,
          newText: newValue
        });
        const mirrorDelta = newValue.length - target.length;
        const targetOffset = target.offset;
        target.length = newValue.length;
        this._snippetEndOffset += mirrorDelta;
        for (const m of this._markers) {
          if (m !== target && m.offset > targetOffset) {
            m.offset += mirrorDelta;
          }
        }
      }
    }

    return mirrorEdits;
  }

  getActiveSelection(buffer: ITextBuffer): Selection | null {
    if (!this.isActive) {
      return null;
    }
    return this._selectionForGroup(this._groupIndices[this._activeGroupPos], buffer);
  }

  private _selectionForGroup(groupIdx: number, buffer: ITextBuffer): Selection {
    const marker = this._markers.find(m => m.index === groupIdx);
    if (!marker) {
      const pos = buffer.getPositionAt(this._snippetEndOffset);
      return Selection.fromPositions(pos, pos);
    }
    const startPos = buffer.getPositionAt(marker.offset);
    const endPos = buffer.getPositionAt(marker.offset + marker.length);
    return Selection.fromPositions(startPos, endPos);
  }
}
