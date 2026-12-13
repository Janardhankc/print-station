const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const ui = {
  tab: 'calendar',
  calYear: new Date().getFullYear(),
  calMonth: new Date().getMonth(),
  selectedDateKey: toDateKey(new Date()),
  dateScope: 'all', // 'all' | 'date'
  filter: 'all',
  sourceFilter: 'all', // 'all' | 'chitti' | 'manual' | 'scanner' | 'whatsapp' | 'watch_folder'
  calendarOpen: false,
  previewJob: null,
  lastState: null,
  lastShopId: null,
  hasAutoFocusedMonth: false,
};

const SOURCE_META = {
  chitti: { label: 'ChittiDukan Service', short: 'ChittiDukan', cls: 'src-chitti' },
  manual: { label: 'Manual Upload', short: 'Manual', cls: 'src-manual' },
  scanner: { label: 'Scanning Machine', short: 'Scanner', cls: 'src-scanner' },
  whatsapp: { label: 'WhatsApp API', short: 'WhatsApp', cls: 'src-whatsapp' },
  watch_folder: { label: 'Auto-Load Folder', short: 'Auto Folder', cls: 'src-watch_folder' },
};

function getJobSource(job) {
  const raw = String(job?.source || '').trim().toLowerCase();
  if (raw === 'whatsapp') return 'whatsapp';
  if (raw === 'scanner') return 'scanner';
  if (raw === 'watch_folder') return 'watch_folder';
  if (raw === 'manual' || raw === 'walkin' || raw === 'email') return 'manual';
  if (job?.record_type === 'local') return 'manual';
  return 'chitti';
}

function applyCalendarVisibility() {
  const split = document.getElementById('tabCalendar');
  const calPanel = document.getElementById('calendarPanel');
  const toggleBtn = document.getElementById('toggleCalendarBtn');
  const isOpen = Boolean(ui.calendarOpen);
  if (calPanel) calPanel.classList.toggle('hidden', !isOpen);
  if (split) split.classList.toggle('calendar-collapsed', !isOpen);
  if (toggleBtn) {
    toggleBtn.classList.toggle('active-toggle', isOpen);
    toggleBtn.setAttribute('aria-expanded', String(isOpen));
    toggleBtn.textContent = isOpen ? '📅 Hide Calendar' : '📅 Calendar';
  }
}

function renderSourceCountsAndBar(jobs) {
  const counts = { all: jobs.length, chitti: 0, manual: 0, scanner: 0, whatsapp: 0, watch_folder: 0 };
  for (const j of jobs) {
    const src = getJobSource(j);
    if (counts[src] !== undefined) counts[src] += 1;
  }
  const setText = (id, val) => {
    const node = document.getElementById(id);
    if (node) node.textContent = String(val);
  };
  setText('srcCountAll', counts.all);
  setText('srcCountChitti', counts.chitti);
  setText('srcCountManual', counts.manual);
  setText('srcCountScanner', counts.scanner);
  setText('srcCountWhatsapp', counts.whatsapp);
  setText('srcCountWatchFolder', counts.watch_folder);

  document.querySelectorAll('.source-tab').forEach((btn) => {
    btn.classList.toggle('active', (btn.dataset.sourceFilter || 'all') === ui.sourceFilter);
  });

  const ctx = document.getElementById('sourceContextBar');
  if (!ctx) return;
  ctx.innerHTML = '';

  if (ui.sourceFilter === 'all') {
    ctx.classList.add('hidden');
    return;
  }

  ctx.classList.remove('hidden');
  const textCol = el('div');
  const actCol = el('div', 'source-context-actions');

  if (ui.sourceFilter === 'chitti') {
    textCol.textContent = 'Orders and print jobs synced from your connected ChittiDukan store server.';
    const btn = el('button', 'btn-outline-sm', 'Sync Now');
    btn.type = 'button';
    btn.addEventListener('click', () => document.getElementById('syncNowBtn')?.click());
    actCol.appendChild(btn);
  } else if (ui.sourceFilter === 'manual') {
    textCol.textContent = 'Walk-in, pendrive, drag-and-drop, and email/Bluetooth files uploaded directly.';
    const btn = el('button', 'btn-primary-sm', '+ Upload File');
    btn.type = 'button';
    btn.addEventListener('click', () => openUploadModal(null, 'manual'));
    actCol.appendChild(btn);
  } else if (ui.sourceFilter === 'scanner') {
    const sc = ui.lastState?.lastScannerScan;
    textCol.textContent = sc
      ? `${sc.count > 0 ? `${sc.count} scanner(s) detected.` : 'No scanner detected yet.'} Capture directly or import a scanned file.`
      : 'Detect connected scanning machines and capture pages straight into the print queue.';
    const importBtn = el('button', 'btn-outline-sm', 'Import Scanned File');
    importBtn.type = 'button';
    importBtn.addEventListener('click', () => openUploadModal(null, 'scanner'));
    const scanBtn = el('button', 'btn-primary-sm', 'Open Scanner');
    scanBtn.type = 'button';
    scanBtn.addEventListener('click', openScannerModal);
    actCol.appendChild(importBtn);
    actCol.appendChild(scanBtn);
  } else if (ui.sourceFilter === 'whatsapp') {
    const wh = ui.lastState?.whatsappWebhook;
    textCol.textContent = wh?.configured
      ? 'WhatsApp Cloud API webhook is active and receiving customer files automatically.'
      : 'WhatsApp webhook needs server tokens for auto-sync. You can also paste images with Ctrl+V.';
    const btn = el('button', 'btn-whatsapp-sm', 'Open WhatsApp Pop-up');
    btn.type = 'button';
    btn.addEventListener('click', () => openWaMiniPopup('inbox'));
    actCol.appendChild(btn);
  } else if (ui.sourceFilter === 'watch_folder') {
    const wf = ui.lastState?.watchFolder;
    textCol.textContent = wf?.dirPath
      ? `${wf.enabled ? 'Watching' : 'Paused'}: ${wf.dirPath}${wf.lastError ? ` (Error: ${wf.lastError})` : ''}`
      : 'No folder path configured yet. Point to any local folder to auto-load new files.';
    const checkBtn = el('button', 'btn-outline-sm', 'Check Now');
    checkBtn.type = 'button';
    checkBtn.addEventListener('click', async () => {
      await apiJson('/api/watch-folder/scan-now', { method: 'POST' }).catch(() => {});
      await refreshState();
    });
    const cfgBtn = el('button', 'btn-primary-sm', 'Configure Folder');
    cfgBtn.type = 'button';
    cfgBtn.addEventListener('click', openWatchFolderModal);
    actCol.appendChild(checkBtn);
    actCol.appendChild(cfgBtn);
  }

  ctx.appendChild(textCol);
  ctx.appendChild(actCol);
}

