// adcast 第 8 步的 Seed-Audio 参考配音：提示词输入、说话人判定、指纹与时长规划。
import { sha256Text } from './adcast-paths.mjs';
import { estimateSpeechSeconds } from './adcast-audio.mjs';
import { identityLine, labelsOf, parseVideoPromptSections } from './adcast-director.mjs';

export class SpeechError extends Error {
  constructor(code, message, { status = 422, hint = '' } = {}) {
    super(message);
    this.name = 'SpeechError';
    this.code = code;
    this.status = status;
    this.hint = hint;
  }
}

export const REFERENCE_AUDIO_MAX_SECONDS = 15;
export const REFERENCE_AUDIO_MAX_BYTES = 15 * 1024 * 1024;
export const MAX_SPEECH_PROMPT_CHARS = 8000;
export const DEFAULT_TONE = '自然、亲切，像对镜头讲解';
export const DEFAULT_PACING = '语速适中，短停顿，重点词稍作强调，结尾自然收住';
export const DEFAULT_STYLE = '聊天式口播，像对朋友分享';

// 这些前缀更像叙述/转折词，不像角色名；出现时不做单人前缀剥离，直接走原生音频。
const NARRATIVE_PREFIXES = new Set([
  '注意', '提示', '例如', '比如', '他说', '她说', '我说', '大家', '顺便', '另外', '其实',
  '首先', '其次', '最后', '总之', '然后', '所以', '但是', '不过', '而且', '因为', '如果',
  '就是', '这个', '那个', '今天', '现在', '这里', '那里', '重点', '关键', '结论',
]);

function parseLinePrefix(line) {
  const match = /^([^：:\n]{1,12})[：:]\s*(.+)$/u.exec(String(line || '').trim());
  if (!match) return null;
  return { prefix: match[1].trim(), body: match[2].trim() };
}

function isConfidentSpeaker(prefix) {
  const value = String(prefix || '').trim();
  if (!value || value.length > 8) return false;
  if (/^[\d\s.:：\-/]+$/u.test(value)) return false;
  if (/[，。！？；、,.!?;（）()【】\[\]「」“”"]/u.test(value)) return false;
  if (NARRATIVE_PREFIXES.has(value)) return false;
  return true;
}

// 保守判定：只有所有台词都带同一个可信前缀才算单人；>=2 个可信前缀算多人；
// 混合、时间码、叙述词等不确定格式标记 ambiguous，调用方应回退 Wan 原生音频。
export function dialogueSpeakers(dialogueText) {
  const lines = String(dialogueText || '')
    .split(/\n/gu)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) return { speakers: [], multiSpeaker: false, ambiguous: false, spokenLines: '' };
  const parsed = lines.map(parseLinePrefix);
  if (!parsed.some(Boolean)) {
    return { speakers: [], multiSpeaker: false, ambiguous: false, spokenLines: lines.join('\n') };
  }
  let ambiguous = !parsed.every(Boolean);
  for (let i = 0; i < parsed.length; i += 1) {
    if (parsed[i] && !isConfidentSpeaker(parsed[i].prefix)) ambiguous = true;
  }
  const speakers = [...new Set(parsed.filter(Boolean).map((item) => item.prefix))];
  const confident = [...new Set(parsed.filter(Boolean).map((item) => item.prefix).filter(isConfidentSpeaker))];
  const multiSpeaker = confident.length > 1;
  if (!ambiguous && !multiSpeaker && confident.length === 1) {
    const target = confident[0];
    if (!parsed.every((item) => item && item.prefix === target)) ambiguous = true;
  }
  const spokenLines = !ambiguous && !multiSpeaker && confident.length === 1
    ? parsed.map((item) => item.body).join('\n')
    : lines.join('\n');
  return { speakers, multiSpeaker, ambiguous, spokenLines };
}

function firstSentence(text) {
  const first = String(text || '')
    .split(/[。！？；;\n]/u)
    .map((item) => item.trim())
    .filter(Boolean)[0] || '';
  return first.length > 160 ? `${first.slice(0, 160)}…` : first;
}

export function resolveAudioProfile(session) {
  const saved = session?.video?.prompt?.audioProfile || {};
  const parsed = parseVideoPromptSections(session?.video?.prompt?.final || '');
  const tags = session?.reference?.overrideTags || labelsOf(session?.reference?.snapshot?.base_tags);
  const character = String(saved.character || '').trim() || identityLine(tags);
  const tone = String(saved.tone || '').trim() || firstSentence(parsed.sections.expression) || DEFAULT_TONE;
  const pacing = String(saved.pacing || '').trim() || DEFAULT_PACING;
  const style = String(saved.style || '').trim() || DEFAULT_STYLE;
  const savedCount = [saved.character, saved.tone, saved.pacing, saved.style].filter((item) => String(item || '').trim()).length;
  return {
    character,
    tone,
    pacing,
    style,
    source: savedCount === 0 ? 'fallback' : savedCount === 4 ? 'director' : 'mixed',
  };
}

function currentCharacterAttemptId(session) {
  const attempts = session?.generation?.attempts || [];
  const selected = session?.generation?.selectedAttemptId;
  const chosen = attempts.find((item) => item.attemptId === selected && item.status === 'succeeded')
    || [...attempts].reverse().find((item) => item.status === 'succeeded');
  return chosen?.attemptId || selected || null;
}

function cleanDialogueText(text) {
  const raw = String(text || '').trim();
  if (!raw) return '';
  if (/^[（(]\s*无台词\s*[)）]$/u.test(raw)) return '';
  return raw
    .split(/\n/gu)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !/^[^：:\n]{1,12}[：:]\s*$/u.test(line))
    .join('\n')
    .trim();
}

