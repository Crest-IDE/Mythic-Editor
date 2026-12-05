import { PieceTreeTextBuffer } from '../core/buffer/PieceTreeTextBuffer';
import { Selection } from '../core/model/Selection';
import { TreeSitterHighlighter } from '../syntax/TreeSitterHighlighter';
import { EditorView } from '../view/EditorView';

export interface PlaygroundPerfReport {
  lines: number;
  bytes: number;
  loadMs: number;
  syntaxIdleMs: number | null;
  typingP50Ms: number;
  typingP95Ms: number;
  typingMaxMs: number;
  scrollFrameP50Ms: number;
  scrollFrameP95Ms: number;
  scrollFrameMaxMs: number;
  jankFrames: number;
  longTasks: number;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return Number(sorted[idx].toFixed(2));
}

function nextPresentedFrame(): Promise<number> {
  return new Promise(resolve => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => resolve(performance.now());
    requestAnimationFrame(() => channel.port2.postMessage(null));
  });
}

function nextRafTimestamp(): Promise<number> {
  return new Promise(resolve => requestAnimationFrame(ts => resolve(ts)));
}

/**
 * Runs an in-browser real-DOM performance benchmark inspired by canvas-view/bench:
 * 1. Loads a 5,000-line JS buffer + measures initial layout & Tree-sitter completion.
 * 2. Types 30 characters across frames, measuring key-to-presented-frame latency.
 * 3. Drives 30 rAF scroll steps, measuring frame deltas, jank (>16.6ms), and LongTasks.
 */
export async function runPlaygroundPerfBench(
  editorView: EditorView,
  mountEl: HTMLElement,
  highlighter: TreeSitterHighlighter | null
): Promise<PlaygroundPerfReport> {
  const previousBuffer = editorView.getBuffer();
  const previousSelection = editorView.getSelection();

  const longTasks: number[] = [];
  let observer: PerformanceObserver | null = null;
  if (typeof PerformanceObserver !== 'undefined') {
    try {
      observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          longTasks.push(entry.duration);
        }
      });
      observer.observe({ entryTypes: ['longtask'] });
    } catch {
      observer = null;
    }
  }

  try {
    const stressDoc = Array.from(
      { length: 5000 },
      (_, i) => `function compute_${i}(alpha, beta) { return (alpha + ${i}) * beta; } // line ${i + 1}`
    ).join('\n');

    const tLoad0 = performance.now();
    const benchBuffer = new PieceTreeTextBuffer(stressDoc, '\n');
    editorView.setBuffer(benchBuffer);
    const loadMs = Number((performance.now() - tLoad0).toFixed(2));

    let syntaxIdleMs: number | null = null;
    if (highlighter) {
      const tSyntax0 = performance.now();
      await highlighter.waitForIdle();
      syntaxIdleMs = Number((performance.now() - tSyntax0).toFixed(2));
    }

    await nextPresentedFrame();

    // 2. Typing key-to-presented-frame latency (30 chars)
    editorView.setSelection(new Selection(12, 1, 12, 1));
    const sampleChars = 'const speed = measureFrame(); ';
    const typingLatencies: number[] = [];
    for (const ch of sampleChars) {
      const t0 = performance.now();
      editorView.typeText(ch);
      const presented = await nextPresentedFrame();
      typingLatencies.push(presented - t0);
    }

    // 3. Scroll fling simulation (30 rAF ticks)
    const scrollContainer = mountEl.querySelector('.mythic-scroll-container') as HTMLElement | null;
    const frameDeltas: number[] = [];
    if (scrollContainer) {
      let prevTs = await nextRafTimestamp();
      for (let step = 1; step <= 30; step++) {
        scrollContainer.scrollTop = step * 320;
        const ts = await nextRafTimestamp();
        frameDeltas.push(ts - prevTs);
        prevTs = ts;
      }
      scrollContainer.scrollTop = 0;
    }

    const jankFrames = frameDeltas.filter(dt => dt > 16.7).length;

    return {
      lines: benchBuffer.getLineCount(),
      bytes: benchBuffer.getLength(),
      loadMs,
      syntaxIdleMs,
      typingP50Ms: percentile(typingLatencies, 0.5),
      typingP95Ms: percentile(typingLatencies, 0.95),
      typingMaxMs: Number(Math.max(0, ...typingLatencies).toFixed(2)),
      scrollFrameP50Ms: percentile(frameDeltas, 0.5),
      scrollFrameP95Ms: percentile(frameDeltas, 0.95),
      scrollFrameMaxMs: Number(Math.max(0, ...frameDeltas).toFixed(2)),
      jankFrames,
      longTasks: longTasks.length
    };
  } finally {
    observer?.disconnect();
    editorView.setBuffer(previousBuffer);
    editorView.setSelection(previousSelection);
  }
}
