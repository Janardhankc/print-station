import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const LEGACY_TMP_DIR = path.resolve(os.tmpdir(), 'chittidukan-print-spool');
const SPOOL_DIR = DATA_DIR;
const UPLOADS_DIR = path.resolve(DATA_DIR, 'uploads');
const LOCAL_JOBS_FILE = path.resolve(DATA_DIR, 'local-jobs.json');
const PRINTERS_FILE = path.resolve(DATA_DIR, 'printers.json');
const SOURCES_CONFIG_FILE = path.resolve(DATA_DIR, 'sources-config.json');
const APP_CONFIG_FILE = path.resolve(DATA_DIR, 'config.json');

const WATCH_EXTENSIONS = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.txt']);
const WATCH_MIME_BY_EXT = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8',
};

const PORT = Number(process.env.PORT || 4321);
const HOST = process.env.HOST || '127.0.0.1';
const POLL_INTERVAL_MS = 4000;

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const state = {
  connected: false,
  serverUrl: (process.env.CHITTI_URL || 'http://127.0.0.1:3000').replace(/\/+$/, ''),
  sessionCookie: '',
  authToken: '',
  user: null,
  shops: [],
  selectedShopId: null,
  whatsappNumber: '',
  mode: 'manual', // 'automate' | 'manual'
  autoScope: 'paid_only', // 'paid_only' | 'all_pending'
  selectedPrinter: 'virtual',
  selectedPrinterBw: 'virtual',
  selectedPrinterColor: 'virtual',
  printers: [],
  customPrinters: [],
  jobs: [],
  localJobs: [],
  activePipeline: null,
  recentActivity: [],
  lastPollAt: null,
  lastPrinterScan: null,
  lastError: null,
  watchFolder: {
    enabled: false,
    dirPath: process.env.WATCH_DIR || '',
    autoPrint: false,
    colorMode: 'bw',
    sideMode: 'single',
    copies: 1,
    lastScanAt: null,
    lastImportedCount: 0,
    lastError: null,
  },
  seenWatchFiles: {},
  scanners: [],
  lastScannerScan: null,
};

async function migrateLegacyFile(filename, targetPath) {
  try {
    const legacyPath = path.resolve(LEGACY_TMP_DIR, filename);
    if (!fs.existsSync(targetPath) && fs.existsSync(legacyPath)) {
      await fsp.copyFile(legacyPath, targetPath);
      console.log(`Migrated ${filename} from temp folder to ${DATA_DIR}`);
    }
  } catch {
    // ignore migration errors
  }
}

async function initLocalStore() {
  try {
    await fsp.mkdir(UPLOADS_DIR, { recursive: true });
    await migrateLegacyFile('local-jobs.json', LOCAL_JOBS_FILE);
    await migrateLegacyFile('printers.json', PRINTERS_FILE);
    await migrateLegacyFile('sources-config.json', SOURCES_CONFIG_FILE);

    if (fs.existsSync(APP_CONFIG_FILE)) {
      const rawCfg = await fsp.readFile(APP_CONFIG_FILE, 'utf8');
      const cfg = JSON.parse(rawCfg);
      if (cfg && typeof cfg === 'object') {
        if (typeof cfg.serverUrl === 'string' && cfg.serverUrl.trim()) {
          state.serverUrl = cfg.serverUrl.trim().replace(/\/+$/, '');
        }
        if (cfg.selectedShopId !== undefined && cfg.selectedShopId !== null && cfg.selectedShopId !== '') {
          state.selectedShopId = cfg.selectedShopId;
        }
        if (typeof cfg.whatsappNumber === 'string') {
          state.whatsappNumber = cfg.whatsappNumber.trim();
        }
        if (cfg.mode === 'automate' || cfg.mode === 'manual') {
          state.mode = cfg.mode;
        }
        if (cfg.autoScope === 'paid_only' || cfg.autoScope === 'all_pending') {
          state.autoScope = cfg.autoScope;
        }
        if (typeof cfg.selectedPrinter === 'string' && cfg.selectedPrinter.trim()) {
          state.selectedPrinter = cfg.selectedPrinter.trim();
        }
        if (typeof cfg.selectedPrinterBw === 'string' && cfg.selectedPrinterBw.trim()) {
          state.selectedPrinterBw = cfg.selectedPrinterBw.trim();
        }
        if (typeof cfg.selectedPrinterColor === 'string' && cfg.selectedPrinterColor.trim()) {
          state.selectedPrinterColor = cfg.selectedPrinterColor.trim();
        }
      }
    }

    if (fs.existsSync(LOCAL_JOBS_FILE)) {
      const raw = await fsp.readFile(LOCAL_JOBS_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        state.localJobs = parsed;
      }
    }
    if (fs.existsSync(PRINTERS_FILE)) {
      const rawPrinters = await fsp.readFile(PRINTERS_FILE, 'utf8');
      const parsedPrinters = JSON.parse(rawPrinters);
      if (Array.isArray(parsedPrinters)) {
        state.customPrinters = parsedPrinters;
      }
    }
    if (fs.existsSync(SOURCES_CONFIG_FILE)) {
      const rawSources = await fsp.readFile(SOURCES_CONFIG_FILE, 'utf8');
      const parsedSources = JSON.parse(rawSources);
      if (parsedSources?.watchFolder && typeof parsedSources.watchFolder === 'object') {
        state.watchFolder = {
          ...state.watchFolder,
          ...parsedSources.watchFolder,
          copies: Math.max(1, Number(parsedSources.watchFolder.copies) || 1),
          colorMode: parsedSources.watchFolder.colorMode === 'color' ? 'color' : 'bw',
          sideMode: parsedSources.watchFolder.sideMode === 'double' ? 'double' : 'single',
          enabled: Boolean(parsedSources.watchFolder.enabled),
          autoPrint: Boolean(parsedSources.watchFolder.autoPrint),
          dirPath: String(parsedSources.watchFolder.dirPath || '').trim(),
        };
      }
      if (parsedSources?.seenWatchFiles && typeof parsedSources.seenWatchFiles === 'object') {
        state.seenWatchFiles = parsedSources.seenWatchFiles;
      }
    }
  } catch (err) {
    console.warn('Could not initialize local store:', err.message);
  }
}

async function persistAppConfig() {
  try {
    await fsp.mkdir(DATA_DIR, { recursive: true });
    await fsp.writeFile(
      APP_CONFIG_FILE,
      JSON.stringify(
        {
          serverUrl: state.serverUrl,
          selectedShopId: state.selectedShopId,
          whatsappNumber: state.whatsappNumber,
          mode: state.mode,
          autoScope: state.autoScope,
          selectedPrinter: state.selectedPrinter,
          selectedPrinterBw: state.selectedPrinterBw,
          selectedPrinterColor: state.selectedPrinterColor,
          updatedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      'utf8',
    );
  } catch (err) {
    console.warn('Could not persist app config:', err.message);
  }
}

async function persistSourcesConfig() {
  try {
    await fsp.mkdir(DATA_DIR, { recursive: true });
    await fsp.writeFile(
      SOURCES_CONFIG_FILE,
      JSON.stringify(
        {
          watchFolder: state.watchFolder,
          seenWatchFiles: state.seenWatchFiles,
        },
        null,
        2,
      ),
      'utf8',
    );
  } catch (err) {
    console.warn('Could not persist sources config:', err.message);
  }
}

async function persistLocalJobs() {
  try {
    await fsp.mkdir(DATA_DIR, { recursive: true });
    await fsp.writeFile(LOCAL_JOBS_FILE, JSON.stringify(state.localJobs, null, 2), 'utf8');
  } catch (err) {
    console.warn('Could not persist local jobs:', err.message);
  }
}

async function persistPrinters() {
  try {
    await fsp.mkdir(DATA_DIR, { recursive: true });
    await fsp.writeFile(PRINTERS_FILE, JSON.stringify(state.customPrinters, null, 2), 'utf8');
  } catch (err) {
    console.warn('Could not persist printers:', err.message);
  }
}

let pollTimer = null;
let watchFolderTimer = null;
let watchScanning = false;
let autoProcessing = false;
const failedAutoJobIds = new Set();
const cookieJar = new Map();

function extractJobsList(data) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== 'object') return [];
  const candidates = [
    data.print_jobs,
    data.printJobs,
    data.jobs,
    data.recent_print_jobs,
    data.data?.print_jobs,
    data.data?.printJobs,
    data.data?.jobs,
  ];
  for (const c of candidates) {
    if (Array.isArray(c)) return c;
  }
  return [];
}

function extractOrdersList(data) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== 'object') return [];
  const candidates = [
    data.orders,
    data.recent_orders,
    data.pending_orders,
    data.active_orders,
    data.all_orders,
    data.records,
    data.items,
    data.results,
    data.data?.orders,
    data.data?.recent_orders,
    data.data?.records,
    data.data,
  ];
  for (const c of candidates) {
    if (Array.isArray(c)) return c;
  }
  return [];
}

function normalizeJob(raw) {
  if (!raw || typeof raw !== 'object') return raw;
  const jobId = raw.job_id ?? raw.id ?? raw._id ?? raw.print_job_id;
  const rawStatus = String(raw.status ?? raw.job_status ?? 'pending').trim().toLowerCase();
  const rawColor = String(raw.color_mode ?? raw.colorMode ?? raw.type ?? '').toLowerCase();
  const isColor = /colo[u]?r/i.test(rawColor) || /colo[u]?r/i.test(raw.notes ?? '') || /colo[u]?r/i.test(raw.file_name ?? '');
  const colorMode = isColor ? 'color' : 'bw';

  return {
    ...raw,
    record_type: 'print_job',
    job_id: jobId,
    job_number: raw.job_number ?? raw.jobNumber ?? raw.reference ?? `#${jobId ?? 'JOB'}`,
    file_name: raw.file_name ?? raw.fileName ?? raw.document_name ?? raw.filename ?? raw.title ?? 'Document',
    file_size: Number(raw.file_size ?? raw.fileSize ?? raw.size ?? 0) || 0,
    copies: Math.max(1, Number(raw.copies ?? raw.copy_count ?? 1) || 1),
    color_mode: colorMode,
    side_mode: String(raw.side_mode ?? raw.sideMode ?? 'single').toLowerCase(),
    page_size: raw.page_size ?? raw.pageSize ?? 'A4',
    status: rawStatus || 'pending',
    created_at:
      raw.created_at ??
      raw.createdAt ??
      raw.uploaded_at ??
      raw.submitted_at ??
      raw.updated_at ??
      raw.updatedAt ??
      raw.date ??
      new Date().toISOString(),
    customer_name: raw.customer_name ?? raw.customerName ?? raw.user_name ?? raw.name ?? 'Customer',
    customer_phone: raw.customer_phone ?? raw.customerPhone ?? raw.phone ?? '',
    payment_amount: Number(raw.payment_amount ?? raw.amount ?? raw.total_amount ?? 0) || 0,
    payment_status: String(raw.payment_status ?? raw.paymentStatus ?? 'unpaid').toLowerCase(),
    payment_method: raw.payment_method ?? raw.paymentMethod ?? 'upi',
    mime_type: raw.mime_type ?? raw.mimeType ?? raw.content_type ?? 'application/pdf',
    notes: raw.notes ?? raw.note ?? raw.instructions ?? '',
  };
}

function pickOrderFileInfo(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const arraySources = [
    raw.attachments,
    raw.files,
    raw.documents,
    raw.uploads,
    raw.images,
    raw.print_files,
    raw.media,
  ];
  for (const arr of arraySources) {
    if (Array.isArray(arr) && arr.length > 0) {
      const first = arr[0];
      if (typeof first === 'string' && first.trim()) {
        return { url: first.trim(), fileName: path.basename(first.split('?')[0]) || 'attachment', mimeType: '', size: 0, id: null };
      }
      if (first && typeof first === 'object') {
        const url = first.file_url ?? first.url ?? first.download_url ?? first.path ?? first.src ?? first.file_path ?? '';
        const fileName = first.file_name ?? first.fileName ?? first.original_name ?? first.name ?? first.filename ?? (url ? path.basename(String(url).split('?')[0]) : 'attachment');
        const mimeType = first.mime_type ?? first.mimeType ?? first.content_type ?? first.type ?? '';
        const size = Number(first.file_size ?? first.fileSize ?? first.size ?? 0) || 0;
        const id = first.attachment_id ?? first.file_id ?? first.id ?? null;
        if (url || id) {
          return { url: String(url || ''), fileName: String(fileName || 'attachment'), mimeType: String(mimeType || ''), size, id };
        }
      }
    }
  }

  const directUrlFields = [
    'file_url',
    'document_url',
    'attachment_url',
    'upload_url',
    'pdf_url',
    'list_image_url',
    'prescription_url',
    'image_url',
    'media_url',
    'file_path',
    'attachment_path',
  ];
  for (const field of directUrlFields) {
    const val = raw[field];
    if (typeof val === 'string' && val.trim()) {
      const clean = val.trim();
      return {
        url: clean,
        fileName: raw.file_name ?? raw.fileName ?? (path.basename(clean.split('?')[0]) || 'customer-file'),
        mimeType: raw.mime_type ?? raw.mimeType ?? '',
        size: Number(raw.file_size ?? raw.fileSize ?? 0) || 0,
        id: null,
      };
    }
  }

  const printJobObj = raw.print_job ?? (Array.isArray(raw.print_jobs) ? raw.print_jobs[0] : null);
  const printJobId = raw.print_job_id ?? printJobObj?.job_id ?? printJobObj?.id ?? null;
  if (printJobId) {
    return {
      url: '',
      printJobId,
      fileName: printJobObj?.file_name ?? printJobObj?.fileName ?? raw.file_name ?? 'document.pdf',
      mimeType: printJobObj?.mime_type ?? printJobObj?.mimeType ?? 'application/pdf',
      size: Number(printJobObj?.file_size ?? printJobObj?.fileSize ?? 0) || 0,
      id: null,
    };
  }

  return null;
}

