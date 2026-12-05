/**
 * Mythic Editor - Playground & Interactive View Host
 */

import { PieceTreeTextBuffer } from '../core/buffer/PieceTreeTextBuffer';
import { Position } from '../core/model/Position';
import { EditorView } from '../view/EditorView';
import { WebGL2Backend, type WebGL2Telemetry } from '../view/webgl2';
import { TreeSitterHighlighter } from '../syntax/TreeSitterHighlighter';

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
  private highlighter: TreeSitterHighlighter | null = null;
  private logBox: HTMLElement;
  private mountEl: HTMLElement;
  private preferredRenderer: 'dom' | 'webgl2' = WebGL2Backend.isSupported() ? 'webgl2' : 'dom';
  private statsAbortController: AbortController | null = null;

  constructor() {
    this.mountEl = document.getElementById('editor-mount')!;
    this.logBox = document.getElementById('log-box')!;

    this.initEditor(SAMPLES.basic, 'typescript');
    this.bindEvents();
    const rendererBtn = document.getElementById('btn-renderer') as HTMLButtonElement | null;
    if (rendererBtn && this.preferredRenderer === 'webgl2') {
      rendererBtn.textContent = '🚀 Renderer: WebGL2';
    }
    this.log('Interactive Editor View mounted successfully.');
  }

  private async initEditor(text: string, language: string = 'typescript'): Promise<void> {
    this.mountEl.innerHTML = '';
    const buffer = new PieceTreeTextBuffer(text, '\n');
    this.editorView = new EditorView(this.mountEl, buffer, {
      languageId: language,
      renderer: this.preferredRenderer,
      onWebGL2Telemetry: (t) => this.updateWebGL2Hud(t),
    });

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
    this.statsAbortController?.abort();
    this.statsAbortController = new AbortController();
    window.addEventListener('mouseup', updateStats, { signal: this.statsAbortController.signal });
    window.addEventListener('keyup', updateStats, { signal: this.statsAbortController.signal });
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

  private updateWebGL2Hud(t: WebGL2Telemetry): void {
    const statusEl = document.getElementById('webgl2-status');
    const fpsEl = document.getElementById('webgl2-fps');
    const drawsEl = document.getElementById('webgl2-draws');
    const atlasEl = document.getElementById('webgl2-atlas');

    if (statusEl) {
      if (this.preferredRenderer === 'dom') {
        statusEl.textContent = 'DOM Mode';
        statusEl.style.color = '#94a3b8';
      } else if (t.status === 'ready') {
        statusEl.textContent = 'WebGL2 Active';
        statusEl.style.color = '#34d399';
      } else if (t.status === 'unsupported') {
        statusEl.textContent = 'Unsupported';
        statusEl.style.color = '#f87171';
      } else {
        statusEl.textContent = t.status;
        statusEl.style.color = '#fbbf24';
      }
    }
    if (fpsEl) fpsEl.textContent = t.status === 'ready' ? `${t.fps} fps / ${t.frameTimeMs}ms` : '-';
    if (drawsEl) {
      drawsEl.textContent =
        t.status === 'ready'
          ? `${t.drawCalls}c / ${t.uploadedBytes}B (${t.glyphInstances}g)`
          : '-';
    }
    if (atlasEl) {
      atlasEl.textContent = t.status === 'ready' ? `${t.atlasGlyphs} glyphs (${t.atlasOccupancy}%)` : '-';
    }
  }

  private bindEvents(): void {
    const rendererBtn = document.getElementById('btn-renderer') as HTMLButtonElement | null;
    rendererBtn?.addEventListener('click', async () => {
      const nextMode = this.preferredRenderer === 'dom' ? 'webgl2' : 'dom';
      if (nextMode === 'webgl2') {
        rendererBtn.textContent = '⏳ Init WebGL2...';
        const ok = await this.editorView.setRenderer('webgl2');
        if (ok) {
          this.preferredRenderer = 'webgl2';
          rendererBtn.textContent = '🚀 Renderer: WebGL2';
          this.log('Switched to WebGL2 renderer!');
        } else {
          this.preferredRenderer = 'dom';
          rendererBtn.textContent = '⚡ Renderer: DOM';
          this.log('WebGL2 unavailable in this browser — stayed on DOM renderer.');
        }
      } else {
        await this.editorView.setRenderer('dom');
        this.preferredRenderer = 'dom';
        rendererBtn.textContent = '⚡ Renderer: DOM';
        this.updateWebGL2Hud({
          status: 'uninitialized',
          fps: 0,
          frameTimeMs: 0,
          drawCalls: 0,
          uploadedBytes: 0,
          rectInstances: 0,
          glyphInstances: 0,
          atlasGlyphs: 0,
          atlasOccupancy: 0,
        });
        this.log('Switched back to DOM renderer.');
      }
    });

    document.getElementById('btn-stress-100k')?.addEventListener('click', async () => {
      const t0 = performance.now();
      const lines: string[] = [];
      for (let i = 1; i <= 100000; i++) {
        lines.push(`const item_${i} = computeHash(${i}, "mythic-webgl2-${i % 97}"); // line ${i}`);
      }
      const bigText = lines.join('\n');
      await this.initEditor(bigText, 'typescript');
      const dt = (performance.now() - t0).toFixed(1);
      this.log(`Loaded 100,000 lines (${bigText.length.toLocaleString()} chars) in ${dt}ms! Scroll away!`);
    });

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
      this.editorView.layout();
      this.editorView.render();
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