function parseJobDate(input) {
  if (input === null || input === undefined || input === '') return null;
  if (input instanceof Date) return Number.isNaN(input.getTime()) ? null : input;
  if (typeof input === 'number') {
    const ms = input < 1e12 ? input * 1000 : input;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const str = String(input).trim();
  if (!str) return null;
  if (/^\d+$/.test(str)) {
    const num = Number(str);
    const ms = num < 1e12 ? num * 1000 : num;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const sqliteMatch = str.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/);
  if (sqliteMatch) {
    const d = new Date(`${sqliteMatch[1]}T${sqliteMatch[2]}Z`);
    if (!Number.isNaN(d.getTime())) return d;
  }
  const d = new Date(str);
  return Number.isNaN(d.getTime()) ? null : d;
}

function toDateKey(input) {
  const d = parseJobDate(input);
  if (!d) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getJobDate(job) {
  return parseJobDate(
    job?.created_at ??
    job?.createdAt ??
    job?.uploaded_at ??
    job?.submitted_at ??
    job?.updated_at ??
    job?.date,
  );
}

function getJobDateKey(job) {
  return toDateKey(getJobDate(job));
}

function isPendingStatus(status) {
  return ['pending', 'placed', 'queued', 'waiting', 'uploaded', 'new'].includes(String(status || '').toLowerCase());
}

function isScheduledStatus(status) {
  return String(status || '').toLowerCase() === 'scheduled';
}

function toDatetimeLocalValue(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function isPrintingStatus(status) {
  return ['printing', 'processing', 'claimed', 'spooling', 'accepted', 'confirmed', 'preparing', 'packed'].includes(
    String(status || '').toLowerCase(),
  );
}

function isDoneStatus(status) {
  return ['ready', 'out_for_delivery', 'printed', 'completed', 'delivered', 'done', 'handed_over'].includes(
    String(status || '').toLowerCase(),
  );
}

function formatReadableDate(dateKey) {
  const [y, m, d] = String(dateKey || '').split('-').map(Number);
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

function statusText(status, recordType) {
  const s = String(status || '').toLowerCase();
  if (recordType === 'order') {
    switch (s) {
      case 'pending':
      case 'placed': return 'Pending Order';
      case 'accepted': return 'Accepted';
      case 'confirmed': return 'Confirmed';
      case 'preparing': return 'Preparing';
      case 'packed': return 'Packed';
      case 'ready': return 'Ready';
      case 'out_for_delivery': return 'Out for Delivery';
      case 'completed': return 'Completed';
      case 'delivered': return 'Delivered';
      case 'rejected': return 'Rejected';
      case 'cancelled': return 'Cancelled';
      default: return status || 'Pending';
    }
  }
  switch (s) {
    case 'pending': return 'Pending Approval';
    case 'scheduled': return 'Scheduled';
    case 'printing': return 'Printing Now';
    case 'ready': return 'Printed · Ready';
    case 'completed': return 'Completed';
    case 'rejected': return 'Rejected';
    default: return status || 'Pending';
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

function updateDateScopeButtons() {
  const allBtn = document.getElementById('scopeAllDatesBtn');
  const dateBtn = document.getElementById('scopeSelectedDateBtn');
  if (allBtn && dateBtn) {
    allBtn.classList.toggle('active', ui.dateScope === 'all');
    dateBtn.classList.toggle('active', ui.dateScope === 'date');
    const [y, m, d] = String(ui.selectedDateKey || '').split('-').map(Number);
    const shortLabel =
      y && m && d
        ? new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
        : '';
    dateBtn.textContent = ui.dateScope === 'date' && shortLabel ? `Date: ${shortLabel}` : 'Selected Date';
  }
}

function render(state) {
  ui.lastState = state;
  const connectView = document.getElementById('connectView');
  const workspaceView = document.getElementById('workspaceView');
  const disconnectBtn = document.getElementById('disconnectBtn');

  if (!state.connected) {
    ui.lastShopId = null;
    ui.hasAutoFocusedMonth = false;
    connectView.classList.remove('hidden');
    workspaceView.classList.add('hidden');
    disconnectBtn.classList.add('hidden');
    document.getElementById('waFloatWidget')?.classList.add('hidden');
    return;
  }

  connectView.classList.add('hidden');
  workspaceView.classList.remove('hidden');
  disconnectBtn.classList.remove('hidden');
  document.getElementById('waFloatWidget')?.classList.remove('hidden');

  if (String(ui.lastShopId) !== String(state.selectedShopId)) {
    ui.lastShopId = state.selectedShopId;
    ui.hasAutoFocusedMonth = false;
    ui.dateScope = 'all';
  }

  const activeShop =
    state.shops.find((s) => String(s.shop_id) === String(state.selectedShopId)) || state.shops[0];
  document.getElementById('shopTitle').textContent = activeShop ? activeShop.name : 'Print Station';

  const shopSelect = document.getElementById('shopSelect');
  shopSelect.innerHTML = '';
  if (state.shops.length > 1) {
    shopSelect.classList.remove('hidden');
    for (const s of state.shops) {
      const opt = el('option', '', s.name);
      opt.value = String(s.shop_id);
      if (String(s.shop_id) === String(state.selectedShopId)) opt.selected = true;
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

  const printers = state.printers || [];
  const bwId = state.selectedPrinterBw || state.selectedPrinter || 'virtual';
  const colorId = state.selectedPrinterColor || state.selectedPrinter || 'virtual';

  const selectBw = document.getElementById('printerSelectBw');
  const selectColor = document.getElementById('printerSelectColor');
  const setupBw = document.getElementById('setupSelectBw');
  const setupColor = document.getElementById('setupSelectColor');

  for (const s of [selectBw, selectColor, setupBw, setupColor]) {
    if (!s) continue;
    s.innerHTML = '';
    for (const p of printers) {
      const opt = el('option', '', p.name);
      opt.value = p.id;
      s.appendChild(opt);
    }
  }

  if (selectBw) selectBw.value = bwId;
  if (setupBw) setupBw.value = bwId;
  if (selectColor) selectColor.value = colorId;
  if (setupColor) setupColor.value = colorId;

  const bwPrinterObj = printers.find((p) => p.id === bwId);
  const colorPrinterObj = printers.find((p) => p.id === colorId);

  const lblBw = document.getElementById('currentBwPrinterLabel');
  if (lblBw) lblBw.textContent = `Active: ${bwPrinterObj ? bwPrinterObj.name : bwId}`;
  const lblColor = document.getElementById('currentColorPrinterLabel');
  if (lblColor) lblColor.textContent = `Active: ${colorPrinterObj ? colorPrinterObj.name : colorId}`;

  document.getElementById('scopeSelect').value = state.autoScope || 'paid_only';

  const jobs = state.jobs || [];
  const activeDateJobs =
    ui.dateScope === 'date'
      ? jobs.filter((j) => getJobDateKey(j) === ui.selectedDateKey)
      : jobs;
  let pending = 0;
  let printing = 0;
  let done = 0;
  for (const j of activeDateJobs) {
    if (isPendingStatus(j.status)) pending += 1;
    else if (isPrintingStatus(j.status)) printing += 1;
    else if (isDoneStatus(j.status)) done += 1;
  }
  document.getElementById('metricPending').textContent = String(pending);
  document.getElementById('metricPrinting').textContent = String(printing);
  document.getElementById('metricDone').textContent = String(done);

  if (!ui.hasAutoFocusedMonth && jobs.length > 0) {
    const currentMonthPrefix = `${ui.calYear}-${String(ui.calMonth + 1).padStart(2, '0')}-`;
    const hasInCurrentMonth = jobs.some((j) => getJobDateKey(j).startsWith(currentMonthPrefix));
    if (!hasInCurrentMonth) {
      let latestDate = null;
      for (const j of jobs) {
        const d = getJobDate(j);
        if (d && (!latestDate || d > latestDate)) latestDate = d;
      }
      if (latestDate) {
        ui.calYear = latestDate.getFullYear();
        ui.calMonth = latestDate.getMonth();
        ui.selectedDateKey = toDateKey(latestDate);
      }
    }
    ui.hasAutoFocusedMonth = true;
  }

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

  updateDateScopeButtons();
  applyCalendarVisibility();
  renderSourceCountsAndBar(activeDateJobs);
  renderCalendar(jobs);
  renderQueue(jobs);
  renderActivity(state.recentActivity || []);
  renderPrinters(state.printers || [], state.selectedPrinter);
  renderWaMiniPopup(jobs);
}

function renderCalendar(jobs) {
  document.getElementById('calMonthTitle').textContent = `${MONTHS[ui.calMonth]} ${ui.calYear}`;
  const byDate = new Map();
  for (const j of jobs) {
    const k = getJobDateKey(j);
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
    const pendingN = dayJobs.filter((j) => isPendingStatus(j.status)).length;
    const printingN = dayJobs.filter((j) => isPrintingStatus(j.status)).length;
    const doneN = dayJobs.filter((j) => isDoneStatus(j.status)).length;
    const otherN = dayJobs.length - pendingN - printingN - doneN;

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
    } else if (otherN > 0) {
      cls += ' other';
      sub = `${otherN} rec`;
    }
    if (ui.dateScope === 'date' && ui.selectedDateKey === key) cls += ' selected';

    const btn = el('button', cls);
    btn.type = 'button';
    const topRow = el('div', 'cal-day-row');
    topRow.appendChild(el('span', 'tabular', d));
    if (todayKey === key) topRow.appendChild(el('span', '', 'NOW'));
    btn.appendChild(topRow);
    btn.appendChild(el('span', 'cal-sub tabular', sub));
    btn.addEventListener('click', () => {
      ui.selectedDateKey = key;
      ui.dateScope = 'date';
      if (ui.lastState) render(ui.lastState);
    });
    grid.appendChild(btn);
  }
}

function renderQueue(jobs) {
  const sortedJobs = [...jobs].sort((a, b) => {
    const da = getJobDate(a)?.getTime() || 0;
    const db = getJobDate(b)?.getTime() || 0;
    return db - da;
  });

  const sourceScopedJobs = ui.sourceFilter === 'all'
    ? sortedJobs
    : sortedJobs.filter((j) => getJobSource(j) === ui.sourceFilter);

  const scopedJobs = ui.dateScope === 'date'
    ? sourceScopedJobs.filter((j) => getJobDateKey(j) === ui.selectedDateKey)
    : sourceScopedJobs;

  const activeSourceLabel = ui.sourceFilter === 'all' ? '' : ` · ${SOURCE_META[ui.sourceFilter]?.label || ui.sourceFilter}`;
  if (ui.dateScope === 'date') {
    document.getElementById('selectedDateHeading').textContent = `${formatReadableDate(ui.selectedDateKey)}${activeSourceLabel}`;
    document.getElementById('selectedDateSub').textContent =
      `${scopedJobs.length} record(s) on this date (${sourceScopedJobs.length} in this source)`;
  } else {
    document.getElementById('selectedDateHeading').textContent = ui.sourceFilter === 'all'
      ? 'All Shop Orders & Print Requests'
      : `${SOURCE_META[ui.sourceFilter]?.label || 'Source'} Records`;
    document.getElementById('selectedDateSub').textContent =
      `${scopedJobs.length} total record(s) across all dates`;
  }

  const filtered = scopedJobs.filter((j) => {
    if (ui.filter === 'pending') return isPendingStatus(j.status);
    if (ui.filter === 'scheduled') return isScheduledStatus(j.status);
    if (ui.filter === 'printing') return isPrintingStatus(j.status);
    if (ui.filter === 'done') return isDoneStatus(j.status);
    return true;
  });

  const list = document.getElementById('jobsList');
  list.innerHTML = '';

  if (filtered.length === 0) {
    const empty = el('div', 'empty-state');
    if (ui.dateScope === 'date' && sourceScopedJobs.length > 0 && scopedJobs.length === 0) {
      empty.appendChild(
        el(
          'div',
          '',
          `No records on ${formatReadableDate(ui.selectedDateKey)}. This source has ${sourceScopedJobs.length} record(s) on other dates.`,
        ),
      );
      const showAllBtn = el('button', 'btn-primary-sm', 'Show All Dates');
      showAllBtn.type = 'button';
      showAllBtn.addEventListener('click', () => {
        ui.dateScope = 'all';
        if (ui.lastState) render(ui.lastState);
      });
      empty.appendChild(showAllBtn);
    } else if (scopedJobs.length > 0) {
      empty.textContent = `No ${ui.filter} records in this view. Try switching the status filter to "All".`;
    } else if (ui.sourceFilter !== 'all') {
      empty.textContent = `No records from ${SOURCE_META[ui.sourceFilter]?.label || ui.sourceFilter} yet.`;
    } else {
      empty.textContent = 'No orders or print jobs found for this shop yet. New customer orders will appear here automatically.';
    }
    list.appendChild(empty);
    return;
  }

  for (const job of filtered) {
    const isOrder = job.record_type === 'order';
    const row = el('div', 'job-row');

    const top = el('div', 'job-top');
    const mainCluster = el('div', 'job-main-cluster');

    const thumbBtn = el('button', 'job-thumb-btn');
    thumbBtn.type = 'button';
    thumbBtn.title = 'Click to preview, edit image, adjust print options & print';
    thumbBtn.setAttribute('aria-label', `Open preview and edit options for ${job.file_name}`);

    const mimeStr = String(job.mime_type || '').toLowerCase();
    const fileLower = String(job.file_name || '').toLowerCase();
    const isImageFile = mimeStr.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/.test(fileLower);
    const isPdfFile = mimeStr.includes('pdf') || fileLower.endsWith('.pdf');
    const srcKeyForIcon = getJobSource(job);

    if (isImageFile) {
      const thumbImg = document.createElement('img');
      thumbImg.src = `/api/jobs/${encodeURIComponent(job.job_id)}/preview`;
      thumbImg.alt = job.file_name || 'Document';
      thumbImg.loading = 'lazy';
      thumbImg.onerror = () => {
        thumbBtn.innerHTML = '';
        thumbBtn.appendChild(el('span', 'job-thumb-icon', '🖼️'));
        thumbBtn.appendChild(el('span', 'job-thumb-hint', 'Edit'));
      };
      thumbBtn.appendChild(thumbImg);
      thumbBtn.appendChild(el('span', 'job-thumb-overlay', 'Edit'));
    } else {
      const fallbackIcon = isPdfFile
        ? '📕'
        : isOrder
          ? '🧾'
          : srcKeyForIcon === 'scanner'
            ? '🖨️'
            : srcKeyForIcon === 'watch_folder'
              ? '📂'
              : '📄';
      const fallbackLabel = isPdfFile ? 'PDF' : isOrder ? 'Order' : 'Edit';
      thumbBtn.appendChild(el('span', 'job-thumb-icon', fallbackIcon));
      thumbBtn.appendChild(el('span', 'job-thumb-hint', fallbackLabel));
    }

    thumbBtn.addEventListener('click', () => openPreview(job));
    mainCluster.appendChild(thumbBtn);

    const info = el('div');
    const titleText = isOrder
      ? `Order ${job.job_number} · ${job.file_name}`
      : `${job.job_number} · ${job.file_name} (${formatBytes(job.file_size)})`;
    info.appendChild(el('div', 'job-title', titleText));

    const paymentDesc =
      job.payment_amount > 0
        ? `₹${job.payment_amount} ${job.payment_status === 'paid' ? `Paid (${String(job.payment_method || 'upi').toUpperCase()})` : 'Pay at Shop'}`
        : (isOrder ? 'Order' : '');
    const specsText = isOrder
      ? `${Array.isArray(job.items) && job.items.length > 0 ? `${job.items.length} item(s) · ` : ''}${String(job.fulfillment_type || 'pickup').toUpperCase()}${paymentDesc ? ` · ${paymentDesc}` : ''}`
      : `${job.copies} copies · ${job.color_mode === 'color' ? 'Colour' : 'B&W'} · ${job.side_mode === 'double' ? 'Double Side' : 'Single Side'} · ${job.page_size}${paymentDesc ? ` · ${paymentDesc}` : ''}`;
    info.appendChild(el('div', 'job-specs tabular', specsText));

    const jobDate = getJobDate(job);
    const timeLabel = jobDate
      ? ui.dateScope === 'all'
        ? jobDate.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
        : jobDate.toLocaleTimeString('en-IN')
      : '';
    const extraMeta = [
      `${job.customer_name}${job.customer_phone ? ` (${job.customer_phone})` : ''}`,
      timeLabel,
      job.delivery_address ? `Addr: ${job.delivery_address}` : '',
      job.notes ? `Note: ${job.notes}` : '',
    ].filter(Boolean).join(' · ');
    info.appendChild(el('div', 'job-meta tabular', extraMeta));

    const isColor = String(job.color_mode || '').toLowerCase() === 'color';
    const targetPrinterName =
      job.target_printer_name ||
      (isColor ? ui.lastState?.selectedPrinterColor : ui.lastState?.selectedPrinterBw) ||
      'Virtual Xerox Simulator';

    const routeBadge = el(
      'span',
      `printer-route-badge ${isColor ? 'route-color' : 'route-bw'}`,
      `${isColor ? '🎨 Colour Printer' : '📄 B&W Printer'}: ${targetPrinterName}`,
    );

    const srcKey = getJobSource(job);
    const srcInfo = SOURCE_META[srcKey] || SOURCE_META.manual;
    const sourceBadge = el('span', `job-source-badge ${srcInfo.cls}`, srcInfo.short);

    const statusBadge = el('div', 'job-status', statusText(job.status, job.record_type));
    const rightCol = el('div', 'job-status-cluster');
    rightCol.appendChild(statusBadge);
    rightCol.appendChild(sourceBadge);
    if (job.scheduled_at && isScheduledStatus(job.status)) {
      const repeatLabel =
        job.schedule_repeat && job.schedule_repeat !== 'none'
          ? `🔁 ${job.schedule_repeat.charAt(0).toUpperCase() + job.schedule_repeat.slice(1)} · `
          : '🕒 ';
      const whenLabel = new Date(job.scheduled_at).toLocaleString('en-IN', {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });
      rightCol.appendChild(el('span', 'job-schedule-badge', `${repeatLabel}${whenLabel}`));
    }
    rightCol.appendChild(routeBadge);
    mainCluster.appendChild(info);
    top.appendChild(mainCluster);
    top.appendChild(rightCol);
    row.appendChild(top);

    const actions = el('div', 'job-actions');

    const editBtn = el('button', 'btn-edit-sm', '✏️ Edit');
    editBtn.type = 'button';
    editBtn.title = 'Edit print options (copies, color, paper size, printer)';
    editBtn.addEventListener('click', () => openEditModal(job));
    actions.appendChild(editBtn);

    const scheduleBtn = el('button', 'btn-outline-sm', isScheduledStatus(job.status) ? '🕒 Reschedule' : '🕒 Schedule');
    scheduleBtn.type = 'button';
    scheduleBtn.title = 'Set or change scheduled print time';
    scheduleBtn.addEventListener('click', () => {
      openEditModal(job);
      setTimeout(() => document.getElementById('editScheduleAt')?.focus(), 50);
    });
    actions.appendChild(scheduleBtn);

    if (isOrder || isPendingStatus(job.status)) {
      const printBtn = el('button', 'btn-primary-sm', 'Approve & Print');
      printBtn.type = 'button';
      printBtn.title = `Print to ${isColor ? 'Colour' : 'B&W'} Printer (${targetPrinterName})`;
      printBtn.addEventListener('click', async () => {
        printBtn.disabled = true;
        try {
          await apiJson(`/api/jobs/${encodeURIComponent(job.job_id)}/approve-print`, {
            method: 'POST',
            body: JSON.stringify({ printerId: job.target_printer_id }),
          });
          await refreshState();
        } catch (err) {
          const errEl = document.getElementById('stationError');
          errEl.textContent = err instanceof Error ? err.message : 'Unable to print';
          errEl.classList.remove('hidden');
          printBtn.disabled = false;
        }
      });
      actions.appendChild(printBtn);
    }

    if (isOrder && isPendingStatus(job.status)) {
      const acceptBtn = el('button', 'btn-outline-sm', 'Accept Order');
      acceptBtn.type = 'button';
      acceptBtn.addEventListener('click', async () => {
        await apiJson(`/api/jobs/${encodeURIComponent(job.job_id)}/status`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'accepted' }),
        });
        await refreshState();
      });
      actions.appendChild(acceptBtn);
    }

    if (isPrintingStatus(job.status) || isPendingStatus(job.status)) {
      const readyBtn = el('button', 'btn-outline-sm', 'Mark Ready');
      readyBtn.type = 'button';
      readyBtn.addEventListener('click', async () => {
        await apiJson(`/api/jobs/${encodeURIComponent(job.job_id)}/status`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'ready' }),
        });
        await refreshState();
      });
      actions.appendChild(readyBtn);
    }

    if (['ready', 'out_for_delivery'].includes(String(job.status).toLowerCase())) {
      const completeBtn = el('button', 'btn-primary-sm', isOrder ? 'Mark Completed' : 'Mark Handed Over');
      completeBtn.type = 'button';
      completeBtn.addEventListener('click', async () => {
        await apiJson(`/api/jobs/${encodeURIComponent(job.job_id)}/status`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'completed' }),
        });
        await refreshState();
      });
      actions.appendChild(completeBtn);
    }

    if (!['completed', 'delivered', 'rejected', 'cancelled'].includes(String(job.status).toLowerCase())) {
      const rejectBtn = el('button', 'btn-danger-sm', 'Reject');
      rejectBtn.type = 'button';
      rejectBtn.addEventListener('click', async () => {
        await apiJson(`/api/jobs/${encodeURIComponent(job.job_id)}/status`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'rejected' }),
        });
        await refreshState();
      });
      actions.appendChild(rejectBtn);
    }

    const deleteBtn = el('button', 'btn-danger-sm', '🗑️ Delete');
    deleteBtn.type = 'button';
    deleteBtn.title = 'Delete this record from the queue';
    let confirmTimer = null;
    deleteBtn.addEventListener('click', async () => {
      if (deleteBtn.dataset.armed !== 'true') {
        deleteBtn.dataset.armed = 'true';
        deleteBtn.textContent = 'Confirm Delete?';
        if (confirmTimer) clearTimeout(confirmTimer);
        confirmTimer = setTimeout(() => {
          deleteBtn.dataset.armed = 'false';
          deleteBtn.textContent = '🗑️ Delete';
        }, 3000);
        return;
      }
      if (confirmTimer) clearTimeout(confirmTimer);
      deleteBtn.disabled = true;
      deleteBtn.textContent = 'Deleting...';
      try {
        await apiJson(`/api/jobs/${encodeURIComponent(job.job_id)}`, { method: 'DELETE' });
        await refreshState();
      } catch (err) {
        const errEl = document.getElementById('stationError');
        if (errEl) {
          errEl.textContent = err instanceof Error ? err.message : 'Unable to delete record';
          errEl.classList.remove('hidden');
        }
        deleteBtn.disabled = false;
        deleteBtn.dataset.armed = 'false';
        deleteBtn.textContent = '🗑️ Delete';
      }
    });
    actions.appendChild(deleteBtn);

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
  if (!list) return;
  list.innerHTML = '';
  const bwId = ui.lastState?.selectedPrinterBw || 'virtual';
  const colorId = ui.lastState?.selectedPrinterColor || 'virtual';

  const scanInfo = ui.lastState?.lastPrinterScan;
  if (scanInfo) {
    const notice = el(
      'div',
      scanInfo.osCount > 0 ? 'muted-meta' : 'alert-warning',
      scanInfo.osCount > 0
        ? `${scanInfo.message}`
        : `No hardware printers detected on this host. ${scanInfo.message || ''}`.trim(),
    );
    notice.style.marginBottom = '8px';
    list.appendChild(notice);
  }

  for (const p of printers) {
    const row = el('div', 'printer-row');
    const nameCol = el('div');
    nameCol.appendChild(el('div', 'job-title', p.name));
    const kindLabel =
      p.kind === 'virtual'
        ? 'Dry-Run Simulator'
        : p.kind === 'os'
          ? (p.isSoftware ? 'OS Virtual Printer' : 'OS Detected Hardware')
          : 'Manually Added';
    const metaParts = [kindLabel];
    if (p.portUri) metaParts.push(`Port: ${p.portUri}`);
    if (p.driver) metaParts.push(`Driver: ${p.driver}`);
    const isBw = p.id === bwId;
    const isColor = p.id === colorId;
    const tags = [];
    if (isBw) tags.push('📄 B&W Default');
    if (isColor) tags.push('🎨 Colour Default');
    if (tags.length > 0) metaParts.push(`Active for: ${tags.join(' & ')}`);
    nameCol.appendChild(el('div', 'muted-meta tabular', metaParts.join(' · ')));
    row.appendChild(nameCol);

    const actionsCol = el('div', 'printer-role-actions');

    const setBwBtn = el(
      'button',
      isBw ? 'btn-primary-sm' : 'btn-outline-sm',
      isBw ? '✓ Active B&W' : 'Set as B&W',
    );
    setBwBtn.type = 'button';
    setBwBtn.addEventListener('click', async () => {
      await apiJson('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({ selectedPrinterBw: p.id }),
      });
      await refreshState();
    });
    actionsCol.appendChild(setBwBtn);

    const setColorBtn = el(
      'button',
      isColor ? 'btn-primary-sm' : 'btn-outline-sm',
      isColor ? '✓ Active Colour' : 'Set as Colour',
    );
    setColorBtn.type = 'button';
    setColorBtn.addEventListener('click', async () => {
      await apiJson('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({ selectedPrinterColor: p.id }),
      });
      await refreshState();
    });
    actionsCol.appendChild(setColorBtn);

    const testBtn = el('button', 'btn-outline-sm', 'Test Print');
    testBtn.type = 'button';
    testBtn.addEventListener('click', async () => {
      testBtn.disabled = true;
      testBtn.textContent = 'Testing...';
      try {
        await apiJson('/api/printers/test-print', {
          method: 'POST',
          body: JSON.stringify({ printerId: p.id, colorMode: isColor ? 'color' : 'bw' }),
        });
        await refreshState();
      } catch (err) {
        const errEl = document.getElementById('stationError');
        errEl.textContent = err instanceof Error ? err.message : 'Test print failed';
        errEl.classList.remove('hidden');
      } finally {
        testBtn.disabled = false;
        testBtn.textContent = 'Test Print';
      }
    });
    actionsCol.appendChild(testBtn);

    row.appendChild(actionsCol);
    list.appendChild(row);
  }
}