function normalizeOrder(raw) {
  if (!raw || typeof raw !== 'object') return raw;
  const orderId = raw.order_id ?? raw.id ?? raw._id;
  const rawStatus = String(raw.status ?? raw.order_status ?? 'pending').trim().toLowerCase();
  const itemsRaw = Array.isArray(raw.items)
    ? raw.items
    : (Array.isArray(raw.order_items) ? raw.order_items : []);
  const items = itemsRaw.map((it) => ({
    name: it.item_name ?? it.name ?? it.product_name ?? it.title ?? 'Item',
    quantity: Number(it.quantity ?? it.qty ?? 1) || 1,
    unit: it.unit ?? it.pack_size ?? '',
    price: Number(it.price ?? it.unit_price ?? it.total_price ?? 0) || 0,
  }));

  const fileInfo = pickOrderFileInfo(raw);

  let summary = '';
  if (fileInfo?.fileName) {
    summary = fileInfo.fileName;
  } else if (items.length > 0) {
    const preview = items
      .slice(0, 3)
      .map((it) => `${it.quantity}x ${it.name}`)
      .join(', ');
    summary = items.length > 3 ? `${preview} +${items.length - 3} more` : preview;
  } else {
    const textSnippet = String(raw.raw_list_text ?? raw.order_text ?? raw.list_text ?? raw.notes ?? '').trim();
    summary = textSnippet ? textSnippet.slice(0, 80) : 'Customer Order';
  }

  const rawColor = String(raw.color_mode ?? raw.colorMode ?? '').toLowerCase();
  let isColor = /colo[u]?r/i.test(rawColor);
  if (!isColor && Array.isArray(items)) {
    isColor = items.some((it) => /colo[u]?r/i.test(it.name || ''));
  }
  if (!isColor) {
    isColor =
      /colo[u]?r/i.test(raw.notes ?? '') ||
      /colo[u]?r/i.test(raw.raw_list_text ?? '') ||
      /colo[u]?r/i.test(summary);
  }
  const colorMode = isColor ? 'color' : 'bw';

  return {
    ...raw,
    record_type: 'order',
    order_id: orderId,
    job_id: `order-${orderId}`,
    job_number: raw.order_number ?? raw.orderNumber ?? raw.reference ?? `ORD-${orderId ?? '0'}`,
    file_name: summary,
    file_size: fileInfo?.size || 0,
    file_info: fileInfo,
    has_file: Boolean(fileInfo),
    copies: Math.max(1, Number(raw.copies ?? raw.copy_count ?? 1) || 1),
    color_mode: colorMode,
    side_mode: String(raw.side_mode ?? raw.sideMode ?? 'single').toLowerCase(),
    page_size: raw.page_size ?? raw.pageSize ?? 'A4',
    items,
    fulfillment_type: String(
      raw.fulfillment_type ?? raw.fulfilment_type ?? raw.order_type ?? (raw.delivery_address ? 'delivery' : 'pickup'),
    ).toLowerCase(),
    delivery_address: raw.delivery_address ?? raw.address ?? '',
    raw_list_text: raw.raw_list_text ?? raw.order_text ?? raw.list_text ?? '',
    status: rawStatus || 'pending',
    created_at:
      raw.created_at ??
      raw.createdAt ??
      raw.ordered_at ??
      raw.updated_at ??
      raw.updatedAt ??
      raw.date ??
      new Date().toISOString(),
    customer_name: raw.customer_name ?? raw.customerName ?? raw.user_name ?? raw.name ?? 'Customer',
    customer_phone: raw.customer_phone ?? raw.customerPhone ?? raw.phone ?? '',
    payment_amount: Number(raw.total ?? raw.total_amount ?? raw.payment_amount ?? raw.amount ?? raw.subtotal ?? 0) || 0,
    payment_status: String(raw.payment_status ?? raw.paymentStatus ?? 'unpaid').toLowerCase(),
    payment_method: raw.payment_method ?? raw.paymentMethod ?? raw.payment_preference ?? 'cash',
    mime_type: fileInfo?.mimeType || 'application/octet-stream',
    notes: raw.notes ?? raw.note ?? raw.instructions ?? '',
  };
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatOrderSlipText(order, shopName) {
  const lines = [
    '========================================',
    `  ${shopName || 'ChittiDukan Store'}`,
    `  ORDER SLIP: ${order.job_number}`,
    '========================================',
    `Date:     ${new Date(order.created_at).toLocaleString('en-IN')}`,
    `Status:   ${String(order.status || 'pending').toUpperCase()}`,
    `Customer: ${order.customer_name}${order.customer_phone ? ` (${order.customer_phone})` : ''}`,
    `Type:     ${String(order.fulfillment_type || 'pickup').toUpperCase()}`,
  ];
  if (order.delivery_address) {
    lines.push(`Address:  ${order.delivery_address}`);
  }
  lines.push('----------------------------------------');
  lines.push('ITEMS:');
  if (Array.isArray(order.items) && order.items.length > 0) {
    for (const it of order.items) {
      const unitStr = it.unit ? ` (${it.unit})` : '';
      const priceStr = it.price > 0 ? ` — Rs.${it.price}` : '';
      lines.push(`  - ${it.quantity} x ${it.name}${unitStr}${priceStr}`);
    }
  } else if (order.raw_list_text) {
    lines.push(`  ${order.raw_list_text}`);
  } else {
    lines.push(`  ${order.file_name}`);
  }
  if (order.notes) {
    lines.push('----------------------------------------');
    lines.push(`Notes: ${order.notes}`);
  }
  lines.push('----------------------------------------');
  lines.push(`Total:   Rs.${order.payment_amount}`);
  lines.push(`Payment: ${order.payment_status === 'paid' ? 'PAID' : 'PAY AT SHOP / COD'} (${String(order.payment_method || 'cash').toUpperCase()})`);
  lines.push('========================================');
  return lines.join('\n');
}

function formatOrderSlipHtml(order, shopName) {
  const itemsHtml = Array.isArray(order.items) && order.items.length > 0
    ? order.items
        .map((it) => `<tr><td>${escapeHtml(it.name)}${it.unit ? ` <span class="muted">(${escapeHtml(it.unit)})</span>` : ''}</td><td class="num">${escapeHtml(it.quantity)}</td><td class="num">${it.price > 0 ? `₹${escapeHtml(it.price)}` : '—'}</td></tr>`)
        .join('')
    : `<tr><td colspan="3">${escapeHtml(order.raw_list_text || order.file_name)}</td></tr>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  body { font-family: system-ui, -apple-system, sans-serif; margin: 24px; color: #141e1b; background: #fff; }
  .slip { max-width: 560px; margin: 0 auto; border: 1px solid #e4e8ec; border-radius: 12px; padding: 20px; }
  h1 { font-size: 18px; margin: 0 0 4px; color: #0b6e4f; }
  .sub { font-size: 13px; color: #5d6b66; margin-bottom: 16px; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 16px; font-size: 13px; margin-bottom: 16px; padding-bottom: 12px; border-bottom: 1px solid #e4e8ec; }
  .label { font-size: 11px; color: #5d6b66; text-transform: uppercase; letter-spacing: 0.04em; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 16px; }
  th, td { text-align: left; padding: 8px 6px; border-bottom: 1px solid #f1f4f6; }
  th { font-size: 11px; color: #5d6b66; text-transform: uppercase; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .muted { color: #5d6b66; font-size: 12px; }
  .total { display: flex; justify-content: space-between; font-size: 15px; font-weight: 700; padding-top: 8px; }
  .note { margin-top: 12px; padding: 10px 12px; background: #f8faf9; border-radius: 8px; font-size: 12px; }
</style>
</head>
<body>
  <div class="slip">
    <h1>${escapeHtml(shopName || 'ChittiDukan Store')}</h1>
    <div class="sub">Order ${escapeHtml(order.job_number)} · ${escapeHtml(new Date(order.created_at).toLocaleString('en-IN'))}</div>
    <div class="grid">
      <div><div class="label">Customer</div><div>${escapeHtml(order.customer_name)} ${order.customer_phone ? `(${escapeHtml(order.customer_phone)})` : ''}</div></div>
      <div><div class="label">Status</div><div>${escapeHtml(String(order.status || 'pending').toUpperCase())}</div></div>
      <div><div class="label">Fulfillment</div><div>${escapeHtml(String(order.fulfillment_type || 'pickup').toUpperCase())}</div></div>
      <div><div class="label">Payment</div><div>${order.payment_status === 'paid' ? 'Paid' : 'Pay at Shop / COD'} (${escapeHtml(String(order.payment_method || 'cash').toUpperCase())})</div></div>
      ${order.delivery_address ? `<div style="grid-column: 1 / -1;"><div class="label">Delivery Address</div><div>${escapeHtml(order.delivery_address)}</div></div>` : ''}
    </div>
    <table>
      <thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Price</th></tr></thead>
      <tbody>${itemsHtml}</tbody>
    </table>
    <div class="total"><span>Total Amount</span><span>₹${escapeHtml(order.payment_amount)}</span></div>
    ${order.notes ? `<div class="note"><strong>Note:</strong> ${escapeHtml(order.notes)}</div>` : ''}
  </div>
</body>
</html>`;
}

function pushActivity(level, jobNumber, message) {
  state.recentActivity.unshift({
    id: `${Date.now()}-${Math.random().toString(16).slice(2, 7)}`,
    at: new Date().toISOString(),
    level,
    jobNumber,
    message,
  });
  if (state.recentActivity.length > 30) {
    state.recentActivity.length = 30;
  }
}

function sanitizeFileName(rawName) {
  const base = path.basename(String(rawName || 'document'));
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100);
  return cleaned || 'document.pdf';
}

function validateServerUrl(rawUrl) {
  const parsed = new URL(String(rawUrl || '').trim());
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Server URL must start with http:// or https://');
  }
  return parsed.origin;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > 50 * 1024 * 1024) {
        reject(new Error('Request payload too large (max 50MB)'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function getLocalIpv4Subnets() {
  const subnets = [];
  try {
    const interfaces = os.networkInterfaces();
    for (const entries of Object.values(interfaces)) {
      if (!Array.isArray(entries)) continue;
      for (const info of entries) {
        if (!info || info.family !== 'IPv4' || info.internal) continue;
        const parts = String(info.address || '').split('.');
        if (parts.length !== 4) continue;
        const prefix = `${parts[0]}.${parts[1]}.${parts[2]}`;
        // Skip link-local or cloud metadata subnets
        if (prefix.startsWith('169.254.') || prefix.startsWith('127.')) continue;
        if (!subnets.some((s) => s.prefix === prefix)) {
          subnets.push({ prefix, selfIp: info.address });
        }
      }
    }
  } catch {
    // ignore interface enumeration errors
  }
  return subnets.slice(0, 2); // Cap to first 2 active LAN subnets for fast scans
}

function checkTcpPort(host, port, timeoutMs = 220) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    try {
      socket.connect(port, host);
    } catch {
      finish(false);
    }
  });
}

async function probeLanPrinters() {
  const subnets = getLocalIpv4Subnets();
  const found = [];
  if (subnets.length === 0) {
    return { printers: [], subnetsChecked: 0 };
  }

  const PORTS = [
    { port: 9100, proto: 'socket', label: 'RAW/JetDirect (9100)' },
    { port: 631, proto: 'ipp', label: 'IPP/AirPrint (631)' },
    { port: 515, proto: 'lpd', label: 'LPD (515)' },
  ];

  // Probe hosts in small parallel batches so scans complete quickly
  const targets = [];
  for (const sub of subnets) {
    for (let i = 1; i <= 254; i++) {
      const ip = `${sub.prefix}.${i}`;
      if (ip === sub.selfIp) continue;
      targets.push(ip);
    }
  }

  const BATCH_SIZE = 48;
  for (let i = 0; i < targets.length; i += BATCH_SIZE) {
    const batch = targets.slice(i, i + BATCH_SIZE);
    const checks = batch.map(async (ip) => {
      for (const p of PORTS) {
        const open = await checkTcpPort(ip, p.port, 180);
        if (open) {
          found.push({
            id: `${p.proto}://${ip}:${p.port}`,
            name: `Network Printer (${ip})`,
            driver: p.label,
            portUri: `${p.proto}://${ip}:${p.port}`,
            status: 'Online',
            isDefault: false,
            isSoftware: false,
            sourceLabel: 'Network / LAN',
            kind: 'os',
          });
          break;
        }
      }
    });
    await Promise.all(checks);
  }

  return { printers: found, subnetsChecked: subnets.length };
}

function addUniquePrinter(list, printer) {
  const keyName = String(printer.name || '').trim().toLowerCase();
  const keyId = String(printer.id || '').trim().toLowerCase();
  const keyPort = String(printer.portUri || '').trim().toLowerCase();
  const exists = list.some(
    (p) =>
      String(p.id || '').trim().toLowerCase() === keyId ||
      (keyPort && String(p.portUri || '').trim().toLowerCase() === keyPort && String(p.name || '').trim().toLowerCase() === keyName),
  );
  if (!exists) {
    list.push(printer);
  }
}

