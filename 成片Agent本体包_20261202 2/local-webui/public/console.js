'use strict';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const state = {
  config: null,
  tasks: [],
  runs: [],
  current: null,
  selected: null,
  es: null,
  detail: null,
  detailTab: 'summary',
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
  const opts = { ...options, headers: { ...(options.headers || {}) } };
  if (opts.body && typeof opts.body !== 'string') {
    opts.body = JSON.stringify(opts.body);
    opts.headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(path, opts);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const msg = (data && (data.error || data.message)) || `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data;
}

function fmtTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function fmtClock(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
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
  if (s < 60) return `${s.toFixed(0)} 秒`;
  return `${Math.floor(s / 60)} 分 ${Math.round(s % 60)} 秒`;
}

function stateMeta(run) {
  if (!run) return { cls: 'unknown', label: '未知' };
  if (run.stale) return { cls: 'stale', label: 'running（残留）' };
  const s = run.state || 'unknown';
  const map = {
    finished: '已完成',
    running: '运行中',
    stopped: '已停止',
    assembled: '仅装配',
    failed: '失败',
    unknown: '未知',
  };
  return { cls: s, label: map[s] || s };
}

function toast(message, bad = false) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.toggle('bad', bad);
  el.classList.add('show');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => el.classList.remove('show'), 2600);
}

function isImage(p) {
  return /\.(jpe?g|png|webp|gif)$/i.test(p || '');
}

function openLightbox(src, title) {
  $('#lightboxImg').src = src;
  $('#lightboxTitle').textContent = title || '';
  $('#lightbox').classList.add('open');
}

// ------------------------------------------------------------------ 路由

function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [pathPart, query = ''] = raw.split('?');
  const parts = pathPart.split('/').filter(Boolean);
  return {
    page: parts[0] || 'launch',
    arg: parts.slice(1).join('/'),
    params: new URLSearchParams(query),
  };
}

function showView(id, crumb) {
  window.AdcastWizard?.closeModal?.();
  $$('.view').forEach((v) => v.classList.add('hidden'));
  const view = document.getElementById(`view-${id}`);
  if (view) view.classList.remove('hidden');
  $('#crumb').textContent = crumb;
  $$('nav a[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === id || (id === 'run' && a.dataset.nav === 'runs')));
}

function route() {
  const { page, arg, params } = parseRoute();
  if (page === 'adcast') {
    showView('adcast', 'adcast 工作台');
    window.AdcastWizard?.open();
  } else if (page === 'digitalHumans') {
    showView('digitalHumans', '数字人模板');
    window.AdcastWizard?.openDigitalHumans();
  } else if (page === 'runs') {
    showView('runs', '运行历史');
    loadRuns();
  } else if (page === 'run' && arg) {
    showView('run', '运行详情');
    loadRunDetail(decodeURIComponent(arg));
  } else {
    showView('launch', '启动任务');
    const task = params.get('task');
    if (task) selectTask(task);
  }
}

// ------------------------------------------------------------------ 状态

function setStatus() {
  const pill = $('#statusPill');
  const cur = state.current;
  pill.className = 'pill';
  const startBtn = $('#startBtn');
  const stopBtn = $('#stopBtn');
  let statusText = '空闲';
  if (cur && cur.running) {
    pill.classList.add(cur.stopping ? 'bad' : 'running');
    statusText = cur.stopping ? `停止中 · ${cur.runName}` : `运行中 · ${cur.runName}`;
    pill.textContent = statusText;
  } else if (cur) {
    pill.classList.add(cur.exitCode === 0 ? 'done' : 'bad');
    statusText = `已结束 · exit ${cur.exitCode ?? '?'}`;
    pill.textContent = statusText;
  } else {
    pill.textContent = '空闲';
  }

  const running = Boolean(cur && cur.running);
  startBtn.disabled = running || !state.selected;
  stopBtn.disabled = !running;

  $('#runMeta').textContent = cur
    ? `${cur.runName}\n${cur.runDir || ''}\n开始 ${fmtTime(cur.startedAt)}${cur.pid ? ` · PID ${cur.pid}` : ''}`
    : '尚未启动。';

  $('#statStatus').textContent = running ? '运行中' : cur ? '空闲' : '空闲';
  $('#statLast').textContent = cur ? (running ? '进行中' : `exit ${cur.exitCode ?? '?'}`) : '—';
  $('#statTasks').textContent = String(state.tasks.length);
  $('#statRuns').textContent = String(state.runs.length);
}

// ------------------------------------------------------------------ 任务

async function loadTasks() {
  state.tasks = await api('/api/tasks');
  renderTasks();
  if (!state.selected) {
    const preferred = state.tasks.find((t) => t.file === 'adcast-win-smoke.json') || state.tasks[0];
    if (preferred) selectTask(preferred.file);
  }
  setStatus();
}

function renderTasks() {
  const box = $('#taskList');
  if (!state.tasks.length) {
    box.innerHTML = '<div class="empty">tasks/ 下没有任务单</div>';
    return;
  }
  box.innerHTML = state.tasks
    .map((t) => {
      const badges = [];
      if (t.playbook) badges.push(`<span class="badge">${esc(t.playbook)}</span>`);
      if (Array.isArray(t.steps) && t.steps.length) {
        const [a, b] = t.steps;
        badges.push(`<span class="badge">步骤 ${a === b ? a : `${a}–${b}`}</span>`);
      }
      if (t.paid) badges.push('<span class="badge warn">paid</span>');
      if (t.review) badges.push('<span class="badge">审片</span>');
      if (t.requires3050) {
        badges.push(t.runnable ? '<span class="badge ok">3050 就绪</span>' : '<span class="badge bad">缺 3050</span>');
      }
      if (t.error) badges.push(`<span class="badge bad">${esc(t.error)}</span>`);
      return `<div class="task-item${state.selected?.file === t.file ? ' selected' : ''}" data-file="${esc(t.file)}">
        <div class="task-title"><span>${esc(t.name)}</span><span class="file">${esc(t.file)}</span></div>
        <div class="task-meta">${badges.join('')}</div>
      </div>`;
    })
    .join('');
  $$('.task-item', box).forEach((el) => {
    el.addEventListener('click', () => selectTask(el.dataset.file));
  });
}

function selectTask(file) {
  const task = state.tasks.find((t) => t.file === file);
  if (!task) return;
  state.selected = task;
  $$('.task-item').forEach((el) => el.classList.toggle('selected', el.dataset.file === file));
  $('#selectedTaskName').textContent = `${task.file} · ${task.playbook || '无打法'}`;
  updateWarnings();
  setStatus();
}

function updateWarnings() {
  const box = $('#taskWarn');
  const task = state.selected;
  if (!task) {
    box.classList.add('hidden');
    return;
  }
  const env = $('#envSelect').value;
  const problems = [];
  if (task.error) problems.push(`任务单解析失败：${task.error}`);
  if (task.playbookKnown === false) problems.push(`当前装配表里没有打法 ${task.playbook}`);
  if (task.envSupport && task.envSupport[env] === false) {
    problems.push(`环境档 ${env} 里没有打法 ${task.playbook || '（空）'}，运行会直接失败。`);
  }
  if (task.requires3050 && !task.runnable) {
    problems.push('这是完整成片打法：本机没有 case-driven-studio（3050）和 full-cases 案例数据，运行会在案例/配音/合成处失败。');
  }
  if (task.paid && !$('#dryCheck').checked) {
    problems.push('任务单 paid=true，会调用真实生成服务并花钱。');
  }
  if (!problems.length) {
    box.classList.add('hidden');
    box.textContent = '';
    return;
  }
  box.classList.remove('hidden');
  box.innerHTML = problems.map((p) => `<div>⚠ ${esc(p)}</div>`).join('');
}

// ------------------------------------------------------------------ 启动 / 停止

async function startRun() {
  if (!state.selected) return;
  const body = {
    task: state.selected.file,
    dry: $('#dryCheck').checked,
    env: $('#envSelect').value,
  };
  try {
    const info = await api('/api/start', { method: 'POST', body });
    state.current = info;
    setStatus();
    toast(`已启动 ${info.runName}`);
    clearTerminal();
    loadRuns();
  } catch (err) {
    toast(err.message, true);
  }
}

async function stopRun() {
  try {
    const r = await api('/api/stop', { method: 'POST' });
    toast(r.stopped ? '已发送停止信号' : '当前没有运行中的任务', !r.stopped);
  } catch (err) {
    toast(err.message, true);
  }
}

// adcast 工作台：public/adcast-wizard.js（window.AdcastWizard）

function bindGalleryImages(container) {
  $$('img[data-runimg]', container).forEach((img) => {
    img.addEventListener('click', () => openLightbox(img.src, img.dataset.title));
  });
}

function shotHtml(runName, file, badge) {
  const url = '/api/run-file?name=' + encodeURIComponent(runName) + '&path=' + encodeURIComponent(file.path);
  return '<div class="shot">' + (badge ? '<span class="badge ok gen-tag">' + esc(badge) + '</span>' : '') + '<img loading="lazy" data-runimg src="' + url + '" data-title="' + esc(file.path) + '" alt=""><div class="shot-label">' + esc(file.path.split('/').pop()) + ' · ' + esc(fmtSize(file.size)) + '</div></div>';
}

// ------------------------------------------------------------------ 日志

function clearTerminal() {
  $('#terminal').innerHTML = '';
}

function appendLog(entry) {
  const term = $('#terminal');
  const empty = $('.term-empty', term);
  if (empty) empty.remove();
  const line = document.createElement('div');
  line.className = `term-line stream-${entry.stream || 'out'}`;
  if (/导演交付|交付|结束|失败|启动|进程结束/.test(entry.line || '')) line.classList.add('hl');
  const time = document.createElement('span');
  time.className = 't';
  time.textContent = fmtClock(entry.t);
  const msg = document.createElement('span');
  msg.className = 'm';
  msg.textContent = entry.line;
  line.append(time, msg);
  term.appendChild(line);
  while (term.children.length > 2500) term.firstElementChild.remove();
  if ($('#autoScroll').checked) term.scrollTop = term.scrollHeight;
}

function connectSSE() {
  if (state.es) state.es.close();
  const es = new EventSource('/api/stream');
  state.es = es;
  es.addEventListener('hello', (ev) => {
    const data = JSON.parse(ev.data);
    state.current = data.current;
    setStatus();
    if (Array.isArray(data.logs) && data.logs.length) {
      clearTerminal();
      data.logs.forEach(appendLog);
    }
  });
  es.addEventListener('log', (ev) => appendLog(JSON.parse(ev.data)));
  es.addEventListener('status', (ev) => {
    const wasRunning = state.current?.running;
    state.current = JSON.parse(ev.data);
    setStatus();
    if (wasRunning && !state.current?.running) {
      loadRuns().then(() => {
        if (parseRoute().page === 'runs') renderRuns();
      }).catch(() => {});
    }
  });
  es.addEventListener('adcast.session', (ev) => {
    try {
      window.AdcastWizard?.onEvent('session', JSON.parse(ev.data));
    } catch {
      /* ignore */
    }
  });
  es.addEventListener('adcast.attempt', (ev) => {
    try {
      window.AdcastWizard?.onEvent('attempt', JSON.parse(ev.data));
    } catch {
      /* ignore */
    }
  });
  es.addEventListener('adcast.log', (ev) => {
    try {
      window.AdcastWizard?.onEvent('log', JSON.parse(ev.data));
    } catch {
      /* ignore */
    }
  });
  es.addEventListener('adcast.video', (ev) => {
    try {
      window.AdcastWizard?.onEvent('video', JSON.parse(ev.data));
    } catch {
      /* ignore */
    }
  });
  es.addEventListener('adcast.speech', (ev) => {
    try {
      window.AdcastWizard?.onEvent('speech', JSON.parse(ev.data));
    } catch {
      /* ignore */
    }
  });
  es.addEventListener('adcast.library', (ev) => {
    try {
      window.AdcastWizard?.onEvent('library', JSON.parse(ev.data));
    } catch {
      /* ignore */
    }
  });
  es.addEventListener('adcast.dhAudio', (ev) => {
    try {
      window.AdcastWizard?.onEvent('dhAudio', JSON.parse(ev.data));
    } catch {
      /* ignore */
    }
  });
  es.addEventListener('adcast.dhVideo', (ev) => {
    try {
      window.AdcastWizard?.onEvent('dhVideo', JSON.parse(ev.data));
    } catch {
      /* ignore */
    }
  });
  es.addEventListener('adcast.dhLibrary', (ev) => {
    try {
      window.AdcastWizard?.onEvent('dhLibrary', JSON.parse(ev.data));
    } catch {
      /* ignore */
    }
  });
  es.onerror = () => {
    /* EventSource 会自动重连 */
  };
}

// ------------------------------------------------------------------ 运行历史

async function loadRuns() {
  try {
    state.runs = await api('/api/runs');
    renderRuns();
    setStatus();
  } catch (err) {
    toast(err.message, true);
  }
}

function renderRuns() {
  const body = $('#runsBody');
  if (!state.runs.length) {
    body.innerHTML = '<tr><td colspan="7"><div class="empty">还没有运行记录</div></td></tr>';
    return;
  }
  body.innerHTML = state.runs
    .map((r) => {
      const st = stateMeta(r);
      const resultText = r.hasResult
        ? r.resultFailed
          ? '<span class="badge bad">failed</span>'
          : '<span class="badge ok">交付 JSON</span>'
        : '<span class="dim">—</span>';
      return `<tr class="rowlink" data-run="${esc(r.name)}">
        <td class="mono">${esc(r.name)}</td>
        <td><span class="state ${st.cls}">${esc(st.label)}</span></td>
        <td class="mono dim">${esc(r.taskFile || '—')}</td>
        <td class="dim">${esc(fmtTime(r.startedAt))}</td>
        <td class="dim">${esc(fmtDuration(r.seconds))}</td>
        <td>${resultText}</td>
        <td class="dim">${r.stale ? '<button class="ghost small" data-mark="' + esc(r.name) + '">标记停止</button>' : '→'}</td>
      </tr>`;
    })
    .join('');
  $$('#runsBody tr.rowlink').forEach((tr) => {
    tr.addEventListener('click', () => {
      location.hash = `#/run/${encodeURIComponent(tr.dataset.run)}`;
    });
  });
  $$('#runsBody [data-mark]').forEach((btn) => {
    btn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      try {
        await api('/api/mark-stopped', { method: 'POST', body: { name: btn.dataset.mark } });
        toast('已标记为停止');
        loadRuns();
      } catch (err) {
        toast(err.message, true);
      }
    });
  });
}

