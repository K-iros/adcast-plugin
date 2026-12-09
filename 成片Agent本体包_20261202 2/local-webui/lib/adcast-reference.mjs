// 参考对象的 kind/id 兼容 helper：旧会话只有 materialId，新会话同时有 kind/id。

export function refKind(ref) {
  if (ref?.kind === 'material' || ref?.kind === 'character') return ref.kind;
  const id = String(ref?.id || ref?.materialId || '');
  return /^CH\d{4,}$/.test(id) ? 'character' : 'material';
}

export function refId(ref) {
  return String(ref?.id || ref?.materialId || '');
}

// 取本次选中卡片自己的理由；旧格式回退到主推荐理由。
export function recommendationReason(rec, kind, id) {
  const wantedId = String(id || '');
  const cards = Array.isArray(rec?.cards) ? rec.cards : [];
  const card = cards.find((item) => {
    const cardId = String(item?.id || item?.material_id || '');
    const cardKind = item?.kind === 'character' || /^CH\d{4,}$/.test(cardId) ? 'character' : 'material';
    return cardId === wantedId && cardKind === kind;
  });
  if (card?.reason) return String(card.reason);
  if (kind === 'material' && rec?.recommendation?.material_id === wantedId) {
    return String(rec.recommendation.reason || '');
  }
  return '';
}