let activePreviewBlobUrl = null;

function revokePreviewUrl() {
  if (activePreviewBlobUrl) {
    URL.revokeObjectURL(activePreviewBlobUrl);
    activePreviewBlobUrl = null;
  }
}

async function openPreview(job) {
  ui.previewJob = job;
  revokePreviewUrl();
  const isOrder = job.record_type === 'order';
  const isColor = String(job.color_mode || '').toLowerCase() === 'color';
  const defaultPrinterId =
    job.target_printer_id ||
    (isColor ? ui.lastState?.selectedPrinterColor : ui.lastState?.selectedPrinterBw) ||
    ui.lastState?.selectedPrinter ||
    'virtual';

  document.getElementById('previewTitle').textContent = `${job.job_number} — ${job.file_name}`;
  document.getElementById('previewSub').textContent =
    `${job.copies} copies · ${isColor ? '🎨 Colour' : '📄 B&W'} · ${job.page_size}`;

  const previewPrinterSelect = document.getElementById('previewPrinterSelect');
  if (previewPrinterSelect) {
    previewPrinterSelect.innerHTML = '';
    for (const p of ui.lastState?.printers || []) {
      const opt = el('option', '', p.name);
      opt.value = p.id;
      previewPrinterSelect.appendChild(opt);
    }
    previewPrinterSelect.value = defaultPrinterId;
  }

  const approveBtn = document.getElementById('previewApproveBtn');
  approveBtn.textContent = 'Approve & Print';
  approveBtn.classList.toggle('hidden', !isOrder && !isPendingStatus(job.status));

  const previewEditBtn = document.getElementById('previewEditBtn');
  if (previewEditBtn) {
    previewEditBtn.onclick = () => openEditModal(job);
  }

  const body = document.getElementById('previewBody');
  body.innerHTML = '';
  body.appendChild(el('div', 'muted-meta', 'Loading customer file preview...'));
  document.getElementById('previewModal').classList.remove('hidden');

  const url = `/api/jobs/${encodeURIComponent(job.job_id)}/preview`;
  try {
    const res = await fetch(url);
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      body.innerHTML = '';
      body.appendChild(
        el('div', 'empty-state', errData.error || `Unable to load customer file (HTTP ${res.status})`),
      );
      approveBtn.classList.add('hidden');
      return;
    }
    const contentType = String(res.headers.get('content-type') || job.mime_type || '').toLowerCase();
    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    activePreviewBlobUrl = blobUrl;
    body.innerHTML = '';

    const toolbar = document.getElementById('imageEditToolbar');
    const isImage = contentType.startsWith('image/');
    toolbar?.classList.toggle('hidden', !isImage);

    if (isImage) {
      currentImageEdit.rotation = 0;
      currentImageEdit.flipH = false;
      currentImageEdit.bwEnhance = false;
      currentImageEdit.originalBlobUrl = blobUrl;

      const imgObj = new Image();
      imgObj.crossOrigin = 'anonymous';
      imgObj.onload = () => {
        currentImageEdit.imgElement = imgObj;
        renderTransformedImage();
      };
      imgObj.src = blobUrl;
    } else {
      const frame = document.createElement('iframe');
      frame.src = blobUrl;
      frame.title = job.file_name;
      body.appendChild(frame);
    }
  } catch (err) {
    body.innerHTML = '';
    body.appendChild(
      el('div', 'empty-state', err instanceof Error ? err.message : 'Unable to load file preview'),
    );
  }
}

