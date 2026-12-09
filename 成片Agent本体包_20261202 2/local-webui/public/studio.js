'use strict';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const state = {
  overview: null,
  cases: null,
  products: null,
  tasks: null,
  environments: null,
  knowledge: null,
  runs: null,
  caseTab: 'json',
  envTab: null,
  adcast: null,
};

// ------------------------------------------------------------------ 基础

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

async function api(path, options = {}) {
  const res = await fetch(path, options);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) throw new Error((data && (data.error || data.message)) || `HTTP ${res.status}`);
  return data;
}

function fmtTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function fmtSize(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function fmtDuration(seconds) {
  if (seconds == null) return '—';
  const s = Number(seconds);
  return s < 60 ? `${s.toFixed(0)} 秒` : `${Math.floor(s / 60)} 分 ${Math.round(s % 60)} 秒`;
}

function stateMeta(run) {
  if (!run) return { cls: 'unknown', label: '未知' };
  if (run.stale) return { cls: 'stale', label: 'running（残留）' };
  const map = { finished: '已完成', running: '运行中', stopped: '已停止', assembled: '仅装配', failed: '失败', unknown: '未知' };
  return { cls: run.state || 'unknown', label: map[run.state] || run.state };
}

function toast(message, bad = false) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.toggle('bad', bad);
  el.classList.add('show');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => el.classList.remove('show'), 2600);
}

function openLightbox(src, title) {
  $('#lightboxImg').src = src;
  $('#lightboxTitle').textContent = title || '';
  $('#lightbox').classList.add('open');
}

function jsonPreview(data, maxChars = 200_000) {
  const text = JSON.stringify(data, null, 2) ?? '';
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: `${text.slice(0, maxChars)}\n\n…（已截断，共 ${text.length} 字符）`, truncated: true };
}

// ------------------------------------------------------------------ 路由

function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '');
  const parts = raw.split('/').filter(Boolean);
  return { page: parts[0] || 'overview', arg: parts.slice(1).join('/') };
}

