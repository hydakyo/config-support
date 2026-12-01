import { useRef, useState, type CSSProperties, type ReactNode } from 'react';

const minShare = 20;
const maxShare = 80;

export default function ResizableWorkspace({ children, defaultShare = 71.4 }: { children: [ReactNode, ReactNode]; defaultShare?: number }) {
  const layout = useRef<HTMLDivElement>(null);
  const [share, setShare] = useState(defaultShare);
  const [dragging, setDragging] = useState(false);

  function resize(value: number) {
    setShare(Math.min(maxShare, Math.max(minShare, value)));
  }

  return <div ref={layout} className={`layout${dragging ? ' layout--resizing' : ''}`}
    style={{ '--form-share': `${share}fr`, '--preview-share': `${100 - share}fr` } as CSSProperties}>
    {children[0]}
    <div className="layout-divider" role="separator" tabIndex={0} aria-orientation="vertical"
      aria-label="Độ rộng phần cấu hình" aria-controls="workspace-form"
      aria-valuemin={minShare} aria-valuemax={maxShare} aria-valuenow={Math.round(share)}
      aria-valuetext={`Cấu hình ${Math.round(share)}%, CLI ${100 - Math.round(share)}%`}
      title="Kéo hoặc dùng phím ← → để đổi độ rộng. Nhấp đúp để về mặc định."
      onDoubleClick={() => setShare(defaultShare)}
      onKeyDown={(event) => {
        switch (event.key) {
          case 'ArrowLeft': resize(share - 2); break;
          case 'ArrowRight': resize(share + 2); break;
          case 'Home': setShare(minShare); break;
          case 'End': setShare(maxShare); break;
          case 'Enter': setShare(defaultShare); break;
          default: return;
        }
        event.preventDefault();
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        setDragging(true);
      }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId) || !layout.current) return;
        const bounds = layout.current.getBoundingClientRect();
        const dividerWidth = event.currentTarget.getBoundingClientRect().width;
        resize((event.clientX - bounds.left - dividerWidth / 2) / (bounds.width - dividerWidth) * 100);
      }}
      onPointerUp={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        setDragging(false);
      }}
      onLostPointerCapture={() => setDragging(false)}>
      <span aria-hidden="true" />
    </div>
    {children[1]}
  </div>;
}