async function refreshState() {
  const state = await apiJson('/api/state');
  render(state);
}

// Restore saved server URL convenience
const savedServerUrl = localStorage.getItem('chitti_print_server_url');
if (savedServerUrl) {
  document.getElementById('serverUrlInput').value = savedServerUrl;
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
  const serverUrl = document.getElementById('serverUrlInput').value;
  try {
    localStorage.setItem('chitti_print_server_url', serverUrl);
    await apiJson('/api/connect', {
      method: 'POST',
      body: JSON.stringify({
        serverUrl,
        phone: document.getElementById('phoneInput').value,
        password: document.getElementById('passwordInput').value,
      }),
    });
    ui.dateScope = 'all';
    ui.hasAutoFocusedMonth = false;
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
    body: JSON.stringify({ selectedShopId: e.target.value }),
  });
  ui.dateScope = 'all';
  ui.hasAutoFocusedMonth = false;
  await refreshState();
});

const bindPrinterChange = (id, field) => {
  const elem = document.getElementById(id);
  if (!elem) return;
  elem.addEventListener('change', async (e) => {
    await apiJson('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ [field]: e.target.value }),
    });
    await refreshState();
  });
};

bindPrinterChange('printerSelectBw', 'selectedPrinterBw');
bindPrinterChange('printerSelectColor', 'selectedPrinterColor');
bindPrinterChange('setupSelectBw', 'selectedPrinterBw');
bindPrinterChange('setupSelectColor', 'selectedPrinterColor');

document.getElementById('testPrintBwBtn')?.addEventListener('click', async () => {
  const btn = document.getElementById('testPrintBwBtn');
  const bwVal = document.getElementById('setupSelectBw')?.value || ui.lastState?.selectedPrinterBw;
  btn.disabled = true;
  btn.textContent = 'Testing...';
  try {
    await apiJson('/api/printers/test-print', {
      method: 'POST',
      body: JSON.stringify({ printerId: bwVal, colorMode: 'bw' }),
    });
    await refreshState();
  } catch (err) {
    const errEl = document.getElementById('stationError');
    errEl.textContent = err instanceof Error ? err.message : 'Test print failed';
    errEl.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Test B&W Print';
  }
});

