const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const ui = {
  tab: 'calendar',
  calYear: new Date().getFullYear(),
  calMonth: new Date().getMonth(),
  selectedDateKey: toDateKey(new Date()),
  filter: 'all',
  previewJob: null,
  lastState: null,
};

function toDateKey(input) {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatReadableDate(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return dateKey;
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', {
    weekday: 'long', day: 'numeric', month: 'short', year: 'numeric',
  });
}

function formatBytes(bytes) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function statusText(status) {
  switch (status) {
    case 'pending': return 'Pending Approval';
    case 'printing': return 'Printing Now';
    case 'ready': return 'Printed · Ready';
    case 'completed': return 'Completed';
    case 'rejected': return 'Rejected';
    default: return status;
  }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}

async function apiJson(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function render(state) {
  ui.lastState = state;
  const connectView = document.getElementById('connectView');
  const workspaceView = document.getElementById('workspaceView');
  const disconnectBtn = document.getElementById('disconnectBtn');

  if (!state.connected) {
    connectView.classList.remove('hidden');
    workspaceView.classList.add('hidden');
    disconnectBtn.classList.add('hidden');
    return;
  }

  connectView.classList.add('hidden');
  workspaceView.classList.remove('hidden');
  disconnectBtn.classList.remove('hidden');

  const activeShop = state.shops.find((s) => s.shop_id === state.selectedShopId) || state.shops[0];
  document.getElementById('shopTitle').textContent = activeShop ? activeShop.name : 'Print Station';

  const shopSelect = document.getElementById('shopSelect');
  shopSelect.innerHTML = '';
  if (state.shops.length > 1) {
    shopSelect.classList.remove('hidden');
    for (const s of state.shops) {
      const opt = el('option', '', s.name);
      opt.value = String(s.shop_id);
      if (s.shop_id === state.selectedShopId) opt.selected = true;
      shopSelect.appendChild(opt);
    }
  } else {
    shopSelect.classList.add('hidden');
  }

  const pollText = state.lastPollAt
    ? `Synced ${new Date(state.lastPollAt).toLocaleTimeString('en-IN')}`
    : 'Connecting...';
  document.getElementById('stationSub').textContent =
    `${state.mode === 'automate' ? 'Automate On' : 'Manual Approval'} · ${pollText} · ${state.serverUrl}`;

  const autoBtn = document.getElementById('modeAutomateBtn');
  const manualBtn = document.getElementById('modeManualBtn');
  autoBtn.className = `seg-btn ${state.mode === 'automate' ? 'active-auto' : ''}`;
  manualBtn.className = `seg-btn ${state.mode === 'manual' ? 'active-manual' : ''}`;

  const printerSelect = document.getElementById('printerSelect');
  printerSelect.innerHTML = '';
  for (const p of state.printers || []) {
    const opt = el('option', '', p.name);
    opt.value = p.id;
    if (p.id === state.selectedPrinter) opt.selected = true;
    printerSelect.appendChild(opt);
  }
  document.getElementById('scopeSelect').value = state.autoScope || 'paid_only';

  const jobs = state.jobs || [];
  let pending = 0;
  let printing = 0;
  let done = 0;
  for (const j of jobs) {
    if (j.status === 'pending') pending += 1;
    else if (j.status === 'printing') printing += 1;
    else if (j.status === 'ready' || j.status === 'completed') done += 1;
  }
  document.getElementById('metricPending').textContent = String(pending);
  document.getElementById('metricPrinting').textContent = String(printing);
  document.getElementById('metricDone').textContent = String(done);

  const pipelineBox = document.getElementById('pipelineBox');
  if (state.mode === 'automate' || state.activePipeline) {
    pipelineBox.classList.remove('hidden');
    const stage = state.activePipeline?.stage || '';
    document.getElementById('pipelineTitle').textContent =
      state.mode === 'automate'
        ? 'Automate Mode Active — Listening for incoming print uploads'
        : 'Active Print Job';
    document.getElementById('pipelineJob').textContent = state.activePipeline
      ? `${state.activePipeline.jobNumber} · ${state.activePipeline.fileName}`
      : 'Idle';
    document.getElementById('stepClaim').className =
      `pipe-step ${['claiming', 'downloading', 'printing', 'ready'].includes(stage) ? 'on' : ''}`;
    document.getElementById('stepDownload').className =
      `pipe-step ${['downloading', 'printing', 'ready'].includes(stage) ? 'on' : ''}`;
    document.getElementById('stepPrint').className =
      `pipe-step ${['printing', 'ready'].includes(stage) ? 'on' : ''}`;
    document.getElementById('stepReady').className =
      `pipe-step ${stage === 'ready' ? 'on' : ''}`;
  } else {
    pipelineBox.classList.add('hidden');
  }

  const errEl = document.getElementById('stationError');
  if (state.lastError) {
    errEl.textContent = state.lastError;
    errEl.classList.remove('hidden');
  } else {
    errEl.classList.add('hidden');
  }

  renderCalendar(jobs);
  renderQueue(jobs);
  renderActivity(state.recentActivity || []);
  renderPrinters(state.printers || [], state.selectedPrinter);
}

function renderCalendar(jobs) {
  document.getElementById('calMonthTitle').textContent = `${MONTHS[ui.calMonth]} ${ui.calYear}`;
  const byDate = new Map();
  for (const j of jobs) {
    const k = toDateKey(j.created_at);
    if (!k) continue;
    if (!byDate.has(k)) byDate.set(k, []);
    byDate.get(k).push(j);
  }

  const grid = document.getElementById('calendarGrid');
  grid.innerHTML = '';

  const firstDay = new Date(ui.calYear, ui.calMonth, 1).getDay();
  const totalDays = new Date(ui.calYear, ui.calMonth + 1, 0).getDate();
  const todayKey = toDateKey(new Date());

  for (let i = 0; i < firstDay; i += 1) {
    grid.appendChild(el('div', 'cal-cell-empty'));
  }

  for (let d = 1; d <= totalDays; d += 1) {
    const key = `${ui.calYear}-${String(ui.calMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const dayJobs = byDate.get(key) || [];
    const pendingN = dayJobs.filter((j) => j.status === 'pending').length;
    const printingN = dayJobs.filter((j) => j.status === 'printing').length;
    const doneN = dayJobs.filter((j) => j.status === 'ready' || j.status === 'completed').length;

    let cls = 'cal-cell';
    let sub = '—';
    if (printingN > 0) {
      cls += ' live';
      sub = `${printingN} live`;
    } else if (pendingN > 0) {
      cls += ' wait';
      sub = `${pendingN} wait`;
    } else if (doneN > 0) {
      cls += ' ok';
      sub = `${doneN} ok`;
    }
    if (ui.selectedDateKey === key) cls += ' selected';

    const btn = el('button', cls);
    btn.type = 'button';
    const topRow = el('div', 'cal-day-row');
    topRow.appendChild(el('span', 'tabular', d));
    if (todayKey === key) topRow.appendChild(el('span', '', 'NOW'));
    btn.appendChild(topRow);
    btn.appendChild(el('span', 'cal-sub tabular', sub));
    btn.addEventListener('click', () => {
      ui.selectedDateKey = key;
      if (ui.lastState) render(ui.lastState);
    });
    grid.appendChild(btn);
  }
}

function renderQueue(jobs) {
  document.getElementById('selectedDateHeading').textContent = formatReadableDate(ui.selectedDateKey);
  const dateJobs = jobs.filter((j) => toDateKey(j.created_at) === ui.selectedDateKey);
  document.getElementById('selectedDateSub').textContent =
    `${dateJobs.length} print request(s) on this date`;

  const filtered = dateJobs.filter((j) => {
    if (ui.filter === 'pending') return j.status === 'pending';
    if (ui.filter === 'printing') return j.status === 'printing';
    if (ui.filter === 'done') return j.status === 'ready' || j.status === 'completed';
    return true;
  });

  const list = document.getElementById('jobsList');
  list.innerHTML = '';

  if (filtered.length === 0) {
    list.appendChild(
      el('div', 'empty-state', 'No print jobs on this date. Click highlighted calendar dates to inspect uploads.'),
    );
    return;
  }

  for (const job of filtered) {
    const row = el('div', 'job-row');

    const top = el('div', 'job-top');
    const info = el('div');
    info.appendChild(
      el('div', 'job-title', `${job.job_number} · ${job.file_name} (${formatBytes(job.file_size)})`),
    );

    const paymentDesc =
      job.payment_amount > 0
        ? ` · ₹${job.payment_amount} ${job.payment_status === 'paid' ? `Paid (${String(job.payment_method || 'upi').toUpperCase()})` : 'Pay at Shop'}`
        : '';
    info.appendChild(
      el(
        'div',
        'job-specs tabular',
        `${job.copies} copies · ${job.color_mode === 'color' ? 'Colour' : 'B&W'} · ${job.side_mode === 'double' ? 'Double Side' : 'Single Side'} · ${job.page_size}${paymentDesc}`,
      ),
    );
    info.appendChild(
      el(
        'div',
        'job-meta tabular',
        `${job.customer_name} (${job.customer_phone}) · ${new Date(job.created_at).toLocaleTimeString('en-IN')}${job.notes ? ` · Note: ${job.notes}` : ''}`,
      ),
    );

    const statusBadge = el('div', 'job-status', statusText(job.status));
    top.appendChild(info);
    top.appendChild(statusBadge);
    row.appendChild(top);

    const actions = el('div', 'job-actions');

    const previewBtn = el('button', 'btn-outline-sm', 'Preview');
    previewBtn.type = 'button';
    previewBtn.addEventListener('click', () => openPreview(job));
    actions.appendChild(previewBtn);

    if (job.status === 'pending') {
      const printBtn = el('button', 'btn-primary-sm', 'Approve & Print');
      printBtn.type = 'button';
      printBtn.addEventListener('click', async () => {
        printBtn.disabled = true;
        try {
          await apiJson(`/api/jobs/${job.job_id}/approve-print`, { method: 'POST' });
          await refreshState();
        } catch (err) {
          const errEl = document.getElementById('stationError');
          errEl.textContent = err instanceof Error ? err.message : 'Unable to print job';
          errEl.classList.remove('hidden');
          printBtn.disabled = false;
        }
      });
      actions.appendChild(printBtn);
    }

    if (job.status === 'printing' || job.status === 'pending') {
      const readyBtn = el('button', 'btn-outline-sm', 'Mark Ready');
      readyBtn.type = 'button';
      readyBtn.addEventListener('click', async () => {
        await apiJson(`/api/jobs/${job.job_id}/status`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'ready' }),
        });
        await refreshState();
      });
      actions.appendChild(readyBtn);
    }

    if (job.status === 'ready') {
      const completeBtn = el('button', 'btn-primary-sm', 'Mark Handed Over');
      completeBtn.type = 'button';
      completeBtn.addEventListener('click', async () => {
        await apiJson(`/api/jobs/${job.job_id}/status`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'completed' }),
        });
        await refreshState();
      });
      actions.appendChild(completeBtn);
    }

    if (job.status !== 'completed' && job.status !== 'rejected') {
      const rejectBtn = el('button', 'btn-danger-sm', 'Reject');
      rejectBtn.type = 'button';
      rejectBtn.addEventListener('click', async () => {
        await apiJson(`/api/jobs/${job.job_id}/status`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'rejected' }),
        });
        await refreshState();
      });
      actions.appendChild(rejectBtn);
    }

    row.appendChild(actions);
    list.appendChild(row);
  }
}

function renderActivity(items) {
  const list = document.getElementById('activityList');
  list.innerHTML = '';
  if (!items.length) {
    list.appendChild(el('div', 'empty-state', 'No print activity recorded in this session yet.'));
    return;
  }
  for (const item of items) {
    const row = el('div', 'activity-row');
    row.appendChild(el('span', '', `${item.jobNumber} — ${item.message}`));
    row.appendChild(el('span', 'muted-meta tabular', new Date(item.at).toLocaleTimeString('en-IN')));
    list.appendChild(row);
  }
}

function renderPrinters(printers, selectedPrinter) {
  const list = document.getElementById('printersList');
  list.innerHTML = '';
  for (const p of printers) {
    const row = el('div', 'printer-row');
    row.appendChild(el('span', '', p.name));
    const btn = el(
      'button',
      p.id === selectedPrinter ? 'btn-primary-sm' : 'btn-outline-sm',
      p.id === selectedPrinter ? 'Selected' : 'Use This Printer',
    );
    btn.type = 'button';
    btn.addEventListener('click', async () => {
      await apiJson('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({ selectedPrinter: p.id }),
      });
      await refreshState();
    });
    row.appendChild(btn);
    list.appendChild(row);
  }
}

function openPreview(job) {
  ui.previewJob = job;
  document.getElementById('previewTitle').textContent = `${job.job_number} — ${job.file_name}`;
  document.getElementById('previewSub').textContent =
    `${job.copies} copies · ${job.color_mode === 'color' ? 'Colour' : 'B&W'} · ${job.page_size}`;
  const approveBtn = document.getElementById('previewApproveBtn');
  approveBtn.classList.toggle('hidden', job.status !== 'pending');

  const body = document.getElementById('previewBody');
  body.innerHTML = '';
  const url = `/api/jobs/${job.job_id}/preview`;
  if (String(job.mime_type).startsWith('image/')) {
    const img = document.createElement('img');
    img.src = url;
    img.alt = job.file_name;
    body.appendChild(img);
  } else {
    const frame = document.createElement('iframe');
    frame.src = url;
    frame.title = job.file_name;
    body.appendChild(frame);
  }
  document.getElementById('previewModal').classList.remove('hidden');
}

async function refreshState() {
  const state = await apiJson('/api/state');
  render(state);
}

// Wire events
document.getElementById('connectForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errBox = document.getElementById('connectError');
  const connectBtn = document.getElementById('connectBtn');
  errBox.classList.add('hidden');
  connectBtn.disabled = true;
  const originalText = connectBtn.textContent;
  connectBtn.textContent = 'Connecting to Station...';
  try {
    await apiJson('/api/connect', {
      method: 'POST',
      body: JSON.stringify({
        serverUrl: document.getElementById('serverUrlInput').value,
        phone: document.getElementById('phoneInput').value,
        password: document.getElementById('passwordInput').value,
      }),
    });
    await refreshState();
  } catch (err) {
    let msg = err.message || 'Connection failed';
    if (msg.includes('Failed to fetch') || msg.includes('NetworkError') || msg.includes('fetch failed')) {
      msg = 'Unable to reach ChittiDukan server. Please verify the Server URL (e.g. https://chitti-dukan.ai.studio) and your internet connection.';
    } else if (msg.includes('Invalid phone number') || msg.includes('401') || msg.includes('Store login failed')) {
      msg = 'Incorrect phone number or password. Please check your login credentials on ChittiDukan and try again.';
    } else if (msg.includes('No stores linked') || msg.includes('403')) {
      msg = 'No Xerox shops or active stores are associated with this account.';
    }
    errBox.textContent = msg;
    errBox.classList.remove('hidden');
  } finally {
    connectBtn.disabled = false;
    connectBtn.textContent = originalText;
  }
});

document.getElementById('disconnectBtn').addEventListener('click', async () => {
  await apiJson('/api/disconnect', { method: 'POST' });
  await refreshState();
});

document.getElementById('modeAutomateBtn').addEventListener('click', async () => {
  await apiJson('/api/settings', { method: 'PATCH', body: JSON.stringify({ mode: 'automate' }) });
  await refreshState();
});

document.getElementById('modeManualBtn').addEventListener('click', async () => {
  await apiJson('/api/settings', { method: 'PATCH', body: JSON.stringify({ mode: 'manual' }) });
  await refreshState();
});

document.getElementById('shopSelect').addEventListener('change', async (e) => {
  await apiJson('/api/settings', {
    method: 'PATCH',
    body: JSON.stringify({ selectedShopId: Number(e.target.value) }),
  });
  await refreshState();
});

document.getElementById('printerSelect').addEventListener('change', async (e) => {
  await apiJson('/api/settings', {
    method: 'PATCH',
    body: JSON.stringify({ selectedPrinter: e.target.value }),
  });
  await refreshState();
});

document.getElementById('scopeSelect').addEventListener('change', async (e) => {
  await apiJson('/api/settings', {
    method: 'PATCH',
    body: JSON.stringify({ autoScope: e.target.value }),
  });
  await refreshState();
});

document.getElementById('refreshPrintersBtn').addEventListener('click', async () => {
  await apiJson('/api/printers/refresh', { method: 'POST' });
  await refreshState();
});

document.getElementById('prevMonthBtn').addEventListener('click', () => {
  const next = new Date(ui.calYear, ui.calMonth - 1, 1);
  ui.calYear = next.getFullYear();
  ui.calMonth = next.getMonth();
  if (ui.lastState) render(ui.lastState);
});

document.getElementById('nextMonthBtn').addEventListener('click', () => {
  const next = new Date(ui.calYear, ui.calMonth + 1, 1);
  ui.calYear = next.getFullYear();
  ui.calMonth = next.getMonth();
  if (ui.lastState) render(ui.lastState);
});

document.getElementById('todayBtn').addEventListener('click', () => {
  const now = new Date();
  ui.calYear = now.getFullYear();
  ui.calMonth = now.getMonth();
  ui.selectedDateKey = toDateKey(now);
  if (ui.lastState) render(ui.lastState);
});

document.querySelectorAll('.filter-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    ui.filter = btn.dataset.filter || 'all';
    document.querySelectorAll('.filter-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    if (ui.lastState) render(ui.lastState);
  });
});

document.querySelectorAll('.nav-link').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab;
    document.querySelectorAll('.nav-link').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById('tabCalendar').classList.toggle('hidden', tab !== 'calendar');
    document.getElementById('tabActivity').classList.toggle('hidden', tab !== 'activity');
    document.getElementById('tabPrinters').classList.toggle('hidden', tab !== 'printers');
  });
});

document.getElementById('closePreviewBtn').addEventListener('click', () => {
  document.getElementById('previewModal').classList.add('hidden');
});

document.getElementById('previewApproveBtn').addEventListener('click', async () => {
  if (!ui.previewJob) return;
  try {
    await apiJson(`/api/jobs/${ui.previewJob.job_id}/approve-print`, { method: 'POST' });
    document.getElementById('previewModal').classList.add('hidden');
    await refreshState();
  } catch (err) {
    const errEl = document.getElementById('stationError');
    errEl.textContent = err instanceof Error ? err.message : 'Unable to print job';
    errEl.classList.remove('hidden');
    document.getElementById('previewModal').classList.add('hidden');
  }
});

void refreshState();
setInterval(() => {
  if (ui.lastState?.connected) {
    void refreshState();
  }
}, 4000);
