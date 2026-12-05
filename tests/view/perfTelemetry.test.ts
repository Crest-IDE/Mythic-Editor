import { describe, it, expect, beforeEach } from 'vitest';
import { EditorView } from '@mythic/view/EditorView';
import { PieceTreeTextBuffer } from '@mythic/core/buffer/PieceTreeTextBuffer';
import { RenderedLinesCollection, ILineTokensProvider } from '@mythic/view/RenderedLinesCollection';
import { Viewport } from '@mythic/view/Viewport';
import { Selection } from '@mythic/core/model/Selection';
import { setupMockDom, DomTelemetry, MockElement } from '../helpers/mockDom';

describe('Deterministic DOM & Render Telemetry Budgets', () => {
  let telemetry: DomTelemetry;
  let createMount: () => MockElement;

  beforeEach(() => {
    const setup = setupMockDom({ width: 412, height: 860 });
    telemetry = setup.telemetry;
    createMount = setup.createMount;
  });

  it('RenderedLinesCollection maintains zero element allocations across 50 scroll jumps', () => {
    const container = createMount();
    const viewport = new Viewport(21, 8.4, 8.4);
    const provider: ILineTokensProvider = {
      getLineTokens: () => [
        { startIndex: 0, endIndex: 5, type: 'keyword' },
        { startIndex: 6, endIndex: 12, type: 'variable' },
        { startIndex: 15, endIndex: 20, type: 'number' }
      ]
    };
    const collection = new RenderedLinesCollection(container as unknown as HTMLElement, viewport, provider);
    const doc = Array.from({ length: 5000 }, (_, i) => `const value_${i} = ${i * 2};`).join('\n');
    const buf = new PieceTreeTextBuffer(doc, '\n');

    // Warm up viewport pool (45 visible lines)
    collection.update(1, 45, buf);
    expect(telemetry.creates).toBeGreaterThan(0);

    // Reset counters and run 50 disjoint scroll jumps
    telemetry.reset();
    for (let step = 1; step <= 50; step++) {
      const start = 1 + step * 90;
      collection.update(start, start + 44, buf);
    }

    // Pooled lines + pooled spans must result in 0 new DOM element allocations
    expect(telemetry.creates).toBe(0);
    // Re-rendering identical viewport window should short-circuit without DOM churn
    telemetry.reset();
    collection.update(4501, 4545, buf);
    expect(telemetry.creates).toBe(0);
    expect(telemetry.replaceChildrenCalls).toBe(0);
  });

  it('EditorView scroll frames stay within strict DOM allocation budget on 4,000-line file', () => {
    const mount = createMount();
    const doc = Array.from({ length: 4000 }, (_, i) => `function step_${i}(x) { return x + ${i}; }`).join('\n');
    const buf = new PieceTreeTextBuffer(doc, '\n');
    const view = new EditorView(mount as unknown as HTMLElement, buf, {
      languageId: 'javascript',
      lineNumbers: 'on'
    });

    const scrollContainer = (view as unknown as { scrollContainer: MockElement }).scrollContainer;

    // First scroll jump warms any gutter/guide pools
    scrollContainer.scrollTop = 1000;
    scrollContainer.dispatchEvent({ type: 'scroll' });
    view.render(true);

    telemetry.reset();
    // Simulate 25 rapid scroll steps (like a mobile fling)
    for (let i = 1; i <= 25; i++) {
      scrollContainer.scrollTop = 1000 + i * 240;
      view.render(true);
    }

    // Lines & spans should be pooled; allow minimal gutter/guide reuse without per-frame element leaks
    expect(telemetry.creates).toBeLessThanOrEqual(50);
  });

  it('EditorView keystroke typing does not thrash DOM element creation', () => {
    const mount = createMount();
    const doc = Array.from({ length: 1500 }, (_, i) => `const item_${i} = ${i};`).join('\n');
    const buf = new PieceTreeTextBuffer(doc, '\n');
    const view = new EditorView(mount as unknown as HTMLElement, buf, {
      languageId: 'javascript'
    });

    view.setSelection(new Selection(10, 1, 10, 1));
    // Warm up one keystroke so initial token spans exist on the edited line
    view.typeText('x');

    telemetry.reset();
    const typed = 'const fastKey = 42;';
    for (const ch of typed) {
      view.typeText(ch);
    }

    // Typing 19 chars on one line should not re-create viewport line elements
    expect(telemetry.creates).toBeLessThanOrEqual(40);
    expect(buf.getLineContent(10)).toContain('xconst fastKey = 42;');
  });
});
