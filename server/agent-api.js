// =================================================================
// agent-api.js — API cho Windows Agent (thu thập cấu hình máy)
// Lưu trữ: data/agent-store.json (không commit, đã chặn truy cập tĩnh)
//
// Agent:
//   POST /api/agent/report              (Header X-Enroll-Token | X-Agent-Key)
// Quản trị (mặc định chỉ từ localhost, bật LAN bằng AGENT_ADMIN_LAN=1):
//   GET  /api/agent/info
//   GET  /api/agent/tokens              POST /api/agent/tokens
//   POST /api/agent/tokens/:id/revoke   DELETE /api/agent/tokens/:id
//   GET  /api/agent/devices             GET /api/agent/devices/:id
//   DELETE /api/agent/devices/:id       POST /api/agent/devices/:id/baseline
//   POST /api/agent/import              (nhập báo cáo JSON offline)
// =================================================================
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const core = require('../js/modules/agent-core.js');

const API_VERSION = '1.0.0';
const MAX_BODY = 8 * 1024 * 1024;
const MAX_HISTORY = 50;
const DEFAULT_INTERVAL_HOURS = 4;

let dataDir = process.env.QLTS_DATA_DIR || path.join(__dirname, '..', 'data');
let storePath = path.join(dataDir, 'agent-store.json');
let store = null;
let saveTimer = null;

function configure(options) {
    if (options && options.dataDir) {
        dataDir = options.dataDir;
        storePath = path.join(dataDir, 'agent-store.json');
        store = null;
    }
}

function loadStore() {
    if (store) return store;
    try {
        store = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    } catch (e) {
        store = {};
    }
    store.tokens = Array.isArray(store.tokens) ? store.tokens : [];
    store.devices = store.devices && typeof store.devices === 'object' ? store.devices : {};
    store.settings = store.settings || { interval_hours: DEFAULT_INTERVAL_HOURS };
    return store;
}

// Ghi file an toàn: ghi file tạm rồi rename (tránh hỏng file khi đang ghi)
function saveStoreNow() {
    if (!store) return;
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = storePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(store), 'utf8');
    fs.renameSync(tmp, storePath);
}

function saveStore() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        try { saveStoreNow(); } catch (e) { console.error('[agent] Lỗi ghi store:', e.message); }
    }, 150);
}

function flush() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    try { saveStoreNow(); } catch (e) { /* ignore */ }
}

// ---------------- HTTP helpers ----------------
function send(res, status, payload) {
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify(payload));
}

function readBody(req, limit) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', chunk => {
            size += chunk.length;
            if (size > limit) {
                reject(Object.assign(new Error('Payload quá lớn'), { status: 413 }));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            try {
                // Bỏ BOM nếu có (PowerShell đôi khi thêm)
                const text = Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '');
                resolve(text ? JSON.parse(text) : {});
            } catch (e) {
                reject(Object.assign(new Error('JSON không hợp lệ'), { status: 400 }));
            }
        });
        req.on('error', reject);
    });
}

function clientIp(req) {
    const raw = (req.socket && req.socket.remoteAddress) || '';
    return raw.replace(/^::ffff:/, '');
}

function isLoopback(req) {
    const ip = clientIp(req);
    return ip === '127.0.0.1' || ip === '::1' || ip === 'localhost';
}

function canAdmin(req) {
    return process.env.AGENT_ADMIN_LAN === '1' || isLoopback(req);
}

function randomCode(bytes) {
    return crypto.randomBytes(bytes).toString('hex').toUpperCase();
}

function safeEqual(a, b) {
    const ba = Buffer.from(String(a || ''));
    const bb = Buffer.from(String(b || ''));
    return ba.length === bb.length && ba.length > 0 && crypto.timingSafeEqual(ba, bb);
}

function lanUrls(port) {
    const urls = [];
    const ifaces = os.networkInterfaces();
    Object.keys(ifaces).forEach(name => {
        (ifaces[name] || []).forEach(info => {
            const family = typeof info.family === 'string' ? info.family : (info.family === 4 ? 'IPv4' : 'IPv6');
            if (family === 'IPv4' && !info.internal && !/^169\.254\./.test(info.address)) {
                urls.push({ name, url: `http://${info.address}:${port}` });
            }
        });
    });
    return urls;
}