// ------------------------------------------------------------------ 运行详情

async function loadRunDetail(name) {
  const box = $('#runDetail');
  box.innerHTML = '<div class="empty">加载中…</div>';
  try {
    const d = await api(`/api/run?name=${encodeURIComponent(name)}`);
    state.detail = d;
    state.detailTab = 'summary';
    renderRunDetail();
  } catch (err) {
    box.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

function renderRunDetail() {
  const d = state.detail;
  if (!d) return;
  const st = stateMeta(d.status);
  const result = d.result;
  const resultObj = result?.result || null;
  const tokens = result?.usage?.total_tokens;
  const actions = Array.isArray(resultObj?.actions) ? resultObj.actions : [];
  const images = (d.files || []).filter((f) => isImage(f.path));
  const generated = images.filter((f) => /adcast-artifacts/i.test(f.path) && /JOB\d+/i.test(f.path));
  const box = $('#runDetail');

  box.innerHTML = `
    <div class="hero">
      <div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <span class="state ${st.cls}">${esc(st.label)}</span>
          ${result ? `<span class="badge ${result.failed ? 'bad' : 'ok'}">${result.failed ? '交付失败' : '交付 JSON'}</span>` : '<span class="badge muted">无 result.json</span>'}
        </div>
        <h1>${esc(d.name)}</h1>
        <p class="sub">${esc(d.status.taskFile || '')}${d.status.steps ? ` · 步骤 ${esc(d.status.steps.join('、'))}` : ''}</p>
      </div>
      <div class="hero-actions">
        ${d.status.stale ? `<button class="danger small" id="markStoppedBtn">标记为已停止</button>` : ''}
        <button class="ghost small" id="refreshDetailBtn">刷新</button>
      </div>
    </div>

    <section class="panel">
      <div class="panel-body">
        <div class="kv">
          <div><div class="k">开始</div><div class="v">${esc(fmtTime(d.status.startedAt))}</div></div>
          <div><div class="k">结束</div><div class="v">${esc(fmtTime(d.status.finishedAt))}</div></div>
          <div><div class="k">耗时</div><div class="v">${esc(fmtDuration(result?.seconds))}</div></div>
          <div><div class="k">Token</div><div class="v">${tokens != null ? esc(tokens) : '—'}</div></div>
          <div><div class="k">PID</div><div class="v">${esc(d.status.pid ?? '—')}</div></div>
          <div><div class="k">进程</div><div class="v">${d.status.alive ? '存活' : '已退出'}</div></div>
        </div>
        <div class="meta" style="margin-top:12px">${esc(d.dir)}</div>
        ${d.status.error ? `<div class="summary-box bad" style="margin-top:12px">${esc(d.status.error)}</div>` : ''}
      </div>
    </section>

    <section class="panel">
      <div class="tabs" id="runTabs">
        <div class="tab${state.detailTab === 'summary' ? ' active' : ''}" data-tab="summary">交付摘要</div>
        <div class="tab${state.detailTab === 'actions' ? ' active' : ''}" data-tab="actions">动作 <span class="dim">(${actions.length})</span></div>
        <div class="tab${state.detailTab === 'files' ? ' active' : ''}" data-tab="files">文件 <span class="dim">(${d.files.length})</span></div>
        <div class="tab${state.detailTab === 'images' ? ' active' : ''}" data-tab="images">图片预览 <span class="dim">(${images.length})</span></div>
        <div class="tab" data-tab="orchestrator.log">orchestrator.log</div>
        <div class="tab" data-tab="events.jsonl">events.jsonl</div>
        <div class="tab" data-tab="calls.jsonl">calls.jsonl</div>
      </div>
      <div class="tab-body" id="runTabBody"></div>
    </section>`;

  $$('#runTabs .tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      state.detailTab = tab.dataset.tab;
      $$('#runTabs .tab').forEach((t) => t.classList.toggle('active', t === tab));
      renderRunTab();
    });
  });
  $('#refreshDetailBtn')?.addEventListener('click', () => loadRunDetail(d.name));
  $('#markStoppedBtn')?.addEventListener('click', async () => {
    try {
      await api('/api/mark-stopped', { method: 'POST', body: { name: d.name } });
      toast('已标记为停止');
      loadRunDetail(d.name);
    } catch (err) {
      toast(err.message, true);
    }
  });
  renderRunTab();
}

