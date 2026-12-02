import type { AssistantEditQuotes, AssistantPlan } from './assistantContract.ts';
import { matchAssistantEvidence } from './assistantEvidence.ts';
import { normalizeRequest } from './assistantIntent.ts';
import { TopologyAmendmentTextError } from './assistantNetwork.ts';
import { formatQuotedEgressEdit } from './assistantNetworkEgress.ts';

type AmendmentPlan = Pick<NonNullable<AssistantPlan['topologyPlan']>, 'evidence' | 'edits'>;

function readQuotedEdit(edit: AssistantEditQuotes) {
  const source = edit.source.trim().normalize('NFC');
  let grounding: ReturnType<typeof matchAssistantEvidence>;
  try {
    grounding = matchAssistantEvidence([source], [edit.action, edit.field, edit.object,
      ...(edit.device === undefined ? [] : [edit.device]), ...(edit.value === undefined ? [] : [edit.value])], true);
  } catch (error) {
    throw new TopologyAmendmentTextError(error instanceof Error ? error.message : 'Cần đối chiếu lại các cụm của thao tác sửa.');
  }
  const residue = normalizeRequest(grounding.remaining[0]).replace(
    /\b(?:cua|tren|tai|o|on|phia|voi|cho|toi|minh|giup|gium|hay|nho ban|nhe|thanh|sang|ve|qua|la|bang|lam|trong)\b/g, '');
  if (/[^\s,.!?:()–—-]/u.test(residue))
    throw new TopologyAmendmentTextError('Còn dữ kiện hoặc điều kiện trong thao tác sửa chưa được đối chiếu.');

  if (edit.value !== undefined) {
    const value = grounding.excerpts.find(span => span.literal === edit.value!.trim().normalize('NFC'))!;
    const action = grounding.excerpts.find(span => span.literal === edit.action.trim().normalize('NFC'))!;
    const before = normalizeRequest(source.slice(0, value.offset));
    const after = normalizeRequest(source.slice(value.offset + value.literal.length));
    // Check whether this is a new value. A previous setting or a named port
    // elsewhere in the sentence must not be used as the destination of the edit.
    const actionEnd = action.offset + action.literal.length;
    const placedValue = /^(?:dat|de|dung|chon|lay|gan|cho)$/.test(normalizeRequest(action.literal)) &&
      actionEnd <= value.offset && /^\s*$/.test(source.slice(actionEnd, value.offset));
    const destination = placedValue || /^(?:sang|thanh|qua|ve|la|bang)\s+/.test(normalizeRequest(value.literal)) ||
      /\b(?:sang|thanh|qua|ve|la|bang)\s+$/.test(before) || /^\s+(?:(?:dung|de)\s+)?lam\b/.test(after);
    if (!destination) throw new TopologyAmendmentTextError('Chưa xác định được giá trị mới trong câu sửa. Nêu giá trị sau “sang”, “thành” hoặc vai trò sau “làm”.');
  }
  const instruction = formatQuotedEgressEdit(edit);
  if (!instruction) throw new TopologyAmendmentTextError('Thao tác trích dẫn chưa khớp với đối tượng, thuộc tính hoặc giá trị sửa được hỗ trợ.');
  return instruction;
}

export function groundedTopologyAmendment(text: string, { evidence, edits = [] }: AmendmentPlan) {
  const { excerpts, remaining } = matchAssistantEvidence([text], [...evidence, ...edits.map(edit => edit.source)], true);
  const residue = normalizeRequest(remaining[0]).replace(
    /\b(?:cap nhat ban nhap nay theo cac muc sau|sua thiet ke hien tai nhu sau|giu nguyen (?:cac |toan bo )?(?:phan|cau hinh) con lai|nho ban|giup (?:toi|minh)|lam on|hay|xin|nhe|dong thoi|sau do|tiep theo|va|roi)\b/g, '');
  if (/[^\s,.!?:;–—-]/u.test(residue)) throw Error('Còn phần yêu cầu sửa chưa được đối chiếu. Hãy nêu riêng từng thao tác để giữ đủ phạm vi đã giao.');
  const typed = new Map(edits.map(edit => [edit.source.trim().normalize('NFC'), edit]));
  return excerpts.map(({ literal }) => {
    const edit = typed.get(literal);
    return edit ? readQuotedEdit(edit) : literal;
  });
}
