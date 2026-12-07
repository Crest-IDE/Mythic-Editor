/**
 * Mythic Editor - Playground & Interactive View Host
 */

import { PieceTreeTextBuffer } from '../core/buffer/PieceTreeTextBuffer';
import { Position } from '../core/model/Position';
import { EditorView } from '../view/EditorView';
import { DiffEditorView } from '../view/DiffEditorView';
import { TreeSitterHighlighter } from '../syntax/TreeSitterHighlighter';
import { runPlaygroundPerfBench } from './perfRunner';

const SAMPLES: Record<string, string> = {
  basic: `// Welcome to Mythic Editor View Engine!
function calculateFibonacci(n: number): number {
  if (n <= 1) return n;
  return calculateFibonacci(n - 1) + calculateFibonacci(n - 2);
}

console.log(calculateFibonacci(10));`,

  python: `# Mythic Editor - Python Tree-sitter & Helix Queries Test
import math
from typing import List, Dict, Optional

class PrimeEngine:
    """High performance prime generator and factorization engine."""
    def __init__(self, name: str = "MythicPython", max_cache: int = 1000):
        self.name: str = name
        self.max_cache: int = max_cache
        self.cache: Dict[int, bool] = {}
        self.total_queries: int = 0

    def is_prime(self, n: int) -> bool:
        """Check prime status using trial division with caching."""
        self.total_queries += 1
        if n in self.cache:
            return self.cache[n]
        if n <= 1:
            return False
        if n <= 3:
            return True
        if n % 2 == 0 or n % 3 == 0:
            return False

        limit = int(math.isqrt(n))
        for i in range(5, limit + 1, 6):
            if n % i == 0 or n % (i + 2) == 0:
                self.cache[n] = False
                return False

        if len(self.cache) < self.max_cache:
            self.cache[n] = True
        return True

engine = PrimeEngine("MythicTester", max_cache=500)
primes = [x for x in range(2, 50) if engine.is_prime(x)]
print(f"Generated {len(primes)} primes: {primes}")
`,

  html: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Mythic Editor - Web Preview</title>
  <link rel="stylesheet" href="style.css" />
</head>
<body>
  <!-- Semantic Header -->
  <header class="app-header" id="main-header">
    <h1 class="title">Welcome to Mythic Editor</h1>
    <nav class="nav-bar">
      <a href="https://github.com" class="nav-link">GitHub</a>
      <a href="#about" class="nav-link">About</a>
    </nav>
  </header>
  <main class="content-body">
    <p>Mobile-first high performance code editor with <strong>Tree-sitter</strong>!</p>
  </main>
</body>
</html>`,

  css: `/* Modern Responsive CSS */
:root {
  --primary-color: #3498db;
  --bg-dark: #1e1e24;
  --font-base: 'Fira Code', monospace;
}

@media (max-width: 768px) {
  header.main-header > nav ul#menu li.item {
    display: flex;
    color: var(--primary-color);
    font-size: 16px;
    margin: 10px auto !important;
  }
}
`,

  unicode: `// Unicode & Astral Planes Test
const greeting = "नमस्ते दुनिया!"; // Devanagari
const chinese = "你好，世界！"; // CJK
const arabic = "مرحبا بالعالم"; // RTL Arabic
const emojis = "🚀 ⭐ 🔥 🙋 ⚡ 😀"; // Astral Emojis
const math = "∀x ∈ ℝ: x² ≥ 0"; // Math symbols`,

  multiline: Array.from({ length: 100 }, (_, i) => `Line ${i + 1}: The quick brown fox jumps over the lazy dog (${i * 10})`).join('\n')
};

const SAMPLE_LANGUAGES: Record<string, string> = {
  basic: 'typescript',
  python: 'python',
  html: 'html',
  css: 'css',
  unicode: 'javascript',
  multiline: 'typescript'
};

class PlaygroundApp {
  private editorView!: EditorView;
  private diffEditorView: DiffEditorView | null = null;
  private isDiffMode: boolean = false;
  private highlighter: TreeSitterHighlighter | null = null;
  private logBox: HTMLElement;
  private mountEl: HTMLElement;

  constructor() {
    this.mountEl = document.getElementById('editor-mount')!;
    this.logBox = document.getElementById('log-box')!;

    this.initEditor(SAMPLES.basic, 'typescript');
    this.bindEvents();
    this.log('Interactive Editor View mounted successfully.');
  }