async function scanSystemPrinters() {
  const osPrinters = [];
  const methodsTried = [];
  const platform = process.platform;

  if (platform === 'win32') {
    // 1. PowerShell Get-Printer (primary)
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-Printer | Select-Object Name,DriverName,PortName,PrinterStatus,Default | ConvertTo-Json -Compress',
        ],
        { shell: false, timeout: 6000 },
      );
      const raw = String(stdout || '').trim();
      let count = 0;
      if (raw) {
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of list) {
          const name = String(item?.Name || '').trim();
          if (!name) continue;
          const isSoftware = /microsoft print to pdf|microsoft xps|onenote|fax|send to onenote/i.test(name);
          addUniquePrinter(osPrinters, {
            id: name,
            name,
            driver: String(item?.DriverName || '').trim(),
            portUri: String(item?.PortName || '').trim(),
            status: String(item?.PrinterStatus || '').trim(),
            isDefault: Boolean(item?.Default),
            isSoftware,
            sourceLabel: 'Windows Spooler',
            kind: 'os',
          });
          count++;
        }
      }
      methodsTried.push({ name: 'PowerShell Get-Printer', status: count > 0 ? 'found' : 'none', count });
    } catch {
      methodsTried.push({ name: 'PowerShell Get-Printer', status: 'unavailable', count: 0 });
    }

    // 2. PowerShell CIM Win32_Printer (fallback)
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-CimInstance Win32_Printer | Select-Object Name,DriverName,PortName,Default,WorkOffline | ConvertTo-Json -Compress',
        ],
        { shell: false, timeout: 6000 },
      );
      const raw = String(stdout || '').trim();
      let count = 0;
      if (raw) {
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of list) {
          const name = String(item?.Name || '').trim();
          if (!name) continue;
          const isSoftware = /microsoft print to pdf|microsoft xps|onenote|fax|send to onenote/i.test(name);
          addUniquePrinter(osPrinters, {
            id: name,
            name,
            driver: String(item?.DriverName || '').trim(),
            portUri: String(item?.PortName || '').trim(),
            status: item?.WorkOffline ? 'Offline' : 'Ready',
            isDefault: Boolean(item?.Default),
            isSoftware,
            sourceLabel: 'Windows WMI/CIM',
            kind: 'os',
          });
          count++;
        }
      }
      methodsTried.push({ name: 'CIM Win32_Printer', status: count > 0 ? 'found' : 'none', count });
    } catch {
      methodsTried.push({ name: 'CIM Win32_Printer', status: 'unavailable', count: 0 });
    }

    // 3. Legacy WMIC fallback
    if (osPrinters.length === 0) {
      try {
        const { stdout } = await execFileAsync(
          'wmic',
          ['printer', 'get', 'Name,PortName,Default', '/format:csv'],
          { shell: false, timeout: 5000 },
        );
        const lines = String(stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        let count = 0;
        for (const line of lines.slice(1)) {
          const parts = line.split(',');
          if (parts.length < 4) continue;
          const isDefault = String(parts[1] || '').toLowerCase() === 'true';
          const name = String(parts[2] || '').trim();
          const portUri = String(parts[3] || '').trim();
          if (!name) continue;
          const isSoftware = /microsoft print to pdf|microsoft xps|onenote|fax|send to onenote/i.test(name);
          addUniquePrinter(osPrinters, {
            id: name,
            name,
            driver: '',
            portUri,
            status: '',
            isDefault,
            isSoftware,
            sourceLabel: 'Windows WMIC',
            kind: 'os',
          });
          count++;
        }
        methodsTried.push({ name: 'Windows WMIC', status: count > 0 ? 'found' : 'none', count });
      } catch {
        methodsTried.push({ name: 'Windows WMIC', status: 'unavailable', count: 0 });
      }
    }

    // 4. Plugged-in USB PnP printer devices (even before driver/queue setup)
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-PnpDevice -Class Printer -Status OK | Select-Object FriendlyName,InstanceId | ConvertTo-Json -Compress',
        ],
        { shell: false, timeout: 5000 },
      );
      const raw = String(stdout || '').trim();
      let count = 0;
      if (raw) {
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of list) {
          const name = String(item?.FriendlyName || '').trim();
          if (!name) continue;
          addUniquePrinter(osPrinters, {
            id: name,
            name,
            driver: 'PnP USB Device',
            portUri: String(item?.InstanceId || '').trim(),
            status: 'Connected',
            isDefault: false,
            isSoftware: false,
            sourceLabel: 'USB PnP Device',
            kind: 'os',
          });
          count++;
        }
      }
      methodsTried.push({ name: 'USB PnP Devices', status: count > 0 ? 'found' : 'none', count });
    } catch {
      methodsTried.push({ name: 'USB PnP Devices', status: 'unavailable', count: 0 });
    }
  } else {
    // 1. CUPS lpstat (Linux / macOS)
    try {
      const { stdout } = await execFileAsync('lpstat', ['-p', '-d', '-v'], {
        shell: false,
        timeout: 5000,
      });
      const text = String(stdout || '');
      let defaultName = '';
      const deviceMap = new Map();
      let count = 0;

      for (const line of text.split(/\r?\n/)) {
        const defMatch = line.match(/^system default destination:\s*(.+)$/i);
        if (defMatch && defMatch[1]) {
          defaultName = defMatch[1].trim();
        }
        const devMatch = line.match(/^device for\s+(\S+):\s*(.+)$/i);
        if (devMatch && devMatch[1]) {
          deviceMap.set(devMatch[1].trim(), String(devMatch[2] || '').trim());
        }
      }

      for (const line of text.split(/\r?\n/)) {
        const m = line.match(/^printer\s+(\S+)\s*(.*)$/i);
        if (m && m[1]) {
          const id = m[1].trim();
          addUniquePrinter(osPrinters, {
            id,
            name: id,
            driver: '',
            portUri: deviceMap.get(id) || '',
            status: String(m[2] || '').trim(),
            isDefault: id === defaultName,
            isSoftware: false,
            sourceLabel: 'CUPS Queue',
            kind: 'os',
          });
          count++;
        }
      }
      methodsTried.push({ name: 'CUPS (lpstat)', status: count > 0 ? 'found' : 'none', count });
    } catch (err) {
      const stderr = String(err?.stderr || '').trim();
      const isNoDest = err?.code !== 'ENOENT' && /no destinations added/i.test(stderr);
      methodsTried.push({
        name: 'CUPS (lpstat)',
        status: isNoDest ? 'none' : 'unavailable',
        count: 0,
      });
    }

    // 2. CUPS lpinfo -v (discovers connected USB/network printers before queue creation)
    try {
      const { stdout } = await execFileAsync('lpinfo', ['-v'], {
        shell: false,
        timeout: 4500,
      });
      let count = 0;
      for (const line of String(stdout || '').split(/\r?\n/)) {
        const m = line.match(/^(direct|network)\s+(\S+)/i);
        if (!m || !m[2]) continue;
        const uri = m[2].trim();
        if (!/^(usb|ipp|ipps|socket|lpd|smb|dnssd|parallel):\/\//i.test(uri)) continue;
        const label = uri.startsWith('usb://') ? 'USB Printer' : 'CUPS Network Device';
        const friendly = uri.replace(/^[a-z]+:\/\//i, '').replace(/[?].*$/, '').replace(/\//g, ' ').trim();
        addUniquePrinter(osPrinters, {
          id: uri,
          name: friendly || uri,
          driver: '',
          portUri: uri,
          status: 'Detected',
          isDefault: false,
          isSoftware: false,
          sourceLabel: label,
          kind: 'os',
        });
        count++;
      }
      methodsTried.push({ name: 'CUPS (lpinfo -v)', status: count > 0 ? 'found' : 'none', count });
    } catch {
      methodsTried.push({ name: 'CUPS (lpinfo -v)', status: 'unavailable', count: 0 });
    }

    // 3. mDNS / AirPrint (ippfind)
    try {
      const { stdout } = await execFileAsync('ippfind', [], {
        shell: false,
        timeout: 3500,
      });
      let count = 0;
      for (const line of String(stdout || '').split(/\r?\n/)) {
        const uri = line.trim();
        if (!/^ipps?:\/\//i.test(uri)) continue;
        const host = uri.replace(/^ipps?:\/\//i, '').split(/[/:]/)[0] || uri;
        addUniquePrinter(osPrinters, {
          id: uri,
          name: `AirPrint / IPP (${host})`,
          driver: 'mDNS / IPP',
          portUri: uri,
          status: 'Online',
          isDefault: false,
          isSoftware: false,
          sourceLabel: 'mDNS / AirPrint',
          kind: 'os',
        });
        count++;
      }
      methodsTried.push({ name: 'AirPrint / IPP (ippfind)', status: count > 0 ? 'found' : 'none', count });
    } catch {
      methodsTried.push({ name: 'AirPrint / IPP (ippfind)', status: 'unavailable', count: 0 });
    }

    // 4. macOS system_profiler fallback
    if (platform === 'darwin') {
      try {
        const { stdout } = await execFileAsync('system_profiler', ['SPPrintersDataType', '-json'], {
          shell: false,
          timeout: 5000,
        });
        const parsed = JSON.parse(String(stdout || '{}'));
        const items = Array.isArray(parsed?.SPPrintersDataType) ? parsed.SPPrintersDataType : [];
        let count = 0;
        for (const item of items) {
          const name = String(item?._name || '').trim();
          if (!name || name === 'No printers were found.') continue;
          addUniquePrinter(osPrinters, {
            id: name,
            name,
            driver: String(item?.driverversion || '').trim(),
            portUri: String(item?.uri || '').trim(),
            status: String(item?.status || '').trim(),
            isDefault: String(item?.default || '').toLowerCase() === 'yes',
            isSoftware: false,
            sourceLabel: 'macOS Printer',
            kind: 'os',
          });
          count++;
        }
        methodsTried.push({ name: 'macOS system_profiler', status: count > 0 ? 'found' : 'none', count });
      } catch {
        methodsTried.push({ name: 'macOS system_profiler', status: 'unavailable', count: 0 });
      }
    }

    // 5. Linux USB printer device nodes (/dev/usb/lp*, /dev/lp*)
    if (platform === 'linux') {
      let devCount = 0;
      for (const dir of ['/dev/usb', '/dev']) {
        try {
          const entries = await fsp.readdir(dir);
          for (const entry of entries) {
            if (!/^lp\d+$/i.test(entry)) continue;
            const fullPath = path.join(dir, entry);
            addUniquePrinter(osPrinters, {
              id: fullPath,
              name: `Direct USB/Parallel Printer (${fullPath})`,
              driver: 'Direct Device Node',
              portUri: fullPath,
              status: 'Connected',
              isDefault: false,
              isSoftware: false,
              sourceLabel: 'USB Device Node',
              kind: 'os',
            });
            devCount++;
          }
        } catch {
          // directory does not exist
        }
      }
      methodsTried.push({ name: 'USB Nodes (/dev/usb/lp*)', status: devCount > 0 ? 'found' : 'none', count: devCount });

      // 6. Linux lsusb printer detection
      try {
        const { stdout } = await execFileAsync('lsusb', [], {
          shell: false,
          timeout: 3000,
        });
        let usbCount = 0;
        const printerRegex = /\b(printer|xerox|epson|canon|hewlett-packard|hp inc|brother|ricoh|kyocera|pantum|konica|lexmark|samsung.*ml|scx)\b/i;
        for (const line of String(stdout || '').split(/\r?\n/)) {
          if (!printerRegex.test(line)) continue;
          const desc = line.replace(/^Bus\s+\d+\s+Device\s+\d+:\s+ID\s+\S+\s*/i, '').trim();
          const usbIdMatch = line.match(/ID\s+([0-9a-f:]+)/i);
          const id = usbIdMatch ? `usb:${usbIdMatch[1]}` : desc;
          addUniquePrinter(osPrinters, {
            id,
            name: desc || 'USB Printer Device',
            driver: 'USB Hardware',
            portUri: id,
            status: 'Plugged In',
            isDefault: false,
            isSoftware: false,
            sourceLabel: 'USB Bus (lsusb)',
            kind: 'os',
          });
          usbCount++;
        }
        methodsTried.push({ name: 'USB Bus (lsusb)', status: usbCount > 0 ? 'found' : 'none', count: usbCount });
      } catch {
        methodsTried.push({ name: 'USB Bus (lsusb)', status: 'unavailable', count: 0 });
      }
    }
  }

  // 7. Cross-platform fast LAN TCP probe (9100 JetDirect, 631 IPP, 515 LPD)
  try {
    const lan = await probeLanPrinters();
    for (const p of lan.printers) {
      addUniquePrinter(osPrinters, p);
    }
    methodsTried.push({
      name: 'LAN Scan (9100/631/515)',
      status: lan.printers.length > 0 ? 'found' : lan.subnetsChecked === 0 ? 'none' : 'none',
      count: lan.printers.length,
      detail: lan.subnetsChecked === 0 ? 'no LAN subnet' : `${lan.subnetsChecked} subnet(s)`,
    });
  } catch {
    methodsTried.push({ name: 'LAN Scan (9100/631/515)', status: 'unavailable', count: 0 });
  }

  const anySpoolerAvailable = methodsTried.some((m) => m.status !== 'unavailable');
  const status = osPrinters.length > 0 ? 'ok' : anySpoolerAvailable ? 'none_found' : 'spooler_unavailable';
  const message =
    osPrinters.length > 0
      ? `Found ${osPrinters.length} printer(s) across system and network checks.`
      : status === 'spooler_unavailable'
        ? 'No system print spooler is available on the host running this server. If you are viewing this app in a cloud browser, it cannot detect USB printers on your laptop — run Print Station locally on your shop PC to auto-detect hardware.'
        : 'No connected hardware or network printers were detected on this machine.';

  return {
    printers: osPrinters,
    platform,
    method: methodsTried.filter((m) => m.status === 'found').map((m) => m.name).join(', ') || 'multi',
    methodsTried,
    status,
    message,
  };
}

async function detectPrinters() {
  const scan = await scanSystemPrinters();
  const detected = [];

  // Add real OS-detected printers first
  for (const p of scan.printers) {
    if (!detected.some((item) => item.id === p.id)) {
      detected.push(p);
    }
  }

  // Add user-configured manual/network printers
  for (const cp of state.customPrinters || []) {
    if (!detected.some((item) => item.id === cp.id)) {
      detected.push(cp);
    }
  }

  // Always keep Virtual Simulator available for dry-run testing (clearly labeled)
  detected.push({
    id: 'virtual',
    name: 'Virtual Xerox Simulator (No Hardware Required)',
    isDefault: scan.printers.length === 0,
    kind: 'virtual',
  });

  state.printers = detected;
  state.lastPrinterScan = {
    platform: scan.platform,
    method: scan.method,
    methodsTried: scan.methodsTried,
    status: scan.status,
    message: scan.message,
    osCount: scan.printers.length,
    checkedAt: new Date().toISOString(),
  };

  const firstReal = scan.printers.find((p) => p.isDefault && !p.isSoftware) || scan.printers.find((p) => !p.isSoftware) || scan.printers[0];
  const fallbackId = firstReal ? firstReal.id : 'virtual';

  if (!detected.some((p) => p.id === state.selectedPrinter)) {
    state.selectedPrinter = fallbackId;
  }
  if (!state.selectedPrinterBw || !detected.some((p) => p.id === state.selectedPrinterBw)) {
    state.selectedPrinterBw = fallbackId;
  }
  if (!state.selectedPrinterColor || !detected.some((p) => p.id === state.selectedPrinterColor)) {
    state.selectedPrinterColor = fallbackId;
  }
  return detected;
}

function resolvePrinterForJob(record, overridePrinterId) {
  if (overridePrinterId && (state.printers.some((p) => p.id === overridePrinterId) || overridePrinterId === 'virtual')) {
    const pObj = state.printers.find((p) => p.id === overridePrinterId);
    return {
      printerId: overridePrinterId,
      printerName: pObj?.name || overridePrinterId,
      colorMode: String(record?.color_mode || 'bw').toLowerCase() === 'color' ? 'color' : 'bw',
      isOverride: true,
    };
  }

  const isColor = String(record?.color_mode || '').toLowerCase() === 'color';
  let targetId = isColor ? state.selectedPrinterColor : state.selectedPrinterBw;
  if (!targetId || !state.printers.some((p) => p.id === targetId)) {
    targetId = state.selectedPrinter || 'virtual';
  }
  const pObj = state.printers.find((p) => p.id === targetId);
  return {
    printerId: targetId,
    printerName: pObj?.name || targetId,
    colorMode: isColor ? 'color' : 'bw',
    isOverride: false,
  };
}

function attachPrinterRouting(jobs) {
  return jobs.map((j) => {
    const route = resolvePrinterForJob(j);
    return {
      ...j,
      target_printer_id: route.printerId,
      target_printer_name: route.printerName,
      route_color_mode: route.colorMode,
    };
  });
}

async function chittiFetch(apiPath, options = {}) {
  const url = `${state.serverUrl}${apiPath}`;
  const headers = { ...(options.headers || {}) };

  if (cookieJar.size > 0) {
    headers.Cookie = Array.from(cookieJar.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
  } else if (state.sessionCookie) {
    headers.Cookie = state.sessionCookie;
  }

  if (state.authToken && !headers.Authorization) {
    headers.Authorization = `Bearer ${state.authToken}`;
  }

  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(url, {
    ...options,
    headers,
  });

  const setCookies = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);

  for (const cookieStr of setCookies) {
    const firstPart = cookieStr.split(';')[0];
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx > 0) {
      const name = firstPart.slice(0, eqIdx).trim();
      const val = firstPart.slice(eqIdx + 1).trim();
      cookieJar.set(name, val);
    }
  }

  if (cookieJar.size > 0) {
    state.sessionCookie = Array.from(cookieJar.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
  }

  return res;
}

async function spoolFileToPrinter(filePath, job, overridePrinterId) {
  const route = resolvePrinterForJob(job, overridePrinterId);
  const printerId = route.printerId;
  const copies = Math.max(1, Math.min(500, Number(job.copies) || 1));
  const modeLabel = route.colorMode === 'color' ? 'Colour' : 'B&W';

  if (printerId === 'virtual') {
    await new Promise((r) => setTimeout(r, 750));
    return {
      driver: 'virtual',
      detail: `Simulated ${copies} copy/copies on [${modeLabel}] ${route.printerName}`,
      printer: route.printerName,
      colorMode: route.colorMode,
    };
  }

  if (process.platform === 'win32') {
    const safePrinter = printerId.replace(/["'`$]/g, '');
    await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Start-Process -FilePath '${filePath.replace(/'/g, "''")}' -Verb PrintTo -ArgumentList '${safePrinter.replace(/'/g, "''")}'`,
      ],
      { shell: false, timeout: 15000 },
    );
    return {
      driver: 'win32',
      detail: `Sent ${copies} copy/copies to [${modeLabel}] ${safePrinter}`,
      printer: safePrinter,
      colorMode: route.colorMode,
    };
  }

  const args = ['-d', printerId, '-n', String(copies)];
  if (job.side_mode === 'double') {
    args.push('-o', 'sides=two-sided-long-edge');
  } else {
    args.push('-o', 'sides=one-sided');
  }
  if (job.page_size === 'A3' || job.page_size === 'A4' || job.page_size === 'Legal') {
    args.push('-o', `media=${job.page_size}`);
  }
  if (route.colorMode === 'color') {
    args.push('-o', 'print-color-mode=color', '-o', 'ColorModel=RGB');
  } else {
    args.push('-o', 'print-color-mode=monochrome', '-o', 'ColorModel=Gray');
  }
  args.push('--', filePath);

  await execFileAsync('lp', args, { shell: false, timeout: 15000 });
  return {
    driver: 'cups',
    detail: `Spooled ${copies} copy/copies to [${modeLabel}] ${printerId}`,
    printer: printerId,
    colorMode: route.colorMode,
  };
}

async function claimAndPrintJob(job, overridePrinterId) {
  const shopId = state.selectedShopId;
  if (!shopId) throw new Error('No store selected');

  const route = resolvePrinterForJob(job, overridePrinterId);
  state.activePipeline = {
    jobNumber: job.job_number,
    fileName: job.file_name,
    stage: 'claiming',
    printerName: route.printerName,
    colorMode: route.colorMode,
  };

  const claimRes = await chittiFetch(
    `/api/seller/shops/${shopId}/print-jobs/${job.job_id}/claim`,
    { method: 'POST' },
  );

  if (claimRes.status === 409) {
    pushActivity('info', job.job_number, 'Already claimed by another station — skipped safely');
    state.activePipeline = null;
    return { skipped: true };
  }

  if (!claimRes.ok) {
    const errPayload = await claimRes.json().catch(() => ({}));
    throw new Error(errPayload.error || `Failed to lock job (${claimRes.status})`);
  }

  const claimData = await claimRes.json();
  const claimedJob = claimData.print_job || job;

  state.activePipeline = {
    jobNumber: claimedJob.job_number,
    fileName: claimedJob.file_name,
    stage: 'downloading',
    printerName: route.printerName,
    colorMode: route.colorMode,
  };

  const fileRes = await chittiFetch(
    `/api/seller/shops/${shopId}/print-jobs/${claimedJob.job_id}/file`,
  );
  if (!fileRes.ok) {
    throw new Error('Could not download print document');
  }
  const fileBuffer = Buffer.from(await fileRes.arrayBuffer());

  await fsp.mkdir(SPOOL_DIR, { recursive: true });
  const safeName = `${claimedJob.job_id}-${Date.now()}-${sanitizeFileName(claimedJob.file_name)}`;
  const targetPath = path.resolve(SPOOL_DIR, safeName);
  if (!targetPath.startsWith(SPOOL_DIR + path.sep)) {
    throw new Error('Invalid spool file path');
  }

  await fsp.writeFile(targetPath, fileBuffer);

  try {
    state.activePipeline = {
      jobNumber: claimedJob.job_number,
      fileName: claimedJob.file_name,
      stage: 'printing',
      printerName: route.printerName,
      colorMode: route.colorMode,
    };
    const spoolResult = await spoolFileToPrinter(targetPath, claimedJob, overridePrinterId);

    await chittiFetch(`/api/seller/shops/${shopId}/print-jobs/${claimedJob.job_id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'ready' }),
    });

    state.activePipeline = {
      jobNumber: claimedJob.job_number,
      fileName: claimedJob.file_name,
      stage: 'ready',
      printerName: route.printerName,
      colorMode: route.colorMode,
    };
    pushActivity('success', claimedJob.job_number, `${claimedJob.file_name} — ${spoolResult.detail}`);
    return { printed: true, detail: spoolResult.detail, printer: route.printerName, colorMode: route.colorMode };
  } finally {
    await fsp.unlink(targetPath).catch(() => {});
  }
}

async function fetchOrderCustomerFile(order, shopId) {
  const candidates = [];
  const info = order.file_info || pickOrderFileInfo(order);

  if (info?.printJobId) {
    candidates.push({ kind: 'chitti', path: `/api/seller/shops/${shopId}/print-jobs/${info.printJobId}/file`, fileName: info.fileName, mimeType: info.mimeType });
  }
  if (info?.url) {
    const u = info.url;
    if (u.startsWith('data:')) {
      const m = u.match(/^data:([^;]+);base64,(.+)$/);
      if (m) {
        return {
          buffer: Buffer.from(m[2], 'base64'),
          contentType: m[1],
          fileName: info.fileName || 'customer-file',
        };
      }
    } else if (u.startsWith('/')) {
      candidates.push({ kind: 'chitti', path: u, fileName: info.fileName, mimeType: info.mimeType });
    } else if (/^https?:\/\//i.test(u)) {
      if (u.startsWith(state.serverUrl)) {
        candidates.push({ kind: 'chitti', path: u.slice(state.serverUrl.length), fileName: info.fileName, mimeType: info.mimeType });
      } else {
        candidates.push({ kind: 'external', url: u, fileName: info.fileName, mimeType: info.mimeType });
      }
    }
  }
  if (info?.id) {
    candidates.push(
      { kind: 'chitti', path: `/api/seller/shops/${shopId}/orders/${order.order_id}/attachments/${info.id}/file`, fileName: info.fileName, mimeType: info.mimeType },
      { kind: 'chitti', path: `/api/seller/shops/${shopId}/orders/${order.order_id}/attachments/${info.id}`, fileName: info.fileName, mimeType: info.mimeType },
    );
  }

  // Probe standard ChittiDukan order attachment/file endpoints scoped to this order
  candidates.push(
    { kind: 'chitti', path: `/api/seller/shops/${shopId}/orders/${order.order_id}/file`, fileName: info?.fileName || order.file_name, mimeType: info?.mimeType || '' },
    { kind: 'chitti', path: `/api/seller/shops/${shopId}/orders/${order.order_id}/attachment`, fileName: info?.fileName || order.file_name, mimeType: info?.mimeType || '' },
    { kind: 'chitti', path: `/api/seller/shops/${shopId}/orders/${order.order_id}/document`, fileName: info?.fileName || order.file_name, mimeType: info?.mimeType || '' },
    { kind: 'chitti', path: `/api/seller/shops/${shopId}/orders/${order.order_id}/attachments`, fileName: info?.fileName || order.file_name, mimeType: info?.mimeType || '' },
    { kind: 'chitti', path: `/api/seller/shops/${shopId}/orders/${order.order_id}/files`, fileName: info?.fileName || order.file_name, mimeType: info?.mimeType || '' },
    { kind: 'chitti', path: `/api/seller/shops/${shopId}/orders/${order.order_id}/print-jobs`, fileName: info?.fileName || order.file_name, mimeType: info?.mimeType || '' },
  );

  for (const cand of candidates) {
    try {
      const res = cand.kind === 'external'
        ? await fetch(cand.url)
        : await chittiFetch(cand.path);
      if (!res.ok) continue;
      const contentType = String(res.headers.get('content-type') || cand.mimeType || 'application/octet-stream').toLowerCase();
      // Skip JSON error/metadata responses unless it points to a file or print job
      if (contentType.includes('application/json')) {
        const jsonData = await res.json().catch(() => null);
        const targetObj = Array.isArray(jsonData)
          ? { attachments: jsonData, print_jobs: jsonData }
          : (jsonData?.order || jsonData);
        const nestedInfo = pickOrderFileInfo(targetObj);
        const nestedPath = nestedInfo?.printJobId
          ? `/api/seller/shops/${shopId}/print-jobs/${nestedInfo.printJobId}/file`
          : nestedInfo?.url;
        if (nestedPath && nestedPath !== cand.path) {
          const nestedRes = nestedPath.startsWith('/')
            ? await chittiFetch(nestedPath)
            : (nestedPath.startsWith(state.serverUrl)
              ? await chittiFetch(nestedPath.slice(state.serverUrl.length))
              : await fetch(nestedPath));
          if (nestedRes.ok && !String(nestedRes.headers.get('content-type') || '').includes('application/json')) {
            const buf = Buffer.from(await nestedRes.arrayBuffer());
            if (buf.length > 0) {
              return {
                buffer: buf,
                contentType: nestedRes.headers.get('content-type') || nestedInfo.mimeType || 'application/octet-stream',
                fileName: nestedInfo.fileName || cand.fileName || 'customer-file',
              };
            }
          }
        }
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length === 0) continue;
      const disp = res.headers.get('content-disposition') || '';
      const dispMatch = disp.match(/filename\*?=(?:UTF-8'')?["']?([^"';]+)["']?/i);
      const resolvedName = dispMatch?.[1] ? decodeURIComponent(dispMatch[1]) : (cand.fileName || 'customer-file');
      return {
        buffer: buf,
        contentType,
        fileName: resolvedName,
      };
    } catch {
      // Try next candidate
    }
  }

  return null;
}

async function printOrderCustomerFile(order, overridePrinterId) {
  const shopId = state.selectedShopId;
  const route = resolvePrinterForJob(order, overridePrinterId);
  state.activePipeline = {
    jobNumber: order.job_number,
    fileName: order.file_name,
    stage: 'downloading',
    printerName: route.printerName,
    colorMode: route.colorMode,
  };

  const fileData = await fetchOrderCustomerFile(order, shopId);
  if (!fileData) {
    state.activePipeline = null;
    throw new Error('No customer-sent file found on this order');
  }

  await fsp.mkdir(SPOOL_DIR, { recursive: true });
  let fileName = sanitizeFileName(fileData.fileName || order.file_name);
  if (!path.extname(fileName)) {
    if (fileData.contentType.includes('pdf')) fileName += '.pdf';
    else if (fileData.contentType.includes('png')) fileName += '.png';
    else if (fileData.contentType.includes('jpeg') || fileData.contentType.includes('jpg')) fileName += '.jpg';
  }
  const safeName = `order-${order.order_id}-${Date.now()}-${fileName}`;
  const targetPath = path.resolve(SPOOL_DIR, safeName);
  if (!targetPath.startsWith(SPOOL_DIR + path.sep)) {
    throw new Error('Invalid spool file path');
  }

  await fsp.writeFile(targetPath, fileData.buffer);

  try {
    state.activePipeline = {
      jobNumber: order.job_number,
      fileName,
      stage: 'printing',
      printerName: route.printerName,
      colorMode: route.colorMode,
    };
    const spoolResult = await spoolFileToPrinter(targetPath, order, overridePrinterId);
    state.activePipeline = {
      jobNumber: order.job_number,
      fileName,
      stage: 'ready',
      printerName: route.printerName,
      colorMode: route.colorMode,
    };
    pushActivity('success', order.job_number, `${fileName} — ${spoolResult.detail}`);
    setTimeout(() => {
      if (state.activePipeline?.stage === 'ready') {
        state.activePipeline = null;
      }
    }, 2500);
    return { printed: true, detail: spoolResult.detail, printer: route.printerName, colorMode: route.colorMode };
  } finally {
    await fsp.unlink(targetPath).catch(() => {});
  }
}

async function enrichOrdersWithDetails(rawOrders, shopId) {
  const detailed = await Promise.all(
    rawOrders.slice(0, 25).map(async (ord) => {
      const oid = ord.order_id ?? ord.id ?? ord._id;
      if (!oid) return ord;
      try {
        const res = await chittiFetch(`/api/seller/shops/${shopId}/orders/${oid}`);
        if (!res.ok) return ord;
        const data = await res.json().catch(() => null);
        if (!data || typeof data !== 'object') return ord;
        const detailObj = data.order && typeof data.order === 'object' ? data.order : data;
        return {
          ...ord,
          ...detailObj,
          attachments: detailObj.attachments ?? data.attachments ?? ord.attachments,
          files: detailObj.files ?? data.files ?? ord.files,
          print_job: detailObj.print_job ?? data.print_job ?? ord.print_job,
          print_jobs: detailObj.print_jobs ?? data.print_jobs ?? ord.print_jobs,
        };
      } catch {
        return ord;
      }
    }),
  );
  return detailed.concat(rawOrders.slice(25));
}

async function fetchCombinedRecords(shopId) {
  const [dashOutcome, jobsOutcome, ordersOutcome] = await Promise.allSettled([
    chittiFetch(`/api/seller/shops/${shopId}/dashboard`),
    chittiFetch(`/api/seller/shops/${shopId}/print-jobs`),
    chittiFetch(`/api/seller/shops/${shopId}/orders`),
  ]);

  const dashRes = dashOutcome.status === 'fulfilled' ? dashOutcome.value : null;
  const jobsRes = jobsOutcome.status === 'fulfilled' ? jobsOutcome.value : null;
  const ordersRes = ordersOutcome.status === 'fulfilled' ? ordersOutcome.value : null;

  if (dashRes?.status === 401 || jobsRes?.status === 401 || ordersRes?.status === 401) {
    return { unauthorized: true };
  }

  let dashData = null;
  if (dashRes?.ok) {
    dashData = await dashRes.json().catch(() => null);
    if (dashData?.shop) {
      state.mode = dashData.shop.auto_print_enabled ? 'automate' : 'manual';
    }
  }

  let printJobs = [];
  let jobsError = null;
  if (jobsRes?.ok) {
    const data = await jobsRes.json().catch(() => ({}));
    printJobs = extractJobsList(data).map(normalizeJob);
  } else if (jobsRes) {
    const errData = await jobsRes.json().catch(() => ({}));
    jobsError = errData.error || errData.message || `HTTP ${jobsRes.status}`;
  } else if (jobsOutcome.status === 'rejected') {
    jobsError = jobsOutcome.reason instanceof Error ? jobsOutcome.reason.message : 'Failed to fetch print jobs';
  }
  if (printJobs.length === 0 && dashData) {
    printJobs = extractJobsList(dashData).map(normalizeJob);
  }

  let rawOrders = [];
  let ordersError = null;
  if (ordersRes?.ok) {
    const data = await ordersRes.json().catch(() => ({}));
    rawOrders = extractOrdersList(data);
  } else if (ordersRes) {
    const errData = await ordersRes.json().catch(() => ({}));
    ordersError = errData.error || errData.message || `HTTP ${ordersRes.status}`;
  } else if (ordersOutcome.status === 'rejected') {
    ordersError = ordersOutcome.reason instanceof Error ? ordersOutcome.reason.message : 'Failed to fetch orders';
  }
  if (dashData) {
    const dashOrders = extractOrdersList(dashData);
    const seenOrderIds = new Set(rawOrders.map((o) => String(o.order_id ?? o.id ?? o._id)));
    for (const o of dashOrders) {
      const oid = String(o.order_id ?? o.id ?? o._id);
      if (!seenOrderIds.has(oid)) {
        rawOrders.push(o);
        seenOrderIds.add(oid);
      }
    }
  }

  const enrichedRawOrders = rawOrders.length > 0 ? await enrichOrdersWithDetails(rawOrders, shopId) : [];
  const orders = enrichedRawOrders.map(normalizeOrder);

  const combined = [...state.localJobs, ...printJobs, ...orders];
  let errorMsg = null;
  if (combined.length === 0 && !jobsRes?.ok && !ordersRes?.ok && !dashRes?.ok) {
    errorMsg = ordersError || jobsError || 'Unable to load shop records';
  }

  return { unauthorized: false, records: combined, error: errorMsg };
}

async function syncFromChitti() {
  if (!state.connected || !state.selectedShopId) return;

  try {
    const shopId = state.selectedShopId;
    const result = await fetchCombinedRecords(shopId);

    if (result.unauthorized) {
      state.connected = false;
      state.lastError = 'Store session expired. Please sign in again.';
      return;
    }

    if (result.error) {
      state.lastError = result.error;
    } else {
      state.jobs = result.records;
      state.lastPollAt = new Date().toISOString();
      state.lastError = null;
    }

    if (state.mode === 'automate' && !autoProcessing) {
      const candidate = [...state.jobs]
        .reverse()
        .find((j) => {
          if (j.record_type === 'order') return false;
          if (j.status !== 'pending') return false;
          if (failedAutoJobIds.has(j.job_id)) return false;
          if (state.autoScope === 'paid_only' && j.payment_status !== 'paid') return false;
          return true;
        });

      if (candidate) {
        autoProcessing = true;
        try {
          await claimAndPrintJob(candidate);
          await refreshJobsOnly();
        } catch (err) {
          failedAutoJobIds.add(candidate.job_id);
          const msg = err instanceof Error ? err.message : 'Auto-print failed';
          state.lastError = msg;
          pushActivity('error', candidate.job_number, msg);
        } finally {
          autoProcessing = false;
          setTimeout(() => {
            if (state.activePipeline?.stage === 'ready') {
              state.activePipeline = null;
            }
          }, 3000);
        }
      }
    }
  } catch (err) {
    state.lastError = err instanceof Error ? err.message : 'Connection failed';
  }
}

async function refreshJobsOnly() {
  if (!state.connected || !state.selectedShopId) return;
  const result = await fetchCombinedRecords(state.selectedShopId);
  if (!result.unauthorized && !result.error) {
    state.jobs = result.records;
    state.lastPollAt = new Date().toISOString();
  }
}

function startPollingLoop() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    void syncFromChitti();
  }, POLL_INTERVAL_MS);
}

