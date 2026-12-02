import { fortiConsolePrompt, fortiosStatements } from './fortiShowParser.ts';

export const networkVerificationMaxLength = 384_000;

export async function networkVerificationRevision(host: string, topology: string, cli: string) {
  const bytes = new TextEncoder().encode(JSON.stringify([host, topology, cli]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map(value => value.toString(16).padStart(2, '0')).join('');
}

type Section = { prompt: string; command: string; body: string[] };

export function readVerificationCapture(text: string, host: string, commands: readonly string[], allowEmpty: readonly string[] = []) {
  if (text.length > networkVerificationMaxLength || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028\u2029]|\p{Cf}|--\s*more\s*--/iu.test(text.trimStart())) {
    throw Error('Dán nhóm lệnh trong giới hạn, bỏ lọc phân trang và ký tự điều khiển của terminal.');
  }
  const lines = fortiosStatements(text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'));
  if (!lines) throw Error('Kết quả còn một giá trị CLI bị cắt giữa chừng.');
  const sections: Section[] = [];
  let current: Section | undefined;
  let closingPrompt: string | undefined;
  for (const line of lines) {
    const statement = line.trim();
    if (!statement) continue;
    const prompt = fortiConsolePrompt.exec(statement);
    if (prompt) {
      const roles = [...(prompt[2] ?? '').matchAll(/\(([^)]+)\)/g)].map(match => match[1].toLowerCase());
      if (prompt[1]?.toLowerCase() !== host.toLowerCase() || prompt[4] !== '#' || roles.some(role => role !== 'root' && role !== 'primary')) {
        throw Error(`Dán kết quả từ cùng console ${host}, trong phạm vi root.`);
      }
      const command = prompt[5].trim().toLowerCase().replace(/[ \t]+/g, ' ');
      if (!command) {
        closingPrompt = statement;
        current = undefined;
      } else {
        if (command !== commands[sections.length]) throw Error(`Dán nguyên nhóm lệnh theo thứ tự. Đang chờ ${commands[sections.length] ?? 'prompt cuối'}.`);
        closingPrompt = undefined;
        current = { prompt: statement, command, body: [] };
        sections.push(current);
      }
    } else {
      if (!current || /^(?:command (?:fail(?:ed)?|parse error)\b|unknown action\b|permission denied\b|access denied\b|return code -?\d|entry is not found\b)/i.test(statement)) {
        throw Error(`Chưa đọc được ${current?.command ?? commands[0]} từ console ${host}.`);
      }
      current.body.push(statement);
    }
  }
  if (sections.length !== commands.length || !closingPrompt || sections.some(section => !section.body.length && !allowEmpty.includes(section.command))) {
    throw Error('Cần đủ kết quả từng lệnh và prompt cuối để xác nhận transcript đã kết thúc.');
  }
  return { sections, closingPrompt };
}

export interface FortiReadbackNode {
  fields: Map<string, string>;
  tables: Map<string, FortiReadbackNode>;
  entries: Map<string, FortiReadbackNode>;
}

function node(): FortiReadbackNode { return { fields: new Map(), tables: new Map(), entries: new Map() }; }

function identifier(value: string) { return value.replace(/^(?:"([^"\r\n]+)"|'([^'\r\n]+)')$/, '$1$2'); }

export function readVerificationConfig(lines: readonly string[], mergeTables = false) {
  const root = node();
  const frames: { kind: 'root' | 'config' | 'edit'; node: FortiReadbackNode }[] = [{ kind: 'root', node: root }];
  const invalid = () => { throw Error('Khối cấu hình không đầy đủ hoặc có đối tượng, trường bị lặp.'); };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const parent = frames.at(-1)!;
    const config = /^config (\S+(?: \S+)*)$/.exec(line);
    const edit = /^edit (.+)$/.exec(line);
    const assignment = /^(?:set (\S+)\s+([\s\S]+)|unset (\S+))$/.exec(line);
    if (config) {
      const name = config[1].toLowerCase();
      const previous = parent.node.tables.get(name);
      if (previous && !(mergeTables && parent.kind === 'root')) invalid();
      const table = previous ?? node();
      parent.node.tables.set(name, table);
      frames.push({ kind: 'config', node: table });
    } else if (edit && parent.kind === 'config') {
      const name = identifier(edit[1]);
      if (!name || parent.node.entries.has(name)) invalid();
      const entry = node();
      parent.node.entries.set(name, entry);
      frames.push({ kind: 'edit', node: entry });
    } else if (assignment && parent.kind !== 'root') {
      const property = (assignment[1] ?? assignment[3]).toLowerCase();
      if (parent.node.fields.has(property)) invalid();
      parent.node.fields.set(property, assignment[2] ?? '');
    } else if ((line === 'end' && parent.kind === 'config') || (line === 'next' && parent.kind === 'edit')) frames.pop();
    else invalid();
  }
  if (frames.length !== 1 || !root.tables.size) invalid();
  return root.tables;
}