// opts.promptText / opts.characterAttemptId 必须由调用方传“本次实际提交的 prompt 和角色图”；
// 不要用 video.assets，它只在提交视频时写入，切换角色后是旧值。
export function speechInputs(session, { promptText = null, characterAttemptId = null } = {}) {
  const text = promptText != null ? String(promptText) : String(session?.video?.prompt?.final || '');
  const parsed = parseVideoPromptSections(text);
  const displayLines = cleanDialogueText(parsed.sections.dialogues);
  const profile = resolveAudioProfile(session);
  const detected = dialogueSpeakers(displayLines);
  const resolvedCharacter = characterAttemptId || currentCharacterAttemptId(session);
  let reason = '';
  if (parsed.missing.length || !parsed.ordered) reason = 'prompt-invalid';
  else if (!displayLines) reason = 'no-lines';
  else if (detected.multiSpeaker) reason = 'multi-speaker';
  else if (detected.ambiguous) reason = 'ambiguous-speaker';
  const spokenLines = detected.spokenLines || displayLines;
  const eligible = !reason && Boolean(spokenLines);
  const fingerprint = sha256Text(JSON.stringify({
    spokenLines,
    profile: profile.character,
    tone: profile.tone,
    pacing: profile.pacing,
    style: profile.style,
    characterAttemptId: resolvedCharacter,
  }));
  return {
    text,
    displayLines,
    spokenLines,
    profile: profile.character,
    tone: profile.tone,
    pacing: profile.pacing,
    style: profile.style,
    speakers: detected.speakers,
    multiSpeaker: detected.multiSpeaker,
    ambiguous: detected.ambiguous,
    eligible,
    reason,
    characterAttemptId: resolvedCharacter,
    estimatedSeconds: estimateSpeechSeconds(spokenLines),
    fingerprint,
  };
}

export function speechMatchesSession(session, opts = {}) {
  const current = speechInputs(session, opts);
  return Boolean(current.eligible)
    && session?.video?.speech?.status === 'succeeded'
    && session.video.speech.fingerprint === current.fingerprint;
}

export function planSpeechVideo(referenceSeconds) {
  const value = Number(referenceSeconds);
  if (!(value > 0)) throw new SpeechError('AUDIO_DURATION_INVALID', '配音时长不合法', { status: 422 });
  const reference = Math.min(REFERENCE_AUDIO_MAX_SECONDS, value);
  return {
    referenceSeconds: Number(reference.toFixed(3)),
    videoSeconds: Math.max(2, Math.min(15, Math.ceil(reference))),
  };
}

// 只用于 publicSession 和测试：把 speechInputs / audioProfile / audioPlan 组合成 UI 需要的视图。
export function speechView(session, settings = {}) {
  const inputs = speechInputs(session);
  const profile = resolveAudioProfile(session);
  const speech = session?.video?.speech || {};
  const matches = speechMatchesSession(session);
  const hasUsableSpeech = speech.status === 'succeeded' && Boolean(speech.fingerprint);
  const speechEnabled = settings?.useSpeechReference === true;
  const nativeMode = !speechEnabled || inputs.multiSpeaker || inputs.ambiguous || inputs.reason === 'no-lines';
  let audioPlan;
  if (nativeMode) {
    const seconds = Math.max(2, Math.min(30, Math.round(Number(settings?.duration) || 10)));
    audioPlan = {
      mode: 'wan-native',
      seconds,
      truncated: false,
      costYuan: Number((seconds * 0.6).toFixed(2)),
      disabled: !speechEnabled,
    };
  } else if (matches && speech.asset && Number(speech.asset.referenceDurationSeconds || speech.asset.durationSeconds) > 0) {
    const plan = planSpeechVideo(speech.asset.referenceDurationSeconds || speech.asset.durationSeconds);
    audioPlan = {
      mode: 'reference',
      seconds: plan.videoSeconds,
      truncated: Boolean(speech.asset.truncated),
      costYuan: Number((plan.videoSeconds * 0.6).toFixed(2)),
    };
  } else {
    audioPlan = { mode: 'reference', seconds: null, truncated: false, costYuan: null, needsSpeech: true };
  }
  return {
    speechEnabled,
    speechEligible: inputs.eligible,
    speechReason: inputs.reason,
    speakers: inputs.speakers,
    multiSpeaker: inputs.multiSpeaker,
    ambiguousSpeaker: inputs.ambiguous,
    speechLines: inputs.displayLines,
    spokenLines: inputs.spokenLines,
    speechEstimate: inputs.estimatedSeconds,
    audioProfile: profile,
    audioPlan,
    speechStale: speechEnabled && inputs.eligible ? hasUsableSpeech && !matches : false,
  };
}

// 只有 provider 对 reference_audio 的参数类拒绝才触发原生音频回退；本地准备错误不算。
export function isReferenceAudioRejection(error) {
  if (error?.status !== 422) return false;
  const code = String(error?.code || '');
  if (['REFERENCE_AUDIO_TOO_LARGE', 'REFERENCE_REQUIRED', 'REFERENCE_INVALID', 'MISSING_CONFIG'].includes(code)) return false;
  const text = `${code} ${error?.message || ''}`;
  if (/DataInspectionFailed|IPInfringement/iu.test(text)) return false;
  return /reference_audio|InvalidParameter|InvalidMedia|BadRequest|base64|adaptive/iu.test(text);
}
