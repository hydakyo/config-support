import { useState, type KeyboardEvent, type RefObject } from 'react';

function selectText(element: HTMLElement) {
  const selection = window.getSelection();
  if (!selection) return false;
  element.focus({ preventScroll: true });
  selection.selectAllChildren(element);
  return true;
}

function copySelection(source: HTMLPreElement, text: string) {
  let suppliedText = false;
  function onCopy(event: ClipboardEvent) {
    if (!event.clipboardData) return;
    event.clipboardData.setData('text/plain', text);
    event.preventDefault();
    suppliedText = true;
  }
  source.addEventListener('copy', onCopy);
  try {
    return document.execCommand('copy') && suppliedText;
  } catch {
    return false;
  } finally {
    source.removeEventListener('copy', onCopy);
  }
}

export function selectCodeWithShortcut(event: KeyboardEvent<HTMLPreElement>) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a' && selectText(event.currentTarget)) {
    event.preventDefault();
  }
}

export default function CopyText({ text, label, content, disabled = false }: {
  text: string;
  label: string;
  content: RefObject<HTMLPreElement | null>;
  disabled?: boolean;
}) {
  const [feedback, setFeedback] = useState<{ text: string; message: string }>();

  async function copy(button: HTMLButtonElement) {
    const source = content.current;
    setFeedback(undefined);
    try {
      if (!navigator.clipboard?.writeText) throw new Error();
      await navigator.clipboard.writeText(text);
      setFeedback({ text, message: 'Đã sao chép.' });
    } catch {
      if (!source || content.current !== source || source.textContent !== text) return;
      const selected = selectText(source);
      if (selected && copySelection(source, text)) {
        window.getSelection()?.removeAllRanges();
        button.focus({ preventScroll: true });
        setFeedback({ text, message: 'Đã sao chép.' });
        return;
      }
      setFeedback({ text, message: selected
        ? 'Đã chọn nội dung. Dùng Ctrl+C, ⌘C hoặc menu Sao chép.'
        : 'Chọn văn bản rồi dùng lệnh Sao chép của trình duyệt.' });
    }
  }

  return <div className="copy-text">
    <button type="button" className="button secondary" disabled={disabled}
      aria-label={disabled ? `${label} · Còn lỗi kiểm tra` : label}
      onClick={(event) => void copy(event.currentTarget)}>{label}</button>
    <span role="status">{feedback?.text === text ? feedback.message : ''}</span>
  </div>;
}