function renderRunTab() {
  const body = $('#runTabBody');
  const d = state.detail;
  if (!d) return;
  const tab = state.detailTab;
  const result = d.result;
  const resultObj = result?.result || null;

  if (tab === 'summary') {
    if (!result) {
      body.innerHTML = '<div class="empty">这次运行没有 result.json（可能被中断或还在运行）。</div>';
      return;
    }
    const summary = resultObj?.summary || resultObj?.text || result.text || '（没有摘要）';
    const next = resultObj?.next;
    const selfSplit = resultObj?.['自己拆了什么'];
    const generated = (d.files || []).filter((f) => isImage(f.path) && /adcast-artifacts/i.test(f.path) && /JOB\d+/i.test(f.path));
    const genHtml = generated.length
      ? `<div class="gallery-section" style="padding:0 0 14px"><h3>本次生成图 <span class="badge ok">${generated.length}</span></h3><div class="detail-hero-img">${generated.map((f) => shotHtml(d.name, f, '生成')).join('')}</div></div>`
      : '';
    body.innerHTML = `
      ${genHtml}
      ${result.failed ? `<div class="summary-box bad" style="margin-bottom:12px"><b>交付失败</b><br>${esc(JSON.stringify(result.failed, null, 2))}</div>` : ''}
      <div class="summary-box">${esc(summary)}</div>
      ${next ? `<div style="margin-top:14px"><div class="k" style="color:var(--muted-2);font-size:10.5px;margin-bottom:6px">下一步 / next</div><div class="summary-box">${esc(typeof next === 'string' ? next : JSON.stringify(next, null, 2))}</div></div>` : ''}
      ${selfSplit ? `<div style="margin-top:14px"><div class="k" style="color:var(--muted-2);font-size:10.5px;margin-bottom:6px">自己拆了什么</div><div class="summary-box">${esc(typeof selfSplit === 'string' ? selfSplit : JSON.stringify(selfSplit, null, 2))}</div></div>` : ''}
      ${resultObj?.library ? `<div style="margin-top:14px"><div class="k" style="color:var(--muted-2);font-size:10.5px;margin-bottom:6px">adcast 产物</div><pre class="json">${esc(JSON.stringify(resultObj.library, null, 2))}</pre></div>` : ''}
    `;
    bindGalleryImages(body);
    return;
  }

  if (tab === 'actions') {
    const actions = Array.isArray(resultObj?.actions) ? resultObj.actions : [];
    if (!actions.length) {
      body.innerHTML = '<div class="empty">没有动作记录。</div>';
      return;
    }
    body.innerHTML = `<div class="table-wrap"><table><thead><tr><th>#</th><th>工具</th><th>动作</th><th>结果</th><th>说明</th></tr></thead><tbody>${actions
      .map(
        (a, i) => `<tr>
          <td class="dim">${i + 1}</td>
          <td class="mono">${esc(a.tool || '')}</td>
          <td class="mono">${esc(a.action || '')}</td>
          <td>${a.ok === false ? '<span class="badge bad">失败</span>' : a.ok === true ? '<span class="badge ok">ok</span>' : '<span class="dim">—</span>'}</td>
          <td class="dim" style="max-width:640px">${esc(a.note || '')}</td>
        </tr>`,
      )
      .join('')}</tbody></table></div>`;
    return;
  }

  if (tab === 'files') {
    renderFilesTab(body, d);
    return;
  }

  if (tab === 'images') {
    renderRunImages(body, d);
    return;
  }

  loadLogTab(body, d, tab);
}