document.getElementById('testPrintColorBtn')?.addEventListener('click', async () => {
  const btn = document.getElementById('testPrintColorBtn');
  const colorVal = document.getElementById('setupSelectColor')?.value || ui.lastState?.selectedPrinterColor;
  btn.disabled = true;
  btn.textContent = 'Testing...';
  try {
    await apiJson('/api/printers/test-print', {
      method: 'POST',
      body: JSON.stringify({ printerId: colorVal, colorMode: 'color' }),
    });
    await refreshState();
  } catch (err) {
    const errEl = document.getElementById('stationError');
    errEl.textContent = err instanceof Error ? err.message : 'Test print failed';
    errEl.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Test Colour Print';
  }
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

document.getElementById('syncNowBtn').addEventListener('click', async () => {
  const btn = document.getElementById('syncNowBtn');
  btn.disabled = true;
  const prevText = btn.textContent;
  btn.textContent = 'Syncing...';
  try {
    await apiJson('/api/sync', { method: 'POST' });
    await refreshState();
  } finally {
    btn.disabled = false;
    btn.textContent = prevText;
  }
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
  ui.dateScope = 'date';
  if (ui.lastState) render(ui.lastState);
});

document.querySelectorAll('[data-date-scope]').forEach((btn) => {
  btn.addEventListener('click', () => {
    ui.dateScope = btn.dataset.dateScope === 'date' ? 'date' : 'all';
    if (ui.lastState) render(ui.lastState);
  });
});

document.querySelectorAll('[data-filter]').forEach((btn) => {
  btn.addEventListener('click', () => {
    ui.filter = btn.dataset.filter || 'all';
    document.querySelectorAll('[data-filter]').forEach((b) => b.classList.remove('active'));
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
  revokePreviewUrl();
  document.getElementById('previewModal').classList.add('hidden');
});

document.getElementById('previewApproveBtn').addEventListener('click', async () => {
  if (!ui.previewJob) return;
  const targetPrinterId = document.getElementById('previewPrinterSelect')?.value;
  try {
    await apiJson(`/api/jobs/${encodeURIComponent(ui.previewJob.job_id)}/approve-print`, {
      method: 'POST',
      body: JSON.stringify({ printerId: targetPrinterId }),
    });
    revokePreviewUrl();
    document.getElementById('previewModal').classList.add('hidden');
    await refreshState();
  } catch (err) {
    const errEl = document.getElementById('stationError');
    errEl.textContent = err instanceof Error ? err.message : 'Unable to print job';
    errEl.classList.remove('hidden');
    revokePreviewUrl();
    document.getElementById('previewModal').classList.add('hidden');
  }
});

// --- Helpers for Printers, File Upload, Editing & WhatsApp Sync ---

function populatePrinterOptions(selectEl, selectedValue = 'auto') {
  if (!selectEl) return;
  selectEl.innerHTML = '';
  const autoOpt = el('option', '', '⚡ Auto-route based on Color Mode');
  autoOpt.value = 'auto';
  selectEl.appendChild(autoOpt);

  const printers = ui.lastState?.printers || [];
  for (const p of printers) {
    const isBw = p.id === ui.lastState?.selectedPrinterBw;
    const isColor = p.id === ui.lastState?.selectedPrinterColor;
    const suffix = isBw && isColor ? ' (B&W + Colour)' : isBw ? ' (B&W Default)' : isColor ? ' (Colour Default)' : '';
    const opt = el('option', '', `${p.name}${suffix}`);
    opt.value = p.id;
    selectEl.appendChild(opt);
  }
  selectEl.value = selectedValue || 'auto';
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = (err) => reject(err);
    reader.readAsDataURL(file);
  });
}

// --- Upload Modal State & Logic ---
let selectedUploadFile = null;

function setUploadSelectedFile(file) {
  selectedUploadFile = file;
  const prompt = document.getElementById('fileDropPrompt');
  const display = document.getElementById('fileSelectedDisplay');
  const nameEl = document.getElementById('selectedFileName');
  const sizeEl = document.getElementById('selectedFileSize');
  const thumbEl = document.getElementById('uploadThumb');

  if (!file) {
    prompt?.classList.remove('hidden');
    display?.classList.add('hidden');
    if (thumbEl) thumbEl.innerHTML = '📄';
    return;
  }

  prompt?.classList.add('hidden');
  display?.classList.remove('hidden');
  if (nameEl) nameEl.textContent = file.name;
  if (sizeEl) sizeEl.textContent = formatBytes(file.size);

  if (thumbEl) {
    if (file.type?.startsWith('image/') && file.dataUrl) {
      thumbEl.innerHTML = '';
      const img = document.createElement('img');
      img.src = file.dataUrl;
      img.alt = file.name;
      thumbEl.appendChild(img);
    } else if (file.name?.toLowerCase().endsWith('.pdf') || file.type === 'application/pdf') {
      thumbEl.innerHTML = '📕';
    } else {
      thumbEl.innerHTML = '📄';
    }
  }
}

function openUploadModal(initialFile = null, initialSource = 'manual') {
  const modal = document.getElementById('uploadModal');
  const errorEl = document.getElementById('uploadError');
  errorEl?.classList.add('hidden');
  if (errorEl) errorEl.textContent = '';

  populatePrinterOptions(document.getElementById('uploadPrinter'), 'auto');

  if (initialFile) {
    setUploadSelectedFile(initialFile);
  } else {
    setUploadSelectedFile(null);
  }

  const normalizedSource = initialSource === 'walkin' ? 'manual' : (initialSource || 'manual');
  const sourceSelect = document.getElementById('uploadSource');
  if (sourceSelect) sourceSelect.value = normalizedSource;

  const nameInput = document.getElementById('uploadCustomerName');
  if (nameInput) {
    nameInput.value =
      normalizedSource === 'whatsapp'
        ? 'WhatsApp Customer'
        : normalizedSource === 'scanner'
          ? 'Scanning Machine'
          : normalizedSource === 'watch_folder'
            ? 'Auto-Load Folder'
            : 'Walk-in Customer';
  }

  const copiesInput = document.getElementById('uploadCopies');
  if (copiesInput) copiesInput.value = '1';

  const colorSelect = document.getElementById('uploadColorMode');
  if (colorSelect) {
    colorSelect.value = initialFile?.type?.startsWith('image/') ? 'color' : 'bw';
  }

  const sideSelect = document.getElementById('uploadSideMode');
  if (sideSelect) sideSelect.value = 'single';

  const pageSelect = document.getElementById('uploadPageSize');
  if (pageSelect) pageSelect.value = 'A4';

  const notesInput = document.getElementById('uploadNotes');
  if (notesInput) notesInput.value = '';
  const schedAt = document.getElementById('uploadScheduleAt');
  if (schedAt) schedAt.value = '';
  const schedRep = document.getElementById('uploadScheduleRepeat');
  if (schedRep) schedRep.value = 'none';

  const titleEl = document.getElementById('uploadModalTitle');
  const subEl = document.getElementById('uploadModalSub');
  if (normalizedSource === 'whatsapp') {
    if (titleEl) titleEl.textContent = '📱 WhatsApp Image / Document Print';
    if (subEl) subEl.textContent = 'Pasted directly from WhatsApp Web — review options and print';
  } else if (normalizedSource === 'scanner') {
    if (titleEl) titleEl.textContent = '🖨️ Import Scanned File';
    if (subEl) subEl.textContent = 'Add a scanned image or PDF straight to the Scanning Machines queue';
  } else {
    if (titleEl) titleEl.textContent = 'Manual Upload & Print (Walk-In)';
    if (subEl) subEl.textContent = 'Upload documents from pendrive, desktop, or mobile file transfer';
  }

  modal?.classList.remove('hidden');
}

function closeUploadModal() {
  document.getElementById('uploadModal')?.classList.add('hidden');
  setUploadSelectedFile(null);
  const fileInput = document.getElementById('manualFileInput');
  if (fileInput) fileInput.value = '';
}

async function handleUploadedBlob(file, source = 'walkin') {
  if (!file) return;
  const dataUrl = await readFileAsDataUrl(file);
  const fileName = file.name || (file.type?.startsWith('image/') ? `WhatsApp_Image_${Date.now()}.png` : `Document_${Date.now()}.pdf`);
  openUploadModal(
    {
      name: fileName,
      size: file.size || dataUrl.length,
      type: file.type || 'image/png',
      dataUrl,
    },
    source,
  );
}

async function submitUpload(printNow = false) {
  const errorEl = document.getElementById('uploadError');
  errorEl?.classList.add('hidden');

  if (!selectedUploadFile || !selectedUploadFile.dataUrl) {
    if (errorEl) {
      errorEl.textContent = 'Please choose or drop a file first.';
      errorEl.classList.remove('hidden');
    }
    return;
  }

  const printBtn = document.getElementById('printImmediatelyBtn');
  const queueBtn = document.getElementById('saveQueueBtn');
  if (printBtn) printBtn.disabled = true;
  if (queueBtn) queueBtn.disabled = true;

  try {
    const payload = {
      fileData: selectedUploadFile.dataUrl,
      fileName: selectedUploadFile.name,
      fileSize: selectedUploadFile.size,
      mimeType: selectedUploadFile.type,
      copies: parseInt(document.getElementById('uploadCopies')?.value, 10) || 1,
      color_mode: document.getElementById('uploadColorMode')?.value || 'bw',
      side_mode: document.getElementById('uploadSideMode')?.value || 'single',
      page_size: document.getElementById('uploadPageSize')?.value || 'A4',
      customer_name: document.getElementById('uploadCustomerName')?.value.trim() || 'Walk-in Customer',
      customer_phone: document.getElementById('uploadCustomerPhone')?.value.trim() || '',
      notes: document.getElementById('uploadNotes')?.value.trim() || '',
      source: document.getElementById('uploadSource')?.value || 'walkin',
      target_printer_id: document.getElementById('uploadPrinter')?.value === 'auto' ? '' : document.getElementById('uploadPrinter')?.value,
      scheduled_at: document.getElementById('uploadScheduleAt')?.value || '',
      schedule_repeat: document.getElementById('uploadScheduleRepeat')?.value || 'none',
      printNow: !!printNow,
    };

    await apiJson('/api/upload', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    closeUploadModal();
    await refreshState();
  } catch (err) {
    if (errorEl) {
      errorEl.textContent = err instanceof Error ? err.message : 'Upload failed';
      errorEl.classList.remove('hidden');
    }
  } finally {
    if (printBtn) printBtn.disabled = false;
    if (queueBtn) queueBtn.disabled = false;
  }
}

// --- Edit Modal State & Logic ---
let activeEditJob = null;

function openEditModal(job) {
  activeEditJob = job;
  const modal = document.getElementById('editModal');
  const errorEl = document.getElementById('editError');
  errorEl?.classList.add('hidden');

  const jobIdInput = document.getElementById('editJobId');
  if (jobIdInput) jobIdInput.value = job.job_id;

  const nameInput = document.getElementById('editCustomerName');
  if (nameInput) nameInput.value = job.customer_name || '';

  const phoneInput = document.getElementById('editCustomerPhone');
  if (phoneInput) phoneInput.value = job.customer_phone || '';

  const colorSelect = document.getElementById('editColorMode');
  if (colorSelect) colorSelect.value = String(job.color_mode || 'bw').toLowerCase() === 'color' ? 'color' : 'bw';

  const copiesInput = document.getElementById('editCopies');
  if (copiesInput) copiesInput.value = job.copies || 1;

  const sideSelect = document.getElementById('editSideMode');
  if (sideSelect) sideSelect.value = job.side_mode || 'single';

  const pageSelect = document.getElementById('editPageSize');
  if (pageSelect) pageSelect.value = job.page_size || 'A4';

  const notesInput = document.getElementById('editNotes');
  if (notesInput) notesInput.value = job.notes || '';
  const editSchedAt = document.getElementById('editScheduleAt');
  if (editSchedAt) editSchedAt.value = toDatetimeLocalValue(job.scheduled_at);
  const editSchedRep = document.getElementById('editScheduleRepeat');
  if (editSchedRep) editSchedRep.value = job.schedule_repeat || 'none';

  populatePrinterOptions(document.getElementById('editPrinter'), job.target_printer_id || 'auto');

  const sub = document.getElementById('editModalSub');
  if (sub) sub.textContent = `${job.job_number} · ${job.file_name}`;

  modal?.classList.remove('hidden');
}

function closeEditModal() {
  document.getElementById('editModal')?.classList.add('hidden');
  activeEditJob = null;
}

async function submitEdit(printNow = false) {
  if (!activeEditJob) return;
  const errorEl = document.getElementById('editError');
  errorEl?.classList.add('hidden');

  const saveBtn = document.getElementById('saveEditBtn');
  const savePrintBtn = document.getElementById('saveAndPrintBtn');
  if (saveBtn) saveBtn.disabled = true;
  if (savePrintBtn) savePrintBtn.disabled = true;

  try {
    const payload = {
      customer_name: document.getElementById('editCustomerName')?.value.trim() || '',
      customer_phone: document.getElementById('editCustomerPhone')?.value.trim() || '',
      color_mode: document.getElementById('editColorMode')?.value || 'bw',
      copies: parseInt(document.getElementById('editCopies')?.value, 10) || 1,
      side_mode: document.getElementById('editSideMode')?.value || 'single',
      page_size: document.getElementById('editPageSize')?.value || 'A4',
      target_printer_id: document.getElementById('editPrinter')?.value === 'auto' ? '' : document.getElementById('editPrinter')?.value,
      scheduled_at: document.getElementById('editScheduleAt')?.value || '',
      schedule_repeat: document.getElementById('editScheduleRepeat')?.value || 'none',
      notes: document.getElementById('editNotes')?.value.trim() || '',
    };

    await apiJson(`/api/jobs/${encodeURIComponent(activeEditJob.job_id)}/edit`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });

    if (printNow) {
      await apiJson(`/api/jobs/${encodeURIComponent(activeEditJob.job_id)}/approve-print`, {
        method: 'POST',
        body: JSON.stringify({ printerId: payload.target_printer_id }),
      });
    }

    closeEditModal();
    if (ui.previewJob && String(ui.previewJob.job_id) === String(activeEditJob.job_id)) {
      document.getElementById('previewModal')?.classList.add('hidden');
      revokePreviewUrl();
    }
    await refreshState();
  } catch (err) {
    if (errorEl) {
      errorEl.textContent = err instanceof Error ? err.message : 'Failed to save changes';
      errorEl.classList.remove('hidden');
    }
  } finally {
    if (saveBtn) saveBtn.disabled = false;
    if (savePrintBtn) savePrintBtn.disabled = false;
  }
}

// --- WhatsApp Modal State & Logic ---
function getShopWhatsAppNumber() {
  const activeShop =
    ui.lastState?.shops?.find((s) => String(s.shop_id) === String(ui.lastState?.selectedShopId)) ||
    ui.lastState?.shops?.[0];
  return ui.lastState?.whatsappNumber || activeShop?.phone || '8074262945';
}

function updateWhatsAppDisplay(rawPhone) {
  const cleanPhone = String(rawPhone || '').replace(/\D/g, '');
  const displayPhone = cleanPhone.length === 10 ? `+91 ${cleanPhone}` : cleanPhone;
  const phoneText = document.getElementById('waQrPhoneText');
  if (phoneText) phoneText.textContent = displayPhone || 'No number set';
  const phoneInput = document.getElementById('waPhoneInput');
  if (phoneInput) phoneInput.value = cleanPhone;

  const targetWaNumber = cleanPhone.length === 10 ? `91${cleanPhone}` : cleanPhone;
  const waUrl = `https://wa.me/${targetWaNumber}?text=Hi%2C%20I%20want%20to%20print%20documents`;
  const qrApiUrl = `https://api.qrserver.com/v1/create-qr-code/?size=250x250&data=${encodeURIComponent(waUrl)}`;
  const qrImg = document.getElementById('waQrImage');
  if (qrImg) qrImg.src = qrApiUrl;
  const miniQrImg = document.getElementById('waMiniQrImg');
  if (miniQrImg) miniQrImg.src = qrApiUrl;
  const miniPhoneLabel = document.getElementById('waMiniPhoneLabel');
  if (miniPhoneLabel) miniPhoneLabel.textContent = displayPhone || 'No number set';
  const miniPhoneInput = document.getElementById('waMiniPhoneInput');
  if (miniPhoneInput && document.activeElement !== miniPhoneInput) miniPhoneInput.value = cleanPhone;

  const webhookUrl = `${window.location.origin}/api/whatsapp/webhook`;
  const webhookInput = document.getElementById('waWebhookUrlInput');
  if (webhookInput) webhookInput.value = webhookUrl;

  const statusBox = document.getElementById('waWebhookStatusBox');
  const wh = ui.lastState?.whatsappWebhook;
  if (statusBox && wh) {
    if (wh.configured) {
      statusBox.textContent = 'Ready: WHATSAPP_VERIFY_TOKEN and WHATSAPP_ACCESS_TOKEN are configured on the server.';
      statusBox.style.color = '#15803d';
    } else {
      const missing = [];
      if (!wh.verifyTokenSet) missing.push('WHATSAPP_VERIFY_TOKEN');
      if (!wh.accessTokenSet) missing.push('WHATSAPP_ACCESS_TOKEN');
      statusBox.textContent = `Setup required: Set ${missing.join(' and ')} in your server environment to enable automatic media downloads.`;
      statusBox.style.color = '#92400e';
    }
  }
}

function openWhatsappModal() {
  const phone = getShopWhatsAppNumber();
  updateWhatsAppDisplay(phone);
  document.getElementById('whatsappModal')?.classList.remove('hidden');
}

function closeWhatsappModal() {
  document.getElementById('whatsappModal')?.classList.add('hidden');
}

// --- Floating In-App WhatsApp & Uploads Pop-up Logic ---
function switchWaMiniTab(tab = 'inbox') {
  document.querySelectorAll('.wa-mini-tab').forEach((b) => {
    b.classList.toggle('active', b.dataset.waTab === tab);
  });
  document.getElementById('waTabInbox')?.classList.toggle('hidden', tab !== 'inbox');
  document.getElementById('waTabUpload')?.classList.toggle('hidden', tab !== 'upload');
  document.getElementById('waTabQr')?.classList.toggle('hidden', tab !== 'qr');
  if (tab === 'qr') {
    updateWhatsAppDisplay(getShopWhatsAppNumber());
  }
}

function openWaMiniPopup(tab = 'inbox') {
  const popup = document.getElementById('waMiniPopup');
  if (!popup) return;
  popup.classList.remove('hidden');
  switchWaMiniTab(tab);
  renderWaMiniPopup(ui.lastState?.jobs || []);
}

function closeWaMiniPopup() {
  document.getElementById('waMiniPopup')?.classList.add('hidden');
}

function renderWaMiniPopup(allJobs) {
  const jobs = Array.isArray(allJobs) ? allJobs : [];
  const uploadsAndWa = jobs.filter(
    (j) =>
      j.record_type === 'local' ||
      String(j.source || '').toLowerCase() === 'whatsapp' ||
      String(j.source || '').toLowerCase() === 'manual' ||
      String(j.source || '').toLowerCase() === 'walkin',
  );
  // Sort newest first
  const sorted = [...uploadsAndWa].sort((a, b) => {
    const da = getJobDate(a)?.getTime() || 0;
    const db = getJobDate(b)?.getTime() || 0;
    return db - da;
  });

  const pendingCount = sorted.filter((j) => isPendingStatus(j.status)).length;
  const badge = document.getElementById('waFloatBadge');
  if (badge) {
    badge.textContent = String(pendingCount);
    badge.classList.toggle('hidden', pendingCount === 0);
  }

  const listEl = document.getElementById('waMiniList');
  if (!listEl) return;
  listEl.innerHTML = '';

  if (sorted.length === 0) {
    const empty = el('div', 'wa-mini-empty');
    empty.appendChild(el('div', '', 'No WhatsApp or uploaded files yet.'));
    empty.appendChild(el('div', 'muted-meta', 'Paste with Ctrl+V or use Drop / Paste tab to add a file right inside Print Station.'));
    const addBtn = el('button', 'btn-primary-sm', '+ Upload File');
    addBtn.type = 'button';
    addBtn.style.marginTop = '10px';
    addBtn.addEventListener('click', () => openUploadModal(null, 'walkin'));
    empty.appendChild(addBtn);
    listEl.appendChild(empty);
    return;
  }

  for (const job of sorted) {
    const isWa = String(job.source || '').toLowerCase() === 'whatsapp';
    const item = el('div', 'wa-mini-item');
    item.title = 'Click to open & print inside Print Station';

    const info = el('div', 'wa-mini-item-info');
    info.appendChild(el('div', 'wa-mini-item-title', job.file_name || job.job_number));
    const specs = `${job.customer_name || (isWa ? 'WhatsApp' : 'Walk-in')} · ${job.copies || 1}x ${job.color_mode === 'color' ? 'Colour' : 'B&W'} · ${statusText(job.status, job.record_type)}`;
    info.appendChild(el('div', 'wa-mini-item-meta tabular', specs));
    item.appendChild(info);

    const actions = el('div', 'wa-mini-item-actions');
    const srcBadge = el('span', `wa-mini-source ${isWa ? 'wa' : 'walkin'}`, isWa ? 'WA' : 'File');
    actions.appendChild(srcBadge);

    if (isPendingStatus(job.status)) {
      const printNowBtn = el('button', 'btn-primary-sm', 'Print');
      printNowBtn.type = 'button';
      printNowBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        printNowBtn.disabled = true;
        printNowBtn.textContent = '...';
        try {
          await apiJson(`/api/jobs/${encodeURIComponent(job.job_id)}/approve-print`, {
            method: 'POST',
            body: JSON.stringify({ printerId: job.target_printer_id }),
          });
          await refreshState();
        } catch (err) {
          const errEl = document.getElementById('stationError');
          if (errEl) {
            errEl.textContent = err instanceof Error ? err.message : 'Unable to print';
            errEl.classList.remove('hidden');
          }
          printNowBtn.disabled = false;
          printNowBtn.textContent = 'Print';
        }
      });
      actions.appendChild(printNowBtn);
    }

    item.appendChild(actions);
    item.addEventListener('click', () => {
      void openPreview(job);
    });
    listEl.appendChild(item);
  }
}

