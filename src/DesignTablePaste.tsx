import { useState, type ReactNode } from 'react';
import type { BatchIssue } from './fortiNetworkImport';
import { useInterfaceEntry, type InterfaceEditor } from './interfaceEntrySession';

export default function DesignTablePaste({ editor, id, label, summary = 'Dán dữ liệu có sẵn', hint, placeholder, issues = [] }: {
  editor: Extract<InterfaceEditor, 'switch-table' | 'fortigate-table' | 'san-alias-table'>;
  id: string;
  label: string;
  summary?: string;
  hint: ReactNode;
  placeholder?: string;
  issues?: readonly BatchIssue[];
}) {
  const [text, setText] = useInterfaceEntry(editor, () => '');
  const [resume] = useState(() => Boolean(text.trim()));
  return <details className="catalog switch-form" open={resume || undefined}>
    <summary>{summary}</summary>
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <textarea id={id} className="cli-editor" rows={5} spellCheck={false} value={text} placeholder={placeholder}
        aria-invalid={issues.length > 0 || undefined} aria-describedby={`${id}-hint ${id}-status`}
        onChange={(event) => setText(event.target.value)} />
      <p id={`${id}-hint`} className="field-hint">{hint} Xem trước CLI tự cập nhật khi bảng hợp lệ.</p>
      <div id={`${id}-status`} aria-live="polite">
        {issues.length > 0 && <ul className="field-errors">{issues.map(({ line, message }, index) =>
          <li key={index}>{line ? `Dòng ${line} · ` : ''}{message}</li>)}</ul>}
      </div>
    </div>
  </details>;
}