function addUniqueScanner(list, scanner) {
  const keyId = String(scanner?.id || '').trim().toLowerCase();
  const keyName = String(scanner?.name || '').trim().toLowerCase();
  if (!keyId && !keyName) return;
  const exists = list.some(
    (s) =>
      (keyId && String(s.id || '').trim().toLowerCase() === keyId) ||
      (keyName && String(s.name || '').trim().toLowerCase() === keyName),
  );
  if (!exists) {
    list.push(scanner);
  }
}

async function probeLanScanners() {
  const subnets = getLocalIpv4Subnets();
  const found = [];
  if (subnets.length === 0) {
    return { scanners: [], subnetsChecked: 0 };
  }

  const PORTS = [
    { port: 6566, proto: 'sane', label: 'SANE Network Scanner (6566)' },
    { port: 5357, proto: 'wsd', label: 'WSD / AirScan Host (5357)' },
  ];

  const targets = [];
  for (const sub of subnets) {
    for (let i = 1; i <= 254; i++) {
      const ip = `${sub.prefix}.${i}`;
      if (ip === sub.selfIp) continue;
      targets.push(ip);
    }
  }

  const BATCH_SIZE = 48;
  for (let i = 0; i < targets.length; i += BATCH_SIZE) {
    const batch = targets.slice(i, i + BATCH_SIZE);
    const checks = batch.map(async (ip) => {
      for (const p of PORTS) {
        const open = await checkTcpPort(ip, p.port, 180);
        if (open) {
          addUniqueScanner(found, {
            id: `${p.proto}://${ip}:${p.port}`,
            name: `Network Scanner (${ip})`,
            sourceLabel: p.label,
            kind: 'os',
          });
          break;
        }
      }
    });
    await Promise.all(checks);
  }

  return { scanners: found, subnetsChecked: subnets.length };
}