function showView(id, crumb) {
  $$('.view').forEach((v) => v.classList.add('hidden'));
  document.getElementById(`view-${id}`)?.classList.remove('hidden');
  $('#crumb').textContent = crumb;
  $$('nav a[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === id || (id === 'case' && a.dataset.nav === 'cases')));
}

function route() {
  const { page, arg } = parseRoute();
  if (page === 'cases') {
    showView('cases', '案例库');
    $('#caseDetail').innerHTML = '';
    loadCases();
  } else if (page === 'case' && arg) {
    showView('cases', '案例库');
    loadCases().then(() => loadCaseDetail(decodeURIComponent(arg)));
  } else if (page === 'products') {
    showView('products', '产品资料');
    $('#productDetail').innerHTML = '';
    loadProducts();
  } else if (page === 'product' && arg) {
    showView('products', '产品资料');
    loadProducts().then(() => loadProductDetail(decodeURIComponent(arg)));
  } else if (page === 'tasks') {
    showView('tasks', '任务单');
    $('#taskDetail').innerHTML = '';
    loadTasks();
  } else if (page === 'task' && arg) {
    showView('tasks', '任务单');
    loadTasks().then(() => loadTaskDetail(decodeURIComponent(arg)));
  } else if (page === 'env') {
    showView('env', '装配表');
    loadEnvironments();
  } else if (page === 'knowledge') {
    showView('knowledge', '知识库');
    loadKnowledge();
  } else if (page === 'adcast') {
    showView('adcast', 'adcast 生图');
    loadStudioAdcast();
  } else if (page === 'runs') {
    showView('runs', '运行记录');
    loadRuns();
  } else {
    showView('overview', '概览');
    loadOverview();
  }
}

// ------------------------------------------------------------------ 概览

async function loadOverview() {
  try {
    const ov = await api('/api/overview');
    state.overview = ov;
    renderOverview();
  } catch (err) {
    toast(err.message, true);
  }
}

function renderOverview() {
  const ov = state.overview;
  if (!ov) return;
  const c = ov.counts;
  $('#ovCards').innerHTML = [
    [c.cases, '案例'],
    [c.strips, '案例分镜图'],
    [c.products, '产品资料'],
    [c.tasks, '任务单'],
    [c.runs, '运行记录'],
    [c.skills, '技能包'],
    [c.roles, '角色说明文件'],
    [`v${ov.node.replace(/^v/, '')}`, 'Node'],
  ]
    .map(
      ([num, label]) =>
        `<div class="stat"><div class="num">${esc(num)}</div><div class="label">${esc(label)}</div></div>`,
    )
    .join('');

  const missingStudio = ov.missing.some((m) => m.label.includes('3050'));
  $('#ovNotice').innerHTML = `本面板占用 <b>3050</b> 端口，但它是只读资源视图，<b>不是 case-driven-studio</b>：不能建项目、配音、生成画面、合成或渲染。${
    missingStudio ? ' 当前未找到 <code>case-driven-studio</code> 目录，完整成片所需的 3050 与 full-cases 都不可用。' : ''
  } 要完整成片，请把原仓库的 <code>case-driven-studio</code>、案例数据和工具依赖放回原位置。`;

  $('#ovEnvCards').innerHTML = [
    ['默认大脑', ov.env.defaultBrain || '—'],
    ['装配表', ov.env.name || '—'],
    ['大脑适配', (ov.env.brains || []).join(' / ') || '—'],
    ['3050 API', ov.env.studio?.api || '—'],
    ['3050 根目录', ov.env.studio?.root || '—'],
    ['端口', `任务台 ${ov.ports.console} · 资源 ${ov.ports.studio}`],
  ]
    .map(([k, v]) => `<div class="env-card"><div class="k">${esc(k)}</div><div class="v mono">${esc(v)}</div></div>`)
    .join('');

  $('#ovPlaybooks').innerHTML = `<div class="k" style="color:var(--muted-2);font-size:10.5px;margin-bottom:6px">打法</div>
    <div class="table-wrap"><table><thead><tr><th>打法</th><th>步骤</th><th>常驻工具</th><th>审片</th></tr></thead><tbody>${ov.env.playbooks
      .map(
        (p) => `<tr><td class="mono">${esc(p.id)}</td><td>${esc(p.stepCount)} 步</td><td class="dim">${esc((p.alwaysTools || []).join('、') || '—')}</td><td class="dim">${p.reviewer ? esc(p.reviewer) : p.skipDeliveryGate ? '跳过' : '—'}</td></tr>`,
      )
      .join('')}</tbody></table></div>`;

  $('#ovMissingCount').textContent = `${ov.missing.length} 项缺失`;
  $('#ovMissing').innerHTML = ov.missing.length
    ? ov.missing
        .map(
          (m) => `<div class="missing-item"><span class="mi-label">${esc(m.label)}</span><span class="mi-path">${esc(m.path)}</span></div>`,
        )
        .join('')
    : '<div class="empty">包外依赖都在。</div>';

  $('#ovRuns').innerHTML = ov.latestRuns.length
    ? ov.latestRuns
        .map((r) => {
          const st = stateMeta(r);
          return `<tr class="rowlink" data-run="${esc(r.name)}"><td class="mono">${esc(r.name)}</td><td><span class="state ${st.cls}">${esc(st.label)}</span></td><td class="mono dim">${esc(r.taskFile || '—')}</td><td class="dim">${esc(fmtTime(r.startedAt))}</td><td class="dim">${esc(fmtDuration(r.seconds))}</td><td>${r.hasResult ? (r.resultFailed ? '<span class="badge bad">failed</span>' : '<span class="badge ok">交付 JSON</span>') : '<span class="dim">—</span>'}</td></tr>`;
        })
        .join('')
    : '<tr><td colspan="6"><div class="empty">还没有运行记录</div></td></tr>';
  $$('#ovRuns tr.rowlink').forEach((tr) => {
    tr.addEventListener('click', () => window.open(`http://127.0.0.1:3040/#/run/${encodeURIComponent(tr.dataset.run)}`, '_blank'));
  });
}

// ------------------------------------------------------------------ 案例库

async function loadCases() {
  if (state.cases) {
    renderCases();
    return;
  }
  try {
    state.cases = await api('/api/cases');
    renderCases();
  } catch (err) {
    toast(err.message, true);
    $('#caseGrid').innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

function renderCases() {
  const cases = state.cases || [];
  const grid = $('#caseGrid');
  if (!cases.length) {
    grid.innerHTML = '<div class="empty">case-library/ 下没有案例</div>';
    return;
  }
  grid.innerHTML = cases
    .map(
      (c) => `<div class="case-card" data-case="${esc(c.id)}">
        <div class="case-title">${esc(c.id)}</div>
        <div class="case-note">${esc(c.note || '（没有说明）')}</div>
        <div class="case-stats">
          <span class="badge">${esc(c.jsonFiles.length)} 个 JSON</span>
          <span class="badge">${esc(c.strips)} 张分镜图</span>
        </div>
      </div>`,
    )
    .join('');
  $$('.case-card', grid).forEach((card) => {
    card.addEventListener('click', () => (location.hash = `#/case/${encodeURIComponent(card.dataset.case)}`));
  });
}

async function loadCaseDetail(id) {
  const box = $('#caseDetail');
  box.innerHTML = '<div class="empty">加载案例…</div>';
  try {
    const d = await api(`/api/case?id=${encodeURIComponent(id)}`);
    state.caseTab = state.caseTab === 'gallery' ? 'gallery' : 'json';
    renderCaseDetail(d);
  } catch (err) {
    box.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

function renderCaseDetail(d) {
  const box = $('#caseDetail');
  box.innerHTML = `
    <section class="panel">
      <div class="panel-head">
        <h2>${esc(d.id)}</h2>
        <span class="hint">${esc(d.json.length)} JSON · ${esc(d.strips.length)} 图 · ${esc(d.files.length)} 文件</span>
      </div>
      <div class="panel-body">
        <div style="color:var(--muted);font-size:12.5px;line-height:1.7">${esc(d.note || '（没有说明）')}</div>
      </div>
      <div class="tabs" id="caseTabs">
        <div class="tab${state.caseTab === 'json' ? ' active' : ''}" data-tab="json">拆解 JSON</div>
        <div class="tab${state.caseTab === 'gallery' ? ' active' : ''}" data-tab="gallery">分镜图库 (${d.strips.length})</div>
        <div class="tab" data-tab="files">全部文件 (${d.files.length})</div>
        <div class="tab" data-tab="source">案例元信息</div>
      </div>
      <div id="caseTabBody"></div>
    </section>`;
  $$('#caseTabs .tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      state.caseTab = tab.dataset.tab;
      $$('#caseTabs .tab').forEach((t) => t.classList.toggle('active', t === tab));
      renderCaseTab(d);
    });
  });
  renderCaseTab(d);
}

function renderCaseTab(d) {
  const body = $('#caseTabBody');
  if (state.caseTab === 'gallery') {
    body.innerHTML = d.strips.length
      ? `<div class="gallery">${d.strips
          .map(
            (s) => `<div class="shot"><img loading="lazy" src="/api/case-file?id=${encodeURIComponent(d.id)}&path=${encodeURIComponent(s.path)}" data-title="${esc(s.name)}" alt="${esc(s.name)}"><div class="shot-label">${esc(s.name)}</div></div>`,
          )
          .join('')}</div>`
      : '<div class="empty">没有分镜图。</div>';
    $$('.shot img', body).forEach((img) => {
      img.addEventListener('click', () => openLightbox(img.src, img.dataset.title));
      img.addEventListener('error', () => img.closest('.shot')?.remove());
    });
    return;
  }
  if (state.caseTab === 'files') {
    body.innerHTML = `<div class="file-list">${d.files
      .map(
        (f) => `<div class="file-row"><span class="file-path">${esc(f.path)}</span><span class="file-size">${esc(fmtSize(f.size))}</span>${
          /\.(jpe?g|png|webp)$/i.test(f.path)
            ? `<button class="ghost small" data-img="${esc(f.path)}">查看图</button>`
            : ''
        }</div>`,
      )
      .join('')}</div>`;
    $$('[data-img]', body).forEach((btn) => {
      btn.addEventListener('click', () => {
        const src = `/api/case-file?id=${encodeURIComponent(d.id)}&path=${encodeURIComponent(btn.dataset.img)}`;
        openLightbox(src, btn.dataset.img);
      });
    });
    return;
  }
  if (state.caseTab === 'source') {
    body.innerHTML = `<div class="tab-body"><div class="kv">
      <div><div class="k">案例编号</div><div class="v mono">${esc(d.id)}</div></div>
      <div><div class="k">案例说明</div><div class="v">${esc(d.note || '—')}</div></div>
      <div><div class="k">JSON 文件</div><div class="v">${esc(d.json.map((j) => j.name).join('、'))}</div></div>
      <div><div class="k">路径</div><div class="v mono">case-library/${esc(d.id)}</div></div>
    </div></div>`;
    return;
  }
  body.innerHTML = `<div class="tabs" id="caseJsonTabs" style="padding-left:16px">${d.json
    .map((j, i) => `<div class="tab${i === 0 ? ' active' : ''}" data-json="${esc(j.name)}">${esc(j.name)} <span class="dim">${esc(fmtSize(j.size))}</span></div>`)
    .join('')}</div><div class="tab-body" id="caseJsonBody"></div>`;
  const showJson = (name) => {
    const j = d.json.find((x) => x.name === name);
    if (!j) return;
    const { text } = jsonPreview(j.data);
    $('#caseJsonBody').innerHTML = `<pre class="json">${esc(text)}</pre>`;
  };
  $$('#caseJsonTabs .tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      $$('#caseJsonTabs .tab').forEach((t) => t.classList.toggle('active', t === tab));
      showJson(tab.dataset.json);
    });
  });
  if (d.json[0]) showJson(d.json[0].name);
}

