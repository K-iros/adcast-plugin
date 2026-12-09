// 网络断了怎么认、怎么等（v2.9.2）：agy 大脑和编排器共用。
// 认：agy 的网络报错会以“⚠ API error … request failed … EOF / broken pipe / use of closed network connection”“⚠ The stream was interrupted …”
//     这样的回复片段出现，或者出现在 ACP 返回的错误消息里。
// 等：每 10 秒用 curl 探一次 agy 要连的地址（https://daily-cloudcode-pa.googleapis.com），和 agy 走同一条网络（本机代理是 TUN，curl 也走它），
//     通了马上返回，最多等 15 分钟。单测用 AGY_NET_PROBE_MOCK=up / down 代替真的探测。
import {spawnSync} from 'node:child_process';

export const NET_HOST = 'https://daily-cloudcode-pa.googleapis.com/';
// v2.9.22：认法照拆解入口 agent/brain.mjs——加上 agy 不带“API error”的那句“There was a network issue connecting to the server, please try again.”（带不带 ⚠ 都有）、connection、timed out、unavailable
export const NETWORK_ERROR = /API error|request failed|\bEOF\b|broken pipe|closed network connection|connection reset|stream was interrupted|Eligibility check failed|i\/o timeout|TLS handshake|no such host|network is unreachable|network issue|connecting to the server|please try again|connection (?:refused|error|closed|lost|timed out|failed)|could not connect|timed out|unavailable|\b50[234]\b/iu;
/** 服务端忙（Service Unavailable / 503 / overloaded）：网络是通的，马上续多半又被拒，要退避。 */
export const SERVICE_BUSY = /Service Unavailable|\b503\b|overloaded|RESOURCE_EXHAUSTED|unavailable/iu;

/** 一段回复的最后一行是不是 agy 的网络报错（⚠ 开头）。 */
export function endsWithNetworkError(text) {
  const lines = String(text || '').split('\n').map(l => l.trim()).filter(Boolean);
  const last = lines.at(-1) || '';
  return /^⚠/u.test(last) && NETWORK_ERROR.test(last);
}

/** 一行是不是网络报错：⚠ 开头带网络字眼，或者不带 ⚠、整行很短、就是网络报错那句。 */
export const isNetworkLine = line => { const l = String(line || '').trim(); return Boolean(l) && NETWORK_ERROR.test(l) && (/^⚠/u.test(l) || l.length < 300); };
/** 一条回复从头到尾只有网络报错（没有别的话）。 */
export const isNetworkOnly = text => { const ls = String(text || '').split('\n').map(l => l.trim()).filter(Boolean); return ls.length > 0 && ls.every(isNetworkLine); };
/**
 * 一轮（session/prompt 正常结束、end_turn）是不是其实断在网络上（v2.9.22）：只看最后一条回复，而且这一轮没交出结果的才算。
 *   messages：这一轮的回复，按顺序，每条 {text 原文, tools 它之前这一轮调过几次工具}；tools：这一轮一共调了几次工具；delivered：交出了要的结构化结果（有 schema 时）。
 *   - 最后一条回复的最后一行不是网络报错 → 不算（正常交差）；
 *   - 交出了结构化结果 → 不算；
 *   - 调过工具，最后一次调工具之后、这条报错之前，已经单独回过一段正经话（交差后才收到这句）→ 不算；
 *   - 其余都算断网：开工没多久就收到（前面最多几句开场白）、干到一半收到（“做到一半”加报错同一条）、交差前收到。
 *   宁可多续一次（模型回一句“已经做完了”），也不要把断网当交差（导演只能重派，白跑十分钟）。
 */
export function turnBrokeByNetwork({messages = [], tools = 0, delivered = false} = {}) {
  const last = messages.at(-1);
  const lastLine = String(last?.text || '').split('\n').map(l => l.trim()).filter(Boolean).at(-1) || '';
  if (!last || !isNetworkLine(lastLine) || delivered) return false;
  const replied = messages.slice(0, -1).some(m => tools > 0 && m.tools === tools && !isNetworkOnly(m.text) && String(m.text || '').trim());
  return !replied;
}
/** 服务端忙的第 n 次（从 0 起）等几秒：30 秒起翻倍，最多 5 分钟（单测用 AGY_BUSY_BASE_SECONDS 调小）。 */
export const busyBackoffSeconds = n => { const base = Number(process.env.AGY_BUSY_BASE_SECONDS ?? 30), cap = Number(process.env.AGY_BUSY_MAX_SECONDS ?? 300); return Math.min(cap, base * 2 ** Math.min(n, 10)); };

/** 一段回复里 agy 插进来的网络报错行（⚠ 开头）分出来：{body 去掉这些行的正文, warnings}。 */
export function splitNetworkWarnings(text) {
  const warnings = [], body = [];
  for (const line of String(text || '').split('\n')) (/^\s*⚠/u.test(line) && NETWORK_ERROR.test(line) ? warnings : body).push(line);
  return {body:body.join('\n').trim(), warnings:warnings.map(l => l.trim())};
}

/** 探一次：能连上（拿到任何 HTTP 状态码）就算通。 */
export function probeOnce() {
  const mock = process.env.AGY_NET_PROBE_MOCK;
  if (mock === 'up') return true;
  if (mock === 'down') return false;
  const r = spawnSync('curl', ['-s', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '8', NET_HOST], {encoding:'utf8', timeout:12_000});
  return /^[1-5]\d\d$/u.test(String(r.stdout || '').trim()) && r.stdout.trim() !== '000';
}

/** 等网络恢复：每 everySeconds 秒探一次，通了马上返回；最多等 maxMinutes 分钟。返回 {ok, waitedSeconds, probes}。 */
export async function waitForNetwork({maxMinutes = Number(process.env.AGY_NET_WAIT_MINUTES || 15), everySeconds = Number(process.env.AGY_NET_PROBE_SECONDS || 10)} = {}) {
  const started = Date.now();
  let probes = 0;
  for (;;) {
    probes += 1;
    if (probeOnce()) return {ok:true, waitedSeconds:Math.round((Date.now() - started) / 1000), probes};
    if (Date.now() - started >= maxMinutes * 60_000) return {ok:false, waitedSeconds:Math.round((Date.now() - started) / 1000), probes};
    await new Promise(r => setTimeout(r, everySeconds * 1000));
  }
}
