import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');
const SPOOL_DIR = path.resolve(os.tmpdir(), 'chittidukan-print-spool');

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
  user: null,
  shops: [],
  selectedShopId: null,
  mode: 'manual', // 'automate' | 'manual'
  autoScope: 'paid_only', // 'paid_only' | 'all_pending'
  selectedPrinter: 'virtual',
  printers: [],
  jobs: [],
  activePipeline: null,
  recentActivity: [],
  lastPollAt: null,
  lastError: null,
};

let pollTimer = null;
let autoProcessing = false;
const failedAutoJobIds = new Set();
const cookieJar = new Map();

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
      if (total > 1024 * 1024) {
        reject(new Error('Request body too large'));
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

async function detectPrinters() {
  const detected = [
    {
      id: 'virtual',
      name: 'Virtual Xerox Simulator (No Hardware Required)',
      isDefault: true,
      kind: 'virtual',
    },
  ];

  try {
    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-Printer | Select-Object -ExpandProperty Name',
        ],
        { shell: false, timeout: 4000 },
      );
      for (const line of stdout.split(/\r?\n/)) {
        const name = line.trim();
        if (name) {
          detected.push({ id: name, name, isDefault: false, kind: 'os' });
        }
      }
    } else {
      const { stdout } = await execFileAsync('lpstat', ['-p'], {
        shell: false,
        timeout: 4000,
      });
      for (const line of stdout.split(/\r?\n/)) {
        const m = line.match(/^printer\s+(\S+)/i);
        if (m && m[1]) {
          detected.push({ id: m[1], name: m[1], isDefault: false, kind: 'os' });
        }
      }
    }
  } catch {
    // CUPS / PowerShell printer enumeration unavailable; keep Virtual Simulator
  }

  state.printers = detected;
  if (!detected.some((p) => p.id === state.selectedPrinter)) {
    state.selectedPrinter = 'virtual';
  }
  return detected;
}

