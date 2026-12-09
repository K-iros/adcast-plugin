// 单测、自测用的假大字判定：不调 Codex。文字是“陌生”（只拎了半截）判不是关键，其余都通过。
export function judge({texts}) {
  return texts.map(t => ({text:t.text, 意思一致:true, 是关键:t.text !== '陌生', 原因:t.text === '陌生' ? '只拎了半截，丢了“题”，拎“陌生题”' : '通过'}));
}