function renderRunImages(body, d) {
  const images = (d.files || []).filter((f) => isImage(f.path));
  if (!images.length) {
    body.innerHTML = '<div class="empty">这次运行没有图片。adcast 全流程会在 <code>state/adcast-artifacts/</code> 下生成图片。</div>';
    return;
  }
  const artifacts = images.filter((f) => /adcast-artifacts/i.test(f.path));
  const generated = artifacts.filter((f) => /JOB\d+/i.test(f.path));
  const artifactRefs = artifacts.filter((f) => !/JOB\d+/i.test(f.path));
  const reference = images
    .filter((f) => /adcast-workspace\/(assets|library)/i.test(f.path))
    .concat(artifactRefs);
  const groups = [
    ['生成图', 'ok', generated, '生成'],
    ['参考图 / 角色图', '', reference, '参考'],
    ['工具回传图', '', images.filter((f) => /tool-images/i.test(f.path)), '工具'],
  ];
  const used = new Set(groups.flatMap((g) => g[2].map((f) => f.path)));
  const rest = images.filter((f) => !used.has(f.path));
  if (rest.length) groups.push(['其他图片', '', rest, '']);
  body.innerHTML = groups
    .filter((g) => g[2].length)
    .map(
      ([title, cls, arr, badge]) =>
        `<div class="gallery-section"><h3>${esc(title)} <span class="badge ${cls}">${arr.length}</span></h3><div class="gallery">${arr.map((f) => shotHtml(d.name, f, badge)).join('')}</div></div>`,
    )
    .join('');
  bindGalleryImages(body);
}

