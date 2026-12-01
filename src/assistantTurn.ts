import type { AssistantRole } from './assistantContract.ts';

export const assistantTurnLimits = {
  bodyBytes: 64 * 1024,
  textLength: 36 * 1024,
  messageLength: 8_000,
  messages: 20,
} as const;

type TurnMessage = { role: AssistantRole; content: string };

export function encodeAssistantTurn(messages: readonly TurnMessage[], context: unknown) {
  const latest = messages.at(-1);
  if (!latest || latest.role !== 'user' || !latest.content.trim()) throw new Error('Hãy nhập yêu cầu cần cấu hình.');
  if (latest.content.length > assistantTurnLimits.messageLength) throw new Error('Tin nhắn vượt 8.000 ký tự. Hãy chia yêu cầu thành nhiều lượt.');
  if (JSON.stringify(context).length > assistantTurnLimits.textLength) throw new Error('Thiết kế vượt dung lượng một lượt chat. Hãy chia thành các nhóm thiết bị nhỏ hơn.');
  const selected = messages.slice(-assistantTurnLimits.messages).map(({ role, content }) => ({ role, content }));
  const encoder = new TextEncoder();
  while (selected.length) {
    const body = JSON.stringify({ messages: selected, context });
    if (selected[0].role === 'user' && selected.every(({ content }) => content.length <= assistantTurnLimits.messageLength) &&
      selected.reduce((length, message) => length + message.content.length, 0) <= assistantTurnLimits.textLength &&
      encoder.encode(body).byteLength <= assistantTurnLimits.bodyBytes) return body;
    selected.shift();
  }
  throw new Error('Yêu cầu cùng thiết kế vượt dung lượng một lượt chat. Hãy rút gọn yêu cầu hoặc chia nhóm thiết bị.');
}
