export function escapeHtml(value = '') {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function inline(text) {
  // Inline code is extracted first so nothing inside it gets re-formatted.
  const codeSpans = [];
  let out = text.replace(/`([^`\n]+)`/g, (_, code) => {
    codeSpans.push(`<code>${code}</code>`);
    return `@@CODE${codeSpans.length - 1}@@`;
  });

  out = out
    .replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, '<img src="$2" alt="$1" loading="lazy" />')
    .replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, '<a href="$2" target="_blank" rel="noreferrer noopener">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noreferrer noopener">$2</a>')
    .replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>');

  return out.replace(/@@CODE(\d+)@@/g, (_, index) => codeSpans[Number(index)]);
}

function renderTableRow(line, cellTag) {
  const cells = line.trim().replace(/^\||\|$/g, '').split('|');
  return `<tr>${cells.map((cell) => `<${cellTag}>${inline(cell.trim())}</${cellTag}>`).join('')}</tr>`;
}

const DIVIDER_ROW = /^\s*\|?[\s:|-]+\|[\s:|-]*$/;

/**
 * Renders a useful subset of Markdown. Written for streaming: an unterminated
 * fence just closes itself, so a half-written code block still displays.
 */
export function renderMarkdown(markdown = '') {
  const source = escapeHtml(markdown).split('\n');
  const parts = [];
  let index = 0;

  const listStack = [];
  function closeLists(toDepth = 0) {
    while (listStack.length > toDepth) parts.push(listStack.pop() === 'ol' ? '</ol>' : '</ul>');
  }

  while (index < source.length) {
    const line = source[index];

    // Fenced code
    const fence = line.match(/^\s*```+\s*([\w+-]*)\s*$/);
    if (fence) {
      closeLists();
      const language = fence[1] || '';
      const body = [];
      index += 1;
      while (index < source.length && !/^\s*```+\s*$/.test(source[index])) {
        body.push(source[index]);
        index += 1;
      }
      index += 1;
      parts.push(
        `<div class="code-block"${language ? ` data-language="${language}"` : ''}>` +
          `<button class="code-copy" type="button" data-copy>Copy</button>` +
          `<pre><code>${body.join('\n')}</code></pre></div>`
      );
      continue;
    }

    if (!line.trim()) {
      closeLists();
      index += 1;
      continue;
    }

    if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(line)) {
      closeLists();
      parts.push('<hr />');
      index += 1;
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      closeLists();
      const level = heading[1].length;
      parts.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      index += 1;
      continue;
    }

    // Table: a header row followed by a |---|---| divider.
    if (line.includes('|') && DIVIDER_ROW.test(source[index + 1] || '')) {
      closeLists();
      const head = renderTableRow(line, 'th');
      index += 2;
      const rows = [];
      while (index < source.length && source[index].includes('|') && source[index].trim()) {
        rows.push(renderTableRow(source[index], 'td'));
        index += 1;
      }
      parts.push(`<div class="table-wrap"><table><thead>${head}</thead><tbody>${rows.join('')}</tbody></table></div>`);
      continue;
    }

    const quote = line.match(/^\s*&gt;\s?(.*)$/);
    if (quote) {
      closeLists();
      const body = [quote[1]];
      index += 1;
      while (index < source.length && /^\s*&gt;\s?/.test(source[index])) {
        body.push(source[index].replace(/^\s*&gt;\s?/, ''));
        index += 1;
      }
      parts.push(`<blockquote>${body.map((entry) => `<p>${inline(entry)}</p>`).join('')}</blockquote>`);
      continue;
    }

    const listItem = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (listItem) {
      const depth = Math.floor(listItem[1].length / 2) + 1;
      const type = /\d/.test(listItem[2]) ? 'ol' : 'ul';
      while (listStack.length > depth) parts.push(listStack.pop() === 'ol' ? '</ol>' : '</ul>');
      if (listStack.length === depth && listStack.at(-1) !== type) {
        parts.push(listStack.pop() === 'ol' ? '</ol>' : '</ul>');
      }
      while (listStack.length < depth) {
        listStack.push(type);
        parts.push(type === 'ol' ? '<ol>' : '<ul>');
      }
      parts.push(`<li>${inline(listItem[3])}</li>`);
      index += 1;
      continue;
    }

    closeLists();
    const paragraph = [line];
    index += 1;
    while (
      index < source.length &&
      source[index].trim() &&
      !/^\s*```/.test(source[index]) &&
      !/^(#{1,6})\s/.test(source[index]) &&
      !/^\s*([-*+]|\d+[.)])\s/.test(source[index]) &&
      !/^\s*&gt;\s?/.test(source[index])
    ) {
      paragraph.push(source[index]);
      index += 1;
    }
    parts.push(`<p>${inline(paragraph.join('\n'))}</p>`);
  }

  closeLists();
  return parts.join('');
}
