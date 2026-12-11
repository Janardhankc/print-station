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
  previewJob: null,
  lastState: null,
  lastShopId: null,
  hasAutoFocusedMonth: false,
};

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
    return;
  }

  connectView.classList.add('hidden');
  workspaceView.classList.remove('hidden');
  disconnectBtn.classList.remove('hidden');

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
  let pending = 0;
  let printing = 0;
  let done = 0;
  for (const j of jobs) {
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
  renderCalendar(jobs);
  renderQueue(jobs);
  renderActivity(state.recentActivity || []);
  renderPrinters(state.printers || [], state.selectedPrinter);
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

  const scopedJobs = ui.dateScope === 'date'
    ? sortedJobs.filter((j) => getJobDateKey(j) === ui.selectedDateKey)
    : sortedJobs;

  if (ui.dateScope === 'date') {
    document.getElementById('selectedDateHeading').textContent = formatReadableDate(ui.selectedDateKey);
    document.getElementById('selectedDateSub').textContent =
      `${scopedJobs.length} record(s) on this date (${jobs.length} total for shop)`;
  } else {
    document.getElementById('selectedDateHeading').textContent = 'All Shop Orders & Print Requests';
    document.getElementById('selectedDateSub').textContent =
      `${scopedJobs.length} total record(s) across all dates`;
  }

  const filtered = scopedJobs.filter((j) => {
    if (ui.filter === 'pending') return isPendingStatus(j.status);
    if (ui.filter === 'printing') return isPrintingStatus(j.status);
    if (ui.filter === 'done') return isDoneStatus(j.status);
    return true;
  });

  const list = document.getElementById('jobsList');
  list.innerHTML = '';

  if (filtered.length === 0) {
    const empty = el('div', 'empty-state');
    if (ui.dateScope === 'date' && jobs.length > 0 && scopedJobs.length === 0) {
      empty.appendChild(
        el(
          'div',
          '',
          `No records on ${formatReadableDate(ui.selectedDateKey)}. This shop has ${jobs.length} record(s) on other dates.`,
        ),
      );
      const showAllBtn = el('button', 'btn-primary-sm', 'Show All Shop Records');
      showAllBtn.type = 'button';
      showAllBtn.addEventListener('click', () => {
        ui.dateScope = 'all';
        if (ui.lastState) render(ui.lastState);
      });
      empty.appendChild(showAllBtn);
    } else if (scopedJobs.length > 0) {
      empty.textContent = `No ${ui.filter} records in this view. Try switching the status filter to "All".`;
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

    const statusBadge = el('div', 'job-status', statusText(job.status, job.record_type));
    const rightCol = el('div', 'job-status-cluster');
    rightCol.appendChild(statusBadge);
    rightCol.appendChild(routeBadge);
    top.appendChild(info);
    top.appendChild(rightCol);
    row.appendChild(top);

    const actions = el('div', 'job-actions');

    const previewBtn = el('button', 'btn-outline-sm', 'Preview');
    previewBtn.type = 'button';
    previewBtn.addEventListener('click', () => openPreview(job));
    actions.appendChild(previewBtn);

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

  for (const p of printers) {
    const row = el('div', 'printer-row');
    const nameCol = el('div');
    nameCol.appendChild(el('div', 'job-title', p.name));
    const isBw = p.id === bwId;
    const isColor = p.id === colorId;
    const tags = [];
    if (isBw) tags.push('📄 B&W Default');
    if (isColor) tags.push('🎨 Colour Default');
    if (tags.length > 0) {
      nameCol.appendChild(el('div', 'muted-meta tabular', `Active for: ${tags.join(' & ')}`));
    }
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

    if (contentType.startsWith('image/')) {
      const img = document.createElement('img');
      img.src = blobUrl;
      img.alt = job.file_name;
      body.appendChild(img);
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

void refreshState();
setInterval(() => {
  if (ui.lastState?.connected) {
    void refreshState();
  }
}, 4000);
