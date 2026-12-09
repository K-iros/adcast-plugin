// 图片生成的纯函数（v2.8，tools/images.mjs 用，单测直接测）：给 Codex 的生图要求、准确文字的比对。
export const MIN_WIDTH = 1600;

/** 比对用的写法：全角半角统一（NFKC，² 变 2）、去空白、各种横线和减号统一成 -、去掉 ^。 */
export const normalizeText = t => String(t || '').normalize('NFKC').replace(/\s+/gu, '').replace(/[‐‑‒–—―−﹣－]/gu, '-').replace(/\^/gu, '').toLowerCase();
/** 代码比对：每条准确文字和读出来的字是不是一样。read = [{required, seen}]，按 required 对。 */
export function textCheck(required, read) {
  // 按条对：先按 required 对（写法不同也算同一条），对不上再按顺序
  const items = required.map((text, i) => { const hit = (read || []).find(r => normalizeText(r.required) === normalizeText(text)) || (read || [])[i]; const seen = hit?.seen ?? '';
    return {要的:text, 读到:seen, 一致:normalizeText(seen) === normalizeText(text)}; });
  return {通过:items.every(x => x.一致), 逐条:items};
}

/** 给 Codex 的生图要求。
 *  exactText：画面上必须一字不差的字；textCarrier：这一镜的字写在什么东西上（调用方写，不给就只要求是画面里某个实物上的一部分，不写死载体）。
 *  appearance：点名的外观素材 [{id, what}]，参考图按这个顺序排在画风参考图前面（v3.2）。 */
export function imagePrompt({prompt, exactText = [], textCarrier = '', ref = null, appearance = [], rules = [], lead = ''}) {
  const lines = [`用你自带的生图能力画一张 16:9 横版的图（宽至少 ${MIN_WIDTH} 像素），画好后保存到当前目录，文件名 out.png。只画这一张，不做别的事。`, `画面：${String(prompt).trim()}`];
  const head = withLead(lead, appearance.length > 0);
  if (head) lines.splice(1, 0, head);  // v2.9.24：原创通用的要求放在画面描述前面；v3.2 带外观参考图时后面接一句“自己的产品照参考图画”
  const carrier = String(textCarrier || '').trim(), keepOwn = appearance.length ? '外观参考图里那件东西本身带的字和标识照参考图保留，不算别的字。' : '';
  if (exactText.length) lines.push(`画面上必须出现下面的字，一字不差（包括符号和上下标）：${exactText.map(t => `「${t}」`).join('、')}。${carrier ? `字写在${carrier}上，是它的一部分` : '字是画面里某个实物上的一部分'}，清楚可读、不被遮挡。除了这些字，画面里不出现别的可读文字和数字。${keepOwn}`);
  else lines.push(`画面里不出现可读的文字和数字。${keepOwn}`);
  if (rules.length) lines.push(`通用要求：${rules.join('；')}。`);
  const images = [...appearance.map(a => `外观参考（${a.id}：${a.what}）：画面里的它必须和这张图一致——外形、比例、颜色、材质、包装和上面的字、标识都照图，不换成通用的样子、不重新设计`),
    ...(ref?.file ? [`画风参考（一张案例截图，字已去掉、人脸已模糊）：光线、色调、质感和画风跟随它（色调${ref.colorWords || ''}）；不照搬它的人物、构图、机位、物件和文字，画上文的新内容`] : [])];
  if (images.length === 1) lines.push(`附的图是${images[0]}。`);
  else if (images.length > 1) lines.push(`附了 ${images.length} 张图，按顺序：${images.map((t, i) => `第 ${i + 1} 张是${t}`).join('；')}。`);
  return lines.join('\n');
}


/** 带了外观参考图（本片自己的产品等）时接在原创要求后面的一句：原创要求里“不描写品牌”管的是别家的，自己的照参考图画（v3.2）。不带时不加，提示词一字不变。 */
export const OWN_APPEARANCE_NOTE = '附的外观参考图是本片自己的产品（或本品牌自己的东西），照参考图画，包装上的字和标识照原样保留。';
const withLead = (lead, ownAppearance) => [String(lead || '').trim(), ownAppearance ? OWN_APPEARANCE_NOTE : ''].filter(Boolean).join('\n');

/** 生成视频的提示词（v2.9.24）：原创通用的要求放最前面，然后是画面描述，最后是打法的通用要求。ownAppearance：这一镜带了外观参考图（v3.2）。 */
export function videoPrompt({prompt, rules = [], lead = '', ownAppearance = false}) {
  const main = rules.length ? `${String(prompt).trim()}\n${rules.join('；')}。` : String(prompt), head = withLead(lead, ownAppearance);
  return head ? `${head}\n${main}` : main;
}
