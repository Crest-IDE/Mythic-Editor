/**
 * Mythic Editor - Safe Lightweight Markdown Renderer for Suggest Details
 *
 * Renders fenced code blocks, headings, lists, paragraphs, inline code,
 * bold/italic, and http(s) links using pure DOM nodes (no innerHTML).
 */

function isSafeUrl(url: string): boolean {
  try {
    const parsed = new URL(url, 'https://invalid.local');
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function appendInlineMarkdown(parent: HTMLElement, text: string): void {
  const tokenRegex = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[([^\]]+)\]\(([^)\s]+)\))/g;
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > cursor) {
      parent.appendChild(document.createTextNode(text.slice(cursor, match.index)));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      const code = document.createElement('code');
      code.textContent = token.slice(1, -1);
      parent.appendChild(code);
    } else if (token.startsWith('**') && token.endsWith('**')) {
      const strong = document.createElement('strong');
      strong.textContent = token.slice(2, -2);
      parent.appendChild(strong);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      const em = document.createElement('em');
      em.textContent = token.slice(1, -1);
      parent.appendChild(em);
    } else if (match[2] !== undefined && match[3] !== undefined) {
      if (isSafeUrl(match[3])) {
        const anchor = document.createElement('a');
        anchor.href = match[3];
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        anchor.textContent = match[2];
        parent.appendChild(anchor);
      } else {
        parent.appendChild(document.createTextNode(match[2]));
      }
    }
    cursor = match.index + token.length;
  }

  if (cursor < text.length) {
    parent.appendChild(document.createTextNode(text.slice(cursor)));
  }
}

export function renderMarkdownToElement(container: HTMLElement, markdown: string): void {
  while (container.firstChild) {
    container.removeChild(container.firstChild);
  }

  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  let paragraphLines: string[] = [];

  const flushParagraph = () => {
    if (paragraphLines.length === 0) {
      return;
    }
    const p = document.createElement('p');
    appendInlineMarkdown(p, paragraphLines.join(' '));
    container.appendChild(p);
    paragraphLines = [];
  };

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (line.trimStart().startsWith('```')) {
      flushParagraph();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) {
        i++;
      }
      const pre = document.createElement('pre');
      pre.className = 'mythic-suggest-md-codeblock';
      const code = document.createElement('code');
      code.textContent = codeLines.join('\n');
      pre.appendChild(code);
      container.appendChild(pre);
      continue;
    }

    // Blank line
    if (line.trim() === '') {
      flushParagraph();
      i++;
      continue;
    }

    // Heading
    const headingMatch = line.match(/^(#{1,4})\s+(.*)$/);
    if (headingMatch) {
      flushParagraph();
      const h = document.createElement('div');
      h.className = `mythic-suggest-md-heading mythic-suggest-md-h${headingMatch[1].length}`;
      appendInlineMarkdown(h, headingMatch[2]);
      container.appendChild(h);
      i++;
      continue;
    }

    // Unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      flushParagraph();
      const ul = document.createElement('ul');
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        const li = document.createElement('li');
        appendInlineMarkdown(li, lines[i].replace(/^\s*[-*]\s+/, ''));
        ul.appendChild(li);
        i++;
      }
      container.appendChild(ul);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      flushParagraph();
      const ol = document.createElement('ol');
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const li = document.createElement('li');
        appendInlineMarkdown(li, lines[i].replace(/^\s*\d+\.\s+/, ''));
        ol.appendChild(li);
        i++;
      }
      container.appendChild(ol);
      continue;
    }

    paragraphLines.push(line.trim());
    i++;
  }

  flushParagraph();
}