document.getElementById('waFloatBtn')?.addEventListener('click', () => {
  const popup = document.getElementById('waMiniPopup');
  if (!popup) return;
  if (popup.classList.contains('hidden')) {
    openWaMiniPopup('inbox');
  } else {
    closeWaMiniPopup();
  }
});

document.getElementById('closeWaMiniBtn')?.addEventListener('click', closeWaMiniPopup);

document.querySelectorAll('.wa-mini-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    switchWaMiniTab(btn.dataset.waTab || 'inbox');
  });
});

const waMiniDropZone = document.getElementById('waMiniDropZone');
document.getElementById('waMiniBrowseBtn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  openUploadModal(null, 'whatsapp');
});
waMiniDropZone?.addEventListener('click', () => openUploadModal(null, 'whatsapp'));
['dragenter', 'dragover'].forEach((eventName) => {
  waMiniDropZone?.addEventListener(eventName, (e) => {
    e.preventDefault();
    waMiniDropZone.classList.add('drag-over');
  });
});
['dragleave', 'drop'].forEach((eventName) => {
  waMiniDropZone?.addEventListener(eventName, (e) => {
    e.preventDefault();
    waMiniDropZone.classList.remove('drag-over');
  });
});
waMiniDropZone?.addEventListener('drop', async (e) => {
  const file = e.dataTransfer?.files?.[0];
  if (file) {
    await handleUploadedBlob(file, 'whatsapp');
  }
});

document.getElementById('waMiniSavePhoneBtn')?.addEventListener('click', async () => {
  const val = document.getElementById('waMiniPhoneInput')?.value.trim();
  if (!val) return;
  try {
    await apiJson('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ whatsappNumber: val }),
    });
    updateWhatsAppDisplay(val);
    await refreshState();
  } catch (err) {
    console.error('Failed to update WhatsApp number:', err);
  }
});

async function copyWebhookUrl(btnEl) {
  const webhookUrl = `${window.location.origin}/api/whatsapp/webhook`;
  try {
    await navigator.clipboard.writeText(webhookUrl);
    if (btnEl) {
      const prev = btnEl.textContent;
      btnEl.textContent = 'Copied!';
      setTimeout(() => {
        btnEl.textContent = prev;
      }, 1600);
    }
  } catch {
    const input = document.getElementById('waWebhookUrlInput');
    if (input) {
      input.select();
      document.execCommand?.('copy');
    }
  }
}

document.getElementById('copyWaWebhookBtn')?.addEventListener('click', (e) => {
  void copyWebhookUrl(e.currentTarget);
});

document.getElementById('waMiniCopyWebhookBtn')?.addEventListener('click', (e) => {
  void copyWebhookUrl(e.currentTarget);
});

document.getElementById('waMiniOpenFullBtn')?.addEventListener('click', () => {
  openWhatsappModal();
});

// Wire Upload & WhatsApp buttons
document.getElementById('openUploadBtn')?.addEventListener('click', () => openUploadModal(null, 'walkin'));
document.getElementById('quickBarUploadBtn')?.addEventListener('click', () => openUploadModal(null, 'walkin'));
document.getElementById('closeUploadModalBtn')?.addEventListener('click', closeUploadModal);
document.getElementById('cancelUploadBtn')?.addEventListener('click', closeUploadModal);
document.getElementById('saveQueueBtn')?.addEventListener('click', () => submitUpload(false));
document.getElementById('uploadForm')?.addEventListener('submit', (e) => {
  e.preventDefault();
  void submitUpload(true);
});

// Wire Edit modal buttons
document.getElementById('closeEditModalBtn')?.addEventListener('click', closeEditModal);
document.getElementById('cancelEditBtn')?.addEventListener('click', closeEditModal);
document.getElementById('saveEditBtn')?.addEventListener('click', (e) => {
  e.preventDefault();
  void submitEdit(false);
});
document.getElementById('saveAndPrintBtn')?.addEventListener('click', (e) => {
  e.preventDefault();
  void submitEdit(true);
});
document.getElementById('editForm')?.addEventListener('submit', (e) => {
  e.preventDefault();
  void submitEdit(false);
});

function openWaWebPopup() {
  const width = 1000;
  const height = 750;
  const left = Math.max(0, Math.round((window.screen.width - width) / 2));
  const top = Math.max(0, Math.round((window.screen.height - height) / 2));
  window.open(
    'https://web.whatsapp.com',
    'WhatsAppWebPopup',
    `width=${width},height=${height},left=${left},top=${top},resizable=yes,scrollbars=yes,status=no,location=no,toolbar=no,menubar=no`,
  );
}