// ---------------- Token ----------------
function tokenState(t) {
    if (t.revoked) return 'revoked';
    if (t.expires_at && new Date(t.expires_at).getTime() < Date.now()) return 'expired';
    if (t.max_uses && t.used >= t.max_uses) return 'exhausted';
    return 'active';
}

function publicToken(t) {
    return {
        id: t.id,
        name: t.name,
        token: t.token,
        max_uses: t.max_uses,
        used: t.used,
        expires_at: t.expires_at,
        created_at: t.created_at,
        revoked: !!t.revoked,
        state: tokenState(t)
    };
}

// ---------------- Device ----------------
function validateReport(report) {
    if (!report || typeof report !== 'object') return 'Báo cáo trống';
    if (typeof report.device_id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/.test(report.device_id)) return 'device_id không hợp lệ';
    if (!report.system || typeof report.system !== 'object') return 'Thiếu thông tin hệ thống';
    return null;
}

function upsertDevice(report, meta) {
    const s = loadStore();
    const id = report.device_id.toLowerCase();
    const now = new Date().toISOString();
    let device = s.devices[id];
    const isNew = !device;
    if (!device) {
        device = { device_id: id, first_seen: now, history: [], report_count: 0 };
        s.devices[id] = device;
    }
    const fp = core.fingerprint(report);
    const lastHist = device.history[device.history.length - 1];
    if (!lastHist || core.diffFingerprint(lastHist.fp, fp).length) {
        device.history.push({ at: report.collected_at || now, fp });
        if (device.history.length > MAX_HISTORY) device.history = device.history.slice(-MAX_HISTORY);
    }
    // Lần đầu: lấy cấu hình hiện tại làm baseline
    if (!device.baseline) device.baseline = { at: now, by: 'Tự động (lần đầu)', fp };

    // Agent chạy với -NoSoftware: giữ danh sách phần mềm của lần trước
    if (report.software_skipped && device.report && Array.isArray(device.report.software)) {
        report.software = device.report.software;
    }
    device.report = report;
    device.last_seen = now;
    device.last_ip = meta.ip || device.last_ip || null;
    device.source = meta.source || 'agent';
    device.agent_version = report.agent_version || null;
    device.report_count = (device.report_count || 0) + 1;
    if (meta.token_id) device.token_id = meta.token_id;
    return { device, isNew };
}

function deviceListItem(d) {
    const report = core.stripHeavy(d.report);
    return {
        device_id: d.device_id,
        first_seen: d.first_seen,
        last_seen: d.last_seen,
        last_ip: d.last_ip,
        source: d.source,
        agent_version: d.agent_version,
        report_count: d.report_count,
        software_count: Array.isArray(d.report && d.report.software) ? d.report.software.length : 0,
        baseline: d.baseline || null,
        history_count: (d.history || []).length,
        report
    };
}

function deviceDetail(d) {
    return Object.assign(deviceListItem(d), {
        report: d.report,
        history: d.history || []
    });
}

