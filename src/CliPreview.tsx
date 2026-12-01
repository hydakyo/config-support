import { useMemo, useRef, type ClipboardEvent } from 'react';
import CopyText, { selectCodeWithShortcut } from './CopyText';
import type { PreviewBlock } from './model';

export type CliPreviewFile = PreviewBlock & { exportable: boolean };

function CliCommands({ cli, name, step, copyDisabled }: { cli: string; name: string; step?: number; copyDisabled?: boolean }) {
  const content = useRef<HTMLPreElement>(null);
  const display = useMemo(() => {
    if (cli.length > 64_000) return cli;
    const tokens = cli.split(/^([ \t]*(?:config(?:ure)?|interface|edit|set|unset|no|delete|next|end|exit|commit|vlan|system-view|undo|return))\b/gm);
    return tokens.map((token, i) => i % 2 ? <span key={i} className="cli-keyword">{token}</span> : token);
  }, [cli]);

  function copyFullSelection(event: ClipboardEvent<HTMLPreElement>) {
    const source = event.currentTarget;
    const selection = window.getSelection();
    if (selection?.rangeCount !== 1) return;
    const range = selection.getRangeAt(0);
    if (range.startContainer === source && range.startOffset === 0 &&
      range.endContainer === source && range.endOffset === source.childNodes.length) {
      // Browser text selection can drop the final newline of a preformatted block.
      event.clipboardData.setData('text/plain', cli);
      event.preventDefault();
    }
  }

  return <div className="cli-commands">
    <div className="cli-copy-bar">
      <code className="cli-filename">{name}</code>
      <CopyText text={cli} label={step ? `Sao chép bước ${step}` : 'Sao chép CLI'} content={content} disabled={copyDisabled} />
    </div>
    <pre ref={content} tabIndex={0} aria-label={`CLI ${name}${step ? ` · Bước ${step}` : ''}`}
      onKeyDown={selectCodeWithShortcut} onCopy={copyFullSelection}><code>{display}</code></pre>
  </div>;
}

export default function CliPreview({ configs, file, showExportStatus, selectFile, copyDisabled = false }: {
  configs: CliPreviewFile[];
  file: string;
  showExportStatus: boolean;
  selectFile: (file: string) => void;
  copyDisabled?: boolean;
}) {
  const visible = file ? configs.filter((config) => config.file === file) : configs;
  const unavailable = Boolean(file && !visible.length);

  return <>
    {(configs.length > 1 || file) && <div className="preview-file-picker">
      <label htmlFor="preview-cli-file">Phần cấu hình</label>
      <select id="preview-cli-file" value={file} onChange={(event) => selectFile(event.target.value)}>
        <option value="">Tất cả</option>
        {configs.map((config) => <option key={config.file} value={config.file}>{config.title}</option>)}
        {unavailable && <option value={file}>{file} · Đang chờ</option>}
      </select>
    </div>}
    {visible.map(({ file: name, title, cli, detail, steps, exportable }) => (
      <section className="cli-block" aria-label={name} data-cli-file={name} key={name}>
        <div className="cli-block-heading">
          <h3>{title === name ? <code>{name}</code> : title}</h3>
          {showExportStatus && !exportable && <span className="cli-preview-status">Chờ xác minh để tải tệp</span>}
        </div>
        {detail && <p className="cli-preview-detail">{detail}</p>}
        {steps?.length ? <ol className="cli-steps">
            {steps.map((chunk, index) => <li key={chunk.title} data-cli-step={index + 1}>
            <h4>Bước {index + 1} · {chunk.title}</h4>
            {chunk.detail && <p className="cli-preview-detail">{chunk.detail}</p>}
            <CliCommands cli={chunk.cli} name={name} step={index + 1} copyDisabled={copyDisabled} />
          </li>)}
        </ol> : <CliCommands cli={cli} name={name} copyDisabled={copyDisabled} />}
      </section>
    ))}
  </>;
}