async function scanSystemScanners() {
  const scanners = [];
  const methodsTried = [];
  const platform = process.platform;
  const scannerKeywordRegex = /\b(scan|scanner|mfp|all-in-one|deskjet|laserjet|officejet|ecotank|pixma|maxify|workcentre|versalink|imagerunner|dcp-|mfc-|fujitsu|scansnap|kodak|plustek|xerox|epson|canon|brother|ricoh|kyocera|pantum)\b/i;

  if (platform === 'win32') {
    // 1. Windows WIA COM DeviceManager
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "$dm = New-Object -ComObject WIA.DeviceManager; $dm.DeviceInfos | Where-Object { $_.Type -eq 1 } | ForEach-Object { [PSCustomObject]@{ Id = $_.DeviceID; Name = $_.Properties.Item('Name').Value } } | ConvertTo-Json -Compress",
        ],
        { shell: false, timeout: 6000 },
      );
      const raw = String(stdout || '').trim();
      let count = 0;
      if (raw) {
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of list) {
          const id = String(item?.Id || '').trim();
          const name = String(item?.Name || id || '').trim();
          if (!name) continue;
          addUniqueScanner(scanners, { id: id || name, name, sourceLabel: 'Windows WIA Scanner', kind: 'os' });
          count++;
        }
      }
      methodsTried.push({ name: 'Windows WIA', status: count > 0 ? 'found' : 'none', count });
    } catch {
      methodsTried.push({ name: 'Windows WIA', status: 'unavailable', count: 0 });
    }

    // 2. Windows PnP Image Class (USB/network scanners even before WIA queue)
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-PnpDevice -Class Image -Status OK | Select-Object FriendlyName,InstanceId | ConvertTo-Json -Compress',
        ],
        { shell: false, timeout: 5500 },
      );
      const raw = String(stdout || '').trim();
      let count = 0;
      if (raw) {
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of list) {
          const name = String(item?.FriendlyName || '').trim();
          if (!name) continue;
          addUniqueScanner(scanners, {
            id: String(item?.InstanceId || name).trim(),
            name,
            sourceLabel: 'Windows PnP Image',
            kind: 'os',
          });
          count++;
        }
      }
      methodsTried.push({ name: 'PnP Image Class', status: count > 0 ? 'found' : 'none', count });
    } catch {
      methodsTried.push({ name: 'PnP Image Class', status: 'unavailable', count: 0 });
    }

    // 3. Windows CIM Win32_PnPEntity fallback
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "Get-CimInstance Win32_PnPEntity | Where-Object { $_.PNPClass -eq 'Image' -or $_.Name -match 'Scanner|Scan|MFP' } | Select-Object Name,DeviceID | ConvertTo-Json -Compress",
        ],
        { shell: false, timeout: 5500 },
      );
      const raw = String(stdout || '').trim();
      let count = 0;
      if (raw) {
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of list) {
          const name = String(item?.Name || '').trim();
          if (!name) continue;
          addUniqueScanner(scanners, {
            id: String(item?.DeviceID || name).trim(),
            name,
            sourceLabel: 'Windows WMI/CIM',
            kind: 'os',
          });
          count++;
        }
      }
      methodsTried.push({ name: 'CIM Win32_PnPEntity', status: count > 0 ? 'found' : 'none', count });
    } catch {
      methodsTried.push({ name: 'CIM Win32_PnPEntity', status: 'unavailable', count: 0 });
    }

    // 4. Windows USB/MFP keyword devices
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-PnpDevice -Class USB -Status OK | Select-Object FriendlyName,InstanceId | ConvertTo-Json -Compress',
        ],
        { shell: false, timeout: 5000 },
      );
      const raw = String(stdout || '').trim();
      let count = 0;
      if (raw) {
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of list) {
          const name = String(item?.FriendlyName || '').trim();
          if (!name || !scannerKeywordRegex.test(name)) continue;
          addUniqueScanner(scanners, {
            id: String(item?.InstanceId || name).trim(),
            name,
            sourceLabel: 'Windows USB Scanner/MFP',
            kind: 'os',
          });
          count++;
        }
      }
      methodsTried.push({ name: 'PnP USB Devices', status: count > 0 ? 'found' : 'none', count });
    } catch {
      methodsTried.push({ name: 'PnP USB Devices', status: 'unavailable', count: 0 });
    }
  } else {
    // 1. SANE scanimage -L (Linux / macOS)
    try {
      const { stdout } = await execFileAsync('scanimage', ['-L'], {
        shell: false,
        timeout: 6000,
      });
      let count = 0;
      for (const line of String(stdout || '').split(/\r?\n/)) {
        const m = line.match(/device\s+`([^']+)'\s+is\s+a\s+(.+)$/i);
        if (m && m[1]) {
          addUniqueScanner(scanners, {
            id: m[1].trim(),
            name: String(m[2] || m[1]).trim(),
            sourceLabel: 'SANE (scanimage)',
            kind: 'os',
          });
          count++;
        }
      }
      methodsTried.push({ name: 'SANE (scanimage -L)', status: count > 0 ? 'found' : 'none', count });
    } catch {
      methodsTried.push({ name: 'SANE (scanimage -L)', status: 'unavailable', count: 0 });
    }

    // 2. sane-airscan (eSCL / AirScan / WSD Wi-Fi scanners)
    try {
      const { stdout } = await execFileAsync('airscan-discover', [], {
        shell: false,
        timeout: 4500,
      });
      let count = 0;
      for (const line of String(stdout || '').split(/\r?\n/)) {
        const m = line.match(/^\s*([^=]+?)\s*=\s*(.+)$/);
        if (m && m[1] && m[2]) {
          addUniqueScanner(scanners, {
            id: m[2].trim(),
            name: m[1].trim(),
            sourceLabel: 'AirScan / eSCL / WSD',
            kind: 'os',
          });
          count++;
        }
      }
      methodsTried.push({ name: 'AirScan (airscan-discover)', status: count > 0 ? 'found' : 'none', count });
    } catch {
      methodsTried.push({ name: 'AirScan (airscan-discover)', status: 'unavailable', count: 0 });
    }

    // 3. mDNS / Bonjour eSCL via ippfind (_uscan._tcp & _uscans._tcp)
    try {
      let count = 0;
      for (const svc of ['_uscan._tcp', '_uscans._tcp']) {
        const { stdout } = await execFileAsync('ippfind', [svc], {
          shell: false,
          timeout: 3000,
        }).catch(() => ({ stdout: '' }));
        for (const line of String(stdout || '').split(/\r?\n/)) {
          const uri = line.trim();
          if (!/^https?:\/\//i.test(uri) && !/^ipps?:\/\//i.test(uri)) continue;
          const host = uri.replace(/^[a-z]+:\/\//i, '').split(/[/:]/)[0] || uri;
          addUniqueScanner(scanners, {
            id: uri,
            name: `eSCL / AirScan (${host})`,
            sourceLabel: `mDNS (${svc})`,
            kind: 'os',
          });
          count++;
        }
      }
      methodsTried.push({ name: 'mDNS AirScan (ippfind)', status: count > 0 ? 'found' : 'none', count });
    } catch {
      methodsTried.push({ name: 'mDNS AirScan (ippfind)', status: 'unavailable', count: 0 });
    }

    // 4. avahi-browse eSCL scanners
    try {
      const { stdout } = await execFileAsync('avahi-browse', ['-rt', '_uscan._tcp'], {
        shell: false,
        timeout: 3500,
      });
      let count = 0;
      for (const line of String(stdout || '').split(/\r?\n/)) {
        if (!/^=\s+/.test(line)) continue;
        const parts = line.split(/\s+/);
        const name = parts.slice(3, -1).join(' ').trim();
        if (!name) continue;
        addUniqueScanner(scanners, {
          id: `avahi:${name.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}`,
          name,
          sourceLabel: 'Avahi / mDNS (_uscan._tcp)',
          kind: 'os',
        });
        count++;
      }
      methodsTried.push({ name: 'Avahi (_uscan._tcp)', status: count > 0 ? 'found' : 'none', count });
    } catch {
      methodsTried.push({ name: 'Avahi (_uscan._tcp)', status: 'unavailable', count: 0 });
    }

    // 5. macOS system_profiler (USB + MFP printers with scan capability)
    if (platform === 'darwin') {
      try {
        const { stdout } = await execFileAsync('system_profiler', ['SPUSBDataType', '-json'], {
          shell: false,
          timeout: 5000,
        });
        const text = String(stdout || '');
        const foundNames = [];
        for (const match of text.matchAll(/"_name"\s*:\s*"([^"]+)"/gi)) {
          const val = match[1];
          if (val && scannerKeywordRegex.test(val) && !foundNames.includes(val)) {
            foundNames.push(val);
          }
        }
        for (const name of foundNames) {
          addUniqueScanner(scanners, {
            id: `usb-scanner:${name.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}`,
            name,
            sourceLabel: 'macOS USB Scanner/MFP',
            kind: 'os',
          });
        }
        methodsTried.push({ name: 'macOS USB Data', status: foundNames.length > 0 ? 'found' : 'none', count: foundNames.length });
      } catch {
        methodsTried.push({ name: 'macOS USB Data', status: 'unavailable', count: 0 });
      }
    }

    // 6. Linux USB scanner device nodes (/dev/usb/scanner*)
    if (platform === 'linux') {
      let devCount = 0;
      for (const dir of ['/dev/usb', '/dev']) {
        try {
          const entries = await fsp.readdir(dir);
          for (const entry of entries) {
            if (!/^scanner\d*$/i.test(entry)) continue;
            const fullPath = path.join(dir, entry);
            addUniqueScanner(scanners, {
              id: fullPath,
              name: `Direct USB Scanner (${fullPath})`,
              sourceLabel: 'USB Device Node',
              kind: 'os',
            });
            devCount++;
          }
        } catch {
          // directory does not exist
        }
      }
      methodsTried.push({ name: 'USB Nodes (/dev/usb/scanner*)', status: devCount > 0 ? 'found' : 'none', count: devCount });

      // 7. Linux lsusb scanner/MFP detection
      try {
        const { stdout } = await execFileAsync('lsusb', [], {
          shell: false,
          timeout: 3000,
        });
        let usbCount = 0;
        for (const line of String(stdout || '').split(/\r?\n/)) {
          if (!scannerKeywordRegex.test(line)) continue;
          const desc = line.replace(/^Bus\s+\d+\s+Device\s+\d+:\s+ID\s+\S+\s*/i, '').trim();
          const usbIdMatch = line.match(/ID\s+([0-9a-f:]+)/i);
          const id = usbIdMatch ? `usb:${usbIdMatch[1]}` : desc;
          addUniqueScanner(scanners, {
            id,
            name: desc || 'USB Scanner Device',
            sourceLabel: 'USB Bus (lsusb)',
            kind: 'os',
          });
          usbCount++;
        }
        methodsTried.push({ name: 'USB Bus (lsusb)', status: usbCount > 0 ? 'found' : 'none', count: usbCount });
      } catch {
        methodsTried.push({ name: 'USB Bus (lsusb)', status: 'unavailable', count: 0 });
      }
    }
  }

  // 8. Cross-platform LAN TCP probe (6566 SANE net, 5357 WSD)
  try {
    const lan = await probeLanScanners();
    for (const s of lan.scanners) {
      addUniqueScanner(scanners, s);
    }
    methodsTried.push({
      name: 'LAN Scan (6566/5357)',
      status: lan.scanners.length > 0 ? 'found' : 'none',
      count: lan.scanners.length,
      detail: lan.subnetsChecked === 0 ? 'no LAN subnet' : `${lan.subnetsChecked} subnet(s)`,
    });
  } catch {
    methodsTried.push({ name: 'LAN Scan (6566/5357)', status: 'unavailable', count: 0 });
  }

  const anyAvailable = methodsTried.some((m) => m.status !== 'unavailable');
  const status = scanners.length > 0 ? 'ok' : anyAvailable ? 'none_found' : 'unavailable';
  const message =
    scanners.length > 0
      ? `Found ${scanners.length} scanner machine(s) across system and network checks.`
      : status === 'unavailable'
        ? 'No scanner service (SANE / WIA / AirScan) is available on the host running this server. You can import a scanned image or PDF below, or run Smart Print Station locally on your shop PC.'
        : 'No connected scanning machines were detected on this machine.';

  state.scanners = scanners;
  state.lastScannerScan = {
    platform,
    methodsTried,
    status,
    message,
    count: scanners.length,
    checkedAt: new Date().toISOString(),
  };

  return { scanners, platform, methodsTried, status, message };
}

async function captureFromScanner({ deviceId, colorMode = 'color', copies = 1, sideMode = 'single', pageSize = 'A4', printNow = false, targetPrinterId = '' }) {
  if (process.platform === 'win32') {
    throw new Error('Direct WIA capture is supported via Windows Scan or importing the saved scan file. Please scan using your scanner app into the Auto-Load Folder or import the scanned file here.');
  }

  await fsp.mkdir(UPLOADS_DIR, { recursive: true });
  const fileName = `Scan_${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
  const targetFilePath = path.resolve(UPLOADS_DIR, `scanner-${Date.now()}-${fileName}`);
  const modeArg = colorMode === 'color' ? 'Color' : 'Gray';
  const args = ['--format=png', `--mode=${modeArg}`, `--output-file=${targetFilePath}`];
  if (deviceId) {
    args.unshift(`--device-name=${deviceId}`);
  }

  await execFileAsync('scanimage', args, { shell: false, timeout: 45000 });
  const stat = await fsp.stat(targetFilePath);
  const newJob = {
    record_type: 'local',
    source: 'scanner',
    job_id: `scanner-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
    job_number: `SCN-${String(Date.now()).slice(-4)}`,
    file_name: fileName,
    file_size: stat.size,
    file_path: targetFilePath,
    mime_type: 'image/png',
    copies: Math.max(1, Number(copies) || 1),
    color_mode: colorMode === 'color' ? 'color' : 'bw',
    side_mode: sideMode === 'double' ? 'double' : 'single',
    page_size: pageSize || 'A4',
    status: 'pending',
    created_at: new Date().toISOString(),
    customer_name: 'Scanning Machine',
    customer_phone: '',
    payment_amount: 0,
    payment_status: 'unpaid',
    payment_method: 'cash',
    notes: deviceId ? `Scanned from ${deviceId}` : 'Scanned from connected scanner',
  };

  state.localJobs.unshift(newJob);
  await persistLocalJobs();
  if (state.connected && state.selectedShopId) {
    state.jobs.unshift(newJob);
  }
  pushActivity('info', newJob.job_number, `Scanned document captured: ${fileName}`);

  if (printNow) {
    const spoolResult = await spoolFileToPrinter(targetFilePath, newJob, targetPrinterId || undefined);
    newJob.status = 'ready';
    await persistLocalJobs();
    pushActivity('success', newJob.job_number, `${newJob.file_name} — ${spoolResult.detail}`);
  }

  return newJob;
}

async function scanWatchFolder(force = false) {
  if (watchScanning) return { ok: true, importedCount: 0, skipped: true };
  const cfg = state.watchFolder;
  const dirPath = String(cfg.dirPath || '').trim();
  if ((!cfg.enabled && !force) || !dirPath) {
    return { ok: true, importedCount: 0, message: dirPath ? 'Watch folder is disabled' : 'No folder path configured' };
  }

  watchScanning = true;
  let importedCount = 0;
  try {
    const resolvedDir = path.resolve(dirPath);
    const stat = await fsp.stat(resolvedDir);
    if (!stat.isDirectory()) {
      cfg.lastError = 'Configured path is not a folder.';
      cfg.lastScanAt = new Date().toISOString();
      return { ok: false, importedCount: 0, error: cfg.lastError };
    }

    const entries = await fsp.readdir(resolvedDir, { withFileTypes: true });
    const imported = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!WATCH_EXTENSIONS.has(ext)) continue;

      const srcPath = path.join(resolvedDir, entry.name);
      let fileStat;
      try {
        fileStat = await fsp.stat(srcPath);
      } catch {
        continue;
      }
      if (!fileStat.isFile() || fileStat.size === 0) continue;

      const fingerprint = `${fileStat.size}:${Math.floor(fileStat.mtimeMs)}`;
      const fileTimeMs =
        Number.isFinite(fileStat.mtimeMs) && fileStat.mtimeMs > 0
          ? fileStat.mtimeMs
          : (Number.isFinite(fileStat.birthtimeMs) && fileStat.birthtimeMs > 0 ? fileStat.birthtimeMs : Date.now());
      const fileCreatedAt = new Date(fileTimeMs).toISOString();
      const seenKey = srcPath;
      if (state.seenWatchFiles[seenKey] === fingerprint) {
        // Keep already-imported watch_folder jobs aligned with the real file date
        const existingJob = state.localJobs.find(
          (j) =>
            j &&
            j.source === 'watch_folder' &&
            (j.source_file_path === srcPath ||
              (j.file_name === entry.name && Number(j.file_size) === Number(fileStat.size))),
        );
        if (existingJob && existingJob.created_at !== fileCreatedAt) {
          existingJob.created_at = fileCreatedAt;
          existingJob.source_file_path = srcPath;
          const mirrored = state.jobs.find((j) => j.job_id === existingJob.job_id);
          if (mirrored) {
            mirrored.created_at = fileCreatedAt;
            mirrored.source_file_path = srcPath;
          }
          importedCount += 0; // no new import, mark dirty below
          cfg._datesBackfilled = true;
        }
        continue;
      }

      await fsp.mkdir(UPLOADS_DIR, { recursive: true });
      const safeName = `watch-${Date.now()}-${sanitizeFileName(entry.name)}`;
      const targetFilePath = path.resolve(UPLOADS_DIR, safeName);
      await fsp.copyFile(srcPath, targetFilePath);

      const newJob = {
        record_type: 'local',
        source: 'watch_folder',
        source_file_path: srcPath,
        job_id: `watch-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
        job_number: `DIR-${String(Date.now()).slice(-4)}`,
        file_name: entry.name,
        file_size: fileStat.size,
        file_path: targetFilePath,
        mime_type: WATCH_MIME_BY_EXT[ext] || 'application/octet-stream',
        copies: Math.max(1, Number(cfg.copies) || 1),
        color_mode: cfg.colorMode === 'color' ? 'color' : 'bw',
        side_mode: cfg.sideMode === 'double' ? 'double' : 'single',
        page_size: 'A4',
        status: 'pending',
        created_at: fileCreatedAt,
        imported_at: new Date().toISOString(),
        customer_name: 'Auto-Load Folder',
        customer_phone: '',
        payment_amount: 0,
        payment_status: 'unpaid',
        payment_method: 'cash',
        notes: `Auto-loaded from ${resolvedDir}`,
      };

      state.seenWatchFiles[seenKey] = fingerprint;
      state.localJobs.unshift(newJob);
      if (state.connected && state.selectedShopId) {
        state.jobs.unshift(newJob);
      }
      pushActivity('info', newJob.job_number, `Auto-loaded from folder: ${entry.name}`);

      if (cfg.autoPrint) {
        try {
          const spoolResult = await spoolFileToPrinter(targetFilePath, newJob);
          newJob.status = 'ready';
          pushActivity('success', newJob.job_number, `${newJob.file_name} — ${spoolResult.detail}`);
        } catch (printErr) {
          pushActivity('error', newJob.job_number, `Auto-print failed: ${printErr instanceof Error ? printErr.message : String(printErr)}`);
        }
      }

      imported.push(newJob.job_id);
      importedCount += 1;
    }

    const datesBackfilled = Boolean(cfg._datesBackfilled);
    delete cfg._datesBackfilled;
    cfg.lastScanAt = new Date().toISOString();
    cfg.lastImportedCount = importedCount;
    cfg.lastError = null;
    if (importedCount > 0 || datesBackfilled) {
      await persistLocalJobs();
      await persistSourcesConfig();
    }
    return { ok: true, importedCount, imported };
  } catch (err) {
    cfg.lastError = err instanceof Error ? err.message : 'Could not read watched folder';
    cfg.lastScanAt = new Date().toISOString();
    return { ok: false, importedCount: 0, error: cfg.lastError };
  } finally {
    watchScanning = false;
  }
}

let fsFolderWatcher = null;
let fsWatchDebounceTimer = null;

function restartWatchFolderWatcher() {
  if (fsFolderWatcher) {
    try {
      fsFolderWatcher.close();
    } catch {
      // ignore close errors
    }
    fsFolderWatcher = null;
  }
  const dirPath = String(state.watchFolder.dirPath || '').trim();
  if (!state.watchFolder.enabled || !dirPath) return;
  try {
    const resolvedDir = path.resolve(dirPath);
    if (!fs.existsSync(resolvedDir)) return;
    fsFolderWatcher = fs.watch(resolvedDir, () => {
      if (fsWatchDebounceTimer) clearTimeout(fsWatchDebounceTimer);
      fsWatchDebounceTimer = setTimeout(() => {
        void scanWatchFolder(false);
      }, 350);
    });
    fsFolderWatcher.on('error', () => {
      // Fallback interval loop still scans automatically
    });
  } catch {
    // Fallback interval loop still scans automatically
  }
}

function startWatchFolderLoop() {
  if (watchFolderTimer) clearInterval(watchFolderTimer);
  restartWatchFolderWatcher();
  if (state.watchFolder.enabled && state.watchFolder.dirPath) {
    void scanWatchFolder(false);
  }
  watchFolderTimer = setInterval(() => {
    if (state.watchFolder.enabled && state.watchFolder.dirPath) {
      void scanWatchFolder(false);
    }
  }, 2500);
}

let schedulerTimer = null;
let schedulerRunning = false;

function normalizeScheduleRepeat(val) {
  const r = String(val || 'none').trim().toLowerCase();
  if (r === 'daily' || r === 'weekdays' || r === 'weekly') return r;
  return 'none';
}

function computeNextScheduleIso(currentIso, repeat) {
  const base = new Date(currentIso || Date.now());
  if (Number.isNaN(base.getTime())) return null;
  const next = new Date(base.getTime());
  const now = Date.now();
  do {
    if (repeat === 'daily') {
      next.setDate(next.getDate() + 1);
    } else if (repeat === 'weekdays') {
      do {
        next.setDate(next.getDate() + 1);
      } while (next.getDay() === 0 || next.getDay() === 6);
    } else if (repeat === 'weekly') {
      next.setDate(next.getDate() + 7);
    } else {
      return null;
    }
  } while (next.getTime() <= now);
  return next.toISOString();
}

async function runScheduledPrints() {
  if (schedulerRunning) return;
  schedulerRunning = true;
  try {
    const now = Date.now();
    const candidates = [];
    const seen = new Set();
    for (const j of [...state.localJobs, ...state.jobs]) {
      const id = String(j?.job_id ?? '');
      if (!id || seen.has(id)) continue;
      seen.add(id);
      if (String(j.status || '').toLowerCase() !== 'scheduled') continue;
      if (!j.scheduled_at) continue;
      const dueAt = new Date(j.scheduled_at).getTime();
      if (!Number.isNaN(dueAt) && dueAt <= now) {
        candidates.push(j);
      }
    }

    let changedLocal = false;
    for (const job of candidates) {
      try {
        let detail = '';
        if (job.record_type === 'local') {
          if (!job.file_path || !fs.existsSync(job.file_path)) {
            throw new Error('Scheduled file is missing on disk');
          }
          const spoolRes = await spoolFileToPrinter(job.file_path, job, job.target_printer_id || undefined);
          detail = spoolRes.detail;
        } else if (job.record_type === 'order') {
          const orderRes = await printOrderCustomerFile(job, job.target_printer_id || undefined);
          detail = orderRes.detail;
        } else {
          const printRes = await claimAndPrintJob(job, job.target_printer_id || undefined);
          detail = printRes.detail || 'Printed scheduled job';
        }

        const repeat = normalizeScheduleRepeat(job.schedule_repeat);
        const printedAt = new Date().toISOString();
        if (repeat !== 'none') {
          const nextIso = computeNextScheduleIso(job.scheduled_at, repeat);
          job.scheduled_at = nextIso;
          job.status = nextIso ? 'scheduled' : 'ready';
          job.last_printed_at = printedAt;
          pushActivity('success', job.job_number, `Scheduled print (${repeat}) executed: ${detail}. Next run: ${nextIso ? new Date(nextIso).toLocaleString('en-IN') : 'done'}`);
        } else {
          job.status = 'ready';
          job.last_printed_at = printedAt;
          pushActivity('success', job.job_number, `Scheduled print executed: ${detail}`);
        }

        const localIdx = state.localJobs.findIndex((x) => String(x.job_id) === String(job.job_id));
        if (localIdx >= 0) {
          state.localJobs[localIdx].status = job.status;
          state.localJobs[localIdx].scheduled_at = job.scheduled_at;
          state.localJobs[localIdx].last_printed_at = printedAt;
          changedLocal = true;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Scheduled print failed';
        pushActivity('error', job.job_number || 'SCHED', `Scheduled print failed: ${msg}`);
        // Prevent hammering a failing scheduled job every 10 seconds
        job.status = 'pending';
        job.schedule_error = msg;
        const localIdx = state.localJobs.findIndex((x) => String(x.job_id) === String(job.job_id));
        if (localIdx >= 0) {
          state.localJobs[localIdx].status = 'pending';
          state.localJobs[localIdx].schedule_error = msg;
          changedLocal = true;
        }
      }
    }

    if (changedLocal) {
      await persistLocalJobs();
    }
  } finally {
    schedulerRunning = false;
  }
}

function startSchedulerLoop() {
  if (schedulerTimer) clearInterval(schedulerTimer);
  void runScheduledPrints();
  schedulerTimer = setInterval(() => {
    void runScheduledPrints();
  }, 10000);
}

async function handleApiRequest(req, res, pathname) {
  if (req.method === 'GET' && pathname === '/api/state') {
    if (state.watchFolder.enabled && state.watchFolder.dirPath) {
      await scanWatchFolder(false);
    }
    const allJobs = state.connected && state.selectedShopId
      ? state.jobs
      : state.localJobs;

    sendJson(res, 200, {
      connected: state.connected,
      serverUrl: state.serverUrl,
      user: state.user,
      shops: state.shops,
      selectedShopId: state.selectedShopId,
      whatsappNumber: state.whatsappNumber,
      mode: state.mode,
      autoScope: state.autoScope,
      selectedPrinter: state.selectedPrinter,
      selectedPrinterBw: state.selectedPrinterBw,
      selectedPrinterColor: state.selectedPrinterColor,
      printers: state.printers,
      lastPrinterScan: state.lastPrinterScan,
      whatsappWebhook: {
        configured: Boolean(process.env.WHATSAPP_VERIFY_TOKEN && process.env.WHATSAPP_ACCESS_TOKEN),
        verifyTokenSet: Boolean(process.env.WHATSAPP_VERIFY_TOKEN),
        accessTokenSet: Boolean(process.env.WHATSAPP_ACCESS_TOKEN),
        autoPrint: String(process.env.WHATSAPP_AUTO_PRINT || '').toLowerCase() === 'true',
        webhookPath: '/api/whatsapp/webhook',
        incomingPath: '/api/whatsapp/incoming',
      },
      watchFolder: {
        ...state.watchFolder,
        trackedCount: Object.keys(state.seenWatchFiles || {}).length,
      },
      scanners: state.scanners,
      lastScannerScan: state.lastScannerScan,
      jobs: attachPrinterRouting(allJobs),
      activePipeline: state.activePipeline,
      recentActivity: state.recentActivity,
      lastPollAt: state.lastPollAt,
      lastError: state.lastError,
    });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/whatsapp/webhook') {
    const parsed = new URL(req.url, `http://${HOST}:${PORT}`);
    const mode = parsed.searchParams.get('hub.mode');
    const token = parsed.searchParams.get('hub.verify_token');
    const challenge = parsed.searchParams.get('hub.challenge');
    const expectedToken = String(process.env.WHATSAPP_VERIFY_TOKEN || '').trim();

    if (mode === 'subscribe') {
      if (!expectedToken) {
        sendJson(res, 503, { error: 'WHATSAPP_VERIFY_TOKEN is not configured on this server.' });
        return;
      }
      if (token !== expectedToken) {
        sendJson(res, 403, { error: 'Invalid webhook verify token.' });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(challenge || '');
      return;
    }

    sendJson(res, 200, {
      ok: true,
      webhook: 'whatsapp-business-cloud-api',
      configured: Boolean(expectedToken && process.env.WHATSAPP_ACCESS_TOKEN),
      verifyTokenSet: Boolean(expectedToken),
      accessTokenSet: Boolean(process.env.WHATSAPP_ACCESS_TOKEN),
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/whatsapp/webhook') {
    const body = await readJsonBody(req).catch(() => ({}));
    const accessToken = String(process.env.WHATSAPP_ACCESS_TOKEN || '').trim();
    const graphVersion = String(process.env.WHATSAPP_GRAPH_VERSION || 'v21.0').trim();
    const autoPrintEnabled =
      String(process.env.WHATSAPP_AUTO_PRINT || '').toLowerCase() === 'true' && state.mode === 'automate';

    const created = [];
    const skipped = [];
    const entries = Array.isArray(body?.entry) ? body.entry : [];

    for (const entry of entries) {
      const changes = Array.isArray(entry?.changes) ? entry.changes : [];
      for (const change of changes) {
        const value = change?.value || {};
        const contacts = Array.isArray(value?.contacts) ? value.contacts : [];
        const contactMap = new Map();
        for (const c of contacts) {
          if (c?.wa_id) {
            contactMap.set(String(c.wa_id), String(c?.profile?.name || '').trim());
          }
        }

        const messages = Array.isArray(value?.messages) ? value.messages : [];
        for (const msg of messages) {
          const msgId = String(msg?.id || '').trim();
          const msgType = String(msg?.type || '').toLowerCase();
          if (msgType !== 'image' && msgType !== 'document') {
            skipped.push({ id: msgId, reason: `ignored_type:${msgType}` });
            continue;
          }

          if (msgId && state.localJobs.some((j) => j.whatsapp_message_id === msgId)) {
            skipped.push({ id: msgId, reason: 'duplicate' });
            continue;
          }

          const mediaObj = msgType === 'image' ? msg.image : msg.document;
          const mediaId = String(mediaObj?.id || '').trim();
          if (!mediaId) {
            skipped.push({ id: msgId, reason: 'missing_media_id' });
            continue;
          }

          if (!accessToken) {
            pushActivity('error', 'WHATSAPP', 'Incoming WhatsApp file received, but WHATSAPP_ACCESS_TOKEN is not set on server.');
            skipped.push({ id: msgId, reason: 'access_token_missing' });
            continue;
          }

          try {
            const metaRes = await fetch(`https://graph.facebook.com/${encodeURIComponent(graphVersion)}/${encodeURIComponent(mediaId)}`, {
              headers: { Authorization: `Bearer ${accessToken}` },
            });
            if (!metaRes.ok) {
              throw new Error(`Meta Graph media lookup failed (HTTP ${metaRes.status})`);
            }
            const mediaMeta = await metaRes.json();
            const mediaUrl = String(mediaMeta?.url || '').trim();
            if (!mediaUrl) {
              throw new Error('Meta Graph response missing media URL');
            }

            const fileRes = await fetch(mediaUrl, {
              headers: { Authorization: `Bearer ${accessToken}` },
            });
            if (!fileRes.ok) {
              throw new Error(`WhatsApp media download failed (HTTP ${fileRes.status})`);
            }
            const fileBuffer = Buffer.from(await fileRes.arrayBuffer());
            const mimeType = String(mediaObj?.mime_type || mediaMeta?.mime_type || fileRes.headers.get('content-type') || 'application/octet-stream').trim();

            const ext = mimeType.includes('pdf')
              ? '.pdf'
              : mimeType.includes('png')
                ? '.png'
                : mimeType.includes('webp')
                  ? '.webp'
                  : mimeType.includes('jpeg') || mimeType.includes('jpg')
                    ? '.jpg'
                    : '';
            const rawFileName =
              String(mediaObj?.filename || '').trim() ||
              `WhatsApp_${msgType}_${Date.now()}${ext || '.bin'}`;

            await fsp.mkdir(UPLOADS_DIR, { recursive: true });
            const safeName = `whatsapp-${Date.now()}-${sanitizeFileName(rawFileName)}`;
            const targetFilePath = path.resolve(UPLOADS_DIR, safeName);
            await fsp.writeFile(targetFilePath, fileBuffer);

            const caption = String(mediaObj?.caption || '').trim();
            let copies = 1;
            if (caption) {
              const copyMatch = caption.match(/(\d+)\s*(?:copies|copy|print|prints|x)/i);
              if (copyMatch) copies = Math.max(1, Math.min(1000, Number(copyMatch[1]) || 1));
            }
            const colorMode = /colo[u]?r/i.test(caption) || /colo[u]?r/i.test(rawFileName) ? 'color' : 'bw';
            const sideMode = /(double|both\s*sides?|back\s*to\s*back|duplex)/i.test(caption) ? 'double' : 'single';
            const pageSize = /\blegal\b/i.test(caption)
              ? 'Legal'
              : /\ba3\b/i.test(caption)
                ? 'A3'
                : /\bpassport\b/i.test(caption)
                  ? 'Passport'
                  : 'A4';

            const fromPhone = String(msg?.from || '').trim();
            const customerName = contactMap.get(fromPhone) || 'WhatsApp Customer';

            const newJob = {
              record_type: 'local',
              source: 'whatsapp',
              whatsapp_message_id: msgId || undefined,
              job_id: `whatsapp-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
              job_number: `WA-${String(Date.now()).slice(-4)}`,
              file_name: rawFileName,
              file_size: fileBuffer.length,
              file_path: targetFilePath,
              mime_type: mimeType,
              copies,
              color_mode: colorMode,
              side_mode: sideMode,
              page_size: pageSize,
              status: 'pending',
              created_at: new Date().toISOString(),
              customer_name: customerName,
              customer_phone: fromPhone,
              payment_amount: 0,
              payment_status: 'unpaid',
              payment_method: 'cash',
              notes: caption || 'Received via WhatsApp Business Cloud API',
            };

            state.localJobs.unshift(newJob);
            await persistLocalJobs();
            if (state.connected && state.selectedShopId) {
              state.jobs.unshift(newJob);
            }
            pushActivity('info', newJob.job_number, `Auto-received from WhatsApp (${customerName}): ${rawFileName}`);

            if (autoPrintEnabled) {
              try {
                await spoolFileToPrinter(targetFilePath, newJob);
                newJob.status = 'ready';
                await persistLocalJobs();
                pushActivity('info', newJob.job_number, `Auto-printed WhatsApp file: ${rawFileName}`);
              } catch (printErr) {
                pushActivity('error', newJob.job_number, `Auto-print failed: ${printErr instanceof Error ? printErr.message : String(printErr)}`);
              }
            }

            created.push(newJob.job_id);
          } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            pushActivity('error', 'WHATSAPP', `Failed to fetch WhatsApp media (${mediaId}): ${detail}`);
            skipped.push({ id: msgId, reason: detail });
          }
        }
      }
    }

    sendJson(res, 200, { ok: true, createdCount: created.length, created, skipped });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/watch-folder') {
    sendJson(res, 200, {
      ok: true,
      watchFolder: {
        ...state.watchFolder,
        trackedCount: Object.keys(state.seenWatchFiles || {}).length,
      },
    });
    return;
  }

  if (req.method === 'PATCH' && pathname === '/api/watch-folder') {
    const body = await readJsonBody(req).catch(() => ({}));
    const prevPath = state.watchFolder.dirPath;
    if (body.dirPath !== undefined) state.watchFolder.dirPath = String(body.dirPath || '').trim();
    if (body.enabled !== undefined) {
      state.watchFolder.enabled = Boolean(body.enabled);
    } else if (state.watchFolder.dirPath && state.watchFolder.dirPath !== prevPath) {
      state.watchFolder.enabled = true;
    }
    if (body.autoPrint !== undefined) state.watchFolder.autoPrint = Boolean(body.autoPrint);
    if (body.colorMode !== undefined) state.watchFolder.colorMode = body.colorMode === 'color' ? 'color' : 'bw';
    if (body.sideMode !== undefined) state.watchFolder.sideMode = body.sideMode === 'double' ? 'double' : 'single';
    if (body.copies !== undefined) state.watchFolder.copies = Math.max(1, Math.min(1000, Number(body.copies) || 1));
    state.watchFolder.lastError = null;
    await persistSourcesConfig();
    restartWatchFolderWatcher();
    if (state.watchFolder.enabled && state.watchFolder.dirPath) {
      await scanWatchFolder(true);
    }
    pushActivity(
      'info',
      'FOLDER',
      state.watchFolder.enabled
        ? `Auto-load folder active (auto-scanning): ${state.watchFolder.dirPath || '(no path set)'}`
        : 'Auto-load folder paused',
    );
    sendJson(res, 200, {
      ok: true,
      watchFolder: {
        ...state.watchFolder,
        trackedCount: Object.keys(state.seenWatchFiles || {}).length,
      },
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/watch-folder/scan-now') {
    const result = await scanWatchFolder(true);
    sendJson(res, result.ok ? 200 : 400, {
      ...result,
      watchFolder: {
        ...state.watchFolder,
        trackedCount: Object.keys(state.seenWatchFiles || {}).length,
      },
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/scanners/scan') {
    const scan = await scanSystemScanners();
    sendJson(res, 200, { ok: true, ...scan });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/scanners/capture') {
    const body = await readJsonBody(req).catch(() => ({}));
    try {
      const job = await captureFromScanner({
        deviceId: String(body.deviceId || '').trim(),
        colorMode: body.colorMode === 'bw' ? 'bw' : 'color',
        copies: Math.max(1, Number(body.copies) || 1),
        sideMode: body.sideMode === 'double' ? 'double' : 'single',
        pageSize: String(body.pageSize || 'A4'),
        printNow: Boolean(body.printNow),
        targetPrinterId: String(body.targetPrinterId || '').trim(),
      });
      sendJson(res, 200, { ok: true, job });
    } catch (err) {
      sendJson(res, 400, { error: err instanceof Error ? err.message : 'Unable to capture scan from scanner machine' });
    }
    return;
  }

  if (req.method === 'POST' && (pathname === '/api/upload' || pathname === '/api/whatsapp/incoming')) {
    const body = await readJsonBody(req);
    const rawSource = String(body.source || '').trim().toLowerCase();
    const isWa = pathname === '/api/whatsapp/incoming' || rawSource === 'whatsapp';
    const allowedSources = new Set(['manual', 'walkin', 'whatsapp', 'scanner', 'watch_folder', 'email']);
    const source = isWa
      ? 'whatsapp'
      : allowedSources.has(rawSource)
        ? (rawSource === 'walkin' ? 'manual' : rawSource)
        : 'manual';
    const rawFileName = body.fileName || (isWa ? 'WhatsApp_Document.pdf' : source === 'scanner' ? 'Scanned_Document.png' : 'Walkin_Document.pdf');
    const mimeType = body.mimeType || (rawFileName.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg');

    let fileBuffer;
    if (body.fileBase64) {
      const cleanBase64 = body.fileBase64.includes(';base64,')
        ? body.fileBase64.split(';base64,')[1]
        : body.fileBase64;
      fileBuffer = Buffer.from(cleanBase64, 'base64');
    } else if (body.fileData) {
      const cleanBase64 = String(body.fileData).includes(';base64,')
        ? String(body.fileData).split(';base64,')[1]
        : String(body.fileData);
      fileBuffer = Buffer.from(cleanBase64, 'base64');
    } else {
      sendJson(res, 400, { error: 'No file data received' });
      return;
    }

    await fsp.mkdir(UPLOADS_DIR, { recursive: true });
    const safeName = `${source}-${Date.now()}-${sanitizeFileName(rawFileName)}`;
    const targetFilePath = path.resolve(UPLOADS_DIR, safeName);
    await fsp.writeFile(targetFilePath, fileBuffer);

    let caption = String(body.caption || body.notes || '').trim();
    let copies = Math.max(1, Number(body.copies) || 1);
    if (isWa && caption) {
      const copyMatch = caption.match(/(\d+)\s*(?:copies|copy|print|prints)/i);
      if (copyMatch) copies = Math.max(1, Number(copyMatch[1]) || 1);
    }

    let colorMode = String(body.color_mode || '').toLowerCase();
    if (!colorMode) {
      colorMode = /colo[u]?r/i.test(caption) || /colo[u]?r/i.test(rawFileName) ? 'color' : 'bw';
    }

    const sideMode = body.side_mode === 'double' ? 'double' : 'single';
    const pageSize = body.page_size || 'A4';
    const defaultCustomer =
      source === 'whatsapp'
        ? 'WhatsApp Customer'
        : source === 'scanner'
          ? 'Scanning Machine'
          : source === 'watch_folder'
            ? 'Auto-Load Folder'
            : 'Walk-in Customer';
    const customerName = String(body.customer_name || body.senderName || defaultCustomer).trim();
    const customerPhone = String(body.customer_phone || body.from || body.phone || '').trim();
    const paymentAmount = Number(body.payment_amount || body.amount) || 0;
    const prefix = source === 'whatsapp' ? 'WA' : source === 'scanner' ? 'SCN' : source === 'watch_folder' ? 'DIR' : 'WALK';

    const rawScheduledAt = body.scheduled_at ? String(body.scheduled_at).trim() : '';
    let scheduledAtIso = null;
    if (rawScheduledAt) {
      const parsed = new Date(rawScheduledAt);
      if (!Number.isNaN(parsed.getTime())) {
        scheduledAtIso = parsed.toISOString();
      }
    }
    const scheduleRepeat = normalizeScheduleRepeat(body.schedule_repeat);

    const newJob = {
      record_type: 'local',
      source,
      job_id: `${source}-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
      job_number: `${prefix}-${String(Date.now()).slice(-4)}`,
      file_name: rawFileName,
      file_size: fileBuffer.length,
      file_path: targetFilePath,
      mime_type: mimeType,
      copies,
      color_mode: colorMode,
      side_mode: sideMode,
      page_size: pageSize,
      status: scheduledAtIso ? 'scheduled' : 'pending',
      scheduled_at: scheduledAtIso,
      schedule_repeat: scheduleRepeat,
      created_at: new Date().toISOString(),
      customer_name: customerName,
      customer_phone: customerPhone,
      payment_amount: paymentAmount,
      payment_status: paymentAmount > 0 ? 'paid' : 'unpaid',
      payment_method: 'cash',
      notes: caption,
    };

    state.localJobs.unshift(newJob);
    await persistLocalJobs();
    if (scheduledAtIso) {
      pushActivity(
        'info',
        newJob.job_number,
        `Scheduled print for ${new Date(scheduledAtIso).toLocaleString('en-IN')}${scheduleRepeat !== 'none' ? ` (${scheduleRepeat})` : ''}: ${newJob.file_name}`,
      );
    } else {
      pushActivity('info', newJob.job_number, `${isWa ? '📱 WhatsApp' : 'Walk-in'} document received: ${newJob.file_name} (${copies} copies, ${colorMode.toUpperCase()})`);
    }

    const shouldPrint = !scheduledAtIso && Boolean(body.printNow || (isWa && state.mode === 'automate'));
    if (shouldPrint) {
      try {
        const spoolResult = await spoolFileToPrinter(targetFilePath, newJob, body.target_printer_id);
        newJob.status = 'ready';
        await persistLocalJobs();
        pushActivity('success', newJob.job_number, `${newJob.file_name} — ${spoolResult.detail}`);
      } catch (printErr) {
        pushActivity('error', newJob.job_number, printErr instanceof Error ? printErr.message : 'Print failed');
      }
    }

    await refreshJobsOnly();
    sendJson(res, 200, { ok: true, job: newJob, printed: shouldPrint });
    return;
  }

  if (req.method === 'PATCH' && pathname.match(/^\/api\/jobs\/([^/]+)\/edit$/)) {
    const jobId = decodeURIComponent(pathname.match(/^\/api\/jobs\/([^/]+)\/edit$/)[1]);
    const body = await readJsonBody(req);
    const targetJob = state.jobs.find((j) => String(j.job_id) === String(jobId))
      || state.localJobs.find((j) => String(j.job_id) === String(jobId));

    if (!targetJob) {
      sendJson(res, 404, { error: 'Record not found' });
      return;
    }

    if (body.copies !== undefined) targetJob.copies = Math.max(1, Number(body.copies) || 1);
    if (body.color_mode !== undefined) targetJob.color_mode = body.color_mode === 'color' ? 'color' : 'bw';
    if (body.side_mode !== undefined) targetJob.side_mode = body.side_mode === 'double' ? 'double' : 'single';
    if (body.page_size !== undefined) targetJob.page_size = String(body.page_size);
    if (body.customer_name !== undefined) targetJob.customer_name = String(body.customer_name).trim();
    if (body.customer_phone !== undefined) targetJob.customer_phone = String(body.customer_phone).trim();
    if (body.notes !== undefined) targetJob.notes = String(body.notes).trim();
    if (body.payment_amount !== undefined) targetJob.payment_amount = Number(body.payment_amount) || 0;
    if (body.target_printer_id !== undefined) targetJob.target_printer_id = String(body.target_printer_id).trim();
    if (body.scheduled_at !== undefined) {
      const raw = String(body.scheduled_at || '').trim();
      if (!raw) {
        targetJob.scheduled_at = null;
        if (targetJob.status === 'scheduled') targetJob.status = 'pending';
      } else {
        const parsed = new Date(raw);
        if (!Number.isNaN(parsed.getTime())) {
          targetJob.scheduled_at = parsed.toISOString();
          targetJob.status = 'scheduled';
          delete targetJob.schedule_error;
        }
      }
    }
    if (body.schedule_repeat !== undefined) {
      targetJob.schedule_repeat = normalizeScheduleRepeat(body.schedule_repeat);
    }

    const localIdx = state.localJobs.findIndex((j) => String(j.job_id) === String(jobId));
    if (localIdx >= 0) {
      Object.assign(state.localJobs[localIdx], {
        copies: targetJob.copies,
        color_mode: targetJob.color_mode,
        side_mode: targetJob.side_mode,
        page_size: targetJob.page_size,
        customer_name: targetJob.customer_name,
        customer_phone: targetJob.customer_phone,
        notes: targetJob.notes,
        payment_amount: targetJob.payment_amount,
        target_printer_id: targetJob.target_printer_id,
        scheduled_at: targetJob.scheduled_at || null,
        schedule_repeat: targetJob.schedule_repeat || 'none',
        status: targetJob.status,
      });
      await persistLocalJobs();
    }

    pushActivity('info', targetJob.job_number, `Updated specs: ${targetJob.copies} copy/copies · ${targetJob.color_mode.toUpperCase()} · ${targetJob.side_mode}${targetJob.scheduled_at ? ` · Scheduled ${new Date(targetJob.scheduled_at).toLocaleString('en-IN')}` : ''}`);
    await refreshJobsOnly();
    sendJson(res, 200, { ok: true, job: targetJob });
    return;
  }

  if (req.method === 'PATCH' && pathname.match(/^\/api\/jobs\/([^/]+)\/schedule$/)) {
    const jobId = decodeURIComponent(pathname.match(/^\/api\/jobs\/([^/]+)\/schedule$/)[1]);
    const body = await readJsonBody(req).catch(() => ({}));
    const targetJob = state.jobs.find((j) => String(j.job_id) === String(jobId))
      || state.localJobs.find((j) => String(j.job_id) === String(jobId));

    if (!targetJob) {
      sendJson(res, 404, { error: 'Record not found' });
      return;
    }

    const rawScheduledAt = String(body.scheduled_at || '').trim();
    const repeat = normalizeScheduleRepeat(body.schedule_repeat);
    if (!rawScheduledAt) {
      targetJob.scheduled_at = null;
      targetJob.schedule_repeat = 'none';
      if (targetJob.status === 'scheduled') targetJob.status = 'pending';
      delete targetJob.schedule_error;
      pushActivity('info', targetJob.job_number, 'Cleared print schedule — moved back to pending queue');
    } else {
      const parsed = new Date(rawScheduledAt);
      if (Number.isNaN(parsed.getTime())) {
        sendJson(res, 400, { error: 'Invalid schedule date/time' });
        return;
      }
      targetJob.scheduled_at = parsed.toISOString();
      targetJob.schedule_repeat = repeat;
      targetJob.status = 'scheduled';
      delete targetJob.schedule_error;
      pushActivity(
        'info',
        targetJob.job_number,
        `Scheduled print for ${parsed.toLocaleString('en-IN')}${repeat !== 'none' ? ` (${repeat})` : ''}`,
      );
    }

    const localIdx = state.localJobs.findIndex((j) => String(j.job_id) === String(jobId));
    if (localIdx >= 0) {
      state.localJobs[localIdx].scheduled_at = targetJob.scheduled_at;
      state.localJobs[localIdx].schedule_repeat = targetJob.schedule_repeat;
      state.localJobs[localIdx].status = targetJob.status;
      delete state.localJobs[localIdx].schedule_error;
      await persistLocalJobs();
    }

    sendJson(res, 200, { ok: true, job: targetJob });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/printers/scan') {
    const scan = await scanSystemPrinters();
    state.lastPrinterScan = {
      platform: scan.platform,
      method: scan.method,
      methodsTried: scan.methodsTried,
      status: scan.status,
      message: scan.message,
      osCount: scan.printers.length,
      checkedAt: new Date().toISOString(),
    };
    sendJson(res, 200, { ok: true, ...scan });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/printers/add') {
    const body = await readJsonBody(req).catch(() => ({}));
    const name = String(body.name || '').trim();
    const portUri = String(body.portUri || '').trim();
    if (!name) {
      sendJson(res, 400, { error: 'Printer name is required' });
      return;
    }
    const printerId = portUri ? portUri.toLowerCase().replace(/[^a-z0-9_-]/g, '_') : `printer_${Date.now()}`;
    const newPrinter = {
      id: printerId,
      name,
      portUri: portUri || name,
      kind: 'manual',
      isDefault: false,
    };
    if (!state.customPrinters.some((p) => p.id === printerId)) {
      state.customPrinters.push(newPrinter);
      await persistPrinters();
    }
    const printers = await detectPrinters();
    pushActivity('info', 'PRINTER', `Added hardware/network printer: ${name}`);
    sendJson(res, 200, { ok: true, printers });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/printers/refresh') {
    const printers = await detectPrinters();
    sendJson(res, 200, {
      printers,
      selectedPrinter: state.selectedPrinter,
      selectedPrinterBw: state.selectedPrinterBw,
      selectedPrinterColor: state.selectedPrinterColor,
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/printers/test-print') {
    const body = await readJsonBody(req).catch(() => ({}));
    const printerId = body.printerId ? String(body.printerId).trim() : state.selectedPrinter;
    const colorMode = body.colorMode === 'color' ? 'color' : 'bw';
    await fsp.mkdir(SPOOL_DIR, { recursive: true });
    const targetPath = path.resolve(SPOOL_DIR, `test-page-${Date.now()}.txt`);
    const testContent = [
      '==================================================',
      '      Smart Print Station Test Page',
      '==================================================',
      `Printer:   ${printerId}`,
      `Routing:   ${colorMode === 'color' ? 'COLOUR PRINTER' : 'BLACK & WHITE (B&W) PRINTER'}`,
      `Store:     ${state.shops.find((s) => s.shop_id === state.selectedShopId)?.name || 'Store'}`,
      `Timestamp: ${new Date().toISOString()}`,
      `Status:    Spooler communication test OK`,
      '==================================================',
    ].join('\n');
    await fsp.writeFile(targetPath, testContent, 'utf8');
    try {
      const result = await spoolFileToPrinter(
        targetPath,
        { copies: 1, side_mode: 'single', page_size: 'A4', color_mode: colorMode },
        printerId,
      );
      pushActivity('info', 'TEST', `Test print sent to ${printerId} (${colorMode.toUpperCase()})`);
      sendJson(res, 200, { ok: true, detail: result.detail });
    } finally {
      await fsp.unlink(targetPath).catch(() => {});
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/api/sync') {
    await syncFromChitti();
    sendJson(res, 200, { ok: true, count: state.jobs.length, lastError: state.lastError });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/connect') {
    const body = await readJsonBody(req);
    const serverUrl = validateServerUrl(body.serverUrl || state.serverUrl);
    const phone = String(body.phone || '').trim();
    const password = String(body.password || '');
    if (!phone || !password) {
      sendJson(res, 400, { error: 'Store phone and password are required' });
      return;
    }

    state.serverUrl = serverUrl;
    state.sessionCookie = '';
    state.authToken = '';
    cookieJar.clear();
    const loginRes = await chittiFetch('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ phone, password }),
    });
    const loginData = await loginRes.json().catch(() => ({}));
    if (!loginRes.ok) {
      sendJson(res, loginRes.status, { error: loginData.error || 'Store login failed' });
      return;
    }

    const token = loginData.token || loginData.accessToken || loginData.access_token;
    if (token) {
      state.authToken = String(token);
    }

    const shops = Array.isArray(loginData.shops) ? loginData.shops : [];
    if (shops.length === 0) {
      sendJson(res, 403, { error: 'No stores linked to this login account' });
      return;
    }

    const preferredShop =
      shops.find((s) => String(s.shop_id) === String(state.selectedShopId)) ||
      shops.find((s) => s.accepts_print_uploads || String(s.category_name || '').toLowerCase().includes('xerox')) ||
      shops[0];

    state.connected = true;
    state.user = loginData.user;
    state.shops = shops;
    state.selectedShopId = preferredShop.shop_id;
    if (!state.whatsappNumber) {
      state.whatsappNumber = preferredShop.whatsapp_number || preferredShop.phone || '';
    }
    state.jobs = [];
    state.lastError = null;
    failedAutoJobIds.clear();
    await persistAppConfig();
    pushActivity('info', 'STATION', `Connected to ${preferredShop.name}`);
    await detectPrinters();
    await syncFromChitti();
    startPollingLoop();
    sendJson(res, 200, { ok: true, shop: preferredShop });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/disconnect') {
    state.connected = false;
    state.sessionCookie = '';
    state.authToken = '';
    cookieJar.clear();
    state.user = null;
    state.shops = [];
    state.selectedShopId = null;
    state.jobs = [];
    state.activePipeline = null;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'PATCH' && pathname === '/api/settings') {
    const body = await readJsonBody(req);
    if (body.selectedShopId !== undefined) {
      const matchedShop = state.shops.find((s) => String(s.shop_id) === String(body.selectedShopId));
      if (matchedShop && String(matchedShop.shop_id) !== String(state.selectedShopId)) {
        state.selectedShopId = matchedShop.shop_id;
        state.mode = matchedShop.auto_print_enabled ? 'automate' : 'manual';
        state.jobs = [];
        state.activePipeline = null;
        state.lastError = null;
        failedAutoJobIds.clear();
        pushActivity('info', 'STATION', `Switched store to ${matchedShop.name}`);
      }
    }
    if (body.selectedPrinter !== undefined) {
      const p = String(body.selectedPrinter).trim();
      if (p) {
        if (!state.printers.some((item) => item.id === p)) {
          state.printers.push({ id: p, name: p, isDefault: false, kind: 'custom' });
        }
        state.selectedPrinter = p;
      }
    }
    if (body.selectedPrinterBw !== undefined) {
      const p = String(body.selectedPrinterBw).trim();
      if (p) {
        if (!state.printers.some((item) => item.id === p)) {
          state.printers.push({ id: p, name: p, isDefault: false, kind: 'custom' });
        }
        state.selectedPrinterBw = p;
        pushActivity('info', 'PRINTER', `B&W Printer assigned: ${p}`);
      }
    }
    if (body.selectedPrinterColor !== undefined) {
      const p = String(body.selectedPrinterColor).trim();
      if (p) {
        if (!state.printers.some((item) => item.id === p)) {
          state.printers.push({ id: p, name: p, isDefault: false, kind: 'custom' });
        }
        state.selectedPrinterColor = p;
        pushActivity('info', 'PRINTER', `Colour Printer assigned: ${p}`);
      }
    }
    if (body.whatsappNumber !== undefined) {
      state.whatsappNumber = String(body.whatsappNumber).trim();
      pushActivity('info', 'WHATSAPP', `Shop WhatsApp number set to: ${state.whatsappNumber}`);
    }
    if (body.autoScope === 'paid_only' || body.autoScope === 'all_pending') {
      state.autoScope = body.autoScope;
    }
    if (body.mode === 'automate' || body.mode === 'manual') {
      state.mode = body.mode;
      failedAutoJobIds.clear();
      if (state.connected && state.selectedShopId) {
        await chittiFetch(`/api/seller/shops/${state.selectedShopId}/print-settings`, {
          method: 'PATCH',
          body: JSON.stringify({ auto_print_enabled: body.mode === 'automate' }),
        });
      }
      pushActivity(
        'info',
        'MODE',
        body.mode === 'automate'
          ? 'Switched to Automate — automatic Xerox spooling enabled'
          : 'Switched to Manual Approval — review before printing',
      );
    }
    await persistAppConfig();
    await syncFromChitti();
    sendJson(res, 200, {
      ok: true,
      mode: state.mode,
      selectedPrinter: state.selectedPrinter,
      selectedPrinterBw: state.selectedPrinterBw,
      selectedPrinterColor: state.selectedPrinterColor,
    });
    return;
  }

  const jobTransformMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/transform$/);
  if (jobTransformMatch && req.method === 'POST') {
    const jobId = decodeURIComponent(jobTransformMatch[1]);
    const targetRecord =
      state.jobs.find((j) => String(j.job_id) === String(jobId)) ||
      state.localJobs.find((j) => String(j.job_id) === String(jobId));

    if (!targetRecord) {
      sendJson(res, 404, { error: 'Job not found' });
      return;
    }

    const body = await readJsonBody(req).catch(() => ({}));
    const fileData = body.fileData;
    if (!fileData) {
      sendJson(res, 400, { error: 'Missing transformed file data' });
      return;
    }

    const matches = fileData.match(/^data:([^;]+);base64,(.+)$/);
    if (!matches) {
      sendJson(res, 400, { error: 'Invalid data URL format' });
      return;
    }

    const mimeType = matches[1];
    const buffer = Buffer.from(matches[2], 'base64');

    await fsp.mkdir(UPLOADS_DIR, { recursive: true });
    const ext = mimeType.includes('jpeg') || mimeType.includes('jpg') ? '.jpg' : mimeType.includes('png') ? '.png' : '.bin';
    const filePath = path.resolve(UPLOADS_DIR, `transformed-${Date.now()}${ext}`);
    await fsp.writeFile(filePath, buffer);

    if (targetRecord.record_type === 'local') {
      targetRecord.file_path = filePath;
      targetRecord.file_size = buffer.length;
      targetRecord.mime_type = mimeType;
      await persistLocalJobs();
    } else {
      targetRecord.record_type = 'local';
      targetRecord.file_path = filePath;
      targetRecord.file_size = buffer.length;
      targetRecord.mime_type = mimeType;
      if (!state.localJobs.some((j) => String(j.job_id) === String(targetRecord.job_id))) {
        state.localJobs.push(targetRecord);
      }
      await persistLocalJobs();
    }

    pushActivity('info', targetRecord.job_number, `Transformed/edited attachment (${targetRecord.file_name})`);
    sendJson(res, 200, { ok: true, job: targetRecord });
    return;
  }

  const jobDeleteMatch = pathname.match(/^\/api\/jobs\/([^/]+)$/);
  if (jobDeleteMatch && req.method === 'DELETE') {
    const jobId = decodeURIComponent(jobDeleteMatch[1]);
    const localIdx = state.localJobs.findIndex((j) => String(j.job_id) === String(jobId));
    const jobIdx = state.jobs.findIndex((j) => String(j.job_id) === String(jobId));
    const targetRecord = (localIdx >= 0 ? state.localJobs[localIdx] : null) || (jobIdx >= 0 ? state.jobs[jobIdx] : null);

    if (!targetRecord) {
      sendJson(res, 404, { error: 'Record not found' });
      return;
    }

    if (localIdx >= 0) {
      const removed = state.localJobs.splice(localIdx, 1)[0];
      if (removed?.file_path) {
        const resolvedFile = path.resolve(removed.file_path);
        const insideSpool =
          resolvedFile.startsWith(UPLOADS_DIR + path.sep) ||
          resolvedFile.startsWith(SPOOL_DIR + path.sep);
        if (insideSpool) {
          await fsp.unlink(resolvedFile).catch(() => {});
        }
      }
      await persistLocalJobs();
    }

    if (jobIdx >= 0) {
      state.jobs.splice(jobIdx, 1);
    }

    if (targetRecord.record_type !== 'local' && state.connected && state.selectedShopId) {
      const remotePath = targetRecord.record_type === 'order'
        ? `/api/seller/shops/${state.selectedShopId}/orders/${targetRecord.order_id}`
        : `/api/seller/shops/${state.selectedShopId}/print-jobs/${jobId}`;
      const delRes = await chittiFetch(remotePath, { method: 'DELETE' }).catch(() => null);
      if (delRes && (delRes.status === 404 || delRes.status === 405)) {
        await chittiFetch(remotePath, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'cancelled' }),
        }).catch(() => {});
      }
    }

    pushActivity('info', targetRecord.job_number || jobId, `Deleted record: ${targetRecord.file_name || jobId}`);
    sendJson(res, 200, { ok: true, deletedId: jobId });
    return;
  }

  const jobActionMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/(approve-print|status|preview)$/);
  if (jobActionMatch) {
    const jobId = decodeURIComponent(jobActionMatch[1]);
    const action = jobActionMatch[2];
    const targetRecord =
      state.jobs.find((j) => String(j.job_id) === String(jobId)) ||
      state.localJobs.find((j) => String(j.job_id) === String(jobId));

    if (!targetRecord && (!state.connected || !state.selectedShopId)) {
      sendJson(res, 401, { error: 'Not connected to a ChittiDukan store' });
      return;
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && action === 'preview') {
      if (targetRecord?.record_type === 'local') {
        if (!targetRecord.file_path || !fs.existsSync(targetRecord.file_path)) {
          sendJson(res, 404, { error: 'Uploaded file no longer exists on disk' });
          return;
        }
        const buf = await fsp.readFile(targetRecord.file_path);
        res.writeHead(200, {
          'Content-Type': targetRecord.mime_type || 'application/octet-stream',
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        });
        res.end(buf);
        return;
      }

      if (targetRecord?.record_type === 'order') {
        const fileData = await fetchOrderCustomerFile(targetRecord, state.selectedShopId);
        if (!fileData) {
          sendJson(res, 404, { error: 'No customer file attached to this order' });
          return;
        }
        res.writeHead(200, {
          'Content-Type': fileData.contentType || 'application/octet-stream',
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        });
        res.end(fileData.buffer);
        return;
      }

      const fileRes = await chittiFetch(
        `/api/seller/shops/${state.selectedShopId}/print-jobs/${jobId}/file`,
      );
      if (!fileRes.ok) {
        sendJson(res, fileRes.status, { error: 'Unable to fetch print file' });
        return;
      }
      const buf = Buffer.from(await fileRes.arrayBuffer());
      res.writeHead(200, {
        'Content-Type': fileRes.headers.get('content-type') || 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      });
      res.end(buf);
      return;
    }

    if (req.method === 'POST' && action === 'approve-print') {
      const body = await readJsonBody(req).catch(() => ({}));
      const overridePrinterId = body.printerId ? String(body.printerId).trim() : null;
      if (!targetRecord) {
        sendJson(res, 404, { error: 'Record not found' });
        return;
      }
      if (targetRecord.record_type === 'local') {
        const result = await spoolFileToPrinter(targetRecord.file_path, targetRecord, overridePrinterId);
        targetRecord.status = 'ready';
        const localIdx = state.localJobs.findIndex((j) => String(j.job_id) === String(targetRecord.job_id));
        if (localIdx >= 0) {
          state.localJobs[localIdx].status = 'ready';
          await persistLocalJobs();
        }
        pushActivity('success', targetRecord.job_number, `${targetRecord.file_name} — ${result.detail}`);
        sendJson(res, 200, result);
        return;
      }
      if (targetRecord.record_type === 'order') {
        const result = await printOrderCustomerFile(targetRecord, overridePrinterId);
        await refreshJobsOnly();
        sendJson(res, 200, result);
        return;
      }
      failedAutoJobIds.delete(targetRecord.job_id);
      const result = await claimAndPrintJob(targetRecord, overridePrinterId);
      await refreshJobsOnly();
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'PATCH' && action === 'status') {
      const body = await readJsonBody(req);
      const nextStatus = String(body.status || '');
      if (targetRecord?.record_type === 'local') {
        targetRecord.status = nextStatus;
        const localIdx = state.localJobs.findIndex((j) => String(j.job_id) === String(targetRecord.job_id));
        if (localIdx >= 0) {
          state.localJobs[localIdx].status = nextStatus;
          await persistLocalJobs();
        }
        sendJson(res, 200, { ok: true, status: nextStatus });
        return;
      }
      let patchRes;
      if (targetRecord?.record_type === 'order') {
        const oid = targetRecord.order_id;
        patchRes = await chittiFetch(
          `/api/seller/shops/${state.selectedShopId}/orders/${oid}`,
          {
            method: 'PATCH',
            body: JSON.stringify({ status: nextStatus }),
          },
        );
        if (patchRes.status === 404) {
          patchRes = await chittiFetch(
            `/api/seller/shops/${state.selectedShopId}/orders/${oid}/status`,
            {
              method: 'PATCH',
              body: JSON.stringify({ status: nextStatus }),
            },
          );
        }
      } else {
        patchRes = await chittiFetch(
          `/api/seller/shops/${state.selectedShopId}/print-jobs/${jobId}`,
          {
            method: 'PATCH',
            body: JSON.stringify({ status: nextStatus }),
          },
        );
      }
      const patchData = await patchRes.json().catch(() => ({}));
      if (!patchRes.ok) {
        sendJson(res, patchRes.status, { error: patchData.error || 'Failed to update record' });
        return;
      }
      if (nextStatus === 'pending') {
        failedAutoJobIds.delete(jobId);
        failedAutoJobIds.delete(Number(jobId));
      }
      await refreshJobsOnly();
      sendJson(res, 200, patchData);
      return;
    }
  }

  sendJson(res, 404, { error: 'Endpoint not found' });
}

async function handleStaticRequest(res, pathname) {
  const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const resolved = path.resolve(PUBLIC_DIR, relPath);
  if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== path.join(PUBLIC_DIR, 'index.html')) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  try {
    const stat = await fsp.stat(resolved);
    if (!stat.isFile()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_MAP[ext] || 'application/octet-stream' });
    fs.createReadStream(resolved).pipe(res);
  } catch {
    res.writeHead(404);
    res.end('Not Found');
  }
}

export function createPrintStationServer() {
  return http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', `http://${HOST}:${PORT}`);
      const pathname = decodeURIComponent(urlObj.pathname);
      if (pathname.startsWith('/api/')) {
        await handleApiRequest(req, res, pathname);
      } else {
        await handleStaticRequest(res, pathname);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Internal server error';
      if (!res.headersSent) {
        sendJson(res, 500, { error: message });
      }
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  (async () => {
    await initLocalStore();
    await detectPrinters();
    startWatchFolderLoop();
    startSchedulerLoop();
    const server = createPrintStationServer();
    server.listen(PORT, HOST, () => {
      console.log(`Smart Print Station running at http://${HOST}:${PORT}`);
    });
  })().catch((err) => {
    console.error('Failed to start Print Station:', err);
    process.exit(1);
  });
}
