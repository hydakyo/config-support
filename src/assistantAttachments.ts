import { planningTableText } from './assistantPlanningTable.ts';
import { strFromU8, unzipSync } from 'fflate';

export interface AssistantAttachment { name: string; text: string; sha256?: string }
const maxFile = 2 * 1024 * 1024;
const maxText = 512 * 1024;

function readXml(bytes: Uint8Array | undefined) {
  if (!bytes) throw new Error('Tệp Office thiếu thành phần XML cần đọc.');
  const value = strFromU8(bytes);
  if (/<!DOCTYPE|<!ENTITY/i.test(value)) throw new Error('Tài liệu chứa XML ngoài định dạng hỗ trợ.');
  const doc = new DOMParser().parseFromString(value, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('XML của tệp Office chưa hợp lệ.');
  return doc;
}
function elements(root: Element | Document, name: string) {
  return Array.from(root.getElementsByTagNameNS('*', name));
}
function textRuns(root: Element) { return elements(root, 't').map(node => node.textContent ?? '').join(''); }

function paragraphText(paragraph: Element) {
  return Array.from(paragraph.getElementsByTagNameNS('*', '*')).map(node => {
    if (node.localName === 't') return node.textContent ?? '';
    if (node.localName === 'tab') return '\t';
    if (node.localName === 'br' || node.localName === 'cr') return '\n';
    return '';
  }).join('');
}
function officeText(bytes: Uint8Array, extension: string) {
  let size = 0;
  const archive = unzipSync(bytes, {
    filter(entry) {
      const wanted = extension === 'docx'
        ? entry.name === 'word/document.xml'
        : /^(?:xl\/(?:sharedStrings|workbook)\.xml|xl\/_rels\/workbook\.xml\.rels|xl\/worksheets\/sheet\d+\.xml)$/.test(entry.name);
      if (wanted && (size += entry.originalSize) > 4 * maxFile) throw new Error('XML sau giải nén vượt 8 MiB.');
      return wanted;
    }
  });
  if (extension === 'docx') {
    const doc = readXml(archive['word/document.xml']);
    if (['drawing', 'pict', 'object', 'altChunk', 'del', 'ins', 'sdt', 'fldChar', 'fldSimple'].some(tag => elements(doc, tag).length))
      throw new Error('LLD có đối tượng nhúng, hình vẽ, trường động hoặc thay đổi chưa chấp nhận. Đính kèm bảng mapping dạng văn bản để xác định đủ hai đầu link.');
    const body = elements(doc, 'body')[0];
    if (!body) throw new Error('Không tìm thấy nội dung LLD.');
    return Array.from(body.children).flatMap(node => {
      if (node.localName === 'sectPr') return [];
      if (node.localName === 'p') return [paragraphText(node)];
      if (node.localName === 'tbl') return elements(node, 'tr').map(row => Array.from(row.children)
        .filter(cell => cell.localName === 'tc').map(cell => elements(cell, 'p').map(paragraphText).join(' ')).join('\t'));
      throw new Error('LLD có khối nội dung ngoài phạm vi đọc. Dùng bảng mapping hoặc văn bản thuần.');
    }).join('\n');
  }
  const shared = archive['xl/sharedStrings.xml'] ? elements(readXml(archive['xl/sharedStrings.xml']), 'si').map(textRuns) : [];
  const workbook = readXml(archive['xl/workbook.xml']);
  const relationships = elements(readXml(archive['xl/_rels/workbook.xml.rels']), 'Relationship');
  const output: string[] = [];
  for (const sheet of elements(workbook, 'sheet')) {
    const rel = relationships.find(r => r.getAttribute('Id') === sheet.getAttribute('r:id'));
    const target = rel?.getAttribute('Target') ?? '';
    const part = target.startsWith('/xl/') ? target.slice(1) : 'xl/' + target;
    const doc = readXml(archive[part]);
    if (elements(doc, 'f').length || elements(doc, 'mergeCell').length || elements(doc, 'drawing').length)
      throw new Error('Bảng planning có công thức, ô gộp hoặc hình. Gửi bảng giá trị với mỗi đối tượng trên một dòng.');
    for (const row of elements(doc, 'row')) {
      const cells: string[] = [];
      for (const cell of elements(row, 'c')) {
        const letters = /^([A-Z]+)\d+$/.exec(cell.getAttribute('r') ?? '')?.[1];
        if (!letters) throw new Error('Địa chỉ ô Excel chưa hợp lệ.');
        const index = [...letters].reduce((i, char) => i * 26 + char.charCodeAt(0) - 64, 0) - 1;
        if (index > 32) throw new Error('Bảng planning vượt 33 cột.');
        const type = cell.getAttribute('t') ?? 'n';
        const raw = elements(cell, 'v')[0]?.textContent ?? '';
        if (!['s', 'inlineStr', 'n', 'str'].includes(type)) throw new Error('Planning chứa kiểu ô chưa hỗ trợ.');
        const value = type === 's' ? shared[Number(raw)] : type === 'inlineStr' ? textRuns(cell) : raw;
        if (value === undefined || /[\t\r\n]/.test(value)) throw new Error('Giá trị planning không hợp lệ hoặc chứa nhiều dòng trong một ô.');
        cells[index] = value;
      }
      if (cells.some(Boolean)) output.push(cells.join('\t').trimEnd());
    }
  }
  return planningTableText(output);
}

export async function readAssistantAttachment(file: File): Promise<AssistantAttachment> {
  if (!file.size || file.size > maxFile) throw new Error('Mỗi tệp phải có nội dung và tối đa 2 MiB.');
  const extension = file.name.split('.').at(-1)?.toLowerCase() ?? '';
  if (!['txt', 'conf', 'cfg', 'cli', 'log', 'json', 'tsv', 'md', 'xlsx', 'docx'].includes(extension)) throw new Error('Dùng TXT, CONF, CFG, CLI, LOG, JSON, TSV, MD, XLSX hoặc DOCX.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const value = ['docx', 'xlsx'].includes(extension) ? officeText(bytes, extension) : new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (!value.trim() || value.length > maxText || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))
    throw new Error('Nội dung trống, chứa ký tự điều khiển hoặc vượt 512 Ki ký tự.');
  const digest = globalThis.crypto?.subtle && await globalThis.crypto.subtle.digest('SHA-256', bytes);
  const sha256 = digest ? Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('') : undefined;
  const table = ['tsv', 'docx', 'txt', 'md'].includes(extension) && value.includes('\t')
    ? planningTableText(value.split(/\r?\n/)) : undefined;
  // Keep the original indentation and line positions when this is a console capture.
  const text = table && /^Topology(?:\n|$)/i.test(table) ? table.trim() : value;
  return { name: file.name, sha256, text };
}
