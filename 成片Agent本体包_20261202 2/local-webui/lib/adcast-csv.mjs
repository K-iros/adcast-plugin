// CSV → 视频链接。支持带引号字段、UTF-8 BOM、常见表头（url/链接/视频url），否则扫描首个 http(s)。
export const CSV_LINK_LIMIT = 200;

const URL_HEADER_RE = /^(url|link|video_url|video|视频url|视频链接|链接|分享链接|share_url|地址)$/iu;
const URL_RE = /https?:\/\/[^\s"'<>]+/iu;

export function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const source = String(text ?? '').replace(/^﻿/u, '');
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\r') {
      if (source[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((value) => String(value || '').trim()));
}

function cleanUrl(value) {
  const text = String(value || '').trim();
  const match = text.match(URL_RE);
  if (!match) return '';
  let url = match[0].replace(/[),.;，。；）\]}]+$/u, '');
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

export function parseLinks(text, { limit = CSV_LINK_LIMIT } = {}) {
  const rows = parseCsvRows(text);
  const warnings = [];
  if (!rows.length) return { urls: [], warnings: ['CSV 是空的'], total: 0, truncated: false };

  let column = -1;
  let start = 0;
  const headerIndex = rows[0].findIndex((value) => URL_HEADER_RE.test(String(value || '').trim()));
  if (headerIndex >= 0) {
    column = headerIndex;
    start = 1;
  }

  const seen = new Set();
  const urls = [];
  let truncated = false;
  for (let rowIndex = start; rowIndex < rows.length; rowIndex += 1) {
    const cells = rows[rowIndex];
    let found = '';
    if (column >= 0) {
      found = cleanUrl(cells[column]);
    } else {
      for (const cell of cells) {
        found = cleanUrl(cell);
        if (found) break;
      }
    }
    if (!found) {
      if (cells.join(',').trim()) warnings.push(`第 ${rowIndex + 1} 行没有可识别的链接`);
      continue;
    }
    if (seen.has(found)) {
      warnings.push(`第 ${rowIndex + 1} 行链接重复，已跳过`);
      continue;
    }
    if (urls.length >= limit) {
      truncated = true;
      break;
    }
    seen.add(found);
    urls.push({ url: found, row: rowIndex + 1 });
  }
  if (truncated) warnings.push(`单批最多导入 ${limit} 条链接，其余已忽略`);
  return { urls, warnings, total: urls.length, truncated };
}