async function chittiFetch(apiPath, options = {}) {
  const url = `${state.serverUrl}${apiPath}`;
  const headers = { ...(options.headers || {}) };

  if (cookieJar.size > 0) {
    headers.Cookie = Array.from(cookieJar.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
  } else if (state.sessionCookie) {
    headers.Cookie = state.sessionCookie;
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

async function spoolFileToPrinter(filePath, job) {
  const printerId = state.selectedPrinter;
  const copies = Math.max(1, Math.min(500, Number(job.copies) || 1));

  if (printerId === 'virtual') {
    await new Promise((r) => setTimeout(r, 750));
    return { driver: 'virtual', detail: `Simulated ${copies} copy/copies on Virtual Xerox` };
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
    return { driver: 'win32', detail: `Sent ${copies} copy/copies to ${safePrinter}` };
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
  args.push('--', filePath);

  await execFileAsync('lp', args, { shell: false, timeout: 15000 });
  return { driver: 'cups', detail: `Spooled ${copies} copy/copies to ${printerId}` };
}

async function claimAndPrintJob(job) {
  const shopId = state.selectedShopId;
  if (!shopId) throw new Error('No store selected');

  state.activePipeline = {
    jobNumber: job.job_number,
    fileName: job.file_name,
    stage: 'claiming',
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
    };
    const spoolResult = await spoolFileToPrinter(targetPath, claimedJob);

    await chittiFetch(`/api/seller/shops/${shopId}/print-jobs/${claimedJob.job_id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'ready' }),
    });

    state.activePipeline = {
      jobNumber: claimedJob.job_number,
      fileName: claimedJob.file_name,
      stage: 'ready',
    };
    pushActivity('success', claimedJob.job_number, `${claimedJob.file_name} — ${spoolResult.detail}`);
    return { printed: true, detail: spoolResult.detail };
  } finally {
    await fsp.unlink(targetPath).catch(() => {});
  }
}

async function syncFromChitti() {
  if (!state.connected || !state.selectedShopId) return;

  try {
    const shopId = state.selectedShopId;
    const [dashRes, jobsRes] = await Promise.all([
      chittiFetch(`/api/seller/shops/${shopId}/dashboard`),
      chittiFetch(`/api/seller/shops/${shopId}/print-jobs`),
    ]);

    if (dashRes.status === 401 || jobsRes.status === 401) {
      state.connected = false;
      state.lastError = 'Store session expired. Please sign in again.';
      return;
    }

    if (dashRes.ok) {
      const dash = await dashRes.json();
      if (dash.shop) {
        state.mode = dash.shop.auto_print_enabled ? 'automate' : 'manual';
      }
    }

    if (jobsRes.ok) {
      const data = await jobsRes.json();
      const list = Array.isArray(data) ? data : (data.print_jobs || data.jobs || data.data || []);
      state.jobs = Array.isArray(list) ? list : [];
      state.lastPollAt = new Date().toISOString();
      state.lastError = null;
    }

    if (state.mode === 'automate' && !autoProcessing) {
      const candidate = [...state.jobs]
        .reverse()
        .find((j) => {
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
  const jobsRes = await chittiFetch(`/api/seller/shops/${state.selectedShopId}/print-jobs`);
  if (jobsRes.ok) {
    const data = await jobsRes.json();
    const list = Array.isArray(data) ? data : (data.print_jobs || data.jobs || data.data || []);
    state.jobs = Array.isArray(list) ? list : [];
  }
}

function startPollingLoop() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    void syncFromChitti();
  }, POLL_INTERVAL_MS);
}

async function handleApiRequest(req, res, pathname) {
  if (req.method === 'GET' && pathname === '/api/state') {
    sendJson(res, 200, {
      connected: state.connected,
      serverUrl: state.serverUrl,
      user: state.user,
      shops: state.shops,
      selectedShopId: state.selectedShopId,
      mode: state.mode,
      autoScope: state.autoScope,
      selectedPrinter: state.selectedPrinter,
      printers: state.printers,
      jobs: state.jobs,
      activePipeline: state.activePipeline,
      recentActivity: state.recentActivity,
      lastPollAt: state.lastPollAt,
      lastError: state.lastError,
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/printers/refresh') {
    const printers = await detectPrinters();
    sendJson(res, 200, { printers, selectedPrinter: state.selectedPrinter });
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
    const loginRes = await chittiFetch('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ phone, password }),
    });
    const loginData = await loginRes.json().catch(() => ({}));
    if (!loginRes.ok) {
      sendJson(res, loginRes.status, { error: loginData.error || 'Store login failed' });
      return;
    }

    const shops = Array.isArray(loginData.shops) ? loginData.shops : [];
    if (shops.length === 0) {
      sendJson(res, 403, { error: 'No stores linked to this login account' });
      return;
    }

    const xeroxShop =
      shops.find((s) => s.accepts_print_uploads || String(s.category_name || '').toLowerCase().includes('xerox')) ||
      shops[0];

    state.connected = true;
    state.user = loginData.user;
    state.shops = shops;
    state.selectedShopId = xeroxShop.shop_id;
    state.mode = xeroxShop.auto_print_enabled ? 'automate' : 'manual';
    state.lastError = null;
    failedAutoJobIds.clear();
    pushActivity('info', 'STATION', `Connected to ${xeroxShop.name}`);
    await detectPrinters();
    await syncFromChitti();
    startPollingLoop();
    sendJson(res, 200, { ok: true, shop: xeroxShop });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/disconnect') {
    state.connected = false;
    state.sessionCookie = '';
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
      const targetId = Number(body.selectedShopId);
      if (state.shops.some((s) => s.shop_id === targetId)) {
        state.selectedShopId = targetId;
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
    await syncFromChitti();
    sendJson(res, 200, { ok: true, mode: state.mode, selectedPrinter: state.selectedPrinter });
    return;
  }

  const jobActionMatch = pathname.match(/^\/api\/jobs\/(\d+)\/(approve-print|status|preview)$/);
  if (jobActionMatch) {
    if (!state.connected || !state.selectedShopId) {
      sendJson(res, 401, { error: 'Not connected to a ChittiDukan store' });
      return;
    }
    const jobId = Number(jobActionMatch[1]);
    const action = jobActionMatch[2];

    if (req.method === 'GET' && action === 'preview') {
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
      const targetJob = state.jobs.find((j) => j.job_id === jobId);
      if (!targetJob) {
        sendJson(res, 404, { error: 'Print job not found' });
        return;
      }
      failedAutoJobIds.delete(jobId);
      const result = await claimAndPrintJob(targetJob);
      await refreshJobsOnly();
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'PATCH' && action === 'status') {
      const body = await readJsonBody(req);
      const nextStatus = String(body.status || '');
      const patchRes = await chittiFetch(
        `/api/seller/shops/${state.selectedShopId}/print-jobs/${jobId}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ status: nextStatus }),
        },
      );
      const patchData = await patchRes.json().catch(() => ({}));
      if (!patchRes.ok) {
        sendJson(res, patchRes.status, { error: patchData.error || 'Failed to update job' });
        return;
      }
      if (nextStatus === 'pending') failedAutoJobIds.delete(jobId);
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
    await detectPrinters();
    const server = createPrintStationServer();
    server.listen(PORT, HOST, () => {
      console.log(`ChittiDukan Print Station running at http://${HOST}:${PORT}`);
    });
  })().catch((err) => {
    console.error('Failed to start Print Station:', err);
    process.exit(1);
  });
}
