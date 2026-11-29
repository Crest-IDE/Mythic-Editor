/**
 * Mythic Editor - Indentation & Marker-Based Folding Range Provider
 *
 * Portions derived from Microsoft Monaco Editor / VS Code (MIT License)
 * Reference: vs/editor/contrib/folding/browser/indentRangeProvider.ts
 */

import { ITextBuffer } from '../buffer/ITextBuffer';
import { computeIndentLevel } from './IndentGuides';
import { FoldingMarkers } from './languageConfiguration';
import { FoldingRegions, MAX_LINE_NUMBER } from './FoldingRanges';

const MAX_FOLDING_REGIONS_FOR_INDENT_DEFAULT = 5000;

class RangesCollector {
  private readonly _startIndexes: number[] = [];
  private readonly _endIndexes: number[] = [];
  private readonly _indentOccurrences: number[] = [];
  private _length: number = 0;
  private readonly _limit: number;

  constructor(limit: number = MAX_FOLDING_REGIONS_FOR_INDENT_DEFAULT) {
    this._limit = limit;
  }

  public insertFirst(startLineNumber: number, endLineNumber: number, indent: number): void {
    if (startLineNumber > MAX_LINE_NUMBER || endLineNumber > MAX_LINE_NUMBER) {
      return;
    }
    const index = this._length;
    this._startIndexes[index] = startLineNumber;
    this._endIndexes[index] = endLineNumber;
    this._length++;
    if (indent < 1000) {
      this._indentOccurrences[indent] = (this._indentOccurrences[indent] || 0) + 1;
    }
  }

  public toIndentRanges(buffer: ITextBuffer, tabSize: number): FoldingRegions {
    const limit = this._limit;
    if (this._length <= limit) {
      const startIndexes = new Uint32Array(this._length);
      const endIndexes = new Uint32Array(this._length);
      for (let i = this._length - 1, k = 0; i >= 0; i--, k++) {
        startIndexes[k] = this._startIndexes[i];
        endIndexes[k] = this._endIndexes[i];
      }
      return new FoldingRegions(startIndexes, endIndexes);
    }

    let entries = 0;
    let maxIndent = this._indentOccurrences.length;
    for (let i = 0; i < this._indentOccurrences.length; i++) {
      const n = this._indentOccurrences[i];
      if (n) {
        if (n + entries > limit) {
          maxIndent = i;
          break;
        }
        entries += n;
      }
    }

    const startIndexes = new Uint32Array(limit);
    const endIndexes = new Uint32Array(limit);
    for (let i = this._length - 1, k = 0; i >= 0 && k < limit; i--) {
      const startIndex = this._startIndexes[i];
      const lineContent = buffer.getLineContent(startIndex);
      const indent = computeIndentLevel(lineContent, tabSize);
      if (indent < maxIndent || (indent === maxIndent && entries++ < limit)) {
        startIndexes[k] = startIndex;
        endIndexes[k] = this._endIndexes[i];
        k++;
      }
    }
    return new FoldingRegions(startIndexes, endIndexes);
  }
}

interface PreviousRegion {
  indent: number; // indent or -2 if a marker
  endAbove: number; // end line number for the region above
  line: number; // start line of the region (for marker regions)
}

export function computeRanges(
  buffer: ITextBuffer,
  tabSize: number,
  offSide: boolean = false,
  markers?: FoldingMarkers,
  limit: number = MAX_FOLDING_REGIONS_FOR_INDENT_DEFAULT
): FoldingRegions {
  const lineCount = buffer.getLineCount();
  const result = new RangesCollector(limit);

  let pattern: RegExp | undefined = undefined;
  let startPattern: RegExp | undefined = undefined;
  let endPattern: RegExp | undefined = undefined;
  if (markers) {
    if (markers.start.flags === markers.end.flags) {
      pattern = new RegExp(`(${markers.start.source})|(?:${markers.end.source})`, markers.start.flags);
    } else {
      startPattern = markers.start;
      endPattern = markers.end;
    }
  }

  const previousRegions: PreviousRegion[] = [];
  const sentinelLine = lineCount + 1;
  previousRegions.push({ indent: -1, endAbove: sentinelLine, line: sentinelLine });

  for (let line = lineCount; line > 0; line--) {
    const lineContent = buffer.getLineContent(line);
    const indent = computeIndentLevel(lineContent, tabSize);
    let previous = previousRegions[previousRegions.length - 1];

    if (indent === -1) {
      if (offSide) {
        previous.endAbove = line;
      }
      continue;
    }

    let isStartMatch = false;
    let isEndMatch = false;
    let m: RegExpExecArray | null;
    if (pattern) {
      pattern.lastIndex = 0;
      if ((m = pattern.exec(lineContent))) {
        isStartMatch = !!m[1];
        isEndMatch = !isStartMatch;
      }
    } else {
      if (startPattern) {
        startPattern.lastIndex = 0;
        isStartMatch = startPattern.test(lineContent);
      }
      if (!isStartMatch && endPattern) {
        endPattern.lastIndex = 0;
        isEndMatch = endPattern.test(lineContent);
      }
    }

    if (isStartMatch || isEndMatch) {
      if (isStartMatch) {
        let i = previousRegions.length - 1;
        while (i > 0 && previousRegions[i].indent !== -2) {
          i--;
        }
        if (i > 0) {
          previousRegions.length = i + 1;
          previous = previousRegions[i];

          result.insertFirst(line, previous.line, indent);
          previous.line = line;
          previous.indent = indent;
          previous.endAbove = line;
          continue;
        }
      } else {
        previousRegions.push({ indent: -2, endAbove: line, line });
        continue;
      }
    }

    if (previous.indent > indent) {
      do {
        previousRegions.pop();
        previous = previousRegions[previousRegions.length - 1];
      } while (previous.indent > indent);

      const endLineNumber = previous.endAbove - 1;
      if (endLineNumber - line >= 1) {
        result.insertFirst(line, endLineNumber, indent);
      }
    }

    if (previous.indent === indent) {
      previous.endAbove = line;
    } else {
      previousRegions.push({ indent, endAbove: line, line });
    }
  }

  return result.toIndentRanges(buffer, tabSize);
}