// ---------------- Router ----------------
async function handle(req, res, requestPath, ctx) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Enroll-Token, X-Agent-Key, X-Agent-Version');
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

    const s = loadStore();

    try {
        let parts;
        try {
            parts = requestPath.replace(/^\/api\/agent\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
        } catch (e) {
            return send(res, 400, { ok: false, error: 'Đường dẫn không hợp lệ' });
        }
        const route = parts[0] || '';
        // ---------- Agent gửi báo cáo ----------
        if (route === 'report' && req.method === 'POST') {
            const report = await readBody(req, MAX_BODY);
            const invalid = validateReport(report);
            if (invalid) return send(res, 400, { ok: false, error: invalid });

            const id = report.device_id.toLowerCase();
            const existing = s.devices[id];
            const agentKey = req.headers['x-agent-key'];
            const enrollToken = String(req.headers['x-enroll-token'] || '').trim();
            let tokenRecord = null;
            let issueKey = false;

            if (existing && existing.agent_key && safeEqual(agentKey, existing.agent_key)) {
                // Thiết bị đã đăng ký: hợp lệ
            } else {
                tokenRecord = enrollToken ? s.tokens.find(t => safeEqual(t.token, enrollToken)) : null;
                const who = `${(report.system && report.system.hostname) || id} từ ${clientIp(req)}`;
                if (!tokenRecord) {
                    const byName = enrollToken && s.tokens.find(t => t.name === enrollToken);
                    console.warn(`[agent] TỪ CHỐI ${who}: token "${enrollToken || '(trống)'}" ${byName ? 'là TÊN đợt triển khai, không phải token' : 'không tồn tại'}`);
                    return send(res, 401, { ok: false, error: byName
                        ? `"${enrollToken}" là tên đợt triển khai, không phải token. Hãy tải lại bộ cài và chọn token dạng ENROLL-QLTS-...`
                        : 'Enrollment Token không hợp lệ hoặc thiết bị chưa đăng ký' });
                }
                const state = tokenState(tokenRecord);
                if (state !== 'active') {
                    console.warn(`[agent] TỪ CHỐI ${who}: token "${tokenRecord.name}" ${state}`);
                    const msg = { revoked: 'Token đã bị thu hồi', expired: 'Token đã hết hạn', exhausted: 'Token đã hết lượt sử dụng' }[state];
                    return send(res, 403, { ok: false, error: msg });
                }
                issueKey = true;
            }

            const { device, isNew } = upsertDevice(report, { ip: clientIp(req), source: 'agent', token_id: tokenRecord && tokenRecord.id });
            if (issueKey) {
                // Chỉ tính lượt khi đăng ký thiết bị mới (cài lại trên cùng máy không tốn lượt)
                if (isNew || !device.agent_key) tokenRecord.used = (tokenRecord.used || 0) + 1;
                // Giữ khóa cũ nếu máy đã có: bản cài định kỳ (SYSTEM) và bản chạy 1 lần (user)
                // trên cùng máy dùng chung khóa, không làm vô hiệu nhau
                if (!device.agent_key) device.agent_key = randomCode(24);
            }
            saveStore();
            console.log(`[agent] ${isNew ? 'Đăng ký mới' : 'Cập nhật'}: ${report.system.hostname || id} từ ${clientIp(req)}`);
            return send(res, 200, {
                ok: true,
                status: isNew ? 'enrolled' : 'updated',
                device_id: id,
                agent_key: issueKey ? device.agent_key : undefined,
                interval_hours: s.settings.interval_hours || DEFAULT_INTERVAL_HOURS,
                server_time: new Date().toISOString()
            });
        }

        // ---------- Từ đây trở đi: API quản trị ----------
        if (!canAdmin(req)) {
            return send(res, 403, { ok: false, error: 'API quản trị Agent chỉ cho phép truy cập từ máy chủ (đặt AGENT_ADMIN_LAN=1 để mở trong LAN)' });
        }

        if (route === 'info' && req.method === 'GET') {
            return send(res, 200, {
                ok: true,
                version: API_VERSION,
                host: ctx.host,
                port: ctx.port,
                lan_access: ctx.host === '0.0.0.0' || ctx.host === '::',
                lan_urls: lanUrls(ctx.port),
                devices: Object.keys(s.devices).length,
                tokens_active: s.tokens.filter(t => tokenState(t) === 'active').length,
                interval_hours: s.settings.interval_hours || DEFAULT_INTERVAL_HOURS,
                server_time: new Date().toISOString()
            });
        }

        if (route === 'tokens') {
            if (parts.length === 1 && req.method === 'GET') {
                return send(res, 200, { ok: true, tokens: s.tokens.slice().reverse().map(publicToken) });
            }
            if (parts.length === 1 && req.method === 'POST') {
                const body = await readBody(req, 64 * 1024);
                const name = String(body.name || '').trim().slice(0, 120);
                if (!name) return send(res, 400, { ok: false, error: 'Vui lòng nhập tên đợt triển khai' });
                const maxUses = Math.max(1, Math.min(100000, parseInt(body.max_uses, 10) || 1000));
                const days = Math.max(1, Math.min(3650, parseInt(body.days, 10) || 30));
                const token = {
                    id: crypto.randomUUID ? crypto.randomUUID() : randomCode(16),
                    name,
                    token: 'ENROLL-QLTS-' + randomCode(8),
                    max_uses: maxUses,
                    used: 0,
                    expires_at: new Date(Date.now() + days * 86400000).toISOString(),
                    created_at: new Date().toISOString(),
                    revoked: false
                };
                s.tokens.push(token);
                saveStore();
                return send(res, 200, { ok: true, token: publicToken(token) });
            }
            const token = s.tokens.find(t => t.id === parts[1]);
            if (!token) return send(res, 404, { ok: false, error: 'Không tìm thấy token' });
            if (parts[2] === 'update' && req.method === 'POST') {
                const body = await readBody(req, 64 * 1024);
                const max = parseInt(body.max_uses, 10);
                if (!(max >= Math.max(1, token.used || 0) && max <= 100000)) return send(res, 400, { ok: false, error: 'Số máy tối đa không hợp lệ' });
                token.max_uses = max;
                const name = String(body.name || '').trim().slice(0, 120);
                if (name) token.name = name;
                if (body.expires_at === null) {
                    token.expires_at = null;
                } else if (body.expires_at !== undefined) {
                    const exp = new Date(body.expires_at);
                    if (isNaN(exp.getTime())) return send(res, 400, { ok: false, error: 'Ngày hết hạn không hợp lệ' });
                    token.expires_at = exp.toISOString();
                }
                const days = parseInt(body.days, 10);
                if (body.expires_at === undefined && days >= 1 && days <= 3650) token.expires_at = new Date(Date.now() + days * 86400000).toISOString();
                saveStore();
                return send(res, 200, { ok: true, token: publicToken(token) });
            }
            if (parts[2] === 'revoke' && req.method === 'POST') {
                token.revoked = true;
                saveStore();
                return send(res, 200, { ok: true, token: publicToken(token) });
            }
            if (parts.length === 2 && req.method === 'DELETE') {
                s.tokens = s.tokens.filter(t => t.id !== token.id);
                saveStore();
                return send(res, 200, { ok: true });
            }
        }

        if (route === 'devices') {
            if (parts.length === 1 && req.method === 'GET') {
                const list = Object.values(s.devices)
                    .sort((a, b) => String(b.last_seen).localeCompare(String(a.last_seen)))
                    .map(deviceListItem);
                return send(res, 200, { ok: true, devices: list, server_time: new Date().toISOString(), interval_hours: s.settings.interval_hours || DEFAULT_INTERVAL_HOURS });
            }
            const device = s.devices[String(parts[1] || '').toLowerCase()];
            if (!device) return send(res, 404, { ok: false, error: 'Không tìm thấy thiết bị' });
            if (parts.length === 2 && req.method === 'GET') return send(res, 200, { ok: true, device: deviceDetail(device) });
            if (parts.length === 2 && req.method === 'DELETE') {
                delete s.devices[device.device_id];
                saveStore();
                return send(res, 200, { ok: true });
            }
            if (parts[2] === 'baseline' && req.method === 'POST') {
                const body = await readBody(req, 64 * 1024);
                device.baseline = {
                    at: new Date().toISOString(),
                    by: String(body.by || 'Quản trị viên').slice(0, 120),
                    fp: core.fingerprint(device.report)
                };
                saveStore();
                return send(res, 200, { ok: true, baseline: device.baseline });
            }
        }

        if (route === 'import' && req.method === 'POST') {
            const body = await readBody(req, MAX_BODY);
            const reports = Array.isArray(body.reports) ? body.reports : [body.report || body];
            const results = [];
            for (const report of reports) {
                const invalid = validateReport(report);
                if (invalid) { results.push({ ok: false, error: invalid }); continue; }
                // Không để file JSON cũ ghi đè dữ liệu mới hơn của cùng máy
                const existing = s.devices[report.device_id.toLowerCase()];
                const oldAt = existing && existing.report && Date.parse(existing.report.collected_at);
                const newAt = Date.parse(report.collected_at);
                if (oldAt && newAt && newAt < oldAt) {
                    results.push({ ok: true, device_id: report.device_id.toLowerCase(), hostname: report.system.hostname, status: 'skipped_older' });
                    continue;
                }
                const { isNew } = upsertDevice(report, { source: 'import' });
                results.push({ ok: true, device_id: report.device_id.toLowerCase(), hostname: report.system.hostname, status: isNew ? 'created' : 'updated' });
            }
            saveStore();
            return send(res, 200, { ok: true, results });
        }

        if (route === 'settings' && req.method === 'POST') {
            const body = await readBody(req, 64 * 1024);
            const hours = parseInt(body.interval_hours, 10);
            if (hours >= 1 && hours <= 168) s.settings.interval_hours = hours;
            saveStore();
            return send(res, 200, { ok: true, settings: s.settings });
        }

        return send(res, 404, { ok: false, error: 'Endpoint không tồn tại' });
    } catch (err) {
        return send(res, err.status || 500, { ok: false, error: err.message || 'Lỗi máy chủ' });
    }
}

module.exports = { handle, configure, flush, loadStore };
