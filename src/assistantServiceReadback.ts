// Only the flat FortiOS tables emitted by the branch interface and policy
// renderers enter this check. Preserve table/object boundaries and refuse duplicate
// assignments, including a second set with an otherwise plausible value.
export function readBranchCli(text: string) {
  const tables = new Map<string, Map<string, Map<string, string>>>();
  let table: Map<string, Map<string, string>> | undefined;
  let object: Map<string, string> | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (!table && line.startsWith('config ')) {
      const name = line.slice(7);
      table = tables.get(name) ?? new Map();
      tables.set(name, table);
    } else if (table && !object && line.startsWith('edit ')) {
      const name = line.slice(5).replace(/^"([^"]+)"$/, '$1');
      if (table.has(name)) throw Error('CLI chi nhánh lặp đối tượng ' + name + '.');
      object = new Map();
      table.set(name, object);
    } else if (object && /^set \S+ .+/.test(line)) {
      const [, key, value] = /^set (\S+) (.+)$/.exec(line)!;
      if (object.has(key)) throw Error('CLI chi nhánh gán lặp trường ' + key + '.');
      object.set(key, value);
    } else if (object && line === 'next') object = undefined;
    else if (table && !object && line === 'end') table = undefined;
    else throw Error('Không đọc được đầy đủ khối CLI interface/policy trong gói chi nhánh.');
  }
  if (table || object) throw Error('Khối CLI interface/policy chưa hoàn chỉnh.');
  return tables;
}

export function requireBranchFields(tables: ReturnType<typeof readBranchCli>, table: string, object: string, fields: Record<string,string>) {
  const values = tables.get(table)?.get(object);
  for (const [key, wanted] of Object.entries(fields)) {
    if (values?.get(key) !== wanted) throw Error('CLI xuất chưa khớp planning tại ' + table + ' / ' + object + ' / ' + key + '.');
  }
}