  private async initEditor(text: string, language: string = 'typescript'): Promise<void> {
    this.mountEl.innerHTML = '';
    const buffer = new PieceTreeTextBuffer(text, '\n');
    this.editorView = new EditorView(this.mountEl, buffer, { languageId: language });

    if (this.highlighter) {
      if (this.highlighter.getLanguage() !== language) {
        if (!TreeSitterHighlighter.hasLanguage(language)) {
          this.log(`Loading Tree-sitter grammar for ${language}...`);
          await TreeSitterHighlighter.loadLanguage(language);
        }
        this.highlighter.setLanguage(language);
      }
      this.highlighter.update(buffer);
      this.editorView.setTokensProvider(this.highlighter);
    } else {
      await this.loadTreeSitter(buffer, language);
    }

    // Keep stats updated
    const updateStats = () => {
      const lenEl = document.getElementById('stat-length');
      const linesEl = document.getElementById('stat-lines');
      const cursorEl = document.getElementById('stat-cursor');

      if (lenEl) lenEl.textContent = buffer.getLength().toString();
      if (linesEl) linesEl.textContent = buffer.getLineCount().toString();
      if (cursorEl) {
        const sel = this.editorView.getSelection();
        cursorEl.textContent = sel.isEmpty()
          ? `(${sel.positionLineNumber}, ${sel.positionColumn})`
          : `[${sel.selectionStartLineNumber},${sel.selectionStartColumn} -> ${sel.positionLineNumber},${sel.positionColumn}]`;
      }
    };

    updateStats();
    window.addEventListener('mouseup', updateStats);
    window.addEventListener('click', updateStats);
    window.addEventListener('keyup', updateStats);
  }

  private async loadTreeSitter(buffer: PieceTreeTextBuffer, language: string = 'typescript'): Promise<void> {
    try {
      this.log(`Initializing Tree-sitter WebAssembly parser (${language})...`);
      const highlighter = new TreeSitterHighlighter(language);
      const ok = await highlighter.ready();
      if (ok) {
        this.highlighter = highlighter;
        this.highlighter.update(buffer);
        this.editorView.setTokensProvider(this.highlighter);
        this.log(`Tree-sitter active (${language})! Syntax highlighting live.`);
      } else {
        this.log(`Tree-sitter parser could not be initialized for ${language}.`);
      }
    } catch (err: any) {
      this.log(`Tree-sitter notice: ${err?.message || err}`);
    }
  }