function renderFilesTab(body, d) {
  const files = d.files || [];
  if (!files.length) {
    body.innerHTML = '<div class="empty">目录为空。</div>';
    return;
  }
  body.innerHTML = `<div class="file-list">${files
    .map(
      (f) => `<div class="file-row">
        <span class="file-path">${esc(f.path)}</span>
        <span class="file-size">${esc(fmtSize(f.size))}</span>
        <button class="ghost small" data-open="${esc(f.path)}">${isImage(f.path) ? '查看图' : '查看'}</button>
      </div>`,
    )
    .join('')}</div>`;
  $$('[data-open]', body).forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = btn.dataset.open;
      const base = `/api/run-file?name=${encodeURIComponent(d.name)}&path=${encodeURIComponent(p)}`;
      if (isImage(p)) openLightbox(base, p);
      else showTextFile(body, d, p);
    });
  });
}

async function showTextFile(body, d, filePath) {
  body.innerHTML = `<div class="empty">读取 ${esc(filePath)}…</div>`;
  try {
    const res = await fetch(`/api/run-file?name=${encodeURIComponent(d.name)}&path=${encodeURIComponent(filePath)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    const shown = text.length > 400_000 ? `${text.slice(0, 400_000)}\n\n…（已截断，共 ${text.length} 字符）` : text;
    body.innerHTML = `<div class="meta" style="margin-bottom:8px">${esc(filePath)}</div><pre class="text">${esc(shown)}</pre>`;
  } catch (err) {
    body.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

async function loadLogTab(body, d, tab) {
  body.innerHTML = `<div class="empty">读取 ${esc(tab)}…</div>`;
  try {
    const res = await fetch(`/api/run-file?name=${encodeURIComponent(d.name)}&path=${encodeURIComponent(tab)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    const shown = text.length > 400_000 ? text.slice(-400_000) : text;
    body.innerHTML = `<div class="meta" style="margin-bottom:8px">${esc(tab)}${text.length > shown.length ? '（只显示最后 40 万字符）' : ''}</div><pre class="text">${esc(shown)}</pre>`;
  } catch (err) {
    body.innerHTML = `<div class="empty">读不到 ${esc(tab)}：${esc(err.message)}</div>`;
  }
}

// ------------------------------------------------------------------ 绑定 & 启动

function bind() {
  window.addEventListener('hashchange', route);
  $('#startBtn').addEventListener('click', startRun);
  $('#stopBtn').addEventListener('click', stopRun);
  $('#envSelect').addEventListener('change', updateWarnings);
  $('#dryCheck').addEventListener('change', updateWarnings);
  $('#clearLogBtn').addEventListener('click', () => {
    clearTerminal();
    $('#terminal').innerHTML = '<div class="term-empty">日志已清空（服务端仍保留当前运行的日志）。</div>';
  });
  $('#refreshTasksBtn').addEventListener('click', () => loadTasks().then(() => toast('任务单已刷新')).catch((e) => toast(e.message, true)));
  $('#refreshRunsBtn').addEventListener('click', () => loadRuns().then(() => toast('运行记录已刷新')));
  $('#backRunsBtn').addEventListener('click', () => (location.hash = '#/runs'));
  $('#lightboxClose').addEventListener('click', () => $('#lightbox').classList.remove('open'));
  $('#lightbox').addEventListener('click', (ev) => {
    if (ev.target.id === 'lightbox') $('#lightbox').classList.remove('open');
  });
}

async function init() {
  bind();
  try {
    state.config = await api('/api/config');
    await Promise.all([loadTasks(), loadRuns(), api('/api/current').then((c) => (state.current = c))]);
    setStatus();
    connectSSE();
    route();
  } catch (err) {
    toast(err.message, true);
    $('#taskList').innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

init();
