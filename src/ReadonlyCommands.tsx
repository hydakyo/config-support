import { useRef } from 'react';
import CopyText, { selectCodeWithShortcut } from './CopyText';

export default function ReadonlyCommands({ commands, label = 'Lệnh show chỉ đọc' }: { commands: readonly string[]; label?: string }) {
  const content = useRef<HTMLPreElement>(null);
  const text = commands.join('\n');
  return <div className="readonly-commands">
    <pre ref={content} className="discovery-commands" tabIndex={0} aria-label={label} onKeyDown={selectCodeWithShortcut}>
      <code>{text}</code>
    </pre>
    <CopyText text={text} label={label === 'Lệnh show chỉ đọc' ? 'Sao chép lệnh kiểm tra' : `Sao chép ${label.toLowerCase()}`} content={content} />
  </div>;
}