// ------------------------------------------------------------------ 产品资料

async function loadProducts() {
  if (state.products) {
    renderProducts();
    return;
  }
  try {
    state.products = await api('/api/products');
    renderProducts();
  } catch (err) {
    toast(err.message, true);
  }
}

function renderProducts() {
  const grid = $('#productGrid');
  const products = state.products || [];
  if (!products.length) {
    grid.innerHTML = '<div class="empty">data/products/ 下没有产品资料</div>';
    return;
  }
  grid.innerHTML = products
    .map((p) => {
      const d = p.data || {};
      const facts = Array.isArray(d.facts) ? d.facts.length : (d.facts ? Object.keys(d.facts).length : 0);
      return `<div class="case-card" data-product="${esc(p.file)}">
        <div class="case-title">${esc(d.name || p.file)}</div>
        <div class="case-note">${esc(d.product || '')}</div>
        <div class="case-stats">
          <span class="badge">${esc(d.id || p.file)}</span>
          <span class="badge">${esc(facts)} 条事实</span>
          <span class="badge">${esc(Array.isArray(d.rules) ? d.rules.length : d.rules ? Object.keys(d.rules).length : 0)} 条规则</span>
        </div>
      </div>`;
    })
    .join('');
  $$('.case-card', grid).forEach((card) => {
    card.addEventListener('click', () => (location.hash = `#/product/${encodeURIComponent(card.dataset.product)}`));
  });
}

