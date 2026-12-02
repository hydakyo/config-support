import { useEffect, useRef, useState } from 'react';
import { diagramEdge, diagramImageBytes, diagramImageSize, diagramUrl, readAssistantDiagram, type DiagramReading } from './assistantDiagram.ts';
import { fetchAssistantApi } from './assistantSession.ts';

export type DiagramDraft = { name: string; image: Blob; reading?: DiagramReading; text?: string };

export async function prepareAssistantDiagram(file: File): Promise<DiagramDraft> {
  if (!file.size || file.size > 6 * 1024 * 1024) throw Error('Chọn ảnh PNG hoặc JPEG có nội dung và tối đa 6 MiB.');
  const dimensions = diagramImageSize(new Uint8Array(await file.arrayBuffer()));
  if (!dimensions?.width || !dimensions.height) throw Error('Chọn ảnh PNG hoặc JPEG hợp lệ.');
  if (Math.max(dimensions.width, dimensions.height) > 8192 || dimensions.width * dimensions.height > 25_000_000) {
    throw Error('Ảnh có kích thước quá lớn. Cắt phần sơ đồ cần đọc rồi chọn lại.');
  }
  const bitmap = await createImageBitmap(file).catch(() => { throw Error('Trình duyệt không mở được ảnh PNG hoặc JPEG này.'); });
  const canvas = document.createElement('canvas');
  try {
    const scale = Math.min(1, diagramEdge / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw Error('Trình duyệt chưa chuẩn bị được ảnh.');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  } finally { bitmap.close(); }
  // Encode just the pixels, leaving metadata from the original file on this device.
  const image = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.94));
  if (!image || image.type !== 'image/jpeg' || image.size > diagramImageBytes) {
    throw Error('Ảnh sau khi chuẩn bị vượt giới hạn. Cắt phần sơ đồ cần đọc rồi chọn lại.');
  }
  return { name: file.name, image };
}

export async function readDiagramWithDeepSeek(image: Blob) {
  const response = await fetchAssistantApi(diagramUrl, { method: 'POST', body: image, signal: AbortSignal.timeout(50_000) });
  const value = await response.json() as { reading?: unknown } | null;
  const reading = readAssistantDiagram(value?.reading);
  if (!reading) throw Error('Kết quả đọc ảnh chưa đúng định dạng. Hãy thử lại.');
  return reading;
}

export function AssistantDiagramPreview({ draft, busy, onRemove }: { draft: DiagramDraft; busy: boolean; onRemove: () => void }) {
  const [url, setUrl] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const preview = URL.createObjectURL(draft.image);
    setUrl(preview);
    return () => URL.revokeObjectURL(preview);
  }, [draft.image]);
  const reading = draft.reading;
  return <div className="assistant-diagram" aria-label="Ảnh sơ đồ đính kèm">
    <div className="assistant-diagram-heading">
      {url && <button type="button" className="assistant-diagram-thumb" onClick={() => dialog.current?.showModal()} aria-label="Xem ảnh sơ đồ">
        <img src={url} alt="" />
      </button>}
      <div className="assistant-diagram-caption">
        <strong title={draft.name}>{draft.name}</strong>
        <p role="status">{reading
          ? reading.records.length ? `Đã đọc ${reading.records.length} mục. Đối chiếu và chỉnh nội dung trong ô chat trước khi tạo CLI.`
            : 'Chưa tìm thấy dữ kiện topology. Chọn ảnh khác hoặc quay về nhập yêu cầu.'
          : 'Khi bấm Đọc ảnh, ảnh này sẽ được gửi đến DeepSeek. Dùng ảnh được phép chia sẻ.'}</p>
      </div>
      <button type="button" className="text-button" disabled={busy} onClick={onRemove}>Gỡ ảnh</button>
    </div>
    {reading?.unclear.length ? <details className="assistant-diagram-notes" open>
      <summary>{reading.unclear.length} mục cần đối chiếu</summary>
      <ul>{reading.unclear.map((note, index) => <li key={index}>{note}</li>)}</ul>
    </details> : null}
    <dialog ref={dialog} className="assistant-diagram-dialog" aria-label="Ảnh sơ đồ đầy đủ">
      <div><strong>{draft.name}</strong><button type="button" className="button secondary" onClick={() => dialog.current?.close()}>Đóng</button></div>
      {url && <img src={url} alt="Sơ đồ mạng gửi để đọc" />}
    </dialog>
  </div>;
}