// Wire WhatsApp buttons
document.getElementById('openWaPopupBtn')?.addEventListener('click', openWaWebPopup);
document.getElementById('openWhatsappBtn')?.addEventListener('click', () => openWaMiniPopup('inbox'));
document.getElementById('quickBarQrBtn')?.addEventListener('click', () => openWaMiniPopup('qr'));
document.getElementById('closeWaModalBtn')?.addEventListener('click', closeWhatsappModal);
document.getElementById('doneWaModalBtn')?.addEventListener('click', closeWhatsappModal);
document.getElementById('saveWaPhoneBtn')?.addEventListener('click', async () => {
  const val = document.getElementById('waPhoneInput')?.value.trim();
  if (!val) return;
  try {
    await apiJson('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ whatsappNumber: val }),
    });
    updateWhatsAppDisplay(val);
    await refreshState();
  } catch (err) {
    console.error('Failed to update WhatsApp number:', err);
  }
});

// Wire File Drop Zone & Selection
const dropZone = document.getElementById('fileDropZone');
const fileInput = document.getElementById('manualFileInput');

dropZone?.addEventListener('click', (e) => {
  if (e.target.closest('#removeSelectedFileBtn')) return;
  fileInput?.click();
});

fileInput?.addEventListener('change', async () => {
  if (fileInput.files?.[0]) {
    const file = fileInput.files[0];
    const dataUrl = await readFileAsDataUrl(file);
    setUploadSelectedFile({
      name: file.name,
      size: file.size,
      type: file.type,
      dataUrl,
    });
  }
});

document.getElementById('removeSelectedFileBtn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  setUploadSelectedFile(null);
  if (fileInput) fileInput.value = '';
});

['dragenter', 'dragover'].forEach((eventName) => {
  dropZone?.addEventListener(eventName, (e) => {
    e.preventDefault();
    dropZone.classList.add('drag-over');
  });
});

['dragleave', 'drop'].forEach((eventName) => {
  dropZone?.addEventListener(eventName, (e) => {
    e.preventDefault();
    dropZone.classList.remove('drag-over');
  });
});

dropZone?.addEventListener('drop', async (e) => {
  const file = e.dataTransfer?.files?.[0];
  if (file) {
    const dataUrl = await readFileAsDataUrl(file);
    setUploadSelectedFile({
      name: file.name,
      size: file.size,
      type: file.type,
      dataUrl,
    });
  }
});

// WhatsApp Quick Bar Drag-Drop
const waQuickBar = document.getElementById('whatsappQuickBar');
['dragenter', 'dragover'].forEach((eventName) => {
  waQuickBar?.addEventListener(eventName, (e) => {
    e.preventDefault();
    waQuickBar.classList.add('drag-over');
  });
});
['dragleave', 'drop'].forEach((eventName) => {
  waQuickBar?.addEventListener(eventName, (e) => {
    e.preventDefault();
    waQuickBar.classList.remove('drag-over');
  });
});
waQuickBar?.addEventListener('drop', async (e) => {
  const file = e.dataTransfer?.files?.[0];
  if (file) {
    await handleUploadedBlob(file, 'whatsapp');
  }
});

// Global Drag & Drop over Window
window.addEventListener('dragover', (e) => {
  e.preventDefault();
});

window.addEventListener('drop', async (e) => {
  if (e.target.closest('#fileDropZone') || e.target.closest('#whatsappQuickBar')) {
    return;
  }
  const file = e.dataTransfer?.files?.[0];
  if (file && ui.lastState?.connected) {
    e.preventDefault();
    await handleUploadedBlob(file, 'walkin');
  }
});

// Global Paste Event Listener (Ctrl+V from WhatsApp Web)
window.addEventListener('paste', async (e) => {
  const items = e.clipboardData?.items;
  if (!items || items.length === 0) return;

  for (const item of items) {
    if (item.kind === 'file') {
      const file = item.getAsFile();
      if (file) {
        e.preventDefault();
        const dataUrl = await readFileAsDataUrl(file);
        const fileName = file.name && file.name !== 'image.png'
          ? file.name
          : `WhatsApp_${new Date().toISOString().slice(11, 19).replace(/:/g, '')}.png`;
        openUploadModal(
          {
            name: fileName,
            size: file.size || dataUrl.length,
            type: file.type || 'image/png',
            dataUrl,
          },
          'whatsapp',
        );
        return;
      }
    }
  }
});

// --- Add Printer Modal Logic ---
function openPrinterModal() {
  document.getElementById('printerError')?.classList.add('hidden');
  const nameInput = document.getElementById('addPrinterNameInput');
  const portInput = document.getElementById('addPrinterPortInput');
  const presetSelect = document.getElementById('printerPresetSelect');
  if (nameInput) nameInput.value = '';
  if (portInput) portInput.value = '';
  if (presetSelect) presetSelect.value = '';
  document.getElementById('printerModal')?.classList.remove('hidden');
}

function closePrinterModal() {
  document.getElementById('printerModal')?.classList.add('hidden');
}

document.getElementById('openAddPrinterModalBtn')?.addEventListener('click', () => {
  openPrinterModal();
  document.getElementById('scannedPrintersList')?.classList.add('hidden');
  document.getElementById('scannedPrintersList').innerHTML = '';
});
document.getElementById('closePrinterModalBtn')?.addEventListener('click', closePrinterModal);
document.getElementById('cancelPrinterModalBtn')?.addEventListener('click', closePrinterModal);

document.getElementById('scanSystemPrintersBtn')?.addEventListener('click', async () => {
  const scanBtn = document.getElementById('scanSystemPrintersBtn');
  const listEl = document.getElementById('scannedPrintersList');
  if (!scanBtn || !listEl) return;

  scanBtn.disabled = true;
  scanBtn.textContent = 'Scanning...';
  listEl.classList.remove('hidden');
  listEl.innerHTML = '';
  listEl.appendChild(el('div', 'muted-meta', 'Querying system spooler & connected printers...'));

  try {
    const data = await apiJson('/api/printers/scan', { method: 'POST' });
    listEl.innerHTML = '';
    const printers = (data.printers || []).filter((p) => p.kind === 'os');
    const summaryText = Array.isArray(data.methodsTried) && data.methodsTried.length > 0
      ? data.methodsTried
          .map((m) => `${m.name}: ${m.status === 'found' ? `${m.count} found` : m.status === 'none' ? (m.detail || 'none') : 'unavailable'}`)
          .join(' · ')
      : '';

    if (printers.length === 0) {
      const emptyWrap = el('div', 'scanned-empty-state');
      emptyWrap.appendChild(el('div', 'scanned-empty-title', 'No printers detected on this system'));
      if (data.message) {
        emptyWrap.appendChild(el('div', 'muted-meta', data.message));
      }
      if (summaryText) {
        emptyWrap.appendChild(el('div', 'muted-meta', `Checks run — ${summaryText}`));
      }
      listEl.appendChild(emptyWrap);
      return;
    }

    for (const p of printers) {
      const item = el('div', 'scanned-printer-item');
      const info = el('div');
      info.appendChild(el('div', '', p.isDefault ? `${p.name} (Default)` : p.name));
      const detailParts = [p.sourceLabel || (p.isSoftware ? 'OS Virtual Printer' : 'Hardware Printer')];
      if (p.portUri) detailParts.push(`Port: ${p.portUri}`);
      if (p.driver) detailParts.push(`Driver: ${p.driver}`);
      info.appendChild(el('span', 'muted-meta', detailParts.join(' · ')));
      item.appendChild(info);

      const selectBtn = el('button', 'btn-primary-sm', 'Select');
      selectBtn.type = 'button';
      selectBtn.addEventListener('click', () => {
        const nameInput = document.getElementById('addPrinterNameInput');
        const portInput = document.getElementById('addPrinterPortInput');
        if (nameInput) nameInput.value = p.name;
        if (portInput) portInput.value = p.portUri || p.id;
        listEl.classList.add('hidden');
      });
      item.appendChild(selectBtn);
      listEl.appendChild(item);
    }

    if (summaryText) {
      listEl.appendChild(el('div', 'muted-meta', `Checks run — ${summaryText}`));
    }
  } catch (err) {
    listEl.innerHTML = '';
    listEl.appendChild(el('div', 'alert-error', err instanceof Error ? err.message : 'Scan failed'));
  } finally {
    scanBtn.disabled = false;
    scanBtn.textContent = '🔍 Scan System Printers';
  }
});

document.getElementById('printerPresetSelect')?.addEventListener('change', (e) => {
  const val = e.target.value;
  if (val) {
    const nameInput = document.getElementById('addPrinterNameInput');
    if (nameInput) nameInput.value = val;
  }
});

document.getElementById('printerForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const errorEl = document.getElementById('printerError');
  errorEl?.classList.add('hidden');

  const name = document.getElementById('addPrinterNameInput')?.value.trim();
  const portUri = document.getElementById('addPrinterPortInput')?.value.trim();

  if (!name) {
    if (errorEl) {
      errorEl.textContent = 'Please enter a printer name.';
      errorEl.classList.remove('hidden');
    }
    return;
  }

  try {
    await apiJson('/api/printers/add', {
      method: 'POST',
      body: JSON.stringify({ name, portUri }),
    });
    closePrinterModal();
    await refreshState();
  } catch (err) {
    if (errorEl) {
      errorEl.textContent = err instanceof Error ? err.message : 'Failed to add printer';
      errorEl.classList.remove('hidden');
    }
  }
});

document.getElementById('setupRefreshPrintersBtn')?.addEventListener('click', async () => {
  await apiJson('/api/printers/refresh', { method: 'POST' });
  await refreshState();
});

// --- Image Editor State & Transform Logic ---
let currentImageEdit = {
  imgElement: null,
  rotation: 0,
  flipH: false,
  bwEnhance: false,
  originalBlobUrl: null,
};

function renderTransformedImage() {
  const body = document.getElementById('previewBody');
  if (!body || !currentImageEdit.imgElement) return;

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const img = currentImageEdit.imgElement;

  const rot = (currentImageEdit.rotation % 360 + 360) % 360;
  const isRotated90or270 = rot === 90 || rot === 270;

  canvas.width = isRotated90or270 ? img.naturalHeight : img.naturalWidth;
  canvas.height = isRotated90or270 ? img.naturalWidth : img.naturalHeight;

  ctx.save();
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rot * Math.PI) / 180);
  if (currentImageEdit.flipH) {
    ctx.scale(-1, 1);
  }
  ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
  ctx.restore();

  if (currentImageEdit.bwEnhance) {
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = imgData.data;
    for (let i = 0; i < data.length; i += 4) {
      const avg = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
      const val = avg < 140 ? 0 : 255;
      data[i] = val;
      data[i + 1] = val;
      data[i + 2] = val;
    }
    ctx.putImageData(imgData, 0, 0);
  }

  body.innerHTML = '';
  const resultImg = document.createElement('img');
  resultImg.src = canvas.toDataURL('image/png');
  resultImg.alt = 'Edited Preview';
  body.appendChild(resultImg);
}

document.getElementById('rotateLeftBtn')?.addEventListener('click', () => {
  currentImageEdit.rotation -= 90;
  renderTransformedImage();
});