async function loadProductDetail(file) {
  const box = $('#productDetail');
  box.innerHTML = '<div class="empty">加载产品资料…</div>';
  try {
    const p = (state.products || []).find((x) => x.file === file);
    if (!p) throw new Error(`没找到 ${file}`);
    const d = p.data || {};
    const { text } = jsonPreview(d);
    box.innerHTML = `<section class="panel">
      <div class="panel-head"><h2>${esc(d.name || file)}</h2><span class="hint">${esc(file)}</span></div>
      <div class="panel-body"><div class="kv">
        <div><div class="k">id</div><div class="v mono">${esc(d.id || '—')}</div></div>
        <div><div class="k">产品</div><div class="v">${esc(d.product || '—')}</div></div>
        <div><div class="k">受众</div><div class="v">${esc(d.audience || '—')}</div></div>
        <div><div class="k">来源</div><div class="v mono">${esc(d.source || '—')}</div></div>
      </div></div>
      <div class="tab-body"><pre class="json">${esc(text)}</pre></div>
    </section>`;
  } catch (err) {
    box.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

// ------------------------------------------------------------------ 任务单

async function loadTasks() {
  if (state.tasks) {
    renderTasks();
    return;
  }
  try {
    state.tasks = await api('/api/tasks');
    renderTasks();
  } catch (err) {
    toast(err.message, true);
  }
}

function renderTasks() {
  const body = $('#taskBody');
  const tasks = state.tasks || [];
  if (!tasks.length) {
    body.innerHTML = '<tr><td colspan="8"><div class="empty">没有任务单</div></td></tr>';
    return;
  }
  body.innerHTML = tasks
    .map(
      (t) => `<tr class="rowlink" data-task="${esc(t.file)}">
        <td class="mono">${esc(t.file)}</td>
        <td class="mono">${esc(t.playbook || '—')}</td>
        <td class="dim">${esc(Array.isArray(t.steps) ? `${t.steps[0]}–${t.steps[1]}` : '—')}</td>
        <td class="dim">${esc(t.product || '—')}</td>
        <td>${t.paid ? '<span class="badge warn">是</span>' : '<span class="badge">否</span>'}</td>
        <td class="dim">${t.review ? '开' : '关'}</td>
        <td>${t.requires3050 ? (t.runnable ? '<span class="badge ok">就绪</span>' : '<span class="badge bad">缺</span>') : '<span class="dim">—</span>'}</td>
        <td><a class="small" href="http://127.0.0.1:3040/#/launch?task=${encodeURIComponent(t.file)}" target="_blank" rel="noreferrer" onclick="event.stopPropagation()">运行 ↗</a></td>
      </tr>`,
    )
    .join('');
  $$('#taskBody tr.rowlink').forEach((tr) => {
    tr.addEventListener('click', () => (location.hash = `#/task/${encodeURIComponent(tr.dataset.task)}`));
  });
}

async function loadTaskDetail(file) {
  const box = $('#taskDetail');
  box.innerHTML = '<div class="empty">加载任务单…</div>';
  try {
    const d = await api(`/api/task?file=${encodeURIComponent(file)}`);
    const t = state.tasks?.find((x) => x.file === file) || {};
    const { text } = jsonPreview(d.data);
    box.innerHTML = `<section class="panel">
      <div class="panel-head"><h2>${esc(d.data.name || file)}</h2><span class="hint">${esc(file)}</span></div>
      <div class="panel-body"><div class="kv">
        <div><div class="k">打法</div><div class="v mono">${esc(t.playbook || d.data.playbook || '—')}</div></div>
        <div><div class="k">步骤</div><div class="v">${esc(Array.isArray(t.steps) ? t.steps.join('–') : '—')}</div></div>
        <div><div class="k">产品</div><div class="v">${esc(t.product || '—')}</div></div>
        <div><div class="k">时长目标</div><div class="v">${esc(t.targetSeconds ?? '—')} 秒</div></div>
        <div><div class="k">paid / review</div><div class="v">${t.paid ? 'paid' : '不花钱'} · ${t.review ? '审片' : '不审片'}</div></div>
      </div>
      <div class="actions" style="margin-top:14px"><a class="btn small" href="http://127.0.0.1:3040/#/launch?task=${encodeURIComponent(file)}" target="_blank" rel="noreferrer">在任务台运行 ↗</a></div></div>
      <div class="tab-body"><pre class="json">${esc(text)}</pre></div>
    </section>`;
  } catch (err) {
    box.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

// ------------------------------------------------------------------ 装配表

async function loadEnvironments() {
  try {
    state.environments = await api('/api/environments');
    if (!state.envTab) state.envTab = state.environments[0]?.file || null;
    renderEnvironments();
  } catch (err) {
    toast(err.message, true);
  }
}

function renderEnvironments() {
  const envs = state.environments || [];
  $('#envTabs').innerHTML = envs
    .map((e) => `<div class="tab${state.envTab === e.file ? ' active' : ''}" data-env="${esc(e.file)}">${esc(e.file)}</div>`)
    .join('');
  $$('#envTabs .tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      state.envTab = tab.dataset.env;
      renderEnvironments();
    });
  });
  const env = envs.find((e) => e.file === state.envTab);
  const box = $('#envView');
  if (!env || !env.data) {
    box.innerHTML = '<div class="empty">读不了装配表。</div>';
    return;
  }
  const d = env.data;
  const playbooks = Object.entries(d.playbooks || {})
    .filter(([k]) => k !== 'note')
    .map(([id, p]) => `${id}（${Object.keys(p.steps || {}).length} 步）`);
  const { text } = jsonPreview(d, 300_000);
  box.innerHTML = `
    <div class="env-cards" style="padding:0 0 14px">
      <div class="env-card"><div class="k">默认大脑</div><div class="v mono">${esc(d.defaultBrain || '—')}</div></div>
      <div class="env-card"><div class="k">大脑适配</div><div class="v mono">${esc(Object.keys(d.brains || {}).join(' / ') || '—')}</div></div>
      <div class="env-card"><div class="k">3050 API</div><div class="v mono">${esc(d.studio?.api || '—')}</div></div>
      <div class="env-card"><div class="k">3050 根目录</div><div class="v mono">${esc(d.studio?.root || '—')}</div></div>
      <div class="env-card"><div class="k">案例数</div><div class="v">${esc(Object.keys(d.cases || {}).length)}</div></div>
      <div class="env-card"><div class="k">打法</div><div class="v mono">${esc(playbooks.join(' / ') || '—')}</div></div>
    </div>
    ${d.note ? `<div class="notice" style="margin-bottom:14px">${esc(d.note)}</div>` : ''}
    <details>
      <summary style="cursor:pointer;color:var(--accent);font-size:12.5px;margin-bottom:10px">展开原始 JSON</summary>
      <pre class="json">${esc(text)}</pre>
    </details>`;
}

// ------------------------------------------------------------------ 知识库

async function loadKnowledge() {
  const list = $('#kList');
  try {
    state.knowledge = await api('/api/knowledge');
    renderKnowledgeList();
  } catch (err) {
    list.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

function kItem(root, path, label) {
  return `<div class="k-item" data-root="${esc(root)}" data-path="${esc(path)}" title="${esc(path)}">${esc(label)}</div>`;
}

function renderKnowledgeList() {
  const k = state.knowledge;
  const list = $('#kList');
  const parts = [];
  if (k.skills?.length) {
    parts.push('<div class="k-sec">技能 Skill</div>');
    for (const skill of k.skills) {
      parts.push(`<div class="k-sec" style="margin-top:6px;color:#6ea8fe">${esc(skill.name)}</div>`);
      for (const f of skill.files) parts.push(kItem('skills', `${skill.name}/${f}`, f));
    }
  }
  if (k.roles?.length) {
    parts.push('<div class="k-sec">角色说明</div>');
    for (const f of k.roles) parts.push(kItem('roles', f, f));
  }
  parts.push('<div class="k-sec">经验记忆</div>');
  parts.push(kItem('memory', '经验库/index.jsonl', 'index.jsonl'));
  for (const f of k.records || []) parts.push(kItem('memory', `经验库/records/${f}`, `records/${f}`));
  list.innerHTML = parts.length ? parts.join('') : '<div class="empty">没有知识文件。</div>';
  $$('.k-item', list).forEach((item) => {
    item.addEventListener('click', () => {
      $$('.k-item', list).forEach((x) => x.classList.toggle('active', x === item));
      showKnowledgeFile(item.dataset.root, item.dataset.path);
    });
  });
}

async function showKnowledgeFile(root, relPath) {
  const view = $('#kView');
  $('#kTitle').textContent = relPath.split('/').pop();
  $('#kPath').textContent = `${root}/${relPath}`;
  view.innerHTML = '<div class="empty">读取中…</div>';
  try {
    const res = await fetch(`/api/doc?root=${encodeURIComponent(root)}&path=${encodeURIComponent(relPath)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    const shown = text.length > 300_000 ? `${text.slice(0, 300_000)}\n\n…（已截断）` : text;
    view.innerHTML = `<pre class="text">${esc(shown)}</pre>`;
  } catch (err) {
    view.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

// ------------------------------------------------------------------ adcast 资源（只读）

function tagChips(tags) {
  const parts = [];
  for (const [field, value] of Object.entries(tags || {})) {
    const list = Array.isArray(value) ? value : [value];
    for (const item of list) if (item) parts.push(`<span class="ad-chip">${esc(field)}:${esc(item)}</span>`);
  }
  return parts.join('');
}

async function loadStudioAdcast() {
  try {
    const query = $('#sAdmQuery')?.value.trim() || '';
    const [cfg, skillData, mats, chars, prefs] = await Promise.all([
      api('/api/adcast/config'),
      api('/api/adcast/skills'),
      api(`/api/adcast/library/materials?limit=80${query ? `&query=${encodeURIComponent(query)}` : ''}`),
      api('/api/adcast/library/characters?limit=80'),
      api('/api/adcast/preferences'),
    ]);
    state.adcast = { cfg, skills: skillData.skills || [], mats, chars, prefs };
    renderStudioAdcastConfig();
    renderStudioAdcastSkills();
    renderStudioAdcastMaterials();
    renderStudioAdcastCharacters();
    renderStudioAdcastPrefs();
  } catch (err) {
    toast(err.message, true);
    $('#sAdcastSkills').innerHTML = `<div class="empty">${esc(err.message)}</div>`;
    $('#sAdcastMaterials').innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

function renderStudioAdcastConfig() {
  const box = $('#sAdcastConfig');
  if (!box) return;
  const cfg = state.adcast?.cfg || {};
  const caps = cfg.capabilities || {};
  const capBadge = (label, ok) => `<span class="badge ${ok ? 'ok' : 'bad'}">${esc(label)}</span>`;
  box.innerHTML = `
    <div class="config-line">
      <span class="key-state ${cfg.wanReady ? 'ok' : 'bad'}">${cfg.wanReady ? 'wan 已就绪' : 'wan 未就绪'}</span>
      <span class="dim">${cfg.hasKey ? `Key ${esc(cfg.keyHint || '')}（${cfg.keySource === 'env' ? '环境变量' : '本机设置'}）` : '还没有 Key'}</span>
    </div>
    <div class="ad-kv-grid" style="margin-top:12px">
      <div><div class="k">默认 provider</div><div class="v">${esc(cfg.provider || '—')}</div></div>
      <div><div class="k">模型</div><div class="v">${esc(cfg.model || '—')}</div></div>
      <div><div class="k">画布</div><div class="v">${esc(cfg.imageSize || '—')}</div></div>
      <div><div class="k">真实生图</div><div class="v">${cfg.wanReady ? '可用（产生费用）' : '未配置'}</div></div>
      <div><div class="k">视觉模型</div><div class="v">${esc(cfg.visionModel || '—')}</div></div>
      <div><div class="k">自动识别</div><div class="v">${cfg.visionReady ? (cfg.visionEnabled === false ? '已配置（关闭）' : '可用') : '未配置'}</div></div>
      <div><div class="k">gpt-image-2</div><div class="v">${cfg.gptImageReady ? esc(cfg.gptImageModel || '可用') : '未配置'}</div></div>
      <div><div class="k">Wan 3.0 视频</div><div class="v">${cfg.videoReady ? esc(cfg.videoModel || '可用') : '未配置'}</div></div>
    </div>
    <div class="meta" style="margin-top:6px">固定负面词：${esc(cfg.fixedNegative || '—')}</div>
    <div class="ad-caps">
      ${capBadge('python', caps.python)}
      ${capBadge('ad-cast repo', caps.repo)}
      ${capBadge('ffmpeg', caps.ffmpeg)}
      ${capBadge('ffprobe', caps.ffprobe)}
      ${capBadge('DeepSeek Key', caps.deepseekKey)}
      ${capBadge('全局素材库', caps.library)}
      ${capBadge('视觉模型', cfg.visionReady)}
      ${capBadge('gpt-image-2', cfg.gptImageReady)}
      ${capBadge('Wan 3.0', cfg.videoReady)}
      ${capBadge('yt-dlp', caps.ytdlp)}
    </div>
    <div class="meta" style="margin-top:10px">配置和 Key 在任务台「生图设置」里修改；这里只读。</div>`;
}

function renderStudioAdcastSkills() {
  const box = $('#sAdcastSkills');
  if (!box) return;
  const skills = state.adcast?.skills || [];
  if (!skills.length) {
    box.innerHTML = '<div class="empty">没有找到 plugins/adcast 下的 skill。</div>';
    return;
  }
  box.innerHTML = skills
    .map(
      (s) => `<div style="padding:9px 0;border-bottom:1px solid var(--line-soft)">
        <div style="font-weight:600;font-size:13px">${esc(s.title || s.name)} <span class="badge">${esc(s.name)}</span> <span class="dim">${esc(s.bytes)}B</span></div>
        <div style="color:var(--muted);font-size:12px;line-height:1.65;margin-top:4px">${esc(s.description || '')}</div>
      </div>`,
    )
    .join('');
}

function renderStudioAdcastMaterials() {
  const box = $('#sAdcastMaterials');
  if (!box) return;
  const data = state.adcast?.mats || { total: 0, items: [] };
  $('#sAdcastMaterialsHint').textContent = `${data.total} 条 · 图与标签绑定`;
  if (!data.items?.length) {
    box.innerHTML = '<div class="empty">素材库是空的。去任务台上传图片/视频并填标签。</div>';
    return;
  }
  box.innerHTML = data.items
    .map(
      (item) => `<div class="ad-lib-card">
        <div class="ad-lib-img">${item.imageUrl ? `<img loading="lazy" src="${esc(item.imageUrl)}" data-title="${esc(item.display_name || item.id)}" alt="">` : '<div class="empty">无图</div>'}</div>
        <div class="ad-lib-body">
          <div class="ad-lib-title"><b>${esc(item.display_name || item.id)}</b><span class="mono dim">${esc(item.id)}</span></div>
          <div>${tagChips(item.tags)}</div>
          ${item.source_kind === 'video' ? `<div class="meta">视频${item.duration_seconds ? ` · ${Number(item.duration_seconds).toFixed(1)}s` : ''}</div>` : ''}
        </div>
      </div>`,
    )
    .join('');
  $$('#sAdcastMaterials img[data-title]').forEach((img) => {
    img.addEventListener('click', () => openLightbox(img.src, img.dataset.title));
  });
}

function renderStudioAdcastCharacters() {
  const box = $('#sAdcastCharacters');
  if (!box) return;
  const data = state.adcast?.chars || { total: 0, items: [] };
  $('#sAdcastCharactersHint').textContent = `${data.total} 个 · 已确认的生图结果`;
  if (!data.items?.length) {
    box.innerHTML = '<div class="empty">角色库还是空的。在任务台走完流程并入库后，这里会出现。</div>';
    return;
  }
  box.innerHTML = data.items
    .map(
      (item) => `<div class="ad-lib-card">
        <div class="ad-lib-img">${item.imageUrl ? `<img loading="lazy" src="${esc(item.imageUrl)}" data-title="${esc(item.display_name || item.id)}" alt="">` : '<div class="empty">无图</div>'}</div>
        <div class="ad-lib-body">
          <div class="ad-lib-title"><b>${esc(item.display_name || item.id)}</b><span class="mono dim">${esc(item.id)}</span></div>
          <div>${tagChips(item.tags)}</div>
          <div class="meta">参考图 ${esc(item.reference_count || 1)} 张</div>
        </div>
      </div>`,
    )
    .join('');
  $$('#sAdcastCharacters img[data-title]').forEach((img) => {
    img.addEventListener('click', () => openLightbox(img.src, img.dataset.title));
  });
}

function renderStudioAdcastPrefs() {
  const box = $('#sAdcastPrefs');
  if (!box) return;
  const prefs = state.adcast?.prefs || {};
  $('#sAdcastPrefsHint').textContent = prefs.bytes != null ? `${prefs.bytes} 字节 · 在任务台编辑` : '—';
  box.textContent = prefs.text || '（没有偏好文档）';
}

// ------------------------------------------------------------------ 运行记录

async function loadRuns() {
  try {
    state.runs = await api('/api/runs');
    renderRuns();
  } catch (err) {
    toast(err.message, true);
    $('#runBody').innerHTML = `<tr><td colspan="7"><div class="empty">${esc(err.message)}</div></td></tr>`;
  }
}

function renderRuns() {
  const body = $('#runBody');
  const runs = state.runs || [];
  if (!runs.length) {
    body.innerHTML = '<tr><td colspan="7"><div class="empty">还没有运行记录</div></td></tr>';
    return;
  }
  body.innerHTML = runs
    .map((r) => {
      const st = stateMeta(r);
      return `<tr class="rowlink" data-run="${esc(r.name)}">
        <td class="mono">${esc(r.name)}</td>
        <td><span class="state ${st.cls}">${esc(st.label)}</span></td>
        <td class="mono dim">${esc(r.taskFile || '—')}</td>
        <td class="dim">${esc(fmtTime(r.startedAt))}</td>
        <td class="dim">${esc(fmtDuration(r.seconds))}</td>
        <td class="dim">${r.tokens != null ? esc(r.tokens) : '—'}</td>
        <td>${r.hasResult ? (r.resultFailed ? '<span class="badge bad">failed</span>' : '<span class="badge ok">交付 JSON</span>') : '<span class="dim">—</span>'}</td>
      </tr>`;
    })
    .join('');
  $$('#runBody tr.rowlink').forEach((tr) => {
    tr.addEventListener('click', () => window.open(`http://127.0.0.1:3040/#/run/${encodeURIComponent(tr.dataset.run)}`, '_blank'));
  });
}

// ------------------------------------------------------------------ 绑定

function bind() {
  window.addEventListener('hashchange', route);
  $('#refreshOverviewBtn').addEventListener('click', () => loadOverview().then(() => toast('已刷新')));
  $('#refreshCasesBtn').addEventListener('click', () => {
    state.cases = null;
    loadCases().then(() => toast('案例库已刷新'));
  });
  $('#refreshRunsBtn').addEventListener('click', () => loadRuns().then(() => toast('运行记录已刷新')));
  $('#sAdcastRefreshBtn').addEventListener('click', () => loadStudioAdcast().then(() => toast('已刷新')).catch((e) => toast(e.message, true)));
  $('#sAdmFilter')?.addEventListener('click', () => loadStudioAdcast().catch((e) => toast(e.message, true)));
  $('#sAdmQuery')?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') loadStudioAdcast().catch((e) => toast(e.message, true));
  });
  $('#lightboxClose').addEventListener('click', () => $('#lightbox').classList.remove('open'));
  $('#lightbox').addEventListener('click', (ev) => {
    if (ev.target.id === 'lightbox') $('#lightbox').classList.remove('open');
  });
}

function init() {
  bind();
  route();
}

init();
