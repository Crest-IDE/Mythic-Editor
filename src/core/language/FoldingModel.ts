/**
 * Mythic Editor - Folding Model
 *
 * Portions derived from Microsoft Monaco Editor / VS Code (MIT License)
 * Reference: vs/editor/contrib/folding/browser/foldingModel.ts
 *
 * Manages folding region state, collapsed range preservation across edits,
 * and O(log C) hidden-line / O(1) collapsed-header queries.
 */

import {
  FoldRange,
  FoldSource,
  FoldingRegion,
  FoldingRegions,
  ILineRange,
  SelectedLines
} from './FoldingRanges';

export class FoldingModel {
  private _regions: FoldingRegions;
  private _collapsedRanges: ILineRange[] = [];
  private _collapsedHeaders: Set<number> = new Set();

  constructor() {
    this._regions = new FoldingRegions(new Uint32Array(0), new Uint32Array(0));
  }

  public get regions(): FoldingRegions {
    return this._regions;
  }

  public hasCollapsedFolds(): boolean {
    return this._collapsedRanges.length > 0;
  }

  public getCollapsedRanges(): readonly ILineRange[] {
    return this._collapsedRanges;
  }

  public isHeaderCollapsed(lineNumber: number): boolean {
    return this._collapsedHeaders.has(lineNumber);
  }

  public getFoldState(lineNumber: number): 'collapsed' | 'expanded' | 'none' {
    const idx = this._regions.findStartLineIndex(lineNumber);
    if (idx === -1) {
      return 'none';
    }
    return this._regions.isCollapsed(idx) ? 'collapsed' : 'expanded';
  }

  /**
   * Returns true if `lineNumber` is hidden inside any collapsed folding region
   * (strictly after `startLineNumber` and up to `endLineNumber`).
   */
  public isLineHidden(lineNumber: number): boolean {
    return this.findEnclosingCollapsedRange(lineNumber) !== null;
  }

  public findEnclosingCollapsedRange(lineNumber: number): ILineRange | null {
    const ranges = this._collapsedRanges;
    let low = 0;
    let high = ranges.length - 1;
    while (low <= high) {
      const mid = (low + high) >>> 1;
      const r = ranges[mid];
      if (lineNumber <= r.startLineNumber) {
        high = mid - 1;
      } else if (lineNumber > r.endLineNumber) {
        low = mid + 1;
      } else {
        return r;
      }
    }
    return null;
  }

  public update(newRegions: FoldingRegions, maxLineNumber?: number, selection?: SelectedLines): void {
    const previousCollapsed: FoldRange[] = [];
    for (let i = 0; i < this._regions.length; i++) {
      if (this._regions.isCollapsed(i) || this._regions.getSource(i) === FoldSource.userDefined) {
        previousCollapsed.push(this._regions.toFoldRange(i));
      }
    }

    if (previousCollapsed.length === 0) {
      this._regions = newRegions;
    } else {
      const merged = FoldingRegions.sanitizeAndMerge(newRegions, previousCollapsed, maxLineNumber, selection);
      this._regions = FoldingRegions.fromFoldRanges(merged);
    }

    this.rebuildCollapsedCache();
  }

  public clear(): void {
    this._regions = new FoldingRegions(new Uint32Array(0), new Uint32Array(0));
    this._collapsedRanges = [];
    this._collapsedHeaders.clear();
  }

  public toggleAtLine(lineNumber: number): boolean {
    const idx = this._regions.findStartLineIndex(lineNumber);
    if (idx === -1) {
      return this.foldAt(lineNumber);
    }
    this._regions.setCollapsed(idx, !this._regions.isCollapsed(idx));
    this.rebuildCollapsedCache();
    return true;
  }

  public foldAt(lineNumber: number): boolean {
    // Prefer exact header start line if uncollapsed, otherwise innermost uncollapsed ancestor
    const exactIdx = this._regions.findStartLineIndex(lineNumber);
    if (exactIdx !== -1 && !this._regions.isCollapsed(exactIdx)) {
      this._regions.setCollapsed(exactIdx, true);
      this.rebuildCollapsedCache();
      return true;
    }

    let idx = this._regions.findRange(lineNumber);
    while (idx !== -1) {
      if (!this._regions.isCollapsed(idx)) {
        this._regions.setCollapsed(idx, true);
        this.rebuildCollapsedCache();
        return true;
      }
      idx = this._regions.getParentIndex(idx);
    }
    return false;
  }

  public unfoldAt(lineNumber: number): boolean {
    const exactIdx = this._regions.findStartLineIndex(lineNumber);
    if (exactIdx !== -1 && this._regions.isCollapsed(exactIdx)) {
      this._regions.setCollapsed(exactIdx, false);
      this.rebuildCollapsedCache();
      return true;
    }

    let idx = this._regions.findRange(lineNumber);
    while (idx !== -1) {
      if (this._regions.isCollapsed(idx)) {
        this._regions.setCollapsed(idx, false);
        this.rebuildCollapsedCache();
        return true;
      }
      idx = this._regions.getParentIndex(idx);
    }
    return false;
  }

  /**
   * Unfolds all collapsed regions that hide any of the given model line numbers.
   */
  public expandLines(lineNumbers: number[]): boolean {
    let changed = false;
    for (let i = 0; i < this._regions.length; i++) {
      if (!this._regions.isCollapsed(i)) continue;
      const start = this._regions.getStartLineNumber(i);
      const end = this._regions.getEndLineNumber(i);
      for (let j = 0; j < lineNumbers.length; j++) {
        const line = lineNumbers[j];
        if (start < line && line <= end) {
          this._regions.setCollapsed(i, false);
          changed = true;
          break;
        }
      }
    }
    if (changed) {
      this.rebuildCollapsedCache();
    }
    return changed;
  }

  public foldAll(): boolean {
    let changed = false;
    for (let i = 0; i < this._regions.length; i++) {
      if (!this._regions.isCollapsed(i)) {
        this._regions.setCollapsed(i, true);
        changed = true;
      }
    }
    if (changed) {
      this.rebuildCollapsedCache();
    }
    return changed;
  }

  public unfoldAll(): boolean {
    let changed = false;
    for (let i = 0; i < this._regions.length; i++) {
      if (this._regions.isCollapsed(i)) {
        this._regions.setCollapsed(i, false);
        changed = true;
      }
    }
    if (changed) {
      this.rebuildCollapsedCache();
    }
    return changed;
  }

  public getRegionAtLine(lineNumber: number): FoldingRegion | null {
    const idx = this._regions.findRange(lineNumber);
    return idx !== -1 ? this._regions.toRegion(idx) : null;
  }

  private rebuildCollapsedCache(): void {
    const topLevel: ILineRange[] = [];
    const headers = new Set<number>();
    let lastEnd = -1;

    for (let i = 0; i < this._regions.length; i++) {
      if (!this._regions.isCollapsed(i)) continue;
      const start = this._regions.getStartLineNumber(i);
      const end = this._regions.getEndLineNumber(i);
      headers.add(start);

      if (end > lastEnd) {
        if (start <= lastEnd && topLevel.length > 0) {
          // Nested fold extending past outer end (rare/recovered): extend outer range
          topLevel[topLevel.length - 1].endLineNumber = end;
        } else {
          topLevel.push({ startLineNumber: start, endLineNumber: end });
        }
        lastEnd = end;
      }
    }

    this._collapsedRanges = topLevel;
    this._collapsedHeaders = headers;
  }
}