document.getElementById('rotateRightBtn')?.addEventListener('click', () => {
  currentImageEdit.rotation += 90;
  renderTransformedImage();
});

document.getElementById('flipHBtn')?.addEventListener('click', () => {
  currentImageEdit.flipH = !currentImageEdit.flipH;
  renderTransformedImage();
});

document.getElementById('bwEnhanceBtn')?.addEventListener('click', () => {
  currentImageEdit.bwEnhance = !currentImageEdit.bwEnhance;
  renderTransformedImage();
});

document.getElementById('resetTransformBtn')?.addEventListener('click', () => {
  currentImageEdit.rotation = 0;
  currentImageEdit.flipH = false;
  currentImageEdit.bwEnhance = false;
  renderTransformedImage();
});

document.getElementById('saveTransformBtn')?.addEventListener('click', async () => {
  if (!ui.previewJob) return;
  const body = document.getElementById('previewBody');
  const imgEl = body?.querySelector('img');
  if (!imgEl || !imgEl.src) return;

  const btn = document.getElementById('saveTransformBtn');
  btn.disabled = true;
  const originalText = btn.textContent;
  btn.textContent = 'Saving...';
  try {
    await apiJson(`/api/jobs/${encodeURIComponent(ui.previewJob.job_id)}/transform`, {
      method: 'POST',
      body: JSON.stringify({ fileData: imgEl.src }),
    });
    document.getElementById('previewModal')?.classList.add('hidden');
    revokePreviewUrl();
    await refreshState();
  } catch (err) {
    alert(err instanceof Error ? err.message : 'Failed to save edited image');
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
});

// --- Calendar Toggle & File Sources Controls ---
document.getElementById('toggleCalendarBtn')?.addEventListener('click', () => {
  ui.calendarOpen = !ui.calendarOpen;
  applyCalendarVisibility();
});

document.getElementById('closeCalendarBtn')?.addEventListener('click', () => {
  ui.calendarOpen = false;
  applyCalendarVisibility();
});

document.querySelectorAll('.source-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    ui.sourceFilter = btn.dataset.sourceFilter || 'all';
    if (ui.lastState) render(ui.lastState);
  });
});

// --- Scanning Machines Modal Logic ---
function openScannerModal() {
  document.getElementById('scannerError')?.classList.add('hidden');
  document.getElementById('scannerModal')?.classList.remove('hidden');
  const scanners = ui.lastState?.scanners || [];
  const select = document.getElementById('scannerDeviceSelect');
  if (select) {
    select.innerHTML = '';
    const defOpt = el('option', '', 'Default System Scanner');
    defOpt.value = '';
    select.appendChild(defOpt);
    for (const sc of scanners) {
      const opt = el('option', '', sc.name || sc.id);
      opt.value = sc.id;
      select.appendChild(opt);
    }
  }
}

function closeScannerModal() {
  document.getElementById('scannerModal')?.classList.add('hidden');
}

document.getElementById('openScannerBtn')?.addEventListener('click', openScannerModal);
document.getElementById('closeScannerModalBtn')?.addEventListener('click', closeScannerModal);
document.getElementById('importScanFileBtn')?.addEventListener('click', () => {
  closeScannerModal();
  openUploadModal(null, 'scanner');
});

document.getElementById('scanScannersBtn')?.addEventListener('click', async () => {
  const btn = document.getElementById('scanScannersBtn');
  const listEl = document.getElementById('detectedScannersList');
  const select = document.getElementById('scannerDeviceSelect');
  if (!btn || !listEl) return;

  btn.disabled = true;
  btn.textContent = 'Detecting...';
  listEl.innerHTML = '';
  listEl.appendChild(el('div', 'muted-meta', 'Checking connected scanning machines...'));

  try {
    const data = await apiJson('/api/scanners/scan', { method: 'POST' });
    listEl.innerHTML = '';
    const scanners = data.scanners || [];
    const summaryText = Array.isArray(data.methodsTried) && data.methodsTried.length > 0
      ? data.methodsTried
          .map((m) => `${m.name}: ${m.status === 'found' ? `${m.count} found` : m.status === 'none' ? 'none' : 'unavailable'}`)
          .join(' · ')
      : '';

    if (select) {
      select.innerHTML = '';
      const defOpt = el('option', '', 'Default System Scanner');
      defOpt.value = '';
      select.appendChild(defOpt);
      for (const sc of scanners) {
        const opt = el('option', '', sc.name || sc.id);
        opt.value = sc.id;
        select.appendChild(opt);
      }
    }

    if (scanners.length === 0) {
      const empty = el('div', 'scanned-empty-state');
      empty.appendChild(el('div', 'scanned-empty-title', 'No scanning machines detected'));
      if (data.message) empty.appendChild(el('div', 'muted-meta', data.message));
      if (summaryText) empty.appendChild(el('div', 'muted-meta', `Checks run — ${summaryText}`));
      listEl.appendChild(empty);
    } else {
      for (const sc of scanners) {
        const item = el('div', 'scanned-printer-item');
        const info = el('div');
        info.appendChild(el('div', '', sc.name));
        info.appendChild(el('span', 'muted-meta', `${sc.sourceLabel || 'Scanner'} · ${sc.id}`));
        item.appendChild(info);
        const selBtn = el('button', 'btn-primary-sm', 'Use');
        selBtn.type = 'button';
        selBtn.addEventListener('click', () => {
          if (select) select.value = sc.id;
        });
        item.appendChild(selBtn);
        listEl.appendChild(item);
      }
    }
    await refreshState();
  } catch (err) {
    listEl.innerHTML = '';
    listEl.appendChild(el('div', 'alert-error', err instanceof Error ? err.message : 'Scanner detection failed'));
  } finally {
    btn.disabled = false;
    btn.textContent = '🔍 Detect Scanners';
  }
});

async function submitScannerCapture(printNow = false) {
  const errEl = document.getElementById('scannerError');
  errEl?.classList.add('hidden');
  const queueBtn = document.getElementById('captureScanQueueBtn');
  const printBtn = document.getElementById('captureScanPrintBtn');
  if (queueBtn) queueBtn.disabled = true;
  if (printBtn) printBtn.disabled = true;
  try {
    await apiJson('/api/scanners/capture', {
      method: 'POST',
      body: JSON.stringify({
        deviceId: document.getElementById('scannerDeviceSelect')?.value || '',
        colorMode: document.getElementById('scannerColorMode')?.value || 'color',
        copies: parseInt(document.getElementById('scannerCopies')?.value, 10) || 1,
        sideMode: document.getElementById('scannerSideMode')?.value || 'single',
        printNow: Boolean(printNow),
      }),
    });
    closeScannerModal();
    ui.sourceFilter = 'scanner';
    await refreshState();
  } catch (err) {
    if (errEl) {
      errEl.textContent = err instanceof Error ? err.message : 'Could not scan document';
      errEl.classList.remove('hidden');
    }
  } finally {
    if (queueBtn) queueBtn.disabled = false;
    if (printBtn) printBtn.disabled = false;
  }
}

document.getElementById('captureScanQueueBtn')?.addEventListener('click', () => void submitScannerCapture(false));
document.getElementById('scannerForm')?.addEventListener('submit', (e) => {
  e.preventDefault();
  void submitScannerCapture(true);
});

// --- Auto-Load Folder Modal Logic ---
function openWatchFolderModal() {
  const wf = ui.lastState?.watchFolder || {};
  document.getElementById('watchFolderError')?.classList.add('hidden');
  const pathInput = document.getElementById('watchFolderPathInput');
  const enabledSel = document.getElementById('watchFolderEnabledSelect');
  const autoPrintSel = document.getElementById('watchFolderAutoPrintSelect');
  const colorSel = document.getElementById('watchFolderColorSelect');
  const copiesInput = document.getElementById('watchFolderCopiesInput');
  const statusEl = document.getElementById('watchFolderStatusText');

  if (pathInput) pathInput.value = wf.dirPath || '';
  if (enabledSel) enabledSel.value = wf.dirPath ? (wf.enabled ? 'true' : 'false') : 'true';
  if (autoPrintSel) autoPrintSel.value = wf.autoPrint ? 'true' : 'false';
  if (colorSel) colorSel.value = wf.colorMode === 'color' ? 'color' : 'bw';
  if (copiesInput) copiesInput.value = String(wf.copies || 1);
  if (statusEl) {
    statusEl.textContent = wf.lastScanAt
      ? `Last checked ${new Date(wf.lastScanAt).toLocaleTimeString('en-IN')} · ${wf.trackedCount || 0} file(s) tracked.${wf.lastError ? ` Error: ${wf.lastError}` : ''}`
      : 'Supports .pdf, .png, .jpg, .jpeg, .webp, .txt files.';
  }

  document.getElementById('watchFolderModal')?.classList.remove('hidden');
}

function closeWatchFolderModal() {
  document.getElementById('watchFolderModal')?.classList.add('hidden');
}

document.getElementById('openWatchFolderBtn')?.addEventListener('click', openWatchFolderModal);
document.getElementById('closeWatchFolderModalBtn')?.addEventListener('click', closeWatchFolderModal);
document.getElementById('cancelWatchFolderBtn')?.addEventListener('click', closeWatchFolderModal);

document.getElementById('watchFolderForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('watchFolderError');
  errEl?.classList.add('hidden');
  try {
    const res = await apiJson('/api/watch-folder', {
      method: 'PATCH',
      body: JSON.stringify({
        dirPath: document.getElementById('watchFolderPathInput')?.value.trim() || '',
        enabled: document.getElementById('watchFolderEnabledSelect')?.value === 'true',
        autoPrint: document.getElementById('watchFolderAutoPrintSelect')?.value === 'true',
        colorMode: document.getElementById('watchFolderColorSelect')?.value || 'bw',
        copies: parseInt(document.getElementById('watchFolderCopiesInput')?.value, 10) || 1,
      }),
    });
    if (res.watchFolder?.lastError && errEl) {
      errEl.textContent = res.watchFolder.lastError;
      errEl.classList.remove('hidden');
      await refreshState();
      return;
    }
    closeWatchFolderModal();
    await refreshState();
  } catch (err) {
    if (errEl) {
      errEl.textContent = err instanceof Error ? err.message : 'Failed to save folder settings';
      errEl.classList.remove('hidden');
    }
  }
});

document.getElementById('scanWatchFolderNowBtn')?.addEventListener('click', async () => {
  const errEl = document.getElementById('watchFolderError');
  const statusEl = document.getElementById('watchFolderStatusText');
  errEl?.classList.add('hidden');
  try {
    const res = await apiJson('/api/watch-folder/scan-now', { method: 'POST' });
    if (statusEl) {
      statusEl.textContent = `Checked just now — imported ${res.importedCount || 0} new file(s).`;
    }
    await refreshState();
  } catch (err) {
    if (errEl) {
      errEl.textContent = err instanceof Error ? err.message : 'Failed to check folder';
      errEl.classList.remove('hidden');
    }
  }
});

void refreshState();
setInterval(() => {
  if (ui.lastState?.connected || ui.lastState?.watchFolder?.enabled) {
    void refreshState();
  }
}, 2500);
