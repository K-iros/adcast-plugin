'use strict';

// adcast 工作台（3040）：7 步向导 + 全局素材库/角色库 + 偏好/生图设置。
// 依赖 console.js 暴露的全局 helper：api / esc / toast / openLightbox / fmtTime / fmtSize。
(function () {
  let initPromise = null;
  const W = {
    ready: false,
    tab: 'flow',
    session: null,
    sessions: [],
    catalog: null,
    config: null,
    materials: null,
    characters: null,
    prefs: null,
    upload: null,
    videoConfirm: false,
    speechBusy: false,
    settingsTimer: null,
    uploadFrameTimer: null,
    dh: { templates: null, session: null, audioBusy: false, deferRender: false, draftLines: null, draftVoice: null, restoring: false },
    dhSave: null,
    logs: [],
    refreshTimer: null,
    modal: null,
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const STATE_TEXT = {
    draft: '输入需求',
    analyzed: '已解析',
    reference_ready: '已选参考',
    prompt_ready: 'prompt 就绪',
    generating: '生图中',
    preview_ready: '可预览',
    committing: '入库中',
    committed: '已入库',
    interrupted: '已中断',
  };
  const STEPS = ['输入', '导演读插件', '选参考', '写 prompt', '生图', '预览', '入库', '生视频'];
  const STATE_STEP = {
    draft: 0,
    analyzed: 1,
    reference_ready: 2,
    prompt_ready: 3,
    generating: 4,
    preview_ready: 5,
    committing: 6,
    committed: 7,
    interrupted: 0,
  };
  const ATTEMPT_TEXT = {
    queued: '排队',
    preparing: '准备 workspace',
    submitting: '提交中',
    submitted: '已提交，等待生成',
    polling: '查询中',
    succeeded: '成功',
    failed: '失败',
    cancelled: '已取消',
    submit_unknown: '提交状态未知',
    unknown_after_restart: '服务重启，状态未知',
  };

  function paneId(tab) {
    return `#adPane${tab.charAt(0).toUpperCase()}${tab.slice(1)}`;
  }

  function tagsText(tags) {
    if (!tags) return '';
    return Object.entries(tags)
      .map(([field, value]) => `${field}=${Array.isArray(value) ? value.join('/') : value}`)
      .join(' · ');
  }

  function chip(text, kind = '') {
    return `<span class="ad-chip ${kind}">${esc(text)}</span>`;
  }

  function tagsChips(tags) {
    const parts = [];
    for (const [field, value] of Object.entries(tags || {})) {
      const list = Array.isArray(value) ? value : [value];
      for (const item of list) if (item) parts.push(chip(`${field}:${item}`));
    }
    return parts.join('');
  }

  const KIND_TEXT = { material: '素材', character: '角色' };
  function kindOfCard(card) {
    return card?.kind === 'character' || /^CH\d{4,}$/.test(String(card?.id || card?.material_id || '')) ? 'character' : 'material';
  }
  function kindOfRef(ref) {
    return ref?.kind === 'character' || /^CH\d{4,}$/.test(String(ref?.id || ref?.materialId || ref?.material_id || '')) ? 'character' : 'material';
  }
  function idOfRef(ref) {
    return ref?.id || ref?.materialId || ref?.material_id || '';
  }

  function skillChips(session) {
    const items = session?.skills?.items || [];
    if (!items.length) return '<span class="dim">还没有读 plugin skill</span>';
    return items.map((item) => chip(`${item.name} · ${item.bytes}B`, 'ok')).join('');
  }

  function validationChips(validation) {
    if (!validation) return '';
    const rows = [
      ['半身', validation.hasHalfBody],
      ['三视图', validation.hasThreeView],
      ['正面', validation.hasFront],
      ['侧面', validation.hasSide],
      ['背面', validation.hasBack],
    ];
    return rows.map(([label, ok]) => chip(label, ok ? 'ok' : 'bad')).join('');
  }

  function compositeValidationChips(validation, framing) {
    if (!validation) return '';
    const rows = [
      [framing === 'full_body' ? '全身构图' : '半身构图', validation.hasFraming],
      ['场景/背景', validation.hasScene],
      ['单人物', validation.hasSinglePerson],
      ['无其他人', validation.hasNoPeople],
      ['无文字/水印', validation.hasNoText],
      ['人物融入场景', validation.hasIntegration],
      ['无三视图', validation.hasNoThreeView],
    ];
    return rows.map(([label, ok]) => chip(label, ok ? 'ok' : 'bad')).join('');
  }

  // 与 lib/adcast-director.mjs 的 VIDEO_SHOOT_STYLES 保持一致（浏览器脚本不直接 import）。
  const ADCAST_SHOOT_STYLES = [
    ['auto', '自动（按参考图与内容决定）'],
    ['vlog_selfie', 'Vlog 日常自拍'],
    ['handheld_follow', '手持摄影机跟拍'],
    ['tripod_static', '固定机位三脚架'],
    ['documentary_follow', '纪实跟拍'],
    ['first_person_pov', '第一人称 POV'],
    ['cinematic', '电影感运镜'],
    ['commercial', '广告大片'],
    ['retro_film', '复古胶片'],
    ['drone', '航拍无人机'],
    ['slow_motion_closeup', '慢动作特写'],
    ['product_desk_closeup', '桌面产品特写'],
    ['custom', '自定义…'],
  ];

  function videoPromptChips(text) {
    const value = String(text || '');
    return ['画面内容', '背景音和bgm', '角色台词', '表现力', '拍摄风格', '负面提示词']
      .map((label) => chip(label, value.includes(`【${label}】`) ? 'ok' : 'bad'))
      .join('');
  }

  function attemptById(session, id) {
    return (session?.generation?.attempts || []).find((item) => item.attemptId === id) || null;
  }

  function selectedAttempt(session) {
    const attempts = session?.generation?.attempts || [];
    const selected = attemptById(session, session?.generation?.selectedAttemptId);
    if (selected) return selected;
    return [...attempts].reverse().find((item) => item.status === 'succeeded') || null;
  }

  function sceneAttemptById(session, id) {
    return (session?.sceneGeneration?.attempts || []).find((item) => item.attemptId === id) || null;
  }

  function selectedSceneAttempt(session) {
    const selected = sceneAttemptById(session, session?.sceneGeneration?.selectedSceneAttemptId);
    if (selected) return selected;
    return [...(session?.sceneGeneration?.attempts || [])].reverse().find((item) => item.status === 'succeeded') || null;
  }

  function modalHost() {
    const dh = $('#view-digitalHumans');
    if (dh && !dh.classList.contains('hidden')) return dh;
    const ad = $('#view-adcast');
    if (ad && !ad.classList.contains('hidden')) return ad;
    return document.body;
  }

  function openModal(html) {
    if (!W.modal) {
      W.modal = document.createElement('div');
      W.modal.className = 'ad-modal hidden';
      W.modal.id = 'adModal';
    }
    const host = modalHost();
    if (W.modal.parentElement !== host) host.appendChild(W.modal);
    W.modal.innerHTML = html;
    delete W.modal.dataset.mode;
    W.modal.classList.remove('hidden');
  }

  function closeModal() {
    clearTimeout(W.uploadFrameTimer);
    W.uploadFrameTimer = null;
    if (W.modal) {
      W.modal.classList.add('hidden');
      W.modal.innerHTML = '';
      delete W.modal.dataset.mode;
    }
    W.tagDraft = null;
  }

  // ------------------------------------------------------------------ 数据

  async function loadConfig() {
    W.config = await api('/api/adcast/config');
  }

  async function loadCatalog() {
    W.catalog = await api('/api/adcast/library/catalog');
  }

  async function loadSessions() {
    const data = await api('/api/adcast/sessions?limit=40');
    W.sessions = data.items || [];
    renderSessionSelect();
  }

  async function openSession(id) {
    if (!id) return;
    try {
      W.session = await api(`/api/adcast/sessions/${encodeURIComponent(id)}`);
      W.logs = [];
      W.upload = null;
      W.csv = null;
      W.tagDraft = null;
      localStorage.setItem('adcastSession', id);
      W.tab = 'flow';
      render();
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function refreshSession() {
    if (!W.session?.id) return;
    try {
      W.session = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}`);
      render();
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function newSession() {
    try {
      const data = await api('/api/adcast/sessions', { method: 'POST', body: { briefText: '' } });
      W.session = data.session;
      W.upload = null;
      W.csv = null;
      W.tagDraft = null;
      await loadSessions();
      W.tab = 'flow';
      render();
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function loadMaterials() {
    const q = new URLSearchParams({ status: 'active', limit: '80' });
    const query = $('#admQuery')?.value.trim();
    const gender = $('#admGender')?.value;
    const age = $('#admAge')?.value;
    const role = $('#admRole')?.value;
    if (query) q.set('query', query);
    if (gender) q.set('gender', gender);
    if (age) q.set('age_band', age);
    if (role) q.set('role', role);
    W.materials = await api(`/api/adcast/library/materials?${q}`);
    renderMaterialsPane();
  }

  async function loadCharacters() {
    const q = new URLSearchParams({ status: 'active', limit: '80' });
    const query = $('#adcQuery')?.value.trim();
    if (query) q.set('query', query);
    W.characters = await api(`/api/adcast/library/characters?${q}`);
    renderCharactersPane();
  }

  async function loadDigitalHumans() {
    const q = new URLSearchParams({ status: 'active', limit: '80' });
    const query = $('#adhQuery')?.value.trim();
    if (query) q.set('query', query);
    W.dh.templates = await api(`/api/adcast/digital-humans?${q}`);
    renderDhView();
  }

  async function loadDhSession(id) {
    if (!id) return;
    const result = await api(`/api/adcast/digital-humans/sessions/${encodeURIComponent(id)}`);
    W.dh.session = result.session;
    W.dh.draftLines = null;
    W.dh.draftVoice = null;
    localStorage.setItem('adcastDhSessionId', id);
    renderDhView();
  }

  async function restoreDhSession() {
    if (W.dh.session || W.dh.restoring) return;
    const id = localStorage.getItem('adcastDhSessionId');
    if (!id) return;
    W.dh.restoring = true;
    try {
      const result = await api(`/api/adcast/digital-humans/sessions/${encodeURIComponent(id)}`);
      W.dh.session = result.session;
      W.dh.draftLines = null;
      W.dh.draftVoice = null;
      renderDhView();
    } catch {
      localStorage.removeItem('adcastDhSessionId');
    } finally {
      W.dh.restoring = false;
    }
  }

  async function loadPreferences() {
    W.prefs = await api('/api/adcast/preferences');
    renderPreferencesPane();
  }

  // ------------------------------------------------------------------ 初始化

  async function init() {
    if (W.ready) return;
    if (initPromise) return initPromise;
    initPromise = (async () => {
    const views = ['#view-adcast', '#view-digitalHumans'].map((sel) => $(sel)).filter(Boolean);
    if (!views.length) return;
    for (const view of views) {
      view.addEventListener('click', onClick);
      view.addEventListener('change', onChange);
      view.addEventListener('input', onInput);
      view.addEventListener('focusout', (ev) => {
        if ((ev.target.id === 'adhLines' || ev.target.id === 'adhVoice') && W.dh.deferRender) {
          W.dh.deferRender = false;
          renderDhView();
        }
      });
      view.addEventListener('keydown', (ev) => {
        if (ev.target.id !== 'aduMarkCustom' || ev.key !== 'Enter') return;
        ev.preventDefault();
        const value = String(ev.target.value || '').trim();
        const item = activeUpload();
        if (!value || !item) return;
        if (!item.marks.includes(value)) item.marks = [...item.marks, value].slice(0, W.catalog?.multi?.marks || 3);
        item.tags.marks = item.marks.slice();
        renderUploadModal();
      });
    }
    $('#adNewSessionBtn')?.addEventListener('click', newSession);
    $('#adSessionSelect')?.addEventListener('change', (ev) => openSession(ev.target.value));
    $('#adSubnav')?.addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-adtab]');
      if (!btn) return;
      W.tab = btn.dataset.adtab;
      closeModal();
      render();
    });
    document.addEventListener('dragover', (ev) => {
      if (W.modal?.dataset.mode !== 'upload' || !ev.dataTransfer?.types?.includes('Files')) return;
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'copy';
      $('#aduDrop', W.modal)?.classList.add('drag');
    });
    document.addEventListener('dragleave', (ev) => {
      if (W.modal?.dataset.mode !== 'upload') return;
      if (ev.relatedTarget && W.modal.contains(ev.relatedTarget)) return;
      $('#aduDrop', W.modal)?.classList.remove('drag');
    });
    document.addEventListener('drop', (ev) => {
      if (W.modal?.dataset.mode !== 'upload') return;
      const files = [...(ev.dataTransfer?.files || [])];
      if (!files.length) return;
      ev.preventDefault();
      $('#aduDrop', W.modal)?.classList.remove('drag');
      uploadFiles(files);
    });
    try {
      await Promise.all([loadConfig(), loadCatalog(), loadSessions()]);
      const saved = localStorage.getItem('adcastSession');
      if (saved && W.sessions.some((item) => item.id === saved)) {
        W.session = await api(`/api/adcast/sessions/${encodeURIComponent(saved)}`);
      } else if (W.sessions.length) {
        W.session = await api(`/api/adcast/sessions/${encodeURIComponent(W.sessions[0].id)}`);
      }
    } catch (err) {
      toast(`adcast 初始化失败：${err.message}`, true);
    }
    W.ready = true;
    render();
    })();
    return initPromise;
  }

  function open() {
    closeModal();
    init()
      .then(() => {
        if (!W.session) render();
      })
      .catch((err) => toast(err.message, true));
  }

  function dhViewVisible() {
    const view = $('#view-digitalHumans');
    return Boolean(view && !view.classList.contains('hidden'));
  }

  function renderDhView() {
    if (!W.ready || !dhViewVisible()) return;
    renderDigitalHumansPane();
  }

  async function openDigitalHumans() {
    try {
      await init();
      closeModal();
      if (!W.dh.session) await restoreDhSession();
      if (!W.dh.templates) await loadDigitalHumans();
      renderDhView();
    } catch (err) {
      toast(err.message, true);
    }
  }

  function renderSessionSelect() {
    const sel = $('#adSessionSelect');
    if (!sel) return;
    const current = W.session?.id;
    sel.innerHTML = W.sessions.length
      ? W.sessions
          .map((item) => `<option value="${esc(item.id)}"${item.id === current ? ' selected' : ''}>${esc(item.id)} · ${esc(STATE_TEXT[item.state] || item.state)}</option>`)
          .join('')
      : '<option value="">还没有会话</option>';
  }

  function render() {
    if (!W.ready) return;
    renderSessionSelect();
    $$('#view-adcast .ad-pane').forEach((pane) => pane.classList.add('hidden'));
    const pane = $(paneId(W.tab));
    if (pane) pane.classList.remove('hidden');
    $$('#adSubnav [data-adtab]').forEach((btn) => btn.classList.toggle('active', btn.dataset.adtab === W.tab));
    if (W.tab === 'flow') renderFlow();
    else if (W.tab === 'materials') {
      renderMaterialsPane();
      if (!W.materials) loadMaterials().catch((e) => toast(e.message, true));
    } else if (W.tab === 'characters') {
      renderCharactersPane();
      if (!W.characters) loadCharacters().catch((e) => toast(e.message, true));
    } else if (W.tab === 'preferences') {
      renderPreferencesPane();
      if (!W.prefs) loadPreferences().catch((e) => toast(e.message, true));
    } else if (W.tab === 'settings') {
      renderSettingsPane();
    }
  }

  // ------------------------------------------------------------------ 工作流

  function renderFlow() {
    const pane = $('#adPaneFlow');
    if (!pane) return;
    if (!W.session) {
      pane.innerHTML = `<section class="panel"><div class="panel-body ad-empty">
        <h2>开始一条新的 adcast 会话</h2>
        <p class="dim">输入商品 brief 和所有可用信息；导演会读 5 份 plugin skill 和偏好文档，再从素材库推荐参考。素材库为空时先去「素材库」上传。</p>
        <button class="primary" data-act="new-session">＋ 新建会话</button>
      </div></section>`;
      return;
    }
    const s = W.session;
    const step = STATE_STEP[s.state] ?? 0;
    const stepper = STEPS.map((name, i) => {
      const cls = i < step ? 'done' : i === step ? 'active' : '';
      return `<div class="ad-step ${cls}"><span class="n">${i + 1}</span><span>${esc(name)}</span></div>`;
    }).join('');

    let body = '';
    if (s.state === 'draft' || s.state === 'interrupted') body += inputCard(s);
    else body += briefSummaryCard(s);

    if (s.state === 'draft') {
      body += `<section class="panel"><div class="panel-body dim">保存输入后，导演会解析 brief 并读取 5 份 plugin skill。</div></section>`;
    } else if (s.state === 'analyzed') {
      body += briefResultCard(s);
      body += recommendationCard(s);
    } else if (s.state === 'reference_ready' || s.state === 'prompt_ready' || s.state === 'generating' || s.state === 'preview_ready' || s.state === 'committed') {
      body += referenceCard(s);
      body += promptCard(s);
      if (s.state === 'generating') body += generatingCard(s);
      if (s.state === 'preview_ready' || s.state === 'committed') body += previewCard(s);
      if (s.state === 'committed') {
        body += committedCard(s);
        body += videoCard(s);
      }
    } else if (s.state === 'interrupted') {
      body += errorCard(s);
      if ((s.generation?.attempts || []).length) body += previewCard(s);
    } else {
      body += errorCard(s);
    }
    if (s.lastError && !['generating', 'preview_ready', 'committed', 'interrupted'].includes(s.state)) body += errorCard(s);

    pane.innerHTML = `<div class="ad-wizard">
      <aside class="ad-steps">${stepper}</aside>
      <div class="ad-wizard-body">${body}</div>
    </div>`;
  }

  function inputCard(s) {
    const input = s.input || {};
    const product = input.product || {};
    return `<section class="panel">
      <div class="panel-head"><h2>1 · 输入需求</h2><span class="hint">自然语言即可，商品信息越多越好</span></div>
      <div class="panel-body">
        <label class="field">brief / 商品信息
          <textarea id="adBrief" rows="6" placeholder="例如：AI 工具产品推广，目标 25-30 岁女性职场人，B站口播种草，办公室场景，强调省时效率，语气自然可信……">${esc(input.briefText || '')}</textarea>
        </label>
        <details class="ad-details">
          <summary>结构化字段（可选，导演会一起参考）</summary>
          <div class="form-grid three" style="margin-top:10px">
            <label class="field">产品名<input id="adpName" value="${esc(product.name || '')}"></label>
            <label class="field">品类<input id="adpCategory" value="${esc(product.category || '')}" placeholder="如 AI工具"></label>
            <label class="field">人群<input id="adpAudience" value="${esc(product.audience || input.audience || '')}"></label>
            <label class="field">平台<input id="adpPlatform" value="${esc(product.platform || input.platform || '')}" placeholder="B站 / 抖音 / 小红书"></label>
            <label class="field">内容形式<input id="adpContent" value="${esc(product.content_form || input.contentForm || '')}" placeholder="口播种草 / 口播测评"></label>
            <label class="field">场景<input id="adpScene" value="${esc(product.scene || '')}" placeholder="办公室 / 家庭"></label>
          </div>
          <label class="field">补充说明<textarea id="adpNotes" rows="2">${esc(input.notes || '')}</textarea></label>
        </details>
        <div class="actions">
          <button class="primary" data-act="analyze" ${s.state === 'generating' ? 'disabled' : ''}>保存并让导演解析</button>
          <span class="meta">导演会读 5 份 plugin skill 和偏好文档；解析结果可再改。</span>
        </div>
      </div>
    </section>`;
  }

  function briefSummaryCard(s) {
    const parsed = s.brief?.parsed || {};
    const preview = String(s.input?.briefText || '').slice(0, 220);
    return `<section class="panel ad-summary">
      <div class="panel-body">
        <div class="ad-summary-line">
          <span class="state ${s.state === 'committed' ? 'finished' : s.state === 'interrupted' ? 'failed' : 'running'}">${esc(STATE_TEXT[s.state] || s.state)}</span>
          ${parsed.product_name ? `<b>${esc(parsed.product_name)}</b>` : ''}
          ${parsed.audience ? `<span class="dim">${esc(parsed.audience)}</span>` : ''}
          ${s.reference ? `<span class="badge">参考${KIND_TEXT[kindOfRef(s.reference)]} ${esc(idOfRef(s.reference))}</span>` : ''}
          ${s.commit?.characterId ? `<span class="badge ok">${esc(s.commit.characterId)}</span>` : ''}
        </div>
        ${preview ? `<div class="ad-brief-preview">${esc(preview)}${String(s.input?.briefText || '').length > 220 ? '…' : ''}</div>` : ''}
        <div class="meta">${skillChips(s)}</div>
        <div class="actions">
          <button class="ghost small" data-act="reset-input">重新输入</button>
          <button class="ghost small" data-act="refresh-session">刷新</button>
          <button class="danger small" data-act="delete-session">删除会话</button>
        </div>
      </div>
    </section>`;
  }

  function briefResultCard(s) {
    const p = s.brief?.parsed || {};
    const warnings = s.brief?.warnings || [];
    return `<section class="panel">
      <div class="panel-head"><h2>2 · 导演读插件 & 解析</h2><span class="hint">${(s.skills?.items || []).length} 份 skill</span></div>
      <div class="panel-body">
        <div class="ad-kv-grid">
          <div><div class="k">产品</div><div class="v">${esc(p.product_name || '—')}</div></div>
          <div><div class="k">品类</div><div class="v">${esc(p.category || '—')}</div></div>
          <div><div class="k">人群</div><div class="v">${esc(p.audience || '—')}</div></div>
          <div><div class="k">平台 / 形式</div><div class="v">${esc([p.platform, p.content_form].filter(Boolean).join(' / ') || '—')}</div></div>
        </div>
        ${p.selling_points?.length ? `<div class="ad-block"><div class="k">卖点</div><div>${p.selling_points.map((x) => chip(x)).join('')}</div></div>` : ''}
        ${p.facts?.length ? `<div class="ad-block"><div class="k">事实</div><div class="dim">${esc(p.facts.join('；'))}</div></div>` : ''}
        <div class="ad-block"><div class="k">建议基础标签</div><div>${tagsChips(p.base_tags) || '<span class="dim">未识别，请从素材库标签里选</span>'}</div></div>
        ${p.fit && Object.keys(p.fit).length ? `<div class="ad-block"><div class="k">fit</div><div>${tagsChips(p.fit)}</div></div>` : ''}
        ${warnings.length ? `<div class="warnbox">${warnings.map((w) => `<div>⚠ ${esc(w)}</div>`).join('')}</div>` : ''}
        <div class="actions">
          <button class="primary" data-act="recommend">按预期标签召回参考</button>
          <button class="ghost small" data-act="refresh-session">刷新</button>
        </div>
      </div>
    </section>`;
  }

  function recommendationCard(s) {
    const rec = s.recommendation;
    if (!rec) {
      return `<section class="panel"><div class="panel-head"><h2>3 · 选参考</h2></div><div class="panel-body dim">点上面的“按预期标签召回参考”，或去素材库 / 角色库自己挑。</div></section>`;
    }
    const cards = rec.cards || [];
    if (!cards.length) {
      return `<section class="panel"><div class="panel-head"><h2>3 · 选参考</h2></div><div class="panel-body">
        <div class="warnbox">${(rec.warnings?.length ? rec.warnings : ['素材库和角色库为空或没有合适的参考。']).map((w) => `<div>⚠ ${esc(w)}</div>`).join('')}</div>
        <div class="actions">
          <button class="primary" data-act="go-materials">去素材库上传 / 挑选</button>
          <button class="ghost" data-act="go-characters">去角色库挑选</button>
        </div>
      </div></section>`;
    }
    const expected = rec.expectedTags || null;
    const expectedChips = expected
      ? `${tagsChips(expected.base)}${tagsChips(expected.fit)}${(expected.keywords || []).map((x) => chip(x, 'custom')).join('')}`
      : '';
    const sourceText = rec.source === 'rules' ? '规则召回（素材 + 角色）' : rec.source === 'director' ? '导演推荐' : '按标签回退';
    return `<section class="panel">
      <div class="panel-head"><h2>3 · 选参考</h2><span class="hint">${sourceText} · 候选 ${esc(rec.candidates?.count ?? cards.length)}/${esc(rec.candidates?.total ?? cards.length)}</span></div>
      <div class="panel-body">
        ${expected ? `<div class="ad-block"><div class="k">导演预期标签</div><div>${expectedChips || '<span class="dim">没有可用标签，按最近入库排序</span>'}</div></div>` : ''}
        ${rec.warnings?.length ? `<div class="warnbox">${rec.warnings.map((w) => `<div>⚠ ${esc(w)}</div>`).join('')}</div>` : ''}
        <div class="ad-pick-grid">
          ${cards
            .map((card) => {
              const kind = kindOfCard(card);
              const cardId = card.id || card.material_id || '';
              const matched = Array.isArray(card.matched) ? card.matched : [];
              const matchText = matched.length
                ? `<div class="ad-match">${matched.slice(0, 8).map((item) => chip(`${item.label} +${item.points}`, 'ok')).join('')}</div>`
                : '';
              const scoreText =
                card.score != null
                  ? `匹配 ${Number(card.score)} 分`
                  : card.confidence != null
                    ? `置信度 ${(Number(card.confidence) * 100).toFixed(0)}%`
                    : '';
              return `<div class="ad-pick-card${card.primary ? ' primary' : ''}">
                <div class="ad-pick-img">${card.imageUrl ? `<img src="${esc(card.imageUrl)}" alt="">` : '<div class="empty">无图</div>'}</div>
                <div class="ad-pick-body">
                  <div class="ad-pick-title"><b>${esc(card.display_name || cardId)}</b><span class="mono dim">${KIND_TEXT[kind]} · ${esc(cardId)}</span></div>
                  <div>${tagsChips(card.tags)}</div>
                  ${matchText}
                  ${card.reason ? `<div class="ad-reason">${esc(card.reason)}</div>` : ''}
                  ${scoreText ? `<div class="meta">${scoreText}</div>` : ''}
                  <div class="actions"><button class="${card.primary ? 'primary' : ''} small" data-act="select-reference" data-kind="${kind}" data-id="${esc(cardId)}">选这个</button></div>
                </div>
              </div>`;
            })
            .join('')}
        </div>
        <div class="actions">
          <button class="ghost small" data-act="go-materials">浏览素材库</button>
          <button class="ghost small" data-act="go-characters">浏览角色库</button>
          <button class="ghost small" data-act="recommend">重新召回</button>
        </div>
      </div>
    </section>`;
  }

  function referenceCard(s) {
    const ref = s.reference;
    if (!ref) return '';
    const tags = ref.overrideTags || ref.tags || {};
    const kind = kindOfRef(ref);
    const id = idOfRef(ref);
    const canEdit = !['generating', 'committing', 'committed'].includes(s.state);
    return `<section class="panel">
      <div class="panel-head"><h2>3 · 参考${KIND_TEXT[kind]}</h2><span class="hint">图与标签绑定</span></div>
      <div class="panel-body ad-ref-row">
        <div class="ad-ref-img">${ref.imageUrl ? `<img src="${esc(ref.imageUrl)}" alt="">` : '<div class="empty">无图</div>'}</div>
        <div class="ad-ref-meta">
          <div><b>${esc(ref.snapshot?.display_name || id)}</b> <span class="mono dim">${KIND_TEXT[kind]} · ${esc(id)}</span></div>
          <div class="ad-block">${tagsChips(tags) || '<span class="dim">没有标签</span>'}</div>
          ${ref.reason ? `<div class="ad-reason">${esc(ref.reason)}</div>` : ''}
          <div class="actions">
            ${canEdit
              ? `<button class="ghost small" data-act="change-reference">换参考</button>
                 <button class="ghost small" data-act="edit-tags">调整本次标签</button>`
              : `<span class="dim">${s.state === 'committed' ? '已入库，参考已锁定' : '生成/入库中，参考已锁定'}</span>`}
          </div>
        </div>
      </div>
    </section>`;
  }

  function promptCard(s) {
    const ref = s.reference;
    if (!ref) return '';
    const prompt = s.prompt || {};
    const scenePrompt = s.scenePrompt || {};
    const validation = prompt.validation || {};
    const sceneValidation = scenePrompt.validation || {};
    const imageMode = s.imageMode === 'single' ? 'single' : 'separate';
    const framing = s.compositeFraming === 'full_body' ? 'full_body' : 'half_body';
    const single = imageMode === 'single';
    const generating = s.state === 'generating' || Boolean(s.sceneGeneration?.activeAttemptId);
    const modeLocked = ['generating', 'committing', 'committed'].includes(s.state);
    const modeDisabled = generating || modeLocked;
    const provider = W.config?.provider || 'gpt-image';
    const singleProvider = provider === 'mock' ? 'mock' : 'gpt-image';
    const size = prompt.size || W.config?.imageSize || '1536*1024';
    const sceneSize = scenePrompt.size || W.config?.sceneSize || '1536*864';
    const sizes = [...new Set([size, ...(W.config?.allowedSizes || ['1536*1024', '960*1696', '1024*1024'])])];
    const context = ref.sceneContext;
    const isCharacterReference = kindOfRef(ref) === 'character';
    const characterBgEnabled = ref.useBackgroundVlm !== false;
    const characterBgDisabled = modeDisabled || s.state === 'preview_ready';
    const sceneChips = [
      ['场景/背景', sceneValidation.hasScene],
      ['真实生活场景', sceneValidation.hasRealLife],
      ['无人物', sceneValidation.hasNoPeople],
      ['无文字/水印', sceneValidation.hasNoText],
    ].map(([label, ok]) => chip(label, ok ? 'ok' : 'bad')).join('');
    const modeControls = `<div class="form-grid" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px">
      <label class="field">图片生成模式
        <select id="adImageMode" ${modeDisabled ? 'disabled' : ''}>
          <option value="separate"${imageMode === 'separate' ? ' selected' : ''}>独立角色卡 + 场景图（默认）</option>
          <option value="single"${imageMode === 'single' ? ' selected' : ''}>单张合成图（人物已在场景中）</option>
        </select>
      </label>
      ${single ? `<label class="field">人物构图
        <select id="adCompositeFraming" ${modeDisabled ? 'disabled' : ''}>
          <option value="half_body"${framing === 'half_body' ? ' selected' : ''}>半身构图</option>
          <option value="full_body"${framing === 'full_body' ? ' selected' : ''}>全身构图</option>
        </select>
      </label>` : ''}
    </div>
    ${isCharacterReference ? `<label class="check"><input id="adUseCharacterBackgroundVlm" type="checkbox"${characterBgEnabled ? ' checked' : ''} ${characterBgDisabled ? 'disabled' : ''}> 用 VLM 提取角色卡背景，作为生图 prompt 的参考（默认开）</label>
      <div class="meta">${characterBgEnabled ? '下次写 prompt 时会识别角色卡背景；如果判定为摄影棚/纯色/影楼，会只保留色调和光线并改写为真实生活场景。' : '已关闭：场景只按标签和产品语境生成，不读取角色卡背景。'}${characterBgDisabled && s.state === 'preview_ready' ? ' 已生成预览后不能切换，请先重新选参考。' : ''}</div>` : ''}
    ${s.state === 'committed' ? '<div class="meta">已入库，图片模式锁定；如需切换请新建会话。</div>' : ''}`;
    const contextLabel = single
      ? (isCharacterReference
          ? (characterBgEnabled ? '参考图背景（VLM 提取角色卡背景，用于合成场景）' : '参考图背景（角色卡不参与背景提取，用于合成场景）')
          : '参考图背景（VLM 描述，用于合成场景）')
      : isCharacterReference
        ? (characterBgEnabled ? '参考图背景（VLM 提取角色卡背景，用于场景 prompt）' : '参考图背景（角色卡不参与背景提取）')
        : '参考图背景（VLM 描述，用于场景 prompt）';
    const contextEmpty = isCharacterReference
      ? (characterBgEnabled
          ? '还没有背景描述：点“导演写 prompt”时会识别角色卡背景；识别失败则按产品语境生成真实生活场景。'
          : '角色卡不参与背景提取；场景将按产品语境生成真实生活场景。')
      : '还没有背景描述：点“导演写 prompt”时会自动识别参考图背景。';
    const contextBox = `<div class="form-section-title">${contextLabel}</div>
      <div class="ad-vlm-box">
        ${context ? `<div class="ad-vlm-desc">${esc(context.description || '')}${context.backgroundType ? ` · 背景类型：${esc(context.backgroundType)}${context.studioBackdrop ? '（将改写为实景）' : ''}` : ''}${context.palette ? ` · 色调：${esc(context.palette)}` : ''}${context.lighting ? ` · 光线：${esc(context.lighting)}` : ''}</div>` : `<div class="meta">${contextEmpty}</div>`}
      </div>`;

    if (single) {
      return `<section class="panel">
        <div class="panel-head"><h2>4 · 生图 prompt（单张合成图）</h2><span class="hint">gpt-image-2 · 人物 + 真实场景合成在一张 16:9 图</span></div>
        <div class="panel-body">
          ${modeControls}
          <div class="ad-rule-line">${prompt.final ? `${compositeValidationChips(validation, framing)} ${validation.ok ? '' : '<span class="badge warn">合成图 prompt 缺少要求</span>'}` : '<span class="dim">合成图 prompt 还没生成。</span>'}</div>
          <label class="field">合成图 prompt（单人 + 真实场景，可编辑）
            <textarea id="adPromptText" rows="8" ${generating ? 'disabled' : ''}>${esc(prompt.final || '')}</textarea>
          </label>
          ${contextBox}
          <div class="form-grid three" style="margin-top:10px">
            <label class="field">provider
              <select id="adProvider" ${generating ? 'disabled' : ''}>
                <option value="gpt-image"${singleProvider === 'gpt-image' ? ' selected' : ''}>gpt-image-2（真实生图）</option>
                <option value="mock"${singleProvider === 'mock' ? ' selected' : ''}>mock（免费占位）</option>
              </select>
            </label>
            <label class="field">合成图尺寸
              <input value="${esc(sceneSize)}" disabled>
            </label>
            <label class="field">seed
              <input id="adSeed" type="number" placeholder="留空自动随机" ${generating ? 'disabled' : ''}>
            </label>
          </div>
          <div class="meta">合成图使用场景尺寸 ${esc(sceneSize)}（在设置里改）；单图会入库为角色，并作为第 8 步视频的唯一参考图。</div>
          <div class="warnbox ${singleProvider === 'mock' ? 'hidden' : ''}" id="adCostWarn">真实生图会提交 1 张合成图，产生费用；重生成会再提交。</div>
          <div class="actions">
            <button class="ghost small" data-act="save-prompt" ${generating ? 'disabled' : ''}>保存合成图 prompt</button>
            <button class="ghost small" data-act="write-prompt" ${generating ? 'disabled' : ''}>${prompt.final ? '导演重写合成图 prompt' : '导演写合成图 prompt'}</button>
            <button class="primary" data-act="generate" ${generating || !prompt.final ? 'disabled' : ''}>${generating ? '生图中…' : '▶ 生成合成图'}</button>
            <button class="ghost small" data-act="change-reference" ${generating ? 'disabled' : ''}>换参考</button>
          </div>
        </div>
      </section>`;
    }

    return `<section class="panel">
      <div class="panel-head"><h2>4 · 生图 prompt（角色 + 场景）</h2><span class="hint">gpt-image-2 · 角色图 + 真实生活场景背景</span></div>
      <div class="panel-body">
        ${modeControls}
        <div class="ad-rule-line">${prompt.final ? `${validationChips(validation)} ${validation.ok ? '' : '<span class="badge warn">角色 prompt 缺少必需子句</span>'}` : '<span class="dim">角色 prompt 还没生成。</span>'}</div>
        <label class="field">角色 prompt（主视半身 + 三视图，可编辑）
          <textarea id="adPromptText" rows="7" ${generating ? 'disabled' : ''}>${esc(prompt.final || '')}</textarea>
        </label>
        ${contextBox}
        <div class="ad-rule-line">${scenePrompt.final ? `${sceneChips} ${sceneValidation.ok ? '' : '<span class="badge warn">场景 prompt 缺少要求</span>'}` : '<span class="dim">场景 prompt 还没生成。</span>'}</div>
        <label class="field">场景 prompt（真实生活场景，可编辑）
          <textarea id="adScenePromptText" rows="6" ${generating ? 'disabled' : ''}>${esc(scenePrompt.final || '')}</textarea>
        </label>
        <div class="meta">gpt-image 场景是文生图，没有独立负向字段；真实生活场景和排除项都写进场景 prompt。Wan 视频仍使用固定负面词：${esc(W.config?.fixedNegative || '多人，换脸，文字，水印，夸张美颜，年龄变化，不同发型')}</div>
        <div class="form-grid three" style="margin-top:10px">
          <label class="field">provider
            <select id="adProvider" ${generating ? 'disabled' : ''}>
              <option value="gpt-image"${provider === 'gpt-image' ? ' selected' : ''}>gpt-image-2（真实生图）</option>
              <option value="mock"${provider === 'mock' ? ' selected' : ''}>mock（免费占位）</option>
              <option value="wan"${provider === 'wan' ? ' selected' : ''}>wan（旧 · 真实生图）</option>
            </select>
          </label>
          <label class="field">角色尺寸
            <select id="adSize" ${generating ? 'disabled' : ''}>${sizes.map((x) => `<option value="${esc(x)}"${x === size ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select>
          </label>
          <label class="field">seed（wan 旧链路用）
            <input id="adSeed" type="number" placeholder="留空自动随机" ${generating ? 'disabled' : ''}>
          </label>
        </div>
        <div class="meta">场景尺寸：${esc(sceneSize)}（在设置里改）</div>
        <div class="warnbox ${provider === 'mock' ? 'hidden' : ''}" id="adCostWarn">真实生图会提交角色图和场景图两张，产生费用；重生成会再提交。</div>
        <div class="actions">
          <button class="ghost small" data-act="save-prompt" ${generating ? 'disabled' : ''}>保存角色 prompt</button>
          <button class="ghost small" data-act="save-scene-prompt" ${generating ? 'disabled' : ''}>保存场景 prompt</button>
          <button class="ghost small" data-act="write-prompt" ${generating ? 'disabled' : ''}>${prompt.final ? '导演重写角色+场景' : '导演写角色+场景 prompt'}</button>
          <button class="ghost small" data-act="write-scene-prompt" ${generating ? 'disabled' : ''}>只重写场景</button>
          <button class="primary" data-act="generate" ${generating || !prompt.final || !scenePrompt.final ? 'disabled' : ''}>${generating ? '生图中…' : '▶ 生成角色图 + 场景图'}</button>
          <button class="ghost small" data-act="generate-character" ${generating || !prompt.final ? 'disabled' : ''}>只生成角色</button>
          <button class="ghost small" data-act="change-reference" ${generating ? 'disabled' : ''}>换参考</button>
        </div>
      </div>
    </section>`;
  }

  function generatingCard(s) {
    const aid = s.generation?.activeAttemptId;
    const attempt = aid ? attemptById(s, aid) : (s.generation?.attempts || []).slice(-1)[0];
    return `<section class="panel">
      <div class="panel-head"><h2>5 · 生图中</h2><span class="hint">${attempt ? esc(ATTEMPT_TEXT[attempt.status] || attempt.status) : '准备中'}</span></div>
      <div class="panel-body">
        ${attempt ? `<div class="meta">attempt ${esc(attempt.attemptId)} · ${esc(attempt.provider)} · seed ${esc(attempt.seed)} · run ${esc(attempt.runId || '—')} · job ${esc(attempt.jobId || '—')} · poll ${esc(attempt.polls || 0)}</div>` : ''}
        <div class="ad-progress"><div class="ad-progress-bar"></div></div>
        <div class="term ad-genlog" id="adGenLog">${W.logs.filter((log) => log.sessionId === s.id).slice(-120).map((log) => `<div class="term-line stream-${esc(log.stream || 'cli')}"><span class="t">${esc(String(log.at || '').slice(11, 19))}</span><span class="m">${esc(log.line)}</span></div>`).join('') || '<div class="term-empty">等待日志…</div>'}</div>
        <div class="actions"><button class="danger small" data-act="cancel">取消生图</button><button class="ghost small" data-act="refresh-session">刷新状态</button></div>
      </div>
    </section>`;
  }

  function previewCard(s) {
    const attempts = (s.generation?.attempts || []).filter((item) => item.assetUrl || item.status === 'submitted' || item.status === 'failed');
    const sceneAttempts = (s.sceneGeneration?.attempts || []).filter((item) => item.assetUrl || item.status === 'submitting' || item.status === 'failed');
    const chosen = selectedAttempt(s);
    const chosenScene = selectedSceneAttempt(s);
    const chosenId = chosen?.attemptId;
    const sceneId = chosenScene?.attemptId;
    const sceneBusy = Boolean(s.sceneGeneration?.activeAttemptId);
    const single = s.imageMode === 'single';
    if (single) {
      return `<section class="panel">
        <div class="panel-head"><h2>6 · 预览 / 选择（合成图）</h2><span class="hint">${chosen ? esc(ATTEMPT_TEXT[chosen.status] || chosen.status) : '还没有合成图结果'}</span></div>
        <div class="panel-body">
          <div class="form-section-title">合成图（人物 + 场景）</div>
          ${chosen?.assetUrl ? `<div class="ad-preview-hero"><img data-act="lightbox" data-src="${esc(chosen.assetUrl)}" src="${esc(chosen.assetUrl)}" alt=""></div>` : '<div class="empty">还没有成功的合成图。</div>'}
          <div class="form-section-title">合成图 attempt</div>
          <div class="ad-attempt-strip">
            ${attempts.map((item) => `<div class="ad-attempt${item.attemptId === chosenId ? ' active' : ''}" data-act="select-attempt" data-id="${esc(item.attemptId)}">
              ${item.assetUrl ? `<img src="${esc(item.assetUrl)}" loading="lazy" alt="">` : `<div class="ad-attempt-status">${esc(ATTEMPT_TEXT[item.status] || item.status)}</div>`}
              <div class="ad-attempt-label">${esc(item.attemptId.slice(-6))} · ${esc(item.compositeFraming || s.compositeFraming || 'half_body')} · ${esc(ATTEMPT_TEXT[item.status] || item.status)}</div>
            </div>`).join('')}
          </div>
          <div class="actions">
            <button class="primary" data-act="commit" ${chosen?.status === 'succeeded' ? '' : 'disabled'}>采用合成图并入库</button>
            <button class="ghost small" data-act="regenerate" ${chosen?.status === 'succeeded' || s.state === 'preview_ready' ? '' : 'disabled'}>再生成合成图</button>
            <button class="ghost small" data-act="focus-prompt">修改合成图 prompt 后重生成</button>
          </div>
          <div class="meta">这张图会入库为角色，并作为第 8 步视频的唯一参考图；不会生成独立场景图。</div>
        </div>
      </section>`;
    }
    return `<section class="panel">
      <div class="panel-head"><h2>6 · 预览 / 选择（角色 + 场景）</h2><span class="hint">${chosen ? esc(ATTEMPT_TEXT[chosen.status] || chosen.status) : '还没有角色结果'} · ${chosenScene ? esc(ATTEMPT_TEXT[chosenScene.status] || chosenScene.status) : sceneBusy ? '场景生成中' : '还没有场景结果'}</span></div>
      <div class="panel-body">
        <div class="form-grid" style="grid-template-columns:repeat(2,minmax(0,1fr));gap:12px">
          <div>
            <div class="form-section-title">角色三视图</div>
            ${chosen?.assetUrl ? `<div class="ad-preview-hero"><img data-act="lightbox" data-src="${esc(chosen.assetUrl)}" src="${esc(chosen.assetUrl)}" alt=""></div>` : '<div class="empty">还没有成功的角色图。</div>'}
          </div>
          <div>
            <div class="form-section-title">场景背景</div>
            ${chosenScene?.assetUrl ? `<div class="ad-preview-hero"><img data-act="lightbox" data-src="${esc(chosenScene.assetUrl)}" src="${esc(chosenScene.assetUrl)}" alt=""></div>` : `<div class="empty">${sceneBusy ? '场景生成中…' : '还没有成功的场景图。'}</div>`}
          </div>
        </div>
        <div class="form-section-title">角色 attempt</div>
        <div class="ad-attempt-strip">
          ${attempts.map((item) => `<div class="ad-attempt${item.attemptId === chosenId ? ' active' : ''}" data-act="select-attempt" data-id="${esc(item.attemptId)}">
            ${item.assetUrl ? `<img src="${esc(item.assetUrl)}" loading="lazy" alt="">` : `<div class="ad-attempt-status">${esc(ATTEMPT_TEXT[item.status] || item.status)}</div>`}
            <div class="ad-attempt-label">${esc(item.attemptId.slice(-6))} · ${esc(item.provider)} · ${esc(ATTEMPT_TEXT[item.status] || item.status)}</div>
          </div>`).join('')}
        </div>
        <div class="form-section-title">场景 attempt</div>
        <div class="ad-attempt-strip">
          ${sceneAttempts.length ? sceneAttempts.map((item) => `<div class="ad-attempt${item.attemptId === sceneId ? ' active' : ''}" data-act="select-scene" data-id="${esc(item.attemptId)}">
            ${item.assetUrl ? `<img src="${esc(item.assetUrl)}" loading="lazy" alt="">` : `<div class="ad-attempt-status">${esc(ATTEMPT_TEXT[item.status] || item.status)}</div>`}
            <div class="ad-attempt-label">${esc(item.attemptId.slice(-6))} · 场景 · ${esc(ATTEMPT_TEXT[item.status] || item.status)}</div>
          </div>`).join('') : '<div class="meta">还没有场景 attempt。</div>'}
        </div>
        ${sceneAttempts.some((item) => item.status === 'failed') ? `<div class="summary-box bad">场景生成失败：${esc(sceneAttempts.filter((item) => item.status === 'failed').at(-1)?.error || '未知错误')}</div>` : ''}
        <div class="actions">
          <button class="primary" data-act="commit" ${chosen?.status === 'succeeded' ? '' : 'disabled'}>采用角色并入库</button>
          <button class="ghost small" data-act="regenerate" ${chosen?.status === 'succeeded' || s.state === 'preview_ready' ? '' : 'disabled'}>再生成角色</button>
          <button class="ghost small" data-act="regenerate-scene" ${sceneBusy || !s.scenePrompt?.final ? 'disabled' : ''}>再生成场景</button>
          <button class="ghost small" data-act="focus-scene-prompt">修改场景 prompt 后重生成</button>
          <button class="ghost small" data-act="focus-prompt">修改角色 prompt 后重生成</button>
        </div>
        <div class="meta">角色图会入库；场景图只保存在会话里，用于第 8 步视频。</div>
      </div>
    </section>`;
  }

  function committedCard(s) {
    const commit = s.commit || {};
    return `<section class="panel">
      <div class="panel-head"><h2>7 · 已入库</h2><span class="hint">角色库</span></div>
      <div class="panel-body">
        <div class="ad-commit-row">
          <div class="state finished">${esc(commit.characterId || '—')}</div>
          <div>${commit.deduped ? '角色库已有同一张图，返回已有角色。' : '已写入角色库。'}</div>
        </div>
        <div class="meta">最终标签：${tagsText(s.reference?.overrideTags || s.reference?.tags || {}) || '—'}</div>
        <div class="actions">
          <button class="primary small" data-act="go-characters">查看角色库</button>
          <button class="ghost small" data-act="regenerate">再生成一张</button>
        </div>
      </div>
    </section>`;
  }

  function videoCard(s) {
    const video = s.video || {};
    const char = selectedAttempt(s);
    const scene = selectedSceneAttempt(s);
    const prompt = video.prompt || {};
    const settings = video.settings || { duration: 10, ratio: '16:9', resolution: '720P', audio: true, sceneMode: 'static', shootStyle: 'auto', shootStyleCustom: '', videoModel: '' };
    const attempts = video.attempts || [];
    const activeId = video.activeAttemptId;
    const selectedVideo = attempts.find((item) => item.videoAttemptId === video.selectedAttemptId)
      || [...attempts].reverse().find((item) => item.status === 'succeeded')
      || null;
    const active = attempts.find((item) => item.videoAttemptId === activeId) || attempts.at(-1) || null;
    const busy = Boolean(activeId);
    const single = s.imageMode === 'single';
    const speech = video.speech || {};
    const audioProfile = video.audioProfile || {};
    const audioPlan = video.audioPlan || {};
    const speechBusy = Boolean(W.speechBusy || speech.status === 'generating');
    const speechReady = speech.status === 'succeeded' && !speech.stale && Boolean(speech.assetUrl);
    const speechEnabled = settings.useSpeechReference === true;
    const speechNative = !speechEnabled || Boolean(video.multiSpeaker || video.ambiguousSpeaker || video.speechReason === 'no-lines');
    const referenceMode = speechEnabled && audioPlan.mode === 'reference';
    const sceneMode = settings.sceneMode === 'dynamic' ? 'dynamic' : 'static';
    const promptSceneMode = prompt.sceneMode || '';
    const sceneModeMismatch = Boolean(prompt.final)
      && ((promptSceneMode && promptSceneMode !== sceneMode) || (!promptSceneMode && sceneMode === 'dynamic'));
    const videoModel = settings.videoModel || W.config?.videoModel || 'wan3.0-video';
    const videoModelCandidates = Array.isArray(W.config?.videoModelCandidates) && W.config.videoModelCandidates.length
      ? W.config.videoModelCandidates.slice()
      : [{ value: 'wan3.0-video', label: 'wan3.0-video' }];
    if (!videoModelCandidates.some((item) => item.value === videoModel)) {
      videoModelCandidates.push({ value: videoModel, label: videoModel });
    }
    const shootStyle = ADCAST_SHOOT_STYLES.some(([key]) => key === settings.shootStyle) ? settings.shootStyle : 'auto';
    const shootStyleCustom = settings.shootStyleCustom || '';
    const promptShootStyle = prompt.shootStyle?.key || '';
    const missingShootStyle = Boolean(prompt.final) && !String(prompt.final).includes('【拍摄风格】');
    const shootStyleMismatch = Boolean(prompt.final) && (
      (promptShootStyle && promptShootStyle !== shootStyle)
      || (!promptShootStyle && shootStyle !== 'auto')
      || (shootStyle === 'custom' && (prompt.shootStyle?.custom || '') !== shootStyleCustom)
    );
    const confirmChecked = Boolean(W.videoConfirm || video.assets?.confirmed);
    const cost = referenceMode && audioPlan.seconds ? Number(audioPlan.costYuan || audioPlan.seconds * 0.6) : (Number(settings.duration) || 10) * 0.6;
    const canPrompt = single ? Boolean(char?.assetUrl) : Boolean(char?.assetUrl && scene?.assetUrl);
    const validation = prompt.validation || {};
    const profileSource = audioProfile.source === 'director' ? '导演撰写' : '标签/表现力推断';
    return `<section class="panel">
      <div class="panel-head"><h2>8 · 视频生成</h2><span class="hint">${esc(videoModel)} · ${!speechEnabled ? 'Wan 原生音频（未启用参考配音）' : speechNative ? 'Wan 原生音频' : 'Seed-Audio 参考配音'}</span></div>
      <div class="panel-body">
        ${single
          ? `<div class="ad-vlm-box">
              <b>合成参考图（人物 + 场景）</b>
              ${char?.assetUrl ? `<img src="${esc(char.assetUrl)}" style="width:100%;max-height:260px;object-fit:contain" alt="">` : '<div class="meta">没有成功合成图</div>'}
              <div class="meta mono">${esc(char?.attemptId || '—')}</div>
            </div>`
          : `<div class="form-grid" style="grid-template-columns:repeat(2,minmax(0,1fr));gap:12px">
              <div class="ad-vlm-box">
                <b>角色图</b>
                ${char?.assetUrl ? `<img src="${esc(char.assetUrl)}" style="width:100%;max-height:180px;object-fit:contain" alt="">` : '<div class="meta">没有成功角色图</div>'}
                <div class="meta mono">${esc(char?.attemptId || '—')}</div>
              </div>
              <div class="ad-vlm-box">
                <b>场景图</b>
                ${scene?.assetUrl ? `<img src="${esc(scene.assetUrl)}" style="width:100%;max-height:180px;object-fit:contain" alt="">` : '<div class="meta">没有成功场景图</div>'}
                <div class="meta mono">${esc(scene?.attemptId || '—')}</div>
              </div>
            </div>`}
        <label class="check"><input id="adVideoConfirm" type="checkbox"${confirmChecked ? ' checked' : ''} ${busy || !canPrompt ? 'disabled' : ''}> ${single ? '我确认使用以上合成图作为唯一参考图' : '我确认使用以上角色图和场景图'}</label>
        <div class="ad-rule-line">${prompt.final ? `${videoPromptChips(prompt.final)} ${validation.ok ? '' : '<span class="badge warn">缺少六段式标题</span>'}` : '<span class="dim">视频 prompt 还没生成：先点“导演写视频 prompt”。</span>'}</div>
        <div class="form-grid three">
          <label class="field">视频模型
            <select id="adVideoModel" ${busy || speechBusy ? 'disabled' : ''}>
              ${videoModelCandidates.map((item) => `<option value="${esc(item.value)}"${item.value === videoModel ? ' selected' : ''}>${esc(item.label || item.value)}</option>`).join('')}
            </select>
          </label>
          <label class="field">视频场景模式
            <select id="adVideoSceneMode" ${busy || speechBusy ? 'disabled' : ''}>
              <option value="static"${sceneMode === 'static' ? ' selected' : ''}>静态（背景稳定、环境音克制）</option>
              <option value="dynamic"${sceneMode === 'dynamic' ? ' selected' : ''}>动态（环境有运动、环境音更丰富）</option>
            </select>
          </label>
          <label class="field">拍摄风格
            <select id="adVideoShootStyle" ${busy || speechBusy ? 'disabled' : ''}>
              ${ADCAST_SHOOT_STYLES.map(([key, label]) => `<option value="${key}"${shootStyle === key ? ' selected' : ''}>${label}</option>`).join('')}
            </select>
          </label>
        </div>
        <div class="meta">${single ? '场景地点/室内外由这张唯一参考图决定。' : '场景地点/室内外由图片2决定。'}视频模型只影响本次生成请求；拍摄风格只写进视频 prompt 的【拍摄风格】段，不重做图片，也不改变场景地点和背景运动。静态：固定机位、按参考场景保留底噪；动态：在参考场景上增加环境运动，并按场景加入鸟鸣/人群/车流/杯碟等分层环境音。</div>
        ${shootStyle === 'custom' ? `<label class="field">自定义拍摄风格
          <input id="adVideoShootStyleCustom" maxlength="120" value="${esc(shootStyleCustom)}" placeholder="例如：手机竖屏自拍口播，暖调，轻微手持" ${busy || speechBusy ? 'disabled' : ''}>
        </label>` : ''}
        ${sceneModeMismatch ? '<div class="warnbox">场景模式已切换，当前视频 prompt 还是另一种模式；请重新点「导演写视频 prompt」。</div>' : ''}
        ${missingShootStyle ? '<div class="warnbox">当前视频 prompt 是旧五段式，缺少【拍摄风格】；请重新点「导演写视频 prompt」或在编辑框补一段。</div>' : ''}
        ${shootStyleMismatch && !missingShootStyle ? '<div class="warnbox">拍摄风格已切换，当前视频 prompt 还是另一种风格；请重新点「导演写视频 prompt」。</div>' : ''}
        ${single && /图片2|图2|场景参考图/u.test(prompt.final || '') ? '<div class="warnbox">单图模式只有一张参考图，视频 prompt 不要写“图片2/场景参考图”。</div>' : ''}
        <label class="field">视频 prompt（六段式，可编辑）
          <textarea id="adVideoPromptText" rows="12" ${busy || speechBusy ? 'disabled' : ''}>${esc(prompt.final || '')}</textarea>
        </label>
        <label class="check"><input id="adVideoSpeechRef" type="checkbox"${speechEnabled ? ' checked' : ''} ${busy || speechBusy ? 'disabled' : ''}> 使用 Seed-Audio 参考配音（不勾选则走 Wan 原生音频）</label>
        <div class="ad-speech-block">
          <div class="ad-speech-title"><b>台词配音（Seed-Audio 1.5）</b><span class="meta">${speechEnabled ? profileSource : '未启用'}</span></div>
          ${!speechEnabled
            ? `<div class="warnbox">未启用参考配音：将使用 Wan 原生音频（六段式 prompt + ${single ? '唯一合成参考图' : '角色图 + 场景图'}），不提交 reference_audio。</div>`
            : video.multiSpeaker
              ? `<div class="warnbox">检测到多个说话角色（${esc((video.speakers || []).join('、') || '多人')}）；Seed-Audio 配音仅支持单人，本次生成视频使用 Wan 原生音频。</div>`
              : video.ambiguousSpeaker
                ? '<div class="warnbox">说话人格式无法确定；为避免多人台词被单人朗读，本次生成视频使用 Wan 原生音频。</div>'
                : video.speechReason === 'no-lines'
                  ? '<div class="warnbox">当前 prompt 没有台词，无需配音；视频使用 Wan 原生音频。</div>'
                  : video.speechReason === 'prompt-invalid'
                    ? '<div class="warnbox">视频 prompt 缺少六段式段落，先补全后再生成配音。</div>'
                    : `<div class="ad-speech-profile">
                      <div><b>画面角色属性</b>${esc(audioProfile.character || '—')}</div>
                      <div><b>语气</b>${esc(audioProfile.tone || '—')}</div>
                      <div><b>节奏</b>${esc(audioProfile.pacing || '—')}</div>
                      <div><b>风格</b>${esc(audioProfile.style || '—')}</div>
                    </div>
                    <div class="meta">台词：${esc(video.speechLines || '（无）')}</div>
                    <div class="meta">预估约 ${esc(video.speechEstimate || 0)} 秒；超过 15 秒将截断为 Wan 参考。${speechBusy ? ' · 配音生成中…' : ''}</div>
                    <div class="actions">
                      <button class="ghost small" data-act="generate-speech" ${busy || speechBusy || !canPrompt || !prompt.final || validation.ok === false ? 'disabled' : ''}>${speechReady ? '重新生成配音' : '生成配音'}</button>
                    </div>
                    ${speech.assetUrl ? `<audio class="ad-speech-audio" controls preload="metadata" src="${esc(speech.assetUrl)}"></audio>` : ''}
                    ${speech.truncated ? `<div class="warnbox">原配音 ${esc(speech.durationSeconds || '—')} 秒，已截断为 ${esc(speech.referenceDurationSeconds || '15')} 秒作为 Wan 参考，超出部分丢弃。</div>` : ''}
                    ${speech.stale ? '<div class="warnbox">台词、角色或配音描述已改，请重新生成配音。</div>' : ''}
                    ${speech.error ? `<div class="warnbox">配音失败：${esc(speech.error.message || speech.error)}${speech.error.kept ? '（已保留上一版）' : ''}</div>` : ''}`}
        </div>
        <div class="form-grid three">
          <label class="field">时长${referenceMode ? '（由配音决定）' : '（2–30 秒）'}<input id="adVideoDuration" type="number" min="2" max="30" value="${esc(referenceMode ? (audioPlan.seconds || settings.duration || 10) : settings.duration || 10)}" ${busy || speechBusy || referenceMode ? 'disabled' : ''}></label>
          <label class="field">比例<select id="adVideoRatio" ${busy || speechBusy ? 'disabled' : ''}>${['16:9', '9:16', '1:1'].map((v) => `<option value="${v}"${settings.ratio === v ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
          <label class="field">分辨率<select id="adVideoResolution" ${busy || speechBusy ? 'disabled' : ''}><option value="720P" selected>720P</option></select></label>
        </div>
        <label class="check"><input id="adVideoAudio" type="checkbox"${referenceMode ? ' checked' : settings.audio !== false ? ' checked' : ''} ${busy || speechBusy || referenceMode ? 'disabled' : ''}> ${referenceMode ? '音频：Wan 参考本次配音（带音轨）' : '生成音频（背景音/BGM/台词）'}</label>
        <div class="meta">${referenceMode
          ? (audioPlan.needsSpeech ? '先生成配音后再计算视频时长与费用。' : `约 ¥${cost.toFixed(2)}（${esc(audioPlan.seconds)}s × ¥0.6/s，由配音时长决定）；提交前请确认。`)
          : `约 ¥${cost.toFixed(2)}（${settings.duration || 10}s × ¥0.6/s）；提交前请确认。`}</div>
        <div class="actions">
          <button class="ghost small" data-act="write-video-prompt" ${busy || speechBusy || !canPrompt ? 'disabled' : ''}>导演写视频 prompt</button>
          <button class="ghost small" data-act="save-video-prompt" ${busy || speechBusy ? 'disabled' : ''}>保存 prompt</button>
          <button class="ghost small" data-act="open-save-template" ${!selectedVideo?.assetUrl || busy ? 'disabled' : ''}>存为模板</button>
          <button class="primary" data-act="generate-video" ${busy || speechBusy || !canPrompt || !prompt.final || !confirmChecked || (!speechNative && !speechReady) || validation.ok === false ? 'disabled' : ''}>${busy ? '视频生成中…' : speechBusy ? '配音生成中…' : '▶ 生成视频'}</button>
          <button class="ghost small" data-act="poll-video" ${busy || !active?.taskId ? 'disabled' : ''}>继续查询</button>
          <button class="danger small" data-act="cancel-video" ${busy ? '' : 'disabled'}>停止本地等待</button>
        </div>
        ${active ? `<div class="meta">任务 ${esc(active.videoAttemptId)} · ${esc(active.status)} · ${esc(active.taskStatus || '')} · poll ${esc(active.polls || 0)}${active.error ? ` · <span class="bad">${esc(active.error)}</span>` : ''}</div>` : '<div class="meta">还没有视频任务。</div>'}
        ${active?.audioMode ? `<div class="meta">音轨：${active.audioMode === 'reference' ? 'Wan 参考 Seed-Audio 配音（带音轨）' : 'Wan 原生音频'}${active.audioModeRequested === 'reference' && active.audioMode !== 'reference' ? '（参考音频被拒绝，已回退）' : ''}</div>` : ''}
        ${active?.note ? `<div class="meta">说明：${esc(active.note)}</div>` : ''}
        ${active && ['submitted', 'unknown_after_restart', 'cancelled'].includes(active.status) && active.taskId ? '<div class="warnbox">任务已提交，远程可能仍在生成；请勿重复提交，点“继续查询”。</div>' : ''}
        ${selectedVideo?.assetUrl ? `<div class="ad-preview-hero" style="margin-top:10px"><video controls preload="metadata" src="${esc(selectedVideo.assetUrl)}" style="width:100%;max-height:420px"></video></div>` : ''}
        ${attempts.length ? `<div class="ad-attempt-strip">${attempts.map((item) => `<div class="ad-attempt${item.videoAttemptId === selectedVideo?.videoAttemptId ? ' active' : ''}" data-act="select-video" data-id="${esc(item.videoAttemptId)}">
          <div class="ad-attempt-status">${esc(ATTEMPT_TEXT[item.status] || item.status)}</div>
          <div class="ad-attempt-label">${esc(item.videoAttemptId.slice(-6))} · ${esc(item.duration)}s · ${esc(item.taskStatus || '')}</div>
        </div>`).join('')}</div>` : ''}
      </div>
    </section>`;
  }

  function errorCard(s) {
    if (!s.lastError) return '';
    return `<section class="panel"><div class="panel-head"><h2>操作失败</h2></div><div class="panel-body">
      <div class="summary-box bad"><b>${esc(s.lastError.code || 'ERROR')}</b><br>${esc(s.lastError.message || '')}${s.lastError.hint ? `<br><span class="dim">${esc(s.lastError.hint)}</span>` : ''}</div>
      <div class="actions">
        <button class="ghost small" data-act="refresh-session">刷新</button>
        ${s.state === 'interrupted' ? '<button class="primary small" data-act="refresh-session">重新加载会话</button>' : ''}
      </div>
    </div></section>`;
  }

  // ------------------------------------------------------------------ 素材库

  function tagOptions(field, selected) {
    const options = W.catalog?.base?.[field] || [];
    return options.map((value) => `<option value="${esc(value)}"${value === selected ? ' selected' : ''}>${esc(value)}</option>`).join('');
  }

  function renderMaterialsPane() {
    const pane = $('#adPaneMaterials');
    if (!pane) return;
    const items = W.materials?.items || [];
    const total = W.materials?.total ?? 0;
    pane.innerHTML = `<section class="panel">
      <div class="panel-head"><h2>素材库</h2><span class="hint">${total} 条 · 图与标签绑定</span></div>
      <div class="panel-body">
        <div class="ad-toolbar">
          <input id="admQuery" placeholder="搜索名称/标签" value="${esc($('#admQuery')?.value || '')}">
          <select id="admGender"><option value="">性别</option>${tagOptions('gender', $('#admGender')?.value || '')}</select>
          <select id="admAge"><option value="">年龄段</option>${tagOptions('age_band', $('#admAge')?.value || '')}</select>
          <select id="admRole"><option value="">身份</option>${tagOptions('role', $('#admRole')?.value || '')}</select>
          <button class="ghost small" data-act="filter-materials">筛选</button>
          <button class="primary small" data-act="open-upload">＋ 上传素材</button>
          <button class="ghost small" data-act="open-csv">CSV / 链接导入</button>
          <button class="ghost small" data-act="open-import">从历史运行导入</button>
        </div>
        ${items.length ? `<div class="ad-lib-grid">${items
          .map(
            (item) => `<div class="ad-lib-card">
              <div class="ad-lib-img">${item.imageUrl ? `<img data-act="lightbox" data-src="${esc(item.imageUrl)}" src="${esc(item.imageUrl)}" loading="lazy" alt="">` : '<div class="empty">无图</div>'}</div>
              <div class="ad-lib-body">
                <div class="ad-lib-title"><b>${esc(item.display_name || item.id)}</b><span class="mono dim">${esc(item.id)}</span></div>
                <div>${tagsChips(item.tags)}</div>
                ${item.source_kind === 'video' ? `<div class="meta">视频${item.duration_seconds ? ` · ${Number(item.duration_seconds).toFixed(1)}s` : ''}${item.frame_timestamp != null ? ` · 帧 ${item.frame_timestamp}s` : ''}</div>` : ''}
                <div class="actions">
                  <button class="ghost small" data-act="library-pick" data-kind="material" data-id="${esc(item.id)}">用作本次参考</button>
                  <button class="ghost small" data-act="archive" data-kind="material" data-id="${esc(item.id)}">归档</button>
                </div>
              </div>
            </div>`,
          )
          .join('')}</div>` : '<div class="empty">素材库是空的。上传一张图片或一段视频，选帧并填写标签。</div>'}
      </div>
    </section>`;
  }

  // ------------------------------------------------------------------ 角色库

  function renderCharactersPane() {
    const pane = $('#adPaneCharacters');
    if (!pane) return;
    const items = W.characters?.items || [];
    pane.innerHTML = `<section class="panel">
      <div class="panel-head"><h2>角色库</h2><span class="hint">${W.characters?.total ?? 0} 个 · 已确认的生图结果</span></div>
      <div class="panel-body">
        <div class="ad-toolbar">
          <input id="adcQuery" placeholder="搜索角色/标签" value="${esc($('#adcQuery')?.value || '')}">
          <button class="ghost small" data-act="filter-characters">搜索</button>
        </div>
        ${items.length ? `<div class="ad-lib-grid">${items
          .map(
            (item) => `<div class="ad-lib-card">
              <div class="ad-lib-img">${item.imageUrl ? `<img data-act="lightbox" data-src="${esc(item.imageUrl)}" src="${esc(item.imageUrl)}" loading="lazy" alt="">` : '<div class="empty">无图</div>'}</div>
              <div class="ad-lib-body">
                <div class="ad-lib-title"><b>${esc(item.display_name || item.id)}</b><span class="mono dim">${esc(item.id)}</span></div>
                <div>${tagsChips(item.tags)}</div>
                <div class="meta">参考图 ${esc(item.reference_count || 1)} 张</div>
                <div class="actions">
                  <button class="ghost small" data-act="library-pick" data-kind="character" data-id="${esc(item.id)}">用作本次参考</button>
                  <button class="ghost small" data-act="archive" data-kind="character" data-id="${esc(item.id)}">归档</button>
                </div>
              </div>
            </div>`,
          )
          .join('')}</div>` : '<div class="empty">角色库还是空的。走完一条 adcast 流程并点“采用并入库”后，结果会出现在这里。</div>'}
      </div>
    </section>`;
  }

  // ------------------------------------------------------------------ 数字人模板

  function dhPseudo(item) {
    return item;
  }

  function dhFitFromSnapshot(snapshotFit) {
    const out = {};
    for (const [field, tagId] of Object.entries(snapshotFit || {})) {
      const pairs = W.catalog?.fitTagIds?.[field] || {};
      const label = Object.keys(pairs).find((key) => pairs[key] === tagId);
      if (label) out[field] = label;
    }
    return out;
  }

  function renderDigitalHumansPane() {
    const pane = $('#adPaneDigitalHumans');
    if (!pane) return;
    const cfg = W.config || {};
    if (!W.dh.templates) {
      pane.innerHTML = '<section class="panel"><div class="panel-head"><h2>数字人模板</h2></div><div class="panel-body"><div class="meta">加载数字人库…</div></div></section>';
      return;
    }
    const templates = W.dh.templates.items || [];
    if (!W.dh.session) {
      pane.innerHTML = `<section class="panel">
        <div class="panel-head"><h2>数字人模板</h2><span class="hint">${templates.length} 个 · Seed-Audio 1.5 → ${esc(W.config?.videoModel || 'Wan 3.0')}</span></div>
        <div class="panel-body">
          <div class="ad-toolbar">
            <input id="adhQuery" placeholder="搜索名称/标签" value="${esc($('#adhQuery')?.value || '')}">
            <button class="ghost small" data-act="dh-filter">搜索</button>
            <button class="ghost small" data-act="dh-refresh">刷新</button>
            <button class="primary small" data-act="dh-open-create">＋ 新建模板</button>
          </div>
          ${cfg.seedAudioReady ? '' : '<div class="warnbox">Seed-Audio 未配置：请到「生图设置」填写 Base URL / Key。</div>'}
          ${templates.length
            ? `<div class="ad-lib-grid">${templates.map((item) => `<div class="ad-lib-card">
                <div class="ad-lib-img">${item.imageUrl ? `<img data-act="lightbox" data-src="${esc(item.imageUrl)}" src="${esc(item.imageUrl)}" loading="lazy" alt="">` : '<div class="empty">无图</div>'}</div>
                <div class="ad-lib-body">
                  <div class="ad-lib-title"><b>${esc(item.display_name || item.id)}</b><span class="mono dim">${esc(item.id)}</span></div>
                  <div>${tagsChips(item.base_tags)}</div>
                  ${item.identity?.description ? `<div class="meta">${esc(item.identity.description)}</div>` : ''}
                  ${item.promptPreview ? `<div class="ad-reason">${esc(item.promptPreview)}</div>` : ''}
                  <div class="actions">
                    <button class="ghost small" data-act="dh-use-template" data-id="${esc(item.id)}">用此模板生成</button>
                    <button class="ghost small" data-act="dh-archive" data-id="${esc(item.id)}">归档</button>
                  </div>
                </div>
              </div>`).join('')}</div>`
            : '<div class="empty">数字人库还是空的：点上方「新建模板」从任意历史 adcast 视频截帧，或走 adcast 第 8 步的「存为模板」。</div>'}
        </div>
      </section>`;
      return;
    }
    const s = W.dh.session;
    const template = s.template || {};
    const audio = s.audio || {};
    const video = s.video || {};
    const attempts = video.attempts || [];
    const selected = attempts.find((item) => item.videoAttemptId === video.selectedAttemptId) || attempts.at(-1) || null;
    const active = attempts.find((item) => item.videoAttemptId === video.activeAttemptId) || null;
    const audioGenerating = Boolean(W.dh.audioBusy || audio.status === 'generating');
    const videoActive = Boolean(video.activeAttemptId);
    const audioReady = audio.status === 'succeeded' && Boolean(audio.url) && !audio.stale;
    const draft = W.dh.draftLines != null ? W.dh.draftLines : (s.lines || '');
    const draftVoice = W.dh.draftVoice != null ? W.dh.draftVoice : (s.voice || '');
    const estimateSeconds = Math.max(1, Math.round(String(draft || '').replace(/\s/gu, '').length / 4.2));
    const cost = Number(s.videoEstimate?.costYuan || 0);
    const canVideo = audioReady && !s.audioTooLong && !videoActive && !audioGenerating;
    const videoModel = s.videoModel || W.config?.videoModel || 'wan3.0-video';
    const videoModelCandidates = Array.isArray(W.config?.videoModelCandidates) && W.config.videoModelCandidates.length
      ? W.config.videoModelCandidates.slice()
      : [{ value: 'wan3.0-video', label: 'wan3.0-video' }];
    if (!videoModelCandidates.some((item) => item.value === videoModel)) {
      videoModelCandidates.push({ value: videoModel, label: videoModel });
    }
    const pollable = !videoActive && attempts.some((item) => item.taskId && ['submitted', 'polling', 'unknown_after_restart', 'cancelled'].includes(item.status));
    pane.innerHTML = `<section class="panel">
      <div class="panel-head"><h2>数字人模板 · 生成</h2><span class="hint">${esc(template.displayName || s.templateId)} · ${esc(videoModel)}</span></div>
      <div class="panel-body ad-dh-layout">
        <div>
          <div class="ad-lib-card">
            <div class="ad-lib-img">${template.imageUrl ? `<img src="${esc(template.imageUrl)}" alt="">` : '<div class="empty">无图</div>'}</div>
            <div class="ad-lib-body">
              <div class="ad-lib-title"><b>${esc(template.displayName || s.templateId)}</b><span class="mono dim">${esc(s.templateId)}</span></div>
              <div>${tagsChips(template.baseTags)}</div>
              ${template.identity?.description ? `<div class="meta">${esc(template.identity.description)}</div>` : ''}
              <div class="actions"><button class="ghost small" data-act="dh-back">换模板</button></div>
            </div>
          </div>
          <div class="meta" style="margin-top:10px">先改台词/音色，再生成配音；配音成功后才能生成视频。台词或音色变了需要重新配音。</div>
        </div>
        <div>
          <label class="field">角色台词${videoActive || audioGenerating ? '（生成中已锁定）' : ''}
            <textarea id="adhLines" rows="6" ${videoActive || audioGenerating ? 'disabled' : ''}>${esc(draft)}</textarea>
          </label>
          <label class="field">配音音色（可选，仅本次会话）${videoActive || audioGenerating ? '（生成中已锁定）' : ''}
            <input id="adhVoice" maxlength="500" placeholder="例如：声音沉稳、浑厚，带一点烟嗓" value="${esc(draftVoice)}" ${videoActive || audioGenerating ? 'disabled' : ''}>
          </label>
          <div class="meta">${s.voice ? `已保存音色：${esc(s.voice)}` : '未设置音色，默认按参考图人物音色配音'}；文字描述只做提示级微调，基础音色仍由参考图决定。</div>
          <div class="ad-rule-line">
            <span class="meta" id="adhEstimate">预估约 ${estimateSeconds} 秒${estimateSeconds > 30 ? '（超过 Wan 30 秒上限）' : ''}</span>
            <button class="ghost small" data-act="dh-save-lines" ${videoActive || audioGenerating ? 'disabled' : ''}>保存台词与音色</button>
            <button class="primary small" data-act="dh-generate-audio" ${videoActive || audioGenerating ? 'disabled' : ''}>${audioGenerating ? '配音生成中…' : '生成配音'}</button>
          </div>
          <div class="meta">Seed-Audio 按 token 计费，价格以控制台为准；会生成配音 + 音效 + 配乐。</div>
          ${audio.error ? `<div class="warnbox">配音失败：${esc(audio.error.message || audio.error.code || '')}</div>` : ''}
          ${audio.status === 'succeeded' && audio.url ? `<div class="ad-dh-audio">
            <div class="form-section-title">配音（${esc(Number(audio.asset?.durationSeconds || 0).toFixed(2))}s${audio.stale ? ' · 台词或音色已改，需重新生成' : ''}）</div>
            <audio id="adhAudio" controls preload="metadata" src="${esc(audio.url)}"></audio>
            ${audio.subtitles?.length ? `<div class="meta">字幕：${audio.subtitles.map((item) => `<a href="${esc(item.url)}" target="_blank" rel="noreferrer">SRT ${esc(item.index + 1)}</a>`).join(' · ')}</div>` : ''}
          </div>` : ''}
          ${s.audioTooLong ? '<div class="warnbox">配音超过 Wan 单次 30 秒上限，请缩短台词后重新生成配音。</div>' : ''}
          <details class="ad-details"><summary>本次视频 prompt（模板只读，仅台词按本次替换）</summary><pre class="json">${esc(s.prompt?.final || '')}</pre></details>
          <label class="field">生成视频模型
            <select id="adhVideoModel" ${videoActive || audioGenerating ? 'disabled' : ''}>
              ${videoModelCandidates.map((item) => `<option value="${esc(item.value)}"${item.value === videoModel ? ' selected' : ''}>${esc(item.label || item.value)}</option>`).join('')}
            </select>
          </label>
          <div class="meta">仅影响本次视频提交；配音仍由 Seed-Audio 生成，不受模型选择影响。</div>
          <div class="ad-rule-line">
            <button class="primary small" data-act="dh-generate-video" ${canVideo ? '' : 'disabled'}>${videoActive ? '视频生成中…' : '▶ 生成视频'}</button>
            <button class="ghost small" data-act="dh-poll-video" ${pollable ? '' : 'disabled'}>继续查询</button>
            <button class="danger small" data-act="dh-cancel-video" ${videoActive ? '' : 'disabled'}>停止本地等待</button>
            <span class="meta">${s.videoEstimate ? `约 ¥${Number(s.videoEstimate.costYuan).toFixed(2)}（${s.videoEstimate.seconds}s × ¥0.6/s）` : `${cost ? `约 ¥${cost.toFixed(2)}` : '生成配音后显示费用'}`}</span>
          </div>
          <div class="meta">${s.videoMode === 'reference' ? '本次：Wan 参考 Seed-Audio 配音生成带音频视频（口型随配音）。' : s.videoMode === 'mux' ? '本次：配音超过 Wan 参考音频上限，回退静音视频 + 合入音轨。' : 'Wan 参考本次配音生成带音频视频；配音 ≤15 秒优先走参考音频，更长时回退合入。'}</div>
          ${video.lastError ? `<div class="warnbox">${esc(video.lastError.code || '')}：${esc(video.lastError.message || '')}${video.lastError.hint ? `（${esc(video.lastError.hint)}）` : ''}</div>` : ''}
          ${active ? `<div class="meta">任务 ${esc(active.videoAttemptId)} · ${esc(active.model || '')} · ${esc(active.status)} · ${esc(active.taskStatus || '')} · poll ${esc(active.polls || 0)}</div>` : ''}
          ${selected?.assetUrl ? `<div class="ad-preview-hero ad-dh-video" style="margin-top:10px"><video id="adhVideo" controls preload="metadata" src="${esc(selected.assetUrl)}"></video></div>` : ''}
          ${selected?.note ? `<div class="meta">${esc(selected.note)}</div>` : ''}
          ${selected?.audioMode ? `<div class="meta">音轨来源：${selected.audioMode === 'reference' ? 'Wan 参考配音（带音轨）' : 'ffmpeg 合入 Seed-Audio'}</div>` : ''}
          ${attempts.length ? `<div class="ad-attempt-strip">${attempts.map((item) => `<div class="ad-attempt${item.videoAttemptId === selected?.videoAttemptId ? ' active' : ''}" data-act="dh-select-video" data-id="${esc(item.videoAttemptId)}">
            <div class="ad-attempt-status">${esc(ATTEMPT_TEXT[item.status] || item.status)}</div>
            <div class="ad-attempt-label">${esc(item.videoAttemptId.slice(-6))} · ${esc(item.duration)}s</div>
          </div>`).join('')}</div>` : ''}
        </div>
      </div>
    </section>`;
  }

  async function useDhTemplate(id) {
    try {
      toast('正在准备数字人模板…');
      const result = await api('/api/adcast/digital-humans/sessions', { method: 'POST', body: { templateId: id } });
      W.dh.session = result.session;
      W.dh.draftLines = null;
      W.dh.draftVoice = null;
      W.dh.audioBusy = false;
      W.dh.deferRender = false;
      localStorage.setItem('adcastDhSessionId', result.session.id);
      renderDhView();
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function archiveDhTemplate(id) {
    if (!confirm(`归档数字人模板 ${id}？`)) return;
    try {
      await api(`/api/adcast/digital-humans/${encodeURIComponent(id)}/archive`, { method: 'POST', body: {} });
      W.dh.templates = null;
      if (W.dh.session?.templateId === id) W.dh.session = null;
      await loadDigitalHumans();
      toast('已归档');
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function syncDhLines() {
    if (!W.dh.session) return null;
    const el = $('#adhLines');
    const voiceEl = $('#adhVoice');
    const lines = el ? el.value : (W.dh.draftLines != null ? W.dh.draftLines : W.dh.session.lines);
    const voice = String(voiceEl ? voiceEl.value : (W.dh.draftVoice != null ? W.dh.draftVoice : (W.dh.session.voice || ''))).trim();
    if (lines === W.dh.session.lines && voice === (W.dh.session.voice || '')) {
      W.dh.draftLines = null;
      W.dh.draftVoice = null;
      return W.dh.session;
    }
    const sid = W.dh.session.id;
    const result = await api(`/api/adcast/digital-humans/sessions/${encodeURIComponent(sid)}`, { method: 'PATCH', body: { lines, voice } });
    if (W.dh.session?.id === sid) {
      W.dh.session = result.session;
      W.dh.draftLines = null;
      W.dh.draftVoice = null;
    }
    return W.dh.session;
  }

  async function saveDhLines() {
    try {
      await syncDhLines();
      renderDhView();
      toast('台词与音色已保存');
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function generateDhAudio() {
    if (!W.dh.session) return;
    const sid = W.dh.session.id;
    try {
      await syncDhLines();
      if (!String(W.dh.session?.lines || '').trim()) return toast('先输入角色台词', true);
      if (!localStorage.getItem('adcastDhAudioAck')) {
        if (!confirm('Seed-Audio 按 token 计费，是否继续生成配音？')) return;
        localStorage.setItem('adcastDhAudioAck', '1');
      }
      W.dh.audioBusy = true;
      renderDhView();
      const result = await api(`/api/adcast/digital-humans/sessions/${encodeURIComponent(sid)}/audio`, { method: 'POST', body: {} });
      if (W.dh.session?.id !== sid) return;
      W.dh.session = result.session;
      W.dh.draftLines = null;
      W.dh.draftVoice = null;
      W.dh.audioBusy = false;
      renderDhView();
      if (result.warnings?.length) toast(result.warnings[0], true);
      else toast('配音已生成');
    } catch (err) {
      if (W.dh.session?.id !== sid) return;
      W.dh.audioBusy = false;
      renderDhView();
      toast(err.message, true);
      loadDhSession(sid).catch(() => {});
    }
  }

  async function generateDhVideo() {
    if (!W.dh.session) return;
    const sid = W.dh.session.id;
    try {
      await syncDhLines();
      const s = W.dh.session;
      if (!s || s.id !== sid) return;
      if (s.audio?.status !== 'succeeded') return toast('先生成配音', true);
      if (s.audio.stale) return toast('台词或音色已修改，请重新生成配音', true);
      const videoModel = $('#adhVideoModel')?.value || s.videoModel || W.config?.videoModel || '';
      const modelLabel = videoModel || W.config?.videoModel || 'Wan 3.0';
      const cost = Number(s.videoEstimate?.costYuan || 0);
      if (!localStorage.getItem('adcastDhVideoAck')) {
        if (!confirm(`${modelLabel} 视频${cost ? `约 ¥${cost.toFixed(2)}` : ''}，是否生成？`)) return;
        localStorage.setItem('adcastDhVideoAck', '1');
      }
      const result = await api(`/api/adcast/digital-humans/sessions/${encodeURIComponent(sid)}/video`, { method: 'POST', body: { videoModel } });
      if (W.dh.session?.id !== sid) return;
      W.dh.session = result.session;
      renderDhView();
      toast(`已提交 ${modelLabel} 视频任务`);
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function pollDhVideo() {
    if (!W.dh.session) return;
    const sid = W.dh.session.id;
    const attempt = [...(W.dh.session.video?.attempts || [])].reverse().find((item) => item.taskId && ['submitted', 'polling', 'unknown_after_restart', 'cancelled'].includes(item.status));
    if (!attempt) return toast('没有可继续查询的任务', true);
    try {
      const result = await api(`/api/adcast/digital-humans/sessions/${encodeURIComponent(sid)}/video/attempts/${encodeURIComponent(attempt.videoAttemptId)}/poll`, { method: 'POST', body: {} });
      if (W.dh.session?.id !== sid) return;
      W.dh.session = result.session;
      renderDhView();
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function cancelDhVideo() {
    if (!W.dh.session) return;
    const sid = W.dh.session.id;
    try {
      const result = await api(`/api/adcast/digital-humans/sessions/${encodeURIComponent(sid)}/video/cancel`, { method: 'POST', body: {} });
      if (W.dh.session?.id !== sid) return;
      W.dh.session = result.session;
      renderDhView();
      toast(result.cancelled ? '已停止本地等待；远程任务可能继续计费' : '没有正在运行的任务');
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function selectDhVideo(id) {
    if (!W.dh.session || !id) return;
    if (W.dh.session.video?.activeAttemptId) return toast('视频生成中不能切换选中结果', true);
    const sid = W.dh.session.id;
    try {
      const result = await api(`/api/adcast/digital-humans/sessions/${encodeURIComponent(sid)}/video/attempts/${encodeURIComponent(id)}/select`, { method: 'POST', body: {} });
      if (W.dh.session?.id !== sid) return;
      W.dh.session = result.session;
      renderDhView();
    } catch (err) {
      toast(err.message, true);
    }
  }

  function normalizeTemplateSource(item) {
    const raw = { ...(item.baseTags || item.tags || {}) };
    const marks = Array.isArray(raw.marks) ? raw.marks.slice() : raw.marks ? [raw.marks] : [];
    delete raw.marks;
    const fit = item.fit && typeof item.fit === 'object' && !item.fitTagIds
      ? { ...item.fit }
      : dhFitFromSnapshot(item.fitTagIds || {});
    return {
      key: item.key || `${item.sessionId}::${item.videoAttemptId}`,
      sessionId: item.sessionId,
      videoAttemptId: item.videoAttemptId,
      assetUrl: item.assetUrl || item.videoUrl || '',
      durationSeconds: Number(item.durationSeconds || item.asset?.durationSeconds || item.duration || 0) || 10,
      prompt: item.prompt || '',
      displayName: item.displayName || '数字人',
      tags: raw,
      fit,
      marks,
    };
  }

  function currentSessionSources() {
    if (!W.session) return [];
    const ref = W.session.reference || {};
    return (W.session.video?.attempts || [])
      .filter((item) => item.status === 'succeeded' && item.assetUrl && String(item.prompt || W.session.video?.prompt?.final || '').trim())
      .map((item) => normalizeTemplateSource({
        key: `${W.session.id}::${item.videoAttemptId}`,
        sessionId: W.session.id,
        videoAttemptId: item.videoAttemptId,
        assetUrl: item.assetUrl,
        durationSeconds: item.asset?.durationSeconds || item.duration,
        prompt: item.prompt || W.session.video?.prompt?.final || '',
        displayName: ref.snapshot?.display_name || '数字人',
        baseTags: ref.overrideTags || ref.tags || {},
        fitTagIds: ref.snapshot?.fit || {},
      }));
  }

  async function loadTemplateSources() {
    let sources = [];
    try {
      const data = await api('/api/adcast/digital-humans/sources?limit=40');
      sources = (data.items || []).map(normalizeTemplateSource);
    } catch {
      /* 历史来源失败时仍允许使用当前会话的视频 */
    }
    for (const item of currentSessionSources()) {
      if (!sources.some((source) => source.key === item.key)) sources.unshift(item);
    }
    return sources;
  }

  function newTemplateDraft(sources, initial, mode) {
    return {
      sources,
      key: initial.key,
      mode,
      timestampSec: initial.durationSeconds / 2,
      name: initial.displayName,
      tags: { ...initial.tags },
      fit: { ...initial.fit },
      marks: initial.marks.slice(),
    };
  }

  async function openSaveTemplateModal(attemptId) {
    try {
      const sources = await loadTemplateSources();
      if (!sources.length) return toast('还没有成功的视频可以存模板', true);
      const currentId = W.session?.id;
      const initial = sources.find((item) => item.sessionId === currentId && item.videoAttemptId === attemptId)
        || sources.find((item) => item.sessionId === currentId && item.videoAttemptId === W.session?.video?.selectedAttemptId)
        || sources[0];
      W.dhSave = newTemplateDraft(sources, initial, 'current');
      renderSaveTemplateModal();
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function openDhCreateModal() {
    try {
      const sources = await loadTemplateSources();
      if (!sources.length) return toast('还没有成功的 adcast 视频可以建模板', true);
      W.dhSave = newTemplateDraft(sources, sources[0], 'create');
      renderSaveTemplateModal();
    } catch (err) {
      toast(err.message, true);
    }
  }

  function renderSaveTemplateModal() {
    const state = W.dhSave;
    if (!state?.sources?.length) return;
    const source = state.sources.find((item) => item.key === state.key) || state.sources[0];
    state.key = source.key;
    const duration = Number(source.durationSeconds || 10);
    const ts = Math.max(0, Math.min(Number(state.timestampSec) || 0, Math.max(0, duration - 0.05)));
    state.timestampSec = ts;
    const pseudo = dhPseudo({
      tags: { ...state.tags, ...(state.marks.length ? { marks: state.marks } : {}) },
      fit: { ...state.fit },
      marks: state.marks,
      name: state.name,
    });
    const createMode = state.mode === 'create';
    const label = createMode ? '历史 adcast 视频' : '来源视频';
    const title = createMode ? '新建数字人模板' : '存为数字人模板';
    openModal(`<div class="ad-modal-box">
      <div class="ad-modal-head"><h2>${title}</h2><button class="ghost small" data-act="close-modal">关闭</button></div>
      <div class="ad-modal-body">
        <div class="form-grid three">
          <label class="field">${label}<select id="adstAttempt">${state.sources.map((item) => `<option value="${esc(item.key)}"${item.key === state.key ? ' selected' : ''}>${esc(item.displayName)} · ${esc(item.sessionId.slice(-6))}/${esc(item.videoAttemptId.slice(-6))} · ${esc(Number(item.durationSeconds || 0).toFixed(1))}s</option>`).join('')}</select></label>
          <label class="field">名称<input id="aduName" value="${esc(state.name)}"></label>
          <label class="field">时间点<span class="mono" id="adstTime">${ts.toFixed(2)}s / ${duration.toFixed(2)}s</span></label>
        </div>
        <div class="ad-preview-hero" style="margin:8px 0"><video id="adstVideo" controls preload="metadata" muted data-duration="${duration}" src="${esc(source.assetUrl)}" style="width:100%;max-height:360px"></video></div>
        <div class="ad-dh-slider">
          <input id="adstRange" type="range" min="0" max="${duration}" step="0.05" value="${ts}">
          <span class="meta">拖动滑轨选帧，服务端会用 ffmpeg 截取该时间点。</span>
        </div>
        <div class="form-section-title">基础标签（可修改）</div>
        <div class="form-grid three">${['gender', 'age_band', 'role', 'body', 'hair', 'face_vibe', 'makeup'].map((field) => tagSelect(field, pseudo)).join('')}</div>
        <div class="form-section-title">marks</div>
        <div class="ad-checks">${(W.catalog?.base?.marks || []).map((value) => `<label class="check"><input type="checkbox" data-mark value="${esc(value)}"${state.marks.includes(value) ? ' checked' : ''}> ${esc(value)}</label>`).join('')}</div>
        <div class="form-section-title">fit（可选）</div>
        <div class="form-grid three">${['category', 'platform', 'content_form', 'selling_point'].map((field) => fitSelect(field, pseudo)).join('')}</div>
        <details class="ad-details"><summary>将保存的视频 prompt</summary><pre class="json">${esc(source.prompt)}</pre></details>
        <div class="actions"><button class="primary" data-act="save-template">保存到数字人库</button></div>
      </div>
    </div>`);
    W.modal.dataset.mode = 'dh-template';
    requestAnimationFrame(() => {
      const video = $('#adstVideo', W.modal);
      if (!video) return;
      try {
        video.currentTime = ts;
      } catch {
        /* ignore */
      }
      video.addEventListener('loadedmetadata', () => {
        try {
          video.currentTime = state.timestampSec;
        } catch {
          /* ignore */
        }
      }, { once: true });
    });
  }

  async function saveTemplate() {
    if (!W.dhSave?.sources?.length) return;
    const source = W.dhSave.sources.find((item) => item.key === W.dhSave.key) || W.dhSave.sources[0];
    const pseudo = dhPseudo({ tags: { ...W.dhSave.tags }, fit: { ...W.dhSave.fit }, marks: W.dhSave.marks.slice(), name: W.dhSave.name });
    readTagsFromForm(pseudo);
    try {
      const body = {
        sessionId: source.sessionId,
        videoAttemptId: source.videoAttemptId,
        timestampSec: Number(W.dhSave.timestampSec) || 0,
        displayName: pseudo.name,
      };
      if (Object.keys(pseudo.tags || {}).length) body.baseTags = pseudo.tags;
      if (Object.keys(pseudo.fit || {}).length) body.fit = pseudo.fit;
      const result = await api('/api/adcast/digital-humans', { method: 'POST', body });
      closeModal();
      W.dh.templates = null;
      const dhBusy = W.dh.session && (W.dh.session.audio?.status === 'generating' || W.dh.session.video?.activeAttemptId);
      if (!dhBusy) {
        W.dh.session = null;
        W.dh.draftLines = null;
        W.dh.draftVoice = null;
        localStorage.removeItem('adcastDhSessionId');
      }
      if (location.hash.split('?')[0] === '#/digitalHumans') {
        await loadDigitalHumans().catch(() => {});
      } else {
        location.hash = '#/digitalHumans';
      }
      toast(`已存为模板 ${result.digitalHumanId}${result.deduped ? '（已存在）' : ''}${result.warnings?.length ? `；${result.warnings.join('；')}` : ''}`, Boolean(result.warnings?.length));
    } catch (err) {
      toast(err.message, true);
    }
  }

  // ------------------------------------------------------------------ 偏好 / 设置

  function renderPreferencesPane() {
    const pane = $('#adPanePreferences');
    if (!pane) return;
    pane.innerHTML = `<section class="panel">
      <div class="panel-head"><h2>选角偏好</h2><span class="hint">markdown · 导演推荐参考时会读</span></div>
      <div class="panel-body">
        <textarea id="adPrefsText" rows="14" placeholder="例如：AI 工具类口播偏好 25-30 岁女性职场人……">${esc(W.prefs?.text || '')}</textarea>
        <div class="actions"><button class="primary" data-act="save-prefs">保存偏好</button><button class="ghost small" data-act="reload-prefs">重新读取</button></div>
        <div class="meta">${W.prefs?.bytes != null ? `${W.prefs.bytes} 字节 · ${esc(W.prefs.sha256?.slice(0, 12) || '')}` : ''}</div>
      </div>
    </section>`;
  }

  function renderSettingsPane() {
    const pane = $('#adPaneSettings');
    if (!pane) return;
    const cfg = W.config || {};
    const caps = cfg.capabilities || {};
    pane.innerHTML = `<section class="panel">
      <div class="panel-head"><h2>生图 / 视频设置</h2><span class="hint">gpt-image-2 · ${esc(cfg.videoModel || '视频模型')}</span></div>
      <div class="panel-body">
        <div class="form-section-title">生图 · gpt-image-2</div>
        <div class="config-line">
          <span class="key-state ${cfg.gptImageReady ? 'ok' : 'bad'}">${cfg.gptImageReady ? 'gpt-image 已就绪' : 'gpt-image 未就绪'}</span>
          <span class="dim">${cfg.hasGptImageKey ? `Key ${esc(cfg.gptImageKeyHint || '')}` : '还没有 gpt-image Key'}</span>
        </div>
        <div class="form-grid three">
          <label class="field">默认 provider
            <select id="adsProvider">
              <option value="gpt-image"${cfg.provider === 'gpt-image' ? ' selected' : ''}>gpt-image-2</option>
              <option value="mock"${cfg.provider === 'mock' ? ' selected' : ''}>mock</option>
              <option value="wan"${cfg.provider === 'wan' ? ' selected' : ''}>wan（旧）</option>
            </select>
          </label>
          <label class="field">角色尺寸
            <select id="adsSize">${(cfg.allowedSizes || ['1536*1024']).map((x) => `<option value="${esc(x)}"${x === cfg.imageSize ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select>
          </label>
          <label class="field">场景尺寸
            <select id="adsSceneSize">${(cfg.allowedSceneSizes || ['1536*864']).map((x) => `<option value="${esc(x)}"${x === cfg.sceneSize ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select>
          </label>
        </div>
        <div class="form-grid three">
          <label class="field">gpt-image 模型<input id="adsGptModel" value="${esc(cfg.gptImageModel || 'gpt-image-2')}"></label>
          <label class="field">gpt-image Base URL<input id="adsGptBaseUrl" value="${esc(cfg.gptImageBaseUrl || '')}" placeholder="http://llmapi.bilibili.co/v1"></label>
          <label class="field">gpt-image Key<input id="adsGptApiKey" type="password" placeholder="留空保持已有 Key" autocomplete="off"></label>
        </div>
        <label class="check"><input id="adsClearGptKey" type="checkbox"> 清除已保存的 gpt-image Key</label>
        <div class="form-section-title">DashScope · 视觉识别 / Wan 3.0 视频 / 旧 Wan 生图</div>
        <div class="form-grid three">
          <label class="field">旧生图模型<input id="adsModel" value="${esc(cfg.model || '')}"></label>
          <label class="field">Wan 视频模型
            <input id="adsVideoModel" list="adsVideoModelList" value="${esc(cfg.videoModel || 'wan3.0-video')}">
            <datalist id="adsVideoModelList">
              ${(cfg.videoModelCandidates || [{ value: 'wan3.0-video', label: 'wan3.0-video' }]).map((item) => `<option value="${esc(item.value)}" label="${esc(item.label || item.value)}"></option>`).join('')}
            </datalist>
          </label>
          <label class="field">视频默认时长<input id="adsVideoDuration" type="number" min="2" max="30" value="${esc(cfg.videoDuration || 10)}"></label>
        </div>
        <div class="meta">候选模型：wan3.0-video（默认）/ happywan（全模态参考，最长 45 秒；本应用时长上限仍为 30 秒）。两者共用同一个 video-synthesis 接口，720P 生成均约 ¥0.6/秒。</div>
        <div class="form-grid three">
          <label class="field">视频比例<select id="adsVideoRatio">${['16:9', '9:16', '1:1'].map((v) => `<option value="${v}"${cfg.videoRatio === v ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
          <label class="field">视频分辨率<select id="adsVideoResolution"><option value="720P" selected>720P</option></select></label>
          <label class="check"><input id="adsVideoAudio" type="checkbox"${cfg.videoAudio !== false ? ' checked' : ''}> 默认生成音频</label>
        </div>
        <label class="check"><input id="adsVideoSpeechRef" type="checkbox"${cfg.videoUseSpeechReference === true ? ' checked' : ''}> 新会话默认使用 Seed-Audio 参考配音</label>
        <div class="meta">只影响新建会话；第 8 步仍可逐个会话切换，并会记住最近一次选择。</div>
        <label class="field">DashScope Base URL<input id="adsBaseUrl" value="${esc(cfg.baseUrl || '')}" placeholder="https://<workspace>.cn-beijing.maas.aliyuncs.com/api/v1"></label>
        <label class="field">DashScope API Key<input id="adsApiKey" type="password" placeholder="留空保持已有 Key" autocomplete="off"></label>
        <label class="check"><input id="adsClearKey" type="checkbox"> 清除已保存的 DashScope Key</label>
        <div class="form-section-title">数字人 · Seed-Audio 1.5</div>
        <div class="config-line">
          <span class="key-state ${cfg.seedAudioReady ? 'ok' : 'bad'}">${cfg.seedAudioReady ? 'Seed-Audio 已就绪' : 'Seed-Audio 未就绪'}</span>
          <span class="dim">${cfg.hasSeedAudioKey ? `Key ${esc(cfg.seedAudioKeyHint || '')}` : '还没有 Seed-Audio Key'}</span>
        </div>
        <div class="form-grid three">
          <label class="field">Base URL<input id="adsSeedBaseUrl" value="${esc(cfg.seedAudioBaseUrl || '')}" placeholder="https://volces.bilibili.co/api/v3"></label>
          <label class="field">模型 / Endpoint<input id="adsSeedModel" value="${esc(cfg.seedAudioModel || '')}"></label>
          <label class="field">超时（秒）<input id="adsSeedTimeout" type="number" min="30" max="600" value="${esc(Math.round((cfg.seedAudioTimeoutMs || 180000) / 1000))}"></label>
        </div>
        <label class="field">Seed-Audio API Key<input id="adsSeedApiKey" type="password" placeholder="留空保持已有 Key" autocomplete="off"></label>
        <label class="check"><input id="adsSeedClearKey" type="checkbox"> 清除已保存的 Seed-Audio Key</label>
        <label class="check"><input id="adsSeedSubtitles" type="checkbox"${cfg.seedAudioIncludeSubtitles !== false ? ' checked' : ''}> 请求字幕 SRT</label>
        <div class="meta">Seed-Audio 按 token 计费；Key 只保存在本机 .data/adcast.json，接口只回掩码。</div>
        <div class="form-section-title">自动识别（VLM）</div>
        <label class="check"><input id="adsVisionEnabled" type="checkbox"${cfg.visionEnabled !== false ? ' checked' : ''}> 上传图片/视频后自动识别画面并预填标签</label>
        <div class="form-grid three">
          <label class="field">视觉模型<input id="adsVisionModel" value="${esc(cfg.visionModel || 'qwen3-vl-plus')}" placeholder="qwen3-vl-plus"></label>
          <label class="field">视觉 Base（可选）<input id="adsVisionBaseUrl" value="${esc(cfg.visionBaseUrl || '')}" placeholder="留空自动从 DashScope Base 推导"></label>
          <label class="field">yt-dlp Cookie 来源<select id="adsYtdlpCookies">${['none', 'chrome', 'edge', 'firefox'].map((v) => `<option value="${v}"${(cfg.ytdlpCookiesFromBrowser || 'none') === v ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
        </div>
        <div class="meta">视频 Base/Key 复用上方 DashScope；视觉接口：${esc(cfg.visionUrl || '未配置')}。每张关键帧/视频会产生少量费用。yt-dlp 用于页面链接素材导入。</div>
        <div class="actions">
          <button class="primary" data-act="save-settings">保存设置</button>
          <button class="ghost small" data-act="reload-settings">重新读取</button>
        </div>
        <div class="meta">Key 只保存在本机 .data/adcast.json，接口只回掩码，不写进会话、日志或 SSE。</div>
        <div class="ad-caps">
          <span class="badge ${caps.python ? 'ok' : 'bad'}">python</span>
          <span class="badge ${caps.repo ? 'ok' : 'bad'}">ad-cast repo</span>
          <span class="badge ${caps.ffmpeg ? 'ok' : 'bad'}">ffmpeg</span>
          <span class="badge ${caps.ffprobe ? 'ok' : 'bad'}">ffprobe</span>
          <span class="badge ${caps.deepseekKey ? 'ok' : 'bad'}">DeepSeek Key</span>
          <span class="badge ${caps.library ? 'ok' : 'bad'}">全局素材库</span>
          <span class="badge ${cfg.visionReady ? 'ok' : 'bad'}">视觉模型</span>
          <span class="badge ${cfg.gptImageReady ? 'ok' : 'bad'}">gpt-image-2</span>
          <span class="badge ${cfg.videoReady ? 'ok' : 'bad'}">${esc(cfg.videoModel || '视频模型')}</span>
          <span class="badge ${cfg.seedAudioReady ? 'ok' : 'bad'}">Seed-Audio 1.5</span>
          <span class="badge ${caps.ytdlp ? 'ok' : 'bad'}">yt-dlp</span>
        </div>
      </div>
    </section>`;
  }

  // ------------------------------------------------------------------ 上传（批量队列）

  let uploadSeq = 0;

  function newUploadState() {
    return { items: [], activeId: null, drag: false };
  }

  function visionOn() {
    return W.config?.visionEnabled !== false && Boolean(W.config?.visionReady);
  }

  function requiredFields() {
    return W.catalog?.required || ['gender', 'age_band', 'role'];
  }

  function isCustomLabel(field, label) {
    const bucket = (W.catalog?.custom?.fit?.[field] || []).includes(label)
      ? W.catalog.custom.fit
      : W.catalog?.custom?.base || {};
    return (bucket[field] || []).includes(label);
  }

  function labelOption(field, value, selected) {
    return `<option value="${esc(value)}"${value === selected ? ' selected' : ''}>${esc(value)}${isCustomLabel(field, value) ? '（自定义）' : ''}</option>`;
  }

  function activeUpload() {
    return (W.upload?.items || []).find((item) => item.localId === W.upload?.activeId) || null;
  }

  function newItem(upload, fallbackName = '') {
    uploadSeq += 1;
    const item = {
      localId: `u${Date.now().toString(36)}-${uploadSeq}`,
      upload: upload || null,
      name: upload?.originalName || fallbackName,
      kind: upload?.kind || '',
      tags: {},
      fit: {},
      marks: [],
      timestampSec: null,
      frameTimestampSec: null,
      frameBusy: false,
      frameSeq: 0,
      autoTag: null,
      autoTagging: false,
      autoError: '',
      status: upload ? 'ready' : 'uploading',
      error: '',
      result: null,
      via: '',
    };
    if (upload?.kind === 'video') {
      const duration = Number(upload.media?.durationSeconds || 0);
      const selected = Number(upload.selectedTimestampSec);
      item.timestampSec = Number.isFinite(selected) ? selected : duration > 0 ? Number((duration / 2).toFixed(2)) : 0;
      item.frameTimestampSec = Number.isFinite(selected) ? selected : null;
    }
    return item;
  }

  function itemThumb(item) {
    const up = item?.upload;
    if (!up) return '';
    if (up.kind === 'video') {
      return up.selectedFrameUrl || '';
    }
    return up.url || '';
  }

  async function openUpload() {
    if (!W.session) await newSession();
    if (!W.session) return;
    if (!W.upload) W.upload = newUploadState();
    W.tagDraft = null;
    renderUploadModal();
  }

  function refreshUploadModal() {
    if (W.modal?.dataset.mode === 'upload') renderUploadModal();
  }

  function tagCombo(field, item, kind = 'base') {
    const list = W.catalog?.[kind]?.[field] || [];
    const selected = kind === 'fit' ? item.fit?.[field] || '' : item.tags?.[field] || '';
    const dataAttr = kind === 'fit' ? 'data-fitfield' : 'data-tagfield';
    return `<label class="field">${esc(field)}
      <input class="ad-tag-input" ${dataAttr}="${field}" list="adTagList-${field}" value="${esc(selected)}" placeholder="选择或输入新标签">
      <datalist id="adTagList-${field}">${list.map((v) => `<option value="${esc(v)}">${esc(v)}${isCustomLabel(field, v) ? '（自定义）' : ''}</option>`).join('')}</datalist>
    </label>`;
  }

  function tagSelect(field, item) {
    return tagCombo(field, item, 'base');
  }

  function fitSelect(field, item) {
    return tagCombo(field, item, 'fit');
  }

  function renderUploadModal() {
    const state = W.upload || newUploadState();
    W.upload = state;
    const item = activeUpload();
    const up = item?.upload;
    const base = W.catalog?.base || {};
    const fit = W.catalog?.fit || {};
    const duration = Number(up?.media?.durationSeconds || 0);
    const timestampSec = Number(item?.timestampSec ?? 0);
    const preview = up
      ? up.kind === 'video'
        ? `<div class="ad-upload-preview"><video id="aduVideo" controls muted preload="metadata" src="${esc(up.url)}" style="width:100%;max-height:280px"></video></div>
           <div class="ad-dh-slider">
             <input id="aduRange" type="range" min="0" max="${duration.toFixed(2)}" step="0.05" value="${timestampSec.toFixed(2)}" ${duration > 0 ? '' : 'disabled'}>
             <span class="meta" id="aduTime">${timestampSec.toFixed(2)}s / ${duration.toFixed(2)}s</span>
           </div>
           <div id="aduSelectedFrameWrap" class="ad-upload-preview">${up.selectedFrameUrl ? `<img id="aduSelectedFrame" src="${esc(up.selectedFrameUrl)}" alt="">` : '<div class="empty">拖动滑轨选择口播帧</div>'}</div>
           <div class="meta">视频不批量抽帧；拖动滑轨选帧，松手后自动截取该帧并识别。${item?.frameBusy ? ' · 截帧/识别中…' : ''}${duration > 0 ? '' : '（读不到视频时长，无法拖动选帧）'}</div>`
        : `<div class="ad-upload-preview"><img src="${esc(up.url)}" alt=""></div>`
      : '<div class="ad-upload-drop">把图片/视频拖到这里，或点击选择（可多选）<br><span class="dim">图片 ≤20MB，视频 ≤500MB；视频用滑轨选帧</span></div>';
    const queue = state.items.length
      ? `<div class="ad-queue">${state.items
          .map((row) => `<div class="ad-queue-item${row.localId === state.activeId ? ' active' : ''}${row.status === 'error' ? ' failed' : ''}" data-act="select-upload" data-id="${esc(row.localId)}">
            <div class="ad-queue-thumb">${itemThumb(row) ? `<img src="${esc(itemThumb(row))}" alt="">` : ''}</div>
            <div class="ad-queue-meta">
              <div class="ad-queue-name">${esc(row.name || row.upload?.originalName || '（上传中）')}</div>
              <div class="meta">${row.error ? esc(row.error.slice(0, 90)) : row.status === 'tagging' ? '识别中…' : row.result ? `已入库 ${esc(row.result.materialId)}${row.result.deduped ? '（重复）' : ''}` : row.upload ? `${row.kind === 'video' ? '视频' : '图片'} · ${fmtSize(row.upload.bytes)}` : ''}</div>
            </div>
            <span class="ad-status ${row.status === 'error' ? 'bad' : ['done', 'deduped'].includes(row.status) ? 'ok' : ['uploading', 'tagging', 'ingesting'].includes(row.status) ? 'busy' : ''}">${esc(
              { uploading: '上传中', tagging: '识别中', ready: '待入库', ingesting: '入库中', done: '已入库', deduped: '重复', error: '失败' }[row.status] || row.status,
            )}</span>
          </div>`)
          .join('')}</div>`
      : '';
    const autoBox = item && up
      ? `<div class="ad-vlm-box">
          <div class="ad-upload-summary">
            <b>自动识别</b>
            ${W.config?.visionEnabled === false ? '<span class="meta">已在设置里关闭</span>' : W.config?.visionReady ? `<button class="ghost small" data-act="auto-tag" data-force="0" ${item.autoTagging ? 'disabled' : ''}>${item.autoTag ? '按当前帧再识别' : '识别当前帧'}</button>${item.autoTag ? `<button class="ghost small" data-act="auto-tag" data-force="1" ${item.autoTagging ? 'disabled' : ''}>重新识别并覆盖</button>` : ''}` : '<span class="meta">未配置视觉接口，仍可手动填标签</span>'}
            ${item.autoTag ? `<span class="meta">${esc(item.autoTag.model || '')} · ${esc(item.autoTag.latencyMs ? `${item.autoTag.latencyMs}ms` : '')}</span>` : ''}
          </div>
          ${item.autoTagging ? '<div class="meta">识别中，帧会发往 MaaS 网关…</div>' : ''}
          ${item.autoError ? `<div class="summary-box bad">${esc(item.autoError)}</div>` : ''}
          ${item.autoTag?.description ? `<div class="ad-vlm-desc">${esc(item.autoTag.description)}${item.autoTag.confidence != null ? ` <span class="dim">（置信度 ${Number(item.autoTag.confidence).toFixed(2)}）</span>` : ''}</div>` : ''}
          ${(item.autoTag?.suggestions || []).filter((s) => !(W.catalog?.base?.[s.field] || []).includes(s.label)).length ? `<div class="ad-suggest">${item.autoTag.suggestions
            .filter((s) => !(W.catalog?.base?.[s.field] || []).includes(s.label))
            .map((s) => `<button class="ad-chip custom" data-act="fill-tag" data-field="${esc(s.field)}" data-label="${esc(s.label)}">＋ 填入「${esc(s.label)}」（${esc(s.field)}，入库时自动加入）</button>`)
            .join('')}</div>` : ''}
        </div>`
      : '';
    const form = up
      ? `<label class="field">名称<input id="aduName" value="${esc(item.name || up.originalName)}"></label>
        ${autoBox}
        <div class="form-section-title">基础标签（${requiredFields().join(' / ')} 必填）</div>
        <div class="form-grid three">
          ${['gender', 'age_band', 'role', 'body', 'hair', 'face_vibe', 'makeup'].map((f) => tagSelect(f, item)).join('')}
        </div>
        <div class="form-section-title">marks（可多选，最多 ${W.catalog?.multi?.marks || 3}）</div>
        <div class="ad-checks">${(base.marks || []).map((v) => `<label class="check"><input type="checkbox" data-mark value="${esc(v)}"${item.marks.includes(v) ? ' checked' : ''}> ${esc(v)}${isCustomLabel('marks', v) ? '（自定义）' : ''}</label>`).join('')}
          <input id="aduMarkCustom" class="ad-tag-input" list="adTagList-marks" placeholder="自定义 marks，回车添加" style="max-width:190px">
          <datalist id="adTagList-marks">${(base.marks || []).map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('')}</datalist></div>
        <div class="form-section-title">fit（可选）</div>
        <div class="form-grid three">${['category', 'platform', 'content_form', 'selling_point'].map((f) => fitSelect(f, item)).join('')}</div>
        <div class="meta">新标签会在入库时自动写入 ad-cast 标签体系（自动备份），下次可直接下拉选择。</div>
        <div class="actions">
          <button class="primary" data-act="ingest-active" ${item.status === 'ingesting' ? 'disabled' : ''}>入库当前</button>
          <button class="ghost" data-act="ingest-all">全部入库</button>
          <button class="ghost small" data-act="clear-upload">清空队列</button>
          <span class="meta">图与标签会作为一条素材保存；重复内容自动去重。</span>
        </div>`
      : `<div class="meta">先添加文件；也可以从 CSV / 链接批量导入。</div>`;
    openModal(`<div class="ad-modal-box">
      <div class="ad-modal-head"><h2>上传素材${state.items.length ? `（${state.items.length}）` : ''}</h2><button class="ghost small" data-act="close-modal">关闭</button></div>
      <div class="ad-modal-body">
        <label class="ad-dropzone" id="aduDrop">
          拖拽图片/视频到这里，或点击选择（可多选）
          <input id="aduFile" type="file" accept="image/*,video/*" multiple hidden>
        </label>
        ${queue}
        ${preview}
        ${form}
      </div>
    </div>`);
    W.modal.dataset.mode = 'upload';
    const video = $('#aduVideo', W.modal);
    if (video) {
      const seek = () => {
        try {
          video.currentTime = timestampSec;
        } catch {
          /* ignore */
        }
      };
      seek();
      video.addEventListener('loadedmetadata', seek, { once: true });
    }
  }

  function readTagsFromForm(item) {
    if (!item) return;
    for (const sel of $$('[data-tagfield]', W.modal)) {
      if (sel.value) item.tags[sel.dataset.tagfield] = sel.value;
      else delete item.tags[sel.dataset.tagfield];
    }
    item.marks = $$('[data-mark]', W.modal).filter((input) => input.checked).map((input) => input.value).slice(0, W.catalog?.multi?.marks || 3);
    if (item.marks.length) item.tags.marks = item.marks.slice();
    else delete item.tags.marks;
    for (const sel of $$('[data-fitfield]', W.modal)) {
      if (sel.value) item.fit[sel.dataset.fitfield] = sel.value;
      else delete item.fit[sel.dataset.fitfield];
    }
    const name = $('#aduName', W.modal)?.value.trim();
    if (name) item.name = name;
  }

  function syncActiveForm() {
    readTagsFromForm(activeUpload());
  }

  function mergeAutoTags(item, autoTag, force) {
    if (!autoTag) return;
    for (const [field, value] of Object.entries(autoTag.tags || {})) {
      if (field === 'marks') continue;
      if (force || !item.tags[field]) item.tags[field] = value;
    }
    const marks = Array.isArray(autoTag.tags?.marks) ? autoTag.tags.marks.slice(0, W.catalog?.multi?.marks || 3) : [];
    if ((force || !item.marks.length) && marks.length) {
      item.marks = marks;
      item.tags.marks = marks.slice();
    }
  }

  async function selectUploadFrame(item, timestampSec, { tag = true, force = false } = {}) {
    if (!item?.upload || !W.session) return false;
    if (item.kind !== 'video') return true;
    const requested = Number(timestampSec) || 0;
    const seq = (item.frameSeq || 0) + 1;
    item.frameSeq = seq;
    item.frameBusy = true;
    item.timestampSec = requested;
    try {
      const data = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/uploads/${item.upload.uploadId}/frame`, {
        method: 'POST',
        body: { timestampSec: requested, tag: Boolean(tag), force: Boolean(force) },
      });
      if (item.frameSeq !== seq) return false;
      item.upload = data.upload || item.upload;
      item.autoError = data.autoTagError || '';
      // 用户已经在请求期间拖到别的时间点：保留新位置，不用旧帧覆盖界面。
      const stillHere = Math.abs(Number(item.timestampSec) - requested) < 0.001;
      if (!stillHere) {
        item.frameBusy = false;
        return false;
      }
      item.timestampSec = Number(data.frame?.timestampSec ?? requested);
      item.frameTimestampSec = item.timestampSec;
      if (W.modal?.dataset.mode === 'upload' && activeUpload()?.localId === item.localId) {
        // 用户可能在等待识别时已经手填标签；先收进 item，避免自动识别/重渲染覆盖。
        readTagsFromForm(item);
      }
      if (data.autoTag) {
        item.autoTag = data.autoTag;
        mergeAutoTags(item, data.autoTag, force);
      }
      item.frameBusy = false;
      if (W.modal?.dataset.mode === 'upload' && activeUpload()?.localId === item.localId) {
        renderUploadModal();
      }
      return true;
    } catch (err) {
      if (item.frameSeq === seq) {
        item.autoError = err.message;
        item.frameBusy = false;
        if (W.modal?.dataset.mode === 'upload' && activeUpload()?.localId === item.localId) {
          renderUploadModal();
        }
      }
      return false;
    } finally {
      if (item.frameSeq === seq) item.frameBusy = false;
    }
  }

  async function flushFrameSelection(item) {
    if (!item?.upload || item.kind !== 'video') return true;
    const wanted = Number(item.timestampSec ?? 0);
    if (item.frameTimestampSec != null && Math.abs(Number(item.frameTimestampSec) - wanted) < 0.001) return true;
    return selectUploadFrame(item, wanted, { tag: visionOn() });
  }

  async function autoTagItem(item, { force = false } = {}) {
    if (!item?.upload || !W.session || !visionOn()) return;
    if (item.autoTagging) return;
    item.autoTagging = true;
    item.autoError = '';
    item.status = item.status === 'ready' ? 'tagging' : item.status;
    refreshUploadModal();
    try {
      const data = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/uploads/${item.upload.uploadId}/auto-tag`, {
        method: 'POST',
        body: { timestampSec: item.kind === 'video' ? item.timestampSec : undefined, force },
      });
      item.autoTag = data.autoTag;
      item.upload = data.upload || item.upload;
      if (item.kind === 'video') {
        const selected = Number(data.upload?.selectedTimestampSec ?? data.autoTag?.timestampSec);
        if (Number.isFinite(selected)) {
          item.timestampSec = selected;
          item.frameTimestampSec = selected;
        }
      }
      mergeAutoTags(item, data.autoTag, force);
      if (item.status === 'tagging') item.status = 'ready';
      if (item.status === 'error' && /^缺少 /u.test(item.error || '')) {
        item.status = 'ready';
        item.error = '';
      }
    } catch (err) {
      item.autoError = err.message;
      if (item.status === 'tagging') item.status = 'ready';
    } finally {
      item.autoTagging = false;
      refreshUploadModal();
    }
  }

  async function uploadFiles(files) {
    const list = [...(files || [])].filter(Boolean);
    if (!list.length || !W.session) return;
    if (!W.upload) W.upload = newUploadState();
    for (const file of list) {
      const item = newItem(null, file.name);
      W.upload.items.push(item);
      if (!W.upload.activeId) W.upload.activeId = item.localId;
      refreshUploadModal();
      try {
        const url = `/api/adcast/sessions/${encodeURIComponent(W.session.id)}/uploads?filename=${encodeURIComponent(file.name)}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': file.type || 'application/octet-stream' },
          body: file,
        });
        const text = await res.text();
        const data = text ? JSON.parse(text) : null;
        if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        Object.assign(item, newItem(data, file.name), { localId: item.localId });
        item.status = 'ready';
        refreshUploadModal();
        if (data.kind === 'video') {
          toast('视频已上传；拖动滑轨选帧，松手后自动截取并识别');
        } else {
          toast('图片已上传，自动识别中…');
          await autoTagItem(item);
        }
      } catch (err) {
        item.status = 'error';
        item.error = err.message;
        refreshUploadModal();
      }
    }
  }

  function requiredMissing(item) {
    return requiredFields().filter((field) => !item?.tags?.[field]);
  }

  async function ingestItem(item) {
    if (!item?.upload || !W.session) return false;
    if (item.localId === W.upload?.activeId) syncActiveForm();
    if (item.kind === 'video') {
      if (item.frameTimestampSec == null) {
        item.status = 'error';
        item.error = '先拖动滑轨选择口播帧再入库';
        refreshUploadModal();
        return false;
      }
      const framed = await flushFrameSelection(item);
      if (!framed) {
        item.status = 'error';
        item.error = item.autoError || '截帧失败，请换一个时间点再入库';
        refreshUploadModal();
        return false;
      }
      if (item.localId === W.upload?.activeId) syncActiveForm();
    }
    const missing = requiredMissing(item);
    if (missing.length) {
      item.status = 'error';
      item.error = `缺少 ${missing.join(' / ')}`;
      refreshUploadModal();
      return false;
    }
    item.status = 'ingesting';
    item.error = '';
    refreshUploadModal();
    try {
      const body = {
        tags: item.tags,
        fit: item.fit,
        name: item.name || item.upload.originalName,
        timestampSec: item.kind === 'video' ? item.timestampSec : undefined,
      };
      const result = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/uploads/${item.upload.uploadId}/ingest`, { method: 'POST', body });
      item.result = result;
      item.status = result.deduped ? 'deduped' : 'done';
      if (result.session) W.session = result.session;
      if (result.newTags?.length) {
        await loadCatalog();
        toast(`已把新标签写入标签体系：${result.newTags.map((t) => t.label).join('、')}`);
      }
      W.materials = null;
      refreshUploadModal();
      return true;
    } catch (err) {
      item.status = 'error';
      item.error = err.message;
      refreshUploadModal();
      return false;
    }
  }

  async function ingestActive() {
    const item = activeUpload();
    if (!item) return;
    if (item.autoTagging || item.frameBusy) return toast('这一项还在截帧/识别，稍等一下再入库', true);
    const ok = await ingestItem(item);
    if (ok) toast(item.result?.deduped ? `已存在 ${item.result.materialId}` : `已入库 ${item.result?.materialId || ''}`);
    if (W.tab === 'materials') loadMaterials().catch(() => {});
  }

  async function ingestAll() {
    syncActiveForm();
    const pending = (W.upload?.items || []).filter((item) => item.upload && !['done', 'deduped'].includes(item.status));
    if (!pending.length) return toast('没有待入库的素材');
    if (pending.some((item) => item.autoTagging || item.frameBusy)) return toast('还有素材在截帧/识别，稍等一下再全部入库', true);
    let ok = 0;
    let failed = 0;
    for (const item of pending) {
      // eslint-disable-next-line no-await-in-loop
      if (await ingestItem(item)) ok += 1;
      else failed += 1;
    }
    toast(`入库完成：成功 ${ok}，失败 ${failed}`);
    W.materials = null;
    if (W.tab === 'materials') loadMaterials().catch(() => {});
  }

  function clearQueue() {
    if (!W.upload?.items.length) return;
    if (!window.confirm('清空上传队列？已经入库的素材不受影响；未入库的上传文件仍留在会话目录。')) return;
    W.upload = newUploadState();
    W.tagDraft = null;
    renderUploadModal();
  }

  function fillTagSuggestion(field, label) {
    const item = activeUpload();
    if (!item) return;
    syncActiveForm();
    if (field === 'marks') {
      if (!item.marks.includes(label)) item.marks = [...item.marks, label].slice(0, W.catalog?.multi?.marks || 3);
      item.tags.marks = item.marks.slice();
    } else if ((W.catalog?.fit || {})[field]) {
      item.fit[field] = label;
    } else {
      item.tags[field] = label;
    }
    renderUploadModal();
    toast(`已填入「${label}」，入库时自动加入标签体系`);
  }

  // ------------------------------------------------------------------ CSV / 链接导入

  function newCsvState() {
    return { text: '', urls: [], warnings: [], busy: false, autoIngest: false, progress: [], done: false };
  }

  async function openCsv() {
    if (!W.session) await newSession();
    if (!W.session) return;
    if (!W.csv?.busy) W.csv = newCsvState();
    renderCsvModal();
  }

  function refreshCsvModal() {
    if (W.csv && W.modal && !W.modal.classList.contains('hidden') && W.modal.dataset.mode === 'csv') {
      renderCsvModal();
    }
  }

  function renderCsvModal() {
    const c = W.csv || newCsvState();
    W.csv = c;
    const rows = c.progress.length
      ? `<div class="ad-import-list">${c.progress
          .map((row) => `<div class="ad-import-row">
            <div style="min-width:0"><div class="ad-queue-name">${esc(row.url)}</div><div class="meta">${esc(row.error || row.label || '')}</div></div>
            <span class="ad-status ${row.status === 'error' ? 'bad' : ['done', 'deduped'].includes(row.status) ? 'ok' : 'busy'}">${esc(
              { pending: '待下载', downloading: '下载中', downloaded: '已下载', tagging: '识别中', ready: '待检查', done: '已入库', deduped: '重复', 'needs-review': '待人工检查', error: '失败' }[row.status] || row.status,
            )}</span>
          </div>`)
          .join('')}</div>`
      : c.urls.length
        ? `<div class="meta">已解析 ${c.urls.length} 条链接，点“开始下载”后逐条下载、抽帧、自动识别。</div>`
        : '';
    openModal(`<div class="ad-modal-box">
      <div class="ad-modal-head"><h2>从 CSV / 链接导入</h2><button class="ghost small" data-act="close-modal">关闭</button></div>
      <div class="ad-modal-body">
        <div class="meta">CSV 可含 url / 链接 / 视频url 表头，或直接放链接；也支持粘贴多行链接。单批最多 200 条。</div>
        <input id="adCsvFile" type="file" accept=".csv,.txt,text/csv,text/plain">
        <textarea id="adCsvText" rows="6" placeholder="url&#10;https://example.com/a.mp4&#10;https://www.bilibili.com/video/BV...">${esc(c.text)}</textarea>
        <div class="actions">
          <button class="primary small" data-act="csv-parse" ${c.busy ? 'disabled' : ''}>解析链接</button>
          <label class="check"><input id="adCsvAuto" type="checkbox"${c.autoIngest ? ' checked' : ''}> 下载后自动入库（使用自动识别标签；缺必填时标为待检查）</label>
        </div>
        ${(c.warnings || []).length ? `<div class="summary-box">${c.warnings.slice(0, 6).map((w) => esc(w)).join('<br>')}</div>` : ''}
        ${c.urls.length ? `<div class="actions"><button class="primary" data-act="csv-start" ${c.busy ? 'disabled' : ''}>开始下载 ${c.urls.length} 条</button>${c.done ? '<button class="ghost" data-act="csv-queue">去上传队列检查 / 入库</button>' : ''}</div>` : ''}
        ${rows}
        <div class="meta">页面链接（B站/抖音等）通过 yt-dlp 下载，部分站点可能需要 Cookie；直链视频不需要。请保持页面打开直到完成。</div>
      </div>
    </div>`);
    W.modal.dataset.mode = 'csv';
  }

  async function parseCsvText() {
    if (!W.csv) W.csv = newCsvState();
    const text = $('#adCsvText', W.modal)?.value || W.csv.text;
    if (!text.trim()) return toast('先选择 CSV 或粘贴链接', true);
    try {
      const data = await api('/api/adcast/csv/parse', { method: 'POST', body: { text } });
      W.csv.text = text;
      W.csv.urls = data.urls || [];
      W.csv.warnings = data.warnings || [];
      W.csv.progress = W.csv.urls.map((item) => ({ url: item.url, status: 'pending', error: '' }));
      W.csv.done = false;
      renderCsvModal();
      toast(`解析到 ${W.csv.urls.length} 条链接`);
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function startCsvDownloads() {
    const c = W.csv;
    if (!c?.urls?.length || c.busy) return;
    if (!W.session) await newSession();
    if (!W.session) return;
    if (!W.upload) W.upload = newUploadState();
    c.busy = true;
    c.done = false;
    refreshCsvModal();
    let ok = 0;
    let failed = 0;
    let waitReview = 0;
    for (const row of c.progress) {
      if (row.status === 'done' || row.status === 'deduped') continue;
      row.status = 'downloading';
      row.error = '';
      refreshCsvModal();
      try {
        // eslint-disable-next-line no-await-in-loop
        const data = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/uploads/from-url`, {
          method: 'POST',
          body: { url: row.url },
        });
        const item = newItem(data, data.originalName);
        item.via = data.via || '';
        W.upload.items.push(item);
        if (!W.upload.activeId) W.upload.activeId = item.localId;
        row.status = 'downloaded';
        refreshCsvModal();
        if (item.kind === 'video') {
          // 只有“下载后自动入库”需要立刻截帧；普通导入留给用户拖滑轨选帧。
          if (c.autoIngest) {
            // eslint-disable-next-line no-await-in-loop
            await selectUploadFrame(item, item.timestampSec, { tag: visionOn() });
          }
        } else {
          // eslint-disable-next-line no-await-in-loop
          await autoTagItem(item);
        }
        if (c.autoIngest) {
          const missing = requiredMissing(item);
          if (missing.length) {
            row.status = 'needs-review';
            row.label = `缺少 ${missing.join('/')}`;
            waitReview += 1;
          } else {
            // eslint-disable-next-line no-await-in-loop
            const ingested = await ingestItem(item);
            row.status = ingested ? (item.status === 'deduped' ? 'deduped' : 'done') : 'error';
            row.error = ingested ? '' : item.error;
            if (ingested) ok += 1;
            else failed += 1;
          }
        } else {
          row.status = 'ready';
          ok += 1;
        }
      } catch (err) {
        row.status = 'error';
        row.error = err.message;
        failed += 1;
      }
      refreshCsvModal();
    }
    c.busy = false;
    c.done = true;
    refreshCsvModal();
    toast(`下载完成：成功 ${ok}，失败 ${failed}${waitReview ? `，待检查 ${waitReview}` : ''}`);
    W.materials = null;
    if (W.tab === 'materials') loadMaterials().catch(() => {});
  }

  function goUploadQueue() {
    if (!W.upload) W.upload = newUploadState();
    renderUploadModal();
  }

  // ------------------------------------------------------------------ 动作

  async function onClick(ev) {
    const actionEl = ev.target.closest('[data-act]');
    if (actionEl) {
      const act = actionEl.dataset.act;
      if (act === 'lightbox') {
        openLightbox(actionEl.dataset.src, actionEl.dataset.src);
        return;
      }
      if (act === 'new-session') return newSession();
      if (act === 'refresh-session') return refreshSession();
      if (act === 'reset-input') return resetInput();
      if (act === 'delete-session') return deleteSession();
      if (act === 'analyze') return analyze();
      if (act === 'recommend') return recommend();
      if (act === 'go-materials') {
        W.tab = 'materials';
        render();
        return;
      }
      if (act === 'go-characters') {
        W.tab = 'characters';
        W.characters = null;
        render();
        return;
      }
      if (act === 'select-reference') return selectReference(actionEl.dataset.kind, actionEl.dataset.id);
      if (act === 'select-material') return selectReference('material', actionEl.dataset.id);
      if (act === 'change-reference') return clearReference();
      if (act === 'save-tags') return saveTags();
      if (act === 'edit-tags') return editTags();
      if (act === 'write-prompt') return writePrompt();
      if (act === 'save-prompt') return savePrompt();
      if (act === 'write-scene-prompt') return writeScenePrompt();
      if (act === 'save-scene-prompt') return saveScenePrompt();
      if (act === 'focus-prompt') {
        $('#adPromptText')?.focus();
        return;
      }
      if (act === 'focus-scene-prompt') {
        $('#adScenePromptText')?.focus();
        return;
      }
      if (act === 'generate') return generate(false);
      if (act === 'generate-character') return generateCharacter();
      if (act === 'regenerate') return generate(true);
      if (act === 'regenerate-scene') return regenerateScene();
      if (act === 'cancel') return cancel();
      if (act === 'commit') return commit();
      if (act === 'poll') return pollLast();
      if (act === 'select-attempt') return selectAttempt(actionEl.dataset.id);
      if (act === 'select-scene') return selectScene(actionEl.dataset.id);
      if (act === 'select-video') return selectVideo(actionEl.dataset.id);
      if (act === 'write-video-prompt') return writeVideoPrompt();
      if (act === 'save-video-prompt') return saveVideoPrompt();
      if (act === 'generate-speech') return generateSpeech();
      if (act === 'generate-video') return generateVideo();
      if (act === 'poll-video') return pollVideo();
      if (act === 'cancel-video') return cancelVideo();
      if (act === 'open-save-template') return openSaveTemplateModal(actionEl.dataset.id);
      if (act === 'save-template') return saveTemplate();
      if (act === 'dh-use-template') return useDhTemplate(actionEl.dataset.id);
      if (act === 'dh-archive') return archiveDhTemplate(actionEl.dataset.id);
      if (act === 'dh-open-create') return openDhCreateModal();
      if (act === 'dh-filter' || act === 'dh-refresh') {
        W.dh.templates = null;
        if (act === 'dh-refresh' && W.dh.session) {
          const sid = W.dh.session.id;
          return loadDhSession(sid)
            .then(() => loadDigitalHumans())
            .catch((e) => toast(e.message, true));
        }
        return loadDigitalHumans().catch((e) => toast(e.message, true));
      }
      if (act === 'dh-back') {
        W.dh.session = null;
        W.dh.draftLines = null;
        W.dh.draftVoice = null;
        localStorage.removeItem('adcastDhSessionId');
        return renderDhView();
      }
      if (act === 'dh-save-lines') return saveDhLines();
      if (act === 'dh-generate-audio') return generateDhAudio();
      if (act === 'dh-generate-video') return generateDhVideo();
      if (act === 'dh-poll-video') return pollDhVideo();
      if (act === 'dh-cancel-video') return cancelDhVideo();
      if (act === 'dh-select-video') return selectDhVideo(actionEl.dataset.id);
      if (act === 'dh-session-refresh') return loadDhSession(W.dh.session?.id);
      if (act === 'filter-materials') return loadMaterials();
      if (act === 'filter-characters') return loadCharacters();
      if (act === 'open-upload') return openUpload();
      if (act === 'open-csv') return openCsv();
      if (act === 'close-modal') return closeModal();
      if (act === 'select-upload') {
        syncActiveForm();
        clearTimeout(W.uploadFrameTimer);
        W.uploadFrameTimer = null;
        W.upload.activeId = actionEl.dataset.id;
        W.tagDraft = null;
        renderUploadModal();
        return;
      }
      if (act === 'auto-tag') {
        const item = activeUpload();
        if (item?.kind === 'video') {
          return selectUploadFrame(item, item.timestampSec, { tag: true, force: actionEl.dataset.force === '1' });
        }
        return autoTagItem(item, { force: actionEl.dataset.force === '1' });
      }
      if (act === 'fill-tag') return fillTagSuggestion(actionEl.dataset.field, actionEl.dataset.label);
      if (act === 'ingest-active') return ingestActive();
      if (act === 'ingest-all') return ingestAll();
      if (act === 'clear-upload') return clearQueue();
      if (act === 'csv-parse') return parseCsvText();
      if (act === 'csv-start') return startCsvDownloads();
      if (act === 'csv-queue') return goUploadQueue();
      if (act === 'library-pick') return pickFromLibrary(actionEl.dataset.kind, actionEl.dataset.id);
      if (act === 'archive') return archiveItem(actionEl.dataset.kind, actionEl.dataset.id);
      if (act === 'open-import') return openImport();
      if (act === 'import-run') return importRun(actionEl.dataset.run);
      if (act === 'save-prefs') return savePreferences();
      if (act === 'reload-prefs') {
        W.prefs = null;
        return loadPreferences();
      }
      if (act === 'save-settings') return saveSettings();
      if (act === 'reload-settings') {
        return loadConfig().then(renderSettingsPane).catch((e) => toast(e.message, true));
      }
      return;
    }
    if (ev.target.id === 'adModal') closeModal();
  }

  function onInput(ev) {
    const target = ev.target;
    if (target.id === 'aduRange') {
      const item = activeUpload();
      if (!item?.upload) return;
      const value = Number(target.value) || 0;
      item.timestampSec = value;
      const video = $('#aduVideo', W.modal);
      if (video) {
        try {
          video.currentTime = value;
        } catch {
          /* ignore */
        }
      }
      const label = $('#aduTime', W.modal);
      const duration = Number(item.upload.media?.durationSeconds || 0);
      if (label) label.textContent = `${value.toFixed(2)}s / ${duration.toFixed(2)}s`;
      clearTimeout(W.uploadFrameTimer);
      W.uploadFrameTimer = setTimeout(() => {
        W.uploadFrameTimer = null;
        selectUploadFrame(item, value, { tag: visionOn() }).catch((err) => toast(err.message, true));
      }, 450);
      return;
    }
    if (target.id === 'adstRange' && W.dhSave) {
      const value = Number(target.value) || 0;
      W.dhSave.timestampSec = value;
      const video = $('#adstVideo', W.modal);
      if (video) {
        try {
          video.currentTime = value;
        } catch {
          /* ignore */
        }
      }
      const label = $('#adstTime', W.modal);
      if (label) label.textContent = `${value.toFixed(2)}s / ${Number(video?.dataset?.duration || video?.duration || 0).toFixed(2)}s`;
      return;
    }
    if (target.id === 'adVideoShootStyleCustom' && W.session?.video) {
      W.session.video.settings = W.session.video.settings || {};
      W.session.video.settings.shootStyleCustom = target.value;
      scheduleVideoSettingsSave();
      return;
    }
    if (target.id === 'adhLines' && W.dh.session) {
      W.dh.draftLines = target.value;
      const seconds = Math.max(1, Math.round(String(target.value || '').replace(/\s/gu, '').length / 4.2));
      const label = $('#adhEstimate');
      if (label) label.textContent = `预估约 ${seconds} 秒${seconds > 30 ? '（超过 Wan 30 秒上限）' : ''}`;
    }
    if (target.id === 'adhVoice' && W.dh.session) {
      W.dh.draftVoice = target.value;
    }
  }

  function onChange(ev) {
    const target = ev.target;
    if (target.id === 'aduRange') {
      const item = activeUpload();
      if (!item?.upload) return;
      clearTimeout(W.uploadFrameTimer);
      W.uploadFrameTimer = null;
      const value = Number(target.value) || 0;
      item.timestampSec = value;
      selectUploadFrame(item, value, { tag: visionOn() }).catch((err) => toast(err.message, true));
      return;
    }
    if (target.id === 'aduFile') {
      const files = [...(target.files || [])];
      target.value = '';
      if (files.length) uploadFiles(files);
      return;
    }
    if (target.id === 'adCsvFile') {
      const file = target.files?.[0];
      if (file) {
        file.text()
          .then((text) => {
            if (!W.csv) W.csv = newCsvState();
            W.csv.text = text;
            renderCsvModal();
            toast('CSV 已载入，点“解析链接”');
          })
          .catch((err) => toast(err.message, true));
      }
      return;
    }
    if (target.id === 'adCsvAuto') {
      if (W.csv) W.csv.autoIngest = Boolean(target.checked);
      return;
    }
    if (target.id === 'adCsvText') {
      if (W.csv) W.csv.text = target.value;
      return;
    }
    if (target.id === 'aduMarkCustom') {
      return;
    }
    if (target.id === 'adProvider') {
      const warn = $('#adCostWarn');
      if (warn) warn.classList.toggle('hidden', target.value === 'mock');
      localStorage.setItem('adcastProvider', target.value);
    }
    if (target.id === 'adUseCharacterBackgroundVlm' && W.session?.reference) {
      const enabled = Boolean(target.checked);
      api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/background-vlm`, {
        method: 'PATCH',
        body: { enabled },
      })
        .then((result) => {
          W.session = result.session || W.session;
          render();
          toast(enabled ? '将用 VLM 提取角色卡背景' : '已关闭角色卡背景提取');
        })
        .catch((err) => {
          toast(err.message, true);
          render();
        });
      return;
    }
    if ((target.id === 'adImageMode' || target.id === 'adCompositeFraming') && W.session) {
      const mode = target.id === 'adImageMode'
        ? target.value
        : W.session.imageMode === 'single' ? 'single' : 'separate';
      const framing = target.id === 'adCompositeFraming'
        ? target.value
        : W.session.compositeFraming === 'full_body' ? 'full_body' : 'half_body';
      switchImageMode(mode, framing).catch((err) => toast(err.message, true));
      return;
    }
    if (target.id === 'adVideoConfirm') {
      W.videoConfirm = Boolean(target.checked);
      render();
      return;
    }
    if (target.id === 'adstAttempt' && W.dhSave?.sources) {
      const prev = W.dhSave.sources.find((item) => item.key === W.dhSave.key);
      const next = W.dhSave.sources.find((item) => item.key === target.value);
      if (!next) return;
      const pseudo = dhPseudo({ tags: { ...W.dhSave.tags }, fit: { ...W.dhSave.fit }, marks: W.dhSave.marks.slice(), name: W.dhSave.name });
      readTagsFromForm(pseudo);
      W.dhSave.tags = pseudo.tags;
      W.dhSave.fit = pseudo.fit;
      W.dhSave.marks = pseudo.marks;
      W.dhSave.name = pseudo.name;
      if (prev?.sessionId !== next.sessionId) {
        W.dhSave.name = next.displayName;
        W.dhSave.tags = { ...next.tags };
        W.dhSave.fit = { ...next.fit };
        W.dhSave.marks = next.marks.slice();
      }
      W.dhSave.key = next.key;
      W.dhSave.timestampSec = Number(next.durationSeconds || 10) / 2;
      renderSaveTemplateModal();
      return;
    }
    if (target.id === 'adVideoSpeechRef' && W.session?.video) {
      W.session.video.settings = W.session.video.settings || {};
      const enabled = Boolean(target.checked);
      W.session.video.settings.useSpeechReference = enabled;
      stashVideoEditors();
      api('/api/adcast/config', { method: 'POST', body: { videoUseSpeechReference: enabled } })
        .then((cfg) => { W.config = cfg; })
        .catch(() => {});
      render();
      // 服务端会按新开关重算 audioPlan（reference / wan-native），回来后再渲染一次。
      saveVideoSettings()
        .then(() => { if (W.session) render(); })
        .catch(() => {});
      return;
    }
    if (target.id === 'adVideoModel' && W.session?.video) {
      stashVideoEditors();
      W.session.video.settings = W.session.video.settings || {};
      W.session.video.settings.videoModel = target.value;
      scheduleVideoSettingsSave();
      render();
      return;
    }
    if (target.id === 'adhVideoModel' && W.dh.session) {
      const sid = W.dh.session.id;
      W.dh.session.videoModel = target.value;
      renderDhView();
      api(`/api/adcast/digital-humans/sessions/${encodeURIComponent(sid)}`, {
        method: 'PATCH',
        body: { videoModel: target.value },
      })
        .then((result) => {
          if (W.dh.session?.id === sid) {
            W.dh.session = result.session;
            renderDhView();
          }
        })
        .catch((err) => toast(err.message, true));
      return;
    }
    if (target.id === 'adVideoSceneMode' && W.session?.video) {
      stashVideoEditors();
      W.session.video.settings = W.session.video.settings || {};
      W.session.video.settings.sceneMode = target.value === 'dynamic' ? 'dynamic' : 'static';
      scheduleVideoSettingsSave();
      render();
      return;
    }
    if (target.id === 'adVideoShootStyle' && W.session?.video) {
      stashVideoEditors();
      W.session.video.settings = W.session.video.settings || {};
      W.session.video.settings.shootStyle = target.value;
      scheduleVideoSettingsSave();
      render();
      return;
    }
    if (['adVideoDuration', 'adVideoRatio', 'adVideoResolution', 'adVideoAudio'].includes(target.id) && W.session?.video) {
      W.session.video.settings = W.session.video.settings || {};
      if (target.id === 'adVideoDuration') W.session.video.settings.duration = Number(target.value) || 10;
      if (target.id === 'adVideoRatio') W.session.video.settings.ratio = target.value;
      if (target.id === 'adVideoResolution') W.session.video.settings.resolution = target.value;
      if (target.id === 'adVideoAudio') W.session.video.settings.audio = Boolean(target.checked);
      scheduleVideoSettingsSave();
      return;
    }
    if (target.closest('#adModal') && W.modal?.dataset.mode === 'upload') {
      const item = activeUpload();
      const tagField = target.dataset.tagfield;
      if (tagField && item) item.tags[tagField] = target.value;
      const fitField = target.dataset.fitfield;
      if (fitField && item) item.fit[fitField] = target.value;
      if (target.hasAttribute?.('data-mark') && item) {
        item.marks = $$('[data-mark]', W.modal).filter((input) => input.checked).map((input) => input.value).slice(0, W.catalog?.multi?.marks || 3);
        if (item.marks.length) item.tags.marks = item.marks.slice();
        else delete item.tags.marks;
      }
      if (target.id === 'aduName' && item) item.name = target.value;
    }
  }

  async function analyze() {
    if (!W.session) return;
    const body = {
      briefText: $('#adBrief')?.value.trim() || '',
      product: {
        name: $('#adpName')?.value.trim() || '',
        category: $('#adpCategory')?.value.trim() || '',
        audience: $('#adpAudience')?.value.trim() || '',
        platform: $('#adpPlatform')?.value.trim() || '',
        content_form: $('#adpContent')?.value.trim() || '',
        scene: $('#adpScene')?.value.trim() || '',
      },
      notes: $('#adpNotes')?.value.trim() || '',
    };
    if (!body.briefText && !Object.values(body.product).some(Boolean)) {
      toast('先写一点需求或商品信息', true);
      return;
    }
    try {
      await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/input`, { method: 'PATCH', body });
      toast('导演读插件、解析中…');
      const result = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/brief`, { method: 'POST', body: {} });
      W.session = result.session;
      await loadSessions();
      render();
      toast('解析完成');
    } catch (err) {
      toast(err.message, true);
      refreshSession().catch(() => {});
    }
  }

  async function recommend() {
    if (!W.session) return;
    try {
      toast('正在按预期标签召回素材和角色…');
      const result = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/recommend-reference`, { method: 'POST', body: {} });
      W.session = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}`);
      render();
      if (!result.cards?.length) toast('没有合适的候选，先去素材库或角色库挑选', true);
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function clearReference() {
    if (!W.session) return;
    try {
      W.session = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/reference`, { method: 'DELETE' });
      render();
      toast('已清除参考，可以重新挑选');
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function selectReference(kind, id) {
    if (!W.session || !id) return;
    try {
      const session = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/reference`, { method: 'POST', body: { kind, id } });
      W.session = session;
      W.tab = 'flow';
      render();
      const resolvedKind = session.reference?.kind || kind;
      toast(`已选参考${KIND_TEXT[resolvedKind] || ''} ${session.reference?.id || id}`);
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function pickFromLibrary(kind, id) {
    if (!W.session) await newSession();
    if (!W.session) return;
    const resolved = kind || (/^CH\d{4,}$/.test(String(id || '')) ? 'character' : 'material');
    await selectReference(resolved, id);
  }

  async function editTags() {
    if (!W.session?.reference) return;
    const tags = W.session.reference.overrideTags || W.session.reference.tags || {};
    const base = W.catalog?.base || {};
    const options = (field, selected) => `<input class="ad-tag-input" data-edittag="${field}" list="adEditTag-${field}" value="${esc(selected || '')}" placeholder="选择或输入"><datalist id="adEditTag-${field}">${(base[field] || []).map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('')}</datalist>`;
    const marks = Array.isArray(tags.marks) ? tags.marks : [];
    openModal(`<div class="ad-modal-box">
      <div class="ad-modal-head"><h2>调整本次标签</h2><button class="ghost small" data-act="close-modal">关闭</button></div>
      <div class="ad-modal-body">
        <div class="meta">只影响这次生成和入库，不改素材库里的绑定标签。</div>
        <div class="form-grid three">
          <label class="field">gender${options('gender', tags.gender)}</label>
          <label class="field">age_band${options('age_band', tags.age_band)}</label>
          <label class="field">role${options('role', tags.role)}</label>
          <label class="field">body${options('body', tags.body)}</label>
          <label class="field">hair${options('hair', tags.hair)}</label>
          <label class="field">face_vibe${options('face_vibe', tags.face_vibe)}</label>
          <label class="field">makeup${options('makeup', tags.makeup)}</label>
        </div>
        <div class="ad-checks">${(base.marks || []).map((v) => `<label class="check"><input type="checkbox" data-editmark value="${esc(v)}"${marks.includes(v) ? ' checked' : ''}> ${esc(v)}</label>`).join('')}</div>
        <div class="actions"><button class="primary" data-act="save-tags">保存标签</button></div>
      </div>
    </div>`);
    W.modal.dataset.mode = 'tags';
  }

  async function saveTags() {
    const tags = {};
    for (const sel of $$('[data-edittag]', W.modal)) {
      if (sel.value) tags[sel.dataset.edittag] = sel.value;
    }
    const marks = $$('[data-editmark]', W.modal).filter((i) => i.checked).map((i) => i.value);
    if (marks.length) tags.marks = marks.slice(0, 3);
    try {
      const result = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/reference/tags`, { method: 'PATCH', body: { baseTags: tags } });
      W.session = result.session || result;
      if (result.newTags?.length) await loadCatalog();
      closeModal();
      render();
      toast('本次标签已更新；prompt 需要重写或确认');
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function switchImageMode(mode, framing) {
    if (!W.session) return;
    const currentMode = W.session.imageMode === 'single' ? 'single' : 'separate';
    const currentFraming = W.session.compositeFraming === 'full_body' ? 'full_body' : 'half_body';
    const nextMode = mode === 'single' ? 'single' : 'separate';
    const nextFraming = framing === 'full_body' ? 'full_body' : 'half_body';
    const changed = nextMode !== currentMode || (nextMode === 'single' && nextFraming !== currentFraming);
    const hasOutput = Boolean(W.session.prompt?.final)
      || (W.session.generation?.attempts || []).length > 0
      || (W.session.sceneGeneration?.attempts || []).length > 0
      || (W.session.video?.attempts || []).length > 0;
    if (changed && hasOutput) {
      const ok = window.confirm('切换图片模式或构图会清空当前 prompt、生成结果和第 8 步视频设置（保留参考图）。继续？');
      if (!ok) {
        render();
        return;
      }
    }
    try {
      const result = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/image-mode`, {
        method: 'PATCH',
        body: { imageMode: nextMode, framing: nextFraming },
      });
      W.session = result.session || W.session;
      W.videoConfirm = false;
      render();
      if (result.cleared) toast(`已切换为${nextMode === 'single' ? '单张合成图' : '独立角色卡 + 场景图'}，请重新写 prompt`);
    } catch (err) {
      toast(err.message, true);
      render();
    }
  }

  async function writePrompt() {
    if (!W.session?.reference) return;
    const single = W.session.imageMode === 'single';
    try {
      toast(single ? '导演在读参考图、写合成图 prompt…' : kindOfRef(W.session.reference) === 'character' ? '导演在读角色卡、写角色+场景 prompt…' : '导演在读参考图背景、写角色+场景 prompt…');
      const characterBgInput = $('#adUseCharacterBackgroundVlm');
      const body = single
        ? { sceneSize: W.config?.sceneSize, framing: W.session.compositeFraming }
        : { size: $('#adSize')?.value || undefined, sceneSize: W.config?.sceneSize };
      if (characterBgInput) body.useCharacterBackgroundVlm = characterBgInput.checked;
      const result = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/prompt`, { method: 'POST', body });
      W.session = result.session;
      render();
      if (result.sceneWarning) toast(result.sceneWarning, true);
      if (!result.validation?.ok) toast(single ? '合成图 prompt 缺少必需要求，请手动补上' : '角色 prompt 缺少必需子句，请手动补上', true);
      if (!single && !result.sceneValidation?.ok) toast('场景 prompt 缺少“真实生活场景/无人物/无文字”等要求，请检查', true);
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function savePrompt() {
    const text = $('#adPromptText')?.value.trim();
    if (!text) return toast('prompt 不能为空', true);
    const single = W.session?.imageMode === 'single';
    try {
      const result = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/prompt`, { method: 'PATCH', body: { text } });
      W.session = result.session;
      render();
      toast(result.validation?.ok ? (single ? '合成图 prompt 已保存' : '角色 prompt 已保存') : '已保存，但缺少必需要求', !result.validation?.ok);
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function saveScenePrompt() {
    if (W.session?.imageMode === 'single') return toast('单图模式没有独立场景 prompt', true);
    const text = $('#adScenePromptText')?.value.trim();
    if (!text) return toast('场景 prompt 不能为空', true);
    try {
      const result = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/scene-prompt`, { method: 'PATCH', body: { text } });
      W.session = result.session;
      render();
      toast(result.validation?.ok ? '场景 prompt 已保存' : '已保存，但缺少真实生活场景/无人物/无文字要求', !result.validation?.ok);
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function writeScenePrompt() {
    if (!W.session) return;
    if (W.session.imageMode === 'single') return toast('单图模式没有独立场景 prompt', true);
    try {
      toast('导演在重写场景 prompt…');
      const characterBgInput = $('#adUseCharacterBackgroundVlm');
      const body = characterBgInput ? { useCharacterBackgroundVlm: characterBgInput.checked } : {};
      const result = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/scene-prompt`, { method: 'POST', body });
      W.session = result.session;
      render();
      if (!result.validation?.ok) toast('场景 prompt 缺少要求，请检查', true);
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function syncPromptEditors() {
    if (!W.session) return;
    const promptText = $('#adPromptText')?.value.trim();
    if (promptText && promptText !== W.session.prompt?.final) {
      const r = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/prompt`, { method: 'PATCH', body: { text: promptText } });
      W.session = r.session || W.session;
    }
    const sceneText = $('#adScenePromptText')?.value.trim();
    if (sceneText && sceneText !== W.session.scenePrompt?.final) {
      const r = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/scene-prompt`, { method: 'PATCH', body: { text: sceneText } });
      W.session = r.session || W.session;
    }
  }

  async function confirmImageCost(provider, imageMode = 'separate') {
    if (provider === 'mock') return true;
    const key = provider === 'wan' ? 'adcastWanAck' : 'adcastGptImageAck';
    if (localStorage.getItem(key)) return true;
    const oneImage = imageMode === 'single';
    const ok = window.confirm(`${provider === 'wan' ? 'Wan 2.5' : 'gpt-image-2'} 会真实提交生图并产生费用（${oneImage ? '1 张合成图' : '角色图+场景图各一张'}）。继续？`);
    if (ok) localStorage.setItem(key, '1');
    return ok;
  }

  async function generate(regenerate) {
    if (!W.session) return;
    const single = W.session.imageMode === 'single';
    const provider = single
      ? ($('#adProvider')?.value === 'mock' ? 'mock' : 'gpt-image')
      : $('#adProvider')?.value || 'mock';
    const size = single ? W.config?.sceneSize : $('#adSize')?.value || W.config?.imageSize;
    const seedRaw = $('#adSeed')?.value;
    const seed = seedRaw ? Number(seedRaw) : undefined;
    if (provider === 'gpt-image' && !W.config?.gptImageReady) {
      toast('gpt-image-2 还没配置 Base URL / Key，先在生图设置里填', true);
      return;
    }
    if (provider === 'wan' && !W.config?.wanReady) {
      toast('wan 还没配置 Key / Base URL，先在生图设置里填', true);
      return;
    }
    if (!(await confirmImageCost(provider, single ? 'single' : 'separate'))) return;
    try {
      await syncPromptEditors();
      const body = single
        ? { provider, size, sceneSize: size, seed, imageMode: 'single', framing: W.session.compositeFraming }
        : { provider, size, seed, scope: regenerate ? 'character' : 'both' };
      const result = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/generate`, { method: 'POST', body });
      W.session = result.session || (await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}`));
      W.logs = [];
      render();
      toast(single ? (regenerate ? '已提交合成图重生成' : '已提交合成图') : regenerate ? '已提交角色重生成' : '已提交角色图 + 场景图');
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function generateCharacter() {
    if (!W.session) return;
    if (W.session.imageMode === 'single') return generate(true);
    const provider = $('#adProvider')?.value || 'mock';
    if (!(await confirmImageCost(provider))) return;
    try {
      await syncPromptEditors();
      const result = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/generate`, {
        method: 'POST',
        body: { provider, size: $('#adSize')?.value || undefined, scope: 'character' },
      });
      W.session = result.session || W.session;
      render();
      toast('已提交角色图');
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function regenerateScene() {
    if (!W.session) return;
    if (W.session.imageMode === 'single') return toast('单图模式没有独立场景图', true);
    const provider = $('#adProvider')?.value === 'mock' ? 'mock' : 'gpt-image';
    if (!(await confirmImageCost(provider))) return;
    try {
      await syncPromptEditors();
      const result = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/scene-generate`, {
        method: 'POST',
        body: { provider, size: W.config?.sceneSize },
      });
      W.session = result.session || W.session;
      render();
      toast('已提交场景图重生成');
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function cancel() {
    if (!W.session) return;
    try {
      W.session = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/cancel`, { method: 'POST', body: {} });
      render();
      toast('已取消本地等待');
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function selectAttempt(id) {
    if (!W.session || !id) return;
    try {
      W.session = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/attempts/${encodeURIComponent(id)}/select`, { method: 'POST', body: {} });
      W.videoConfirm = false;
      render();
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function selectScene(id) {
    if (!W.session || !id) return;
    try {
      W.session = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/attempts/${encodeURIComponent(id)}/select`, { method: 'POST', body: {} });
      W.videoConfirm = false;
      render();
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function selectVideo(id) {
    if (!W.session || !id) return;
    try {
      W.session = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/video/attempts/${encodeURIComponent(id)}/select`, { method: 'POST', body: {} });
      render();
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function writeVideoPrompt() {
    if (!W.session) return;
    try {
      toast('导演在写视频 prompt…');
      const duration = Number($('#adVideoDuration')?.value) || W.session.video?.settings?.duration || 10;
      const sceneMode = $('#adVideoSceneMode')?.value || W.session.video?.settings?.sceneMode || 'static';
      const shootStyle = $('#adVideoShootStyle')?.value || W.session.video?.settings?.shootStyle || 'auto';
      const shootStyleCustom = $('#adVideoShootStyleCustom')?.value ?? W.session.video?.settings?.shootStyleCustom ?? '';
      const result = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/video/prompt`, {
        method: 'POST',
        body: {
          duration,
          sceneMode,
          shootStyle,
          shootStyleCustom,
          imageMode: W.session.imageMode === 'single' ? 'single' : 'separate',
        },
      });
      W.session = result.session;
      W.videoConfirm = false;
      render();
      if (!result.validation?.ok) toast('视频 prompt 缺少六段式标题，请检查', true);
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function saveVideoPrompt() {
    const text = $('#adVideoPromptText')?.value.trim();
    if (!text) return toast('视频 prompt 不能为空', true);
    try {
      const result = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/video/prompt`, { method: 'PATCH', body: { text } });
      W.session = result.session;
      render();
      toast(result.validation?.ok ? '视频 prompt 已保存' : '已保存，但缺少六段式标题', !result.validation?.ok);
    } catch (err) {
      toast(err.message, true);
    }
  }

  function stashVideoEditors() {
    if (!W.session) return;
    const videoText = $('#adVideoPromptText')?.value.trim();
    if (videoText && W.session.video?.prompt) W.session.video.prompt.final = videoText;
    const promptText = $('#adPromptText')?.value.trim();
    if (promptText && W.session.prompt) W.session.prompt.final = promptText;
    const sceneText = $('#adScenePromptText')?.value.trim();
    if (sceneText && W.session.scenePrompt) W.session.scenePrompt.final = sceneText;
  }

  function currentVideoSettings() {
    const settings = W.session?.video?.settings || {};
    const durationInput = $('#adVideoDuration');
    const speechRefInput = $('#adVideoSpeechRef');
    return {
      duration: durationInput && !durationInput.disabled
        ? Number(durationInput.value) || settings.duration || 10
        : settings.duration || 10,
      ratio: $('#adVideoRatio')?.value || settings.ratio || '16:9',
      resolution: $('#adVideoResolution')?.value || settings.resolution || '720P',
      audio: $('#adVideoAudio')?.checked !== false,
      useSpeechReference: speechRefInput ? speechRefInput.checked : settings.useSpeechReference === true,
      videoModel: $('#adVideoModel')?.value || settings.videoModel || '',
      sceneMode: $('#adVideoSceneMode')?.value || settings.sceneMode || 'static',
      shootStyle: $('#adVideoShootStyle')?.value || settings.shootStyle || 'auto',
      shootStyleCustom: $('#adVideoShootStyleCustom')?.value ?? settings.shootStyleCustom ?? '',
    };
  }

  async function saveVideoSettings(settings = null) {
    if (!W.session) return null;
    const payload = settings || currentVideoSettings();
    const saved = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/video/settings`, { method: 'PATCH', body: payload });
    if (saved.session) {
      const localSettings = W.session.video?.settings;
      W.session = saved.session;
      if (localSettings && W.session.video) W.session.video.settings = localSettings;
    }
    return saved.settings || payload;
  }

  function scheduleVideoSettingsSave() {
    clearTimeout(W.settingsTimer);
    W.settingsTimer = setTimeout(() => {
      saveVideoSettings().catch(() => {});
    }, 600);
  }

  async function generateSpeech() {
    if (!W.session || W.speechBusy) return;
    if (W.session.video?.settings?.useSpeechReference !== true) return toast('未启用参考配音，当前使用 Wan 原生音频', true);
    if (!localStorage.getItem('adcastSpeechAck')) {
      const ok = window.confirm('Seed-Audio 1.5 会生成角色配音并按 token 计费，产生费用。继续？');
      if (!ok) return;
      localStorage.setItem('adcastSpeechAck', '1');
    }
    const videoText = $('#adVideoPromptText')?.value.trim();
    const originalFinal = W.session.video?.prompt?.final || '';
    const settings = currentVideoSettings();
    const localSettings = W.session.video?.settings;
    if (videoText) W.session.video.prompt.final = videoText;
    W.speechBusy = true;
    render();
    try {
      await saveVideoSettings(settings);
      if (videoText && videoText !== originalFinal) {
        const saved = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/video/prompt`, { method: 'PATCH', body: { text: videoText } });
        W.session = saved.session || W.session;
        if (localSettings && W.session.video) W.session.video.settings = localSettings;
      }
      const result = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/video/speech`, { method: 'POST', body: {} });
      W.session = result.session || W.session;
      if (localSettings && W.session.video) W.session.video.settings = localSettings;
      toast('配音已生成，可试听后再生成视频');
    } catch (err) {
      toast(err.message, true);
      try {
        await refreshSession();
      } catch {
        /* ignore */
      }
    } finally {
      W.speechBusy = false;
      render();
    }
  }

  async function generateVideo() {
    if (!W.session) return;
    const single = W.session.imageMode === 'single';
    if (!$('#adVideoConfirm')?.checked) return toast(single ? '先勾选确认使用这张合成图' : '先勾选确认使用角色图和场景图', true);
    const video = W.session.video || {};
    const speechEnabled = video.settings?.useSpeechReference === true;
    const speechNative = !speechEnabled || Boolean(video.multiSpeaker || video.ambiguousSpeaker || video.speechReason === 'no-lines');
    const speechReady = video.speech?.status === 'succeeded' && !video.speech.stale;
    if (speechEnabled && !speechNative && !speechReady) return toast('先生成配音，确认试听后再生成视频', true);
    const plan = video.audioPlan || {};
    const fallbackCost = (Number($('#adVideoDuration')?.value) || video.settings?.duration || 10) * 0.6;
    const cost = speechEnabled && plan.mode === 'reference' && plan.seconds ? Number(plan.costYuan || plan.seconds * 0.6) : fallbackCost;
    if (!localStorage.getItem('adcastVideoAck')) {
      const ok = window.confirm(`${W.config?.videoModel || 'Wan 3.0'} 会真实生成一段带音频视频，预计约 ¥${Number(cost || 0).toFixed(2)}，产生费用。继续？`);
      if (!ok) return;
      localStorage.setItem('adcastVideoAck', '1');
    }
    try {
      const videoText = $('#adVideoPromptText')?.value.trim();
      const settings = currentVideoSettings();
      const localSettings = W.session.video?.settings;
      await saveVideoSettings(settings);
      if (videoText && videoText !== W.session.video?.prompt?.final) {
        const saved = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/video/prompt`, { method: 'PATCH', body: { text: videoText } });
        W.session = saved.session || W.session;
        if (localSettings && W.session.video) W.session.video.settings = localSettings;
      }
      const char = selectedAttempt(W.session);
      const scene = selectedSceneAttempt(W.session);
      const body = {
        confirmed: true,
        prompt: videoText || W.session.video?.prompt?.final,
        characterAttemptId: char?.attemptId,
        compositeAttemptId: single ? char?.attemptId : undefined,
        sceneAttemptId: single ? undefined : scene?.attemptId,
        imageMode: single ? 'single' : 'separate',
        videoModel: settings.videoModel,
        duration: settings.duration,
        ratio: $('#adVideoRatio')?.value || settings.ratio || '16:9',
        resolution: $('#adVideoResolution')?.value || settings.resolution || '720P',
        audio: $('#adVideoAudio')?.checked !== false,
        useSpeechReference: speechEnabled,
      };
      const result = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/video/generate`, { method: 'POST', body });
      W.session = result.session || W.session;
      W.videoConfirm = true;
      render();
      toast(`已提交 ${W.config?.videoModel || 'Wan 3.0'} 视频任务`);
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function pollVideo() {
    const s = W.session;
    const attempts = s?.video?.attempts || [];
    const attempt = attempts.find((item) => item.videoAttemptId === s.video.activeAttemptId)
      || [...attempts].reverse().find((item) => item.taskId && !['succeeded', 'failed'].includes(item.status));
    if (!attempt) return toast('没有可继续查询的视频任务');
    try {
      toast('查询视频任务…');
      const result = await api(`/api/adcast/sessions/${encodeURIComponent(s.id)}/video/attempts/${encodeURIComponent(attempt.videoAttemptId)}/poll`, { method: 'POST', body: {} });
      W.session = result.session || (await api(`/api/adcast/sessions/${encodeURIComponent(s.id)}`));
      render();
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function cancelVideo() {
    if (!W.session) return;
    try {
      const result = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/video/cancel`, { method: 'POST', body: {} });
      W.session = result.session;
      render();
      toast('已停止本地等待；远程任务可能仍在生成');
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function pollLast() {
    const s = W.session;
    if (!s) return;
    const attempt = (s.generation?.attempts || []).slice().reverse().find((item) => ['submitted', 'unknown_after_restart', 'polling'].includes(item.status));
    if (!attempt) return toast('没有需要查询的任务');
    try {
      toast('查询中（最多 60 秒）…');
      await api(`/api/adcast/sessions/${encodeURIComponent(s.id)}/attempts/${encodeURIComponent(attempt.attemptId)}/poll`, { method: 'POST', body: {} });
      await refreshSession();
      toast('已更新');
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function commit() {
    const s = W.session;
    if (!s) return;
    const attempt = selectedAttempt(s);
    if (!attempt) return toast('没有可入库的成功结果', true);
    try {
      toast('入库中…');
      const result = await api(`/api/adcast/sessions/${encodeURIComponent(s.id)}/commit`, { method: 'POST', body: { attemptId: attempt.attemptId } });
      W.session = result.session;
      W.characters = null;
      render();
      toast(result.deduped ? `已存在角色 ${result.characterId}` : `已入库 ${result.characterId}`);
    } catch (err) {
      toast(err.message, true);
      refreshSession().catch(() => {});
    }
  }

  async function deleteSession() {
    if (!W.session) return;
    if (!window.confirm('删除这个会话？会话目录和生成图会一起删除；全局素材库和角色库不受影响。')) return;
    try {
      await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}`, { method: 'DELETE' });
      W.session = null;
      W.upload = null;
      W.csv = null;
      W.tagDraft = null;
      localStorage.removeItem('adcastSession');
      await loadSessions();
      if (W.sessions.length) await openSession(W.sessions[0].id);
      else render();
      toast('会话已删除');
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function resetInput() {
    if (!W.session) return;
    if (!window.confirm('重新输入会清空参考、prompt 和选中结果（历史生成图仍保留）。继续？')) return;
    try {
      W.session = await api(`/api/adcast/sessions/${encodeURIComponent(W.session.id)}/input`, {
        method: 'PATCH',
        body: { reset: true },
      });
      render();
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function archiveItem(kind, id) {
    if (!kind || !id) return;
    if (!window.confirm(`归档 ${id}？之后不会出现在默认列表里。`)) return;
    try {
      await api('/api/adcast/library/archive', { method: 'POST', body: { kind, id } });
      toast(`已归档 ${id}`);
      if (kind === 'material') {
        W.materials = null;
        loadMaterials().catch(() => {});
      } else {
        W.characters = null;
        loadCharacters().catch(() => {});
      }
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function openImport() {
    try {
      const data = await api('/api/adcast/library/importable');
      openModal(`<div class="ad-modal-box">
        <div class="ad-modal-head"><h2>从历史运行导入素材</h2><button class="ghost small" data-act="close-modal">关闭</button></div>
        <div class="ad-modal-body">
          ${data.runs?.length ? `<div class="ad-import-list">${data.runs.map((run) => `<div class="ad-import-row"><div><b>${esc(run.runName)}</b><div class="meta">素材 ${run.materials} · 角色 ${run.characters} · ${esc(fmtTime(run.mtime))}</div></div><button class="ghost small" data-act="import-run" data-run="${esc(run.runName)}">导入素材</button></div>`).join('')}</div>` : '<div class="empty">没有找到带 adcast workspace 的历史运行。</div>'}
          <div class="meta">只导入 active 素材（图/视频帧 + 绑定标签），重复内容会自动去重。</div>
        </div>
      </div>`);
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function importRun(runName) {
    try {
      toast('导入中…');
      const result = await api('/api/adcast/library/import', { method: 'POST', body: { runName } });
      closeModal();
      W.materials = null;
      loadMaterials().catch(() => {});
      toast(`新增 ${result.added.length}，去重 ${result.deduped.length}${result.failed.length ? `，失败 ${result.failed.length}` : ''}`);
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function savePreferences() {
    try {
      const text = $('#adPrefsText')?.value || '';
      W.prefs = await api('/api/adcast/preferences', { method: 'PUT', body: { text } });
      renderPreferencesPane();
      toast('偏好已保存');
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function saveSettings() {
    const body = {
      provider: $('#adsProvider')?.value,
      imageSize: $('#adsSize')?.value,
      sceneSize: $('#adsSceneSize')?.value,
      model: $('#adsModel')?.value,
      baseUrl: $('#adsBaseUrl')?.value,
      clearKey: $('#adsClearKey')?.checked,
      gptImageBaseUrl: $('#adsGptBaseUrl')?.value,
      gptImageModel: $('#adsGptModel')?.value,
      clearGptImageKey: $('#adsClearGptKey')?.checked,
      videoModel: $('#adsVideoModel')?.value,
      videoDuration: $('#adsVideoDuration')?.value,
      videoRatio: $('#adsVideoRatio')?.value,
      videoResolution: $('#adsVideoResolution')?.value,
      videoAudio: $('#adsVideoAudio')?.checked,
      videoUseSpeechReference: $('#adsVideoSpeechRef')?.checked,
      visionEnabled: $('#adsVisionEnabled')?.checked,
      visionModel: $('#adsVisionModel')?.value,
      visionBaseUrl: $('#adsVisionBaseUrl')?.value,
      ytdlpCookiesFromBrowser: $('#adsYtdlpCookies')?.value,
      seedAudioBaseUrl: $('#adsSeedBaseUrl')?.value,
      seedAudioModel: $('#adsSeedModel')?.value,
      seedAudioTimeoutMs: (Number($('#adsSeedTimeout')?.value) || 180) * 1000,
      seedAudioIncludeSubtitles: $('#adsSeedSubtitles')?.checked,
      clearSeedAudioKey: $('#adsSeedClearKey')?.checked,
    };
    const key = $('#adsApiKey')?.value.trim();
    if (key) body.apiKey = key;
    const gptKey = $('#adsGptApiKey')?.value.trim();
    if (gptKey) body.gptImageApiKey = gptKey;
    const seedKey = $('#adsSeedApiKey')?.value.trim();
    if (seedKey) body.seedAudioApiKey = seedKey;
    try {
      W.config = await api('/api/adcast/config', { method: 'POST', body });
      renderSettingsPane();
      toast('设置已保存');
    } catch (err) {
      toast(err.message, true);
    }
  }

  // ------------------------------------------------------------------ SSE

  function scheduleRefresh() {
    clearTimeout(W.refreshTimer);
    W.refreshTimer = setTimeout(() => refreshSession(), 450);
  }

  function onEvent(type, data) {
    if (type === 'session') {
      if (W.session?.id === data.id) {
        const before = W.session.state;
        W.session.state = data.state;
        W.session.step = data.step;
        W.session.revision = data.revision;
        W.session.updatedAt = data.updatedAt;
        if (data.lastError) W.session.lastError = data.lastError;
        if (before !== data.state) {
          if (W.ready) render();
          if (data.state === 'committed') {
            W.characters = null;
            if (W.tab === 'characters') loadCharacters().catch(() => {});
          }
        }
      } else if (W.ready) {
        loadSessions().catch(() => {});
      }
      return;
    }
    if (type === 'attempt') {
      if (W.session?.id !== data.sessionId) return;
      const attempt = attemptById(W.session, data.attemptId) || sceneAttemptById(W.session, data.attemptId);
      if (attempt) {
        Object.assign(attempt, {
          kind: data.kind || attempt.kind,
          status: data.status,
          model: data.model ?? attempt.model,
          jobId: data.jobId ?? attempt.jobId,
          taskId: data.taskId ?? attempt.taskId,
          taskStatus: data.taskStatus ?? attempt.taskStatus,
          polls: data.polls ?? attempt.polls,
          error: data.error ?? attempt.error,
          asset: data.asset ?? attempt.asset,
        });
        if (attempt.asset?.rel) attempt.assetUrl = `/api/adcast/sessions/${W.session.id}/file?path=${encodeURIComponent(attempt.asset.rel)}`;
        if (data.kind === 'scene') {
          if (['queued', 'submitting', 'polling'].includes(attempt.status)) W.session.sceneGeneration.activeAttemptId = attempt.attemptId;
          if (['succeeded', 'failed', 'cancelled', 'unknown_after_restart'].includes(attempt.status)
            && W.session.sceneGeneration.activeAttemptId === attempt.attemptId) {
            W.session.sceneGeneration.activeAttemptId = null;
          }
        }
        if (data.kind && data.kind !== 'video') W.videoConfirm = false;
      }
      if (W.ready) render();
      return;
    }
    if (type === 'video') {
      if (W.session?.id !== data.sessionId) return;
      if (!W.session.video) W.session.video = { prompt: {}, attempts: [], settings: {}, assets: {} };
      const attempts = W.session.video.attempts || (W.session.video.attempts = []);
      let attempt = attempts.find((item) => item.videoAttemptId === data.attempt?.videoAttemptId);
      if (!attempt && data.attempt) {
        attempt = { ...data.attempt };
        attempts.push(attempt);
      } else if (attempt && data.attempt) {
        Object.assign(attempt, data.attempt);
      }
      if (attempt?.asset?.url) attempt.assetUrl = attempt.asset.url;
      if (attempt && !['submitting', 'submitted', 'polling'].includes(attempt.status)) {
        W.session.video.activeAttemptId = null;
      }
      if (W.ready) render();
      return;
    }
    if (type === 'speech') {
      if (W.session?.id !== data.sessionId) return;
      if (!W.session.video) W.session.video = {};
      const v = data.session?.video || {};
      Object.assign(W.session.video, {
        speech: v.speech,
        speechEnabled: v.speechEnabled,
        speechEligible: v.speechEligible,
        speechReason: v.speechReason,
        speechLines: v.speechLines,
        speechEstimate: v.speechEstimate,
        audioProfile: v.audioProfile,
        audioPlan: v.audioPlan,
        multiSpeaker: v.multiSpeaker,
        ambiguousSpeaker: v.ambiguousSpeaker,
        speakers: v.speakers,
      });
      W.speechBusy = data.speech?.status === 'generating';
      if (document.activeElement?.id === 'adVideoPromptText') return;
      if (W.ready) render();
      return;
    }
    if (type === 'dhAudio' || type === 'dhVideo') {
      if (W.dh.session?.id !== data.sessionId) return;
      if (data.session) W.dh.session = data.session;
      W.dh.audioBusy = data.session?.audio?.status === 'generating';
      if (document.activeElement?.id === 'adhLines' || document.activeElement?.id === 'adhVoice') {
        W.dh.deferRender = true;
        return;
      }
      renderDhView();
      return;
    }
    if (type === 'dhLibrary') {
      W.dh.templates = null;
      if (dhViewVisible()) loadDigitalHumans().catch(() => {});
      return;
    }
    if (type === 'log') {
      if (W.session?.id !== data.sessionId) return;
      W.logs.push(data);
      if (W.logs.length > 300) W.logs.splice(0, W.logs.length - 300);
      const box = $('#adGenLog');
      if (box) {
        const empty = box.querySelector('.term-empty');
        if (empty) empty.remove();
        const line = document.createElement('div');
        line.className = `term-line stream-${data.stream || 'cli'}`;
        const t = document.createElement('span');
        t.className = 't';
        t.textContent = String(data.at || '').slice(11, 19);
        const m = document.createElement('span');
        m.className = 'm';
        m.textContent = data.line;
        line.append(t, m);
        box.appendChild(line);
        while (box.children.length > 400) box.firstElementChild.remove();
        box.scrollTop = box.scrollHeight;
      }
      return;
    }
    if (type === 'library') {
      if (data.kind === 'catalog') {
        loadCatalog()
          .then(() => {
            if (W.modal?.dataset.mode === 'upload') renderUploadModal();
          })
          .catch(() => {});
        return;
      }
      if (W.tab === 'materials') {
        W.materials = null;
        loadMaterials().catch(() => {});
      }
      if (W.tab === 'characters') {
        W.characters = null;
        loadCharacters().catch(() => {});
      }
    }
  }

  window.AdcastWizard = { init, open, openDigitalHumans, onEvent, refresh: render, closeModal };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