  private bindEvents(): void {
    // Sample select
    const sampleSelect = document.getElementById('sample-select') as HTMLSelectElement;
    sampleSelect?.addEventListener('change', async () => {
      const key = sampleSelect.value;
      if (SAMPLES[key]) {
        const lang = SAMPLE_LANGUAGES[key] || 'typescript';
        await this.initEditor(SAMPLES[key], lang);
        this.log(`Loaded sample: ${key} (${lang})`);
      }
    });

    // Undo / Redo buttons
    document.getElementById('btn-undo')?.addEventListener('click', () => {
      if (this.editorView.undo()) {
        this.log('Undo executed');
      }
    });

    document.getElementById('btn-redo')?.addEventListener('click', () => {
      if (this.editorView.redo()) {
        this.log('Redo executed');
      }
    });

    // In-browser Diff Editor Mode toggle
    const diffBtn = document.getElementById('btn-diff') as HTMLButtonElement | null;
    const diffNextBtn = document.getElementById('btn-diff-next') as HTMLButtonElement | null;
    const diffLayoutBtn = document.getElementById('btn-diff-layout') as HTMLButtonElement | null;

    diffBtn?.addEventListener('click', () => {
      this.isDiffMode = !this.isDiffMode;
      if (this.isDiffMode) {
        this.mountEl.innerHTML = '';
        const originalText = SAMPLES.basic;
        const modifiedText = `// Welcome to Mythic Diff Editor!
function calculateFibonacci(n: number, memo: Record<number, number> = {}): number {
  if (n <= 1) return n;
  if (memo[n] !== undefined) return memo[n];
  memo[n] = calculateFibonacci(n - 1, memo) + calculateFibonacci(n - 2, memo);
  return memo[n];
}

console.log('Fib(10):', calculateFibonacci(10));`;
        this.diffEditorView = new DiffEditorView(this.mountEl, {
          originalText,
          modifiedText,
          languageId: 'typescript',
          renderSideBySide: true,
          useInlineViewWhenSpaceIsLimited: false,
          onDidUpdateDiff: (res) => {
            this.log(`Diff updated: ${res.hunks} hunks (+${res.addedLines} / -${res.removedLines})`);
          }
        });
        diffBtn.textContent = '✕ Exit Diff';
        if (diffNextBtn) diffNextBtn.style.display = 'inline-block';
        if (diffLayoutBtn) diffLayoutBtn.style.display = 'inline-block';
      } else {
        this.diffEditorView?.dispose();
        this.diffEditorView = null;
        diffBtn.textContent = '⚔️ Diff Mode';
        if (diffNextBtn) diffNextBtn.style.display = 'none';
        if (diffLayoutBtn) diffLayoutBtn.style.display = 'none';
        const sampleSelect = document.getElementById('sample-select') as HTMLSelectElement | null;
        const key = sampleSelect?.value || 'basic';
        this.initEditor(SAMPLES[key] ?? SAMPLES.basic, SAMPLE_LANGUAGES[key] || 'typescript');
      }
    });

    diffNextBtn?.addEventListener('click', () => {
      this.diffEditorView?.nextChange();
    });

    diffLayoutBtn?.addEventListener('click', () => {
      if (!this.diffEditorView) return;
      const next = !this.diffEditorView.isSideBySide();
      this.diffEditorView.setRenderSideBySide(next);
      this.log(`Diff layout: ${next ? 'Side-by-Side' : 'Inline'}`);
    });

    // In-browser Perf Benchmark
    const perfBtn = document.getElementById('btn-perf') as HTMLButtonElement | null;
    perfBtn?.addEventListener('click', async () => {
      if (perfBtn.disabled) return;
      perfBtn.disabled = true;
      perfBtn.textContent = 'Running...';
      this.log('Starting 5,000-line browser perf benchmark...');
      try {
        const r = await runPlaygroundPerfBench(this.editorView, this.mountEl, this.highlighter);
        const syntaxStr = r.syntaxIdleMs !== null ? `, syntaxIdle=${r.syntaxIdleMs}ms` : '';
        this.log(`Perf Load (${r.lines} lines): ${r.loadMs}ms${syntaxStr}`);
        this.log(`Perf Typing (key->frame): p50=${r.typingP50Ms}ms, p95=${r.typingP95Ms}ms, max=${r.typingMaxMs}ms`);
        this.log(`Perf Scroll (30 frames): p50=${r.scrollFrameP50Ms}ms, p95=${r.scrollFrameP95Ms}ms, max=${r.scrollFrameMaxMs}ms, jank(>16.7ms)=${r.jankFrames}, longTasks=${r.longTasks}`);
        this.updateMetrics();
      } finally {
        perfBtn.disabled = false;
        perfBtn.textContent = '⚡ Perf Bench';
      }
    });

    // Programmatic Insert operation
    document.getElementById('btn-insert')?.addEventListener('click', () => {
      const offsetInput = document.getElementById('insert-offset') as HTMLInputElement;
      const textInput = document.getElementById('insert-text') as HTMLInputElement;
      const offset = parseInt(offsetInput.value, 10);
      const text = textInput.value;

      if (isNaN(offset) || !text) return;

      const t0 = performance.now();
      const buffer = this.editorView.getBuffer();
      buffer.insert(offset, text);
      this.editorView.render();
      const dt = (performance.now() - t0).toFixed(3);

      this.updateMetrics();
      this.log(`Inserted ${text.length} chars at offset ${offset} in ${dt}ms`);
    });

    // Programmatic Delete operation
    document.getElementById('btn-delete')?.addEventListener('click', () => {
      const offsetInput = document.getElementById('delete-offset') as HTMLInputElement;
      const countInput = document.getElementById('delete-count') as HTMLInputElement;
      const offset = parseInt(offsetInput.value, 10);
      const count = parseInt(countInput.value, 10);

      if (isNaN(offset) || isNaN(count)) return;

      const t0 = performance.now();
      const buffer = this.editorView.getBuffer();
      buffer.delete(offset, count);
      this.editorView.render();
      const dt = (performance.now() - t0).toFixed(3);

      this.updateMetrics();
      this.log(`Deleted ${count} chars at offset ${offset} in ${dt}ms`);
    });

    // Offset-to-position calculator
    const calcOffset = document.getElementById('calc-offset') as HTMLInputElement;
    calcOffset?.addEventListener('input', () => {
      const offset = parseInt(calcOffset.value, 10);
      const res = document.getElementById('calc-pos-result');
      if (res && !isNaN(offset)) {
        const pos = this.editorView.getBuffer().getPositionAt(offset);
        res.textContent = `Line ${pos.lineNumber}, Col ${pos.column}`;
      }
    });

    // Position-to-offset calculator
    const calcLine = document.getElementById('calc-line') as HTMLInputElement;
    const calcCol = document.getElementById('calc-col') as HTMLInputElement;
    const updatePosToOffset = () => {
      const line = parseInt(calcLine.value, 10);
      const col = parseInt(calcCol.value, 10);
      const res = document.getElementById('calc-offset-result');
      if (res && !isNaN(line) && !isNaN(col)) {
        const offset = this.editorView.getBuffer().getOffsetAt(new Position(line, col));
        res.textContent = `Offset: ${offset}`;
      }
    };
    calcLine?.addEventListener('input', updatePosToOffset);
    calcCol?.addEventListener('input', updatePosToOffset);

    // Resize handling
    window.addEventListener('resize', () => {
      if (this.isDiffMode && this.diffEditorView) {
        this.diffEditorView.layout();
      } else {
        this.editorView.layout();
        this.editorView.render();
      }
    });
  }

  private updateMetrics(): void {
    const buffer = this.editorView.getBuffer();
    const lenEl = document.getElementById('stat-length');
    const linesEl = document.getElementById('stat-lines');
    if (lenEl) lenEl.textContent = buffer.getLength().toString();
    if (linesEl) linesEl.textContent = buffer.getLineCount().toString();
  }

  private log(message: string): void {
    const entry = document.createElement('div');
    entry.className = 'log-entry';
    const time = new Date().toLocaleTimeString();
    entry.textContent = `[${time}] ${message}`;
    this.logBox.appendChild(entry);
    this.logBox.scrollTop = this.logBox.scrollHeight;
  }
}

window.addEventListener('DOMContentLoaded', () => {
  new PlaygroundApp();
});
