// =================================================================
// agent-sync.js — Kết nối dữ liệu Windows Agent với Danh sách tài sản
// - Lấy danh sách thiết bị từ API máy chủ (/api/agent/devices)
//   hoặc từ kho cục bộ (chế độ offline: nhập file JSON trên host tĩnh)
// - Đồng bộ thiết bị -> bảng assets (LocalDB): tạo mới / liên kết / cập nhật cấu hình
// - Ghi lịch sử tài sản khi phát hiện thay đổi phần cứng
// =================================================================
(function () {
    'use strict';

    const core = window.QLTSAgentCore;
    const SETTINGS_KEY = 'qlts_agent_settings';
    const LOCAL_DEVICES_KEY = 'qlts_agent_devices_local';
    const CREATED_MAP_KEY = 'qlts_agent_created_assets';
    const API_BASE = 'api/agent';

    const DEFAULT_SETTINGS = { autoCreate: true, autoUpdate: true };

    function readJson(key, fallback) {
        try {
            const raw = localStorage.getItem(key);
            return raw ? JSON.parse(raw) : fallback;
        } catch (e) {
            return fallback;
        }
    }

    function writeJson(key, value) {
        localStorage.setItem(key, JSON.stringify(value));
    }

    function getSettings() {
        return Object.assign({}, DEFAULT_SETTINGS, readJson(SETTINGS_KEY, {}));
    }

    function saveSettings(patch) {
        const next = Object.assign(getSettings(), patch || {});
        writeJson(SETTINGS_KEY, next);
        return next;
    }

    // ---------------- API ----------------
    async function api(path, options) {
        const opts = Object.assign({ method: 'GET' }, options || {});
        const init = { method: opts.method, headers: {}, cache: 'no-store' };
        if (opts.body !== undefined) {
            init.headers['Content-Type'] = 'application/json';
            init.body = JSON.stringify(opts.body);
        }
        let res;
        try {
            res = await fetch(`${API_BASE}/${path}`, init);
        } catch (e) {
            const err = new Error('Không kết nối được máy chủ Agent');
            err.offline = true;
            throw err;
        }
        let data = null;
        const type = res.headers.get('content-type') || '';
        if (type.indexOf('application/json') !== -1) {
            data = await res.json().catch(() => null);
        }
        if (!res.ok || !data || data.ok === false) {
            const err = new Error((data && data.error) || `Máy chủ trả về lỗi ${res.status}`);
            err.status = res.status;
            // Host tĩnh (Vercel...) không có API -> 404 HTML
            err.offline = !data && [404, 405, 501].indexOf(res.status) !== -1;
            throw err;
        }
        return data;
    }

    // ---------------- Kho cục bộ (offline) ----------------
    function getLocalDevices() {
        const map = readJson(LOCAL_DEVICES_KEY, {});
        return Object.values(map || {});
    }

    function saveLocalReport(report) {
        if (!report || !report.device_id || !report.system) throw new Error('File không phải báo cáo QLTS Agent hợp lệ');
        const map = readJson(LOCAL_DEVICES_KEY, {}) || {};
        const id = String(report.device_id).toLowerCase();
        const now = new Date().toISOString();
        const fp = core.fingerprint(report);
        const device = map[id] || { device_id: id, first_seen: now, history: [], report_count: 0, source: 'import' };
        const last = device.history[device.history.length - 1];
        if (!last || core.diffFingerprint(last.fp, fp).length) device.history.push({ at: report.collected_at || now, fp });
        if (device.history.length > 50) device.history = device.history.slice(-50);
        if (!device.baseline) device.baseline = { at: now, by: 'Tự động (lần đầu)', fp };
        device.report = report;
        device.last_seen = report.collected_at || now;
        device.report_count = (device.report_count || 0) + 1;
        device.software_count = Array.isArray(report.software) ? report.software.length : 0;
        map[id] = device;
        try {
            writeJson(LOCAL_DEVICES_KEY, map);
        } catch (e) {
            // Hết dung lượng localStorage: bỏ danh sách phần mềm để vẫn lưu được cấu hình
            device.report = core.stripHeavy(report);
            writeJson(LOCAL_DEVICES_KEY, map);
        }
        return device;
    }

    function updateLocalDevice(id, patch) {
        const map = readJson(LOCAL_DEVICES_KEY, {}) || {};
        if (!map[id]) return null;
        map[id] = Object.assign(map[id], patch);
        writeJson(LOCAL_DEVICES_KEY, map);
        return map[id];
    }

    function removeLocalDevice(id) {
        const map = readJson(LOCAL_DEVICES_KEY, {}) || {};
        delete map[id];
        writeJson(LOCAL_DEVICES_KEY, map);
    }

    // Lấy danh sách thiết bị: ưu tiên máy chủ, tự đẩy dữ liệu offline lên khi máy chủ sẵn sàng
    async function fetchDevices() {
        try {
            const local = getLocalDevices();
            if (local.length) {
                try {
                    await api('import', { method: 'POST', body: { reports: local.map(d => d.report) } });
                    localStorage.removeItem(LOCAL_DEVICES_KEY);
                } catch (e) {
                    if (e.offline) throw e;
                }
            }
            const data = await api('devices');
            return { source: 'server', devices: data.devices || [], interval_hours: data.interval_hours || 4, server_time: data.server_time };
        } catch (e) {
            if (e.offline) return { source: 'local', devices: getLocalDevices(), interval_hours: 4, error: e };
            return { source: 'error', devices: getLocalDevices(), interval_hours: 4, error: e };
        }
    }

    // ---------------- Đồng bộ tài sản ----------------
    // Dữ liệu từ Agent không đáng tin: bỏ ký tự HTML trước khi ghi vào tài sản
    // (tên tài sản/cấu hình được hiển thị ở nhiều trang khác của ứng dụng)
    function safe(v) {
        return String(v == null ? '' : v).replace(/[<>"'`]/g, '');
    }

    function norm(v) {
        return String(v || '').trim().toUpperCase().replace(/\s+/g, '');
    }

    function findLinkedAsset(device, assets) {
        return assets.find(a => a.agent_device_id && String(a.agent_device_id).toLowerCase() === device.device_id);
    }

    // Serial bo mạch giả/trùng (Huananzhi "HNZ-...", "MB-...", "Default string"...): nhiều máy cùng một serial
    // -> không dùng để ghép tài sản hay ghi vào tài sản, tránh gắn nhầm máy.
    const GENERIC_SERIAL_RE = /^(HNZ-\d{8,}|MB-\d{8,}|DEFAULTSTRING|TOBEFILLEDBYO\.?E\.?M\.?|SYSTEMSERIALNUMBER|NONE|N\/A|0+|1234567890|123456789|O\.?E\.?M)$/i;

    function sharedSerialSet(devices) {
        const count = {};
        (devices || []).forEach(d => {
            const sn = norm(d && d.report && core.summarize(d.report).serial);
            if (sn) count[sn] = (count[sn] || 0) + 1;
        });
        return new Set(Object.keys(count).filter(k => count[k] > 1));
    }

    function usableSerial(device, ctx) {
        const raw = core.summarize(device.report).serial;
        const sn = norm(raw);
        if (!sn || sn.length < 4 || GENERIC_SERIAL_RE.test(sn)) return '';
        if (ctx && ctx.sharedSerials && ctx.sharedSerials.has(sn)) return '';
        return raw;
    }

    function findAssetBySerial(device, assets, ctx) {
        const serial = norm(usableSerial(device, ctx));
        if (!serial) return null;
        return assets.find(a => !a.agent_device_id && (norm(a.serial_number) === serial || norm(a.serial) === serial)) || null;
    }

    async function resolveCategory(report, categories) {
        const laptop = core.isLaptop(report);
        const patterns = laptop
            ? [/^laptop$/i, /laptop|notebook|máy tính xách tay/i]
            : [/^pc$/i, /desktop|máy tính bàn|máy bộ|^pc\b|workstation/i];
        for (const re of patterns) {
            const found = categories.find(c => re.test(String(c.name || '').trim()));
            if (found) return found;
        }
        const name = laptop ? 'Laptop' : 'PC';
        const res = await LocalDB.from('categories').insert({ name });
        const created = res && res.data && res.data[0];
        if (created) categories.push(created);
        return created || { id: null, name };
    }

    function agentFields(device) {
        const r = device.report;
        const s = core.summarize(r);
        return {
            agent_device_id: device.device_id,
            agent_hostname: safe(s.hostname),
            agent_last_seen: device.last_seen || null,
            agent_fp: core.fingerprint(r),
            agent_summary: {
                cpu: s.cpu,
                ram: s.ram_label,
                disk: s.disk_label,
                disk_health: s.disk_health,
                battery_health: s.battery_health,
                os: s.os,
                ip: s.ip || device.last_ip || '',
                mac: s.mac,
                user: s.logged_in_user
            }
        };
    }

    async function addHistory(assetId, action, description) {
        try {
            await LocalDB.from('asset_history').insert({
                asset_id: assetId,
                action,
                description,
                created_by_name: 'Windows Agent'
            });
        } catch (e) { /* không chặn đồng bộ */ }
    }

    async function createAssetForDevice(device, ctx) {
        const r = device.report;
        const s = core.summarize(r);
        const category = await resolveCategory(r, ctx.categories);
        const codes = ctx.assets.map(a => a.asset_code).filter(Boolean);
        const helpers = window.QLTSHelpers;
        const code = helpers && typeof helpers.buildAssetCode === 'function'
            ? helpers.buildAssetCode(category.name, null, codes)
            : 'AG-' + String(ctx.assets.length + 1).padStart(4, '0');
        const record = Object.assign({
            asset_code: code,
            name: safe(`${s.hostname || 'Máy tính'} (${category.name})`),
            config: safe(core.buildConfigText(r)),
            category_id: category.id,
            location: '',
            purchase_date: '',
            user_id: null,
            user_name: '',
            status: 'Stock',
            brand: safe(core.brandLabel(r)),
            serial_number: safe(usableSerial(device, ctx)),
            notes: safe(`Tự động thêm bởi Windows Agent (${s.hostname || device.device_id})`)
        }, agentFields(device));
        const res = await LocalDB.from('assets').insert(record);
        const created = res && res.data && res.data[0];
        if (!created) throw new Error('Không tạo được tài sản');
        ctx.assets.push(created);
        const map = readJson(CREATED_MAP_KEY, {}) || {};
        map[device.device_id] = created.id;
        writeJson(CREATED_MAP_KEY, map);
        await addHistory(created.id, 'Agent: Thêm tài sản', safe(`Tự động thêm từ Windows Agent — máy ${s.hostname}, serial ${usableSerial(device, ctx) || 'N/A (serial bo mạch trùng/không có)'}`));
        return created;
    }

    async function updateAssetFromDevice(asset, device, ctx, options) {
        const r = device.report;
        const s = core.summarize(r);
        const fields = agentFields(device);
        const patch = Object.assign({}, fields);
        if (options.updateConfig) patch.config = safe(core.buildConfigText(r));
        const sn = usableSerial(device, ctx);
        if (sn && !asset.serial_number) patch.serial_number = safe(sn);
        if (!asset.brand) patch.brand = safe(core.brandLabel(r));

        const changes = asset.agent_fp ? core.diffFingerprint(asset.agent_fp, fields.agent_fp) : [];
        const changed = Object.keys(patch).some(k => JSON.stringify(asset[k]) !== JSON.stringify(patch[k]));
        if (!changed) return { updated: false, changes: [] };
        await LocalDB.from('assets').update(patch).eq('id', asset.id);
        Object.assign(asset, patch);
        if (changes.length) {
            await addHistory(asset.id, 'Agent: Thay đổi cấu hình', changes.map(c => `${c.label}: ${c.from} → ${c.to}`).join('\n'));
        }
        return { updated: true, changes };
    }

    async function loadContext() {
        const [assetsRes, catRes, usersRes] = await Promise.all([
            LocalDB.from('assets').select('*'),
            LocalDB.from('categories').select('*'),
            LocalDB.from('users').select('*')
        ]);
        return {
            assets: (assetsRes && assetsRes.data) || [],
            categories: (catRes && catRes.data) || [],
            users: (usersRes && usersRes.data) || []
        };
    }

    // ---------------- Gán người dùng theo tài khoản Windows ----------------
    function plainText(v) {
        return String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
            .replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/\s+/g, ' ').trim();
    }

    // "KMCC\thinh.lv" -> { domain: 'KMCC', login: 'thinh.lv' }; "thinh.lv@kmcc.com" cũng được
    function parseWindowsAccount(raw) {
        const text = String(raw || '').trim();
        if (!text) return null;
        let domain = '';
        let login = text;
        if (text.indexOf('\\') !== -1) {
            domain = text.slice(0, text.lastIndexOf('\\'));
            login = text.slice(text.lastIndexOf('\\') + 1);
        } else if (text.indexOf('@') !== -1) {
            login = text.slice(0, text.indexOf('@'));
            domain = text.slice(text.indexOf('@') + 1);
        }
        login = login.trim();
        return login ? { raw: text, domain, login } : null;
    }

    // YYYY-MM-DD theo giờ máy (giống "ngày cấp phát" ở trang Tài sản)
    function todayLocal() {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    function deviceAccount(device) {
        const sys = (device && device.report && device.report.system) || {};
        return parseWindowsAccount(sys.logged_in_user) || parseWindowsAccount(sys.last_user);
    }

    /**
     * Tìm nhân sự ứng với tài khoản Windows của máy.
     * Chỉ gán chắc chắn khi tài khoản trùng đúng phần trước @ của email (hoặc trùng Mã NV).
     * Trường hợp khác trả về gợi ý để người quản trị kiểm tra.
     */
    function matchUserForDevice(device, users) {
        const account = deviceAccount(device);
        if (!account) return { account: null, user: null, reason: 'Agent không đọc được tài khoản đăng nhập', suggestions: [] };
        const key = account.login.toLowerCase();
        const localPart = (u) => String(u.email || '').toLowerCase().split('@')[0].trim();
        const active = (users || []).filter(u => u && u.id != null);

        const byEmail = active.filter(u => localPart(u) && localPart(u) === key);
        if (byEmail.length === 1) return { account, user: byEmail[0], reason: 'Khớp email', suggestions: [] };
        if (byEmail.length > 1) return { account, user: null, reason: 'Nhiều nhân sự trùng email', suggestions: byEmail };

        const byCode = active.filter(u => u.employee_code && String(u.employee_code).toLowerCase() === key);
        if (byCode.length === 1) return { account, user: byCode[0], reason: 'Khớp mã nhân viên', suggestions: [] };

        // Gợi ý (không tự gán): email có thêm số đuôi (tuan.ta -> tuan.ta1), hoặc trùng họ tên đảo thứ tự
        const suggestions = [];
        const suffixRe = new RegExp('^' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\d+$');
        active.forEach(u => { if (suffixRe.test(localPart(u))) suggestions.push(u); });
        const tokens = (s) => plainText(s).replace(/[._-]+/g, ' ').split(' ').filter(Boolean).sort().join(' ');
        const accTokens = tokens(account.login);
        if (accTokens.indexOf(' ') !== -1) {
            active.forEach(u => { if (tokens(u.name) === accTokens && suggestions.indexOf(u) === -1) suggestions.push(u); });
        }
        let reason = 'Không có nhân sự trùng tài khoản';
        if (/^(administrator|admin|ad|user|guest|owner|pc|may\d*)$/i.test(account.login)) reason = 'Tài khoản dùng chung / quản trị';
        return { account, user: null, reason, suggestions };
    }

    /**
     * Gán người dùng cho tài sản liên kết với các máy Agent.
     * Không ghi đè tài sản đã có người dùng. Trả về danh sách đã gán / chưa xác định.
     */
    async function assignUsersFromAgent(devices, ctxIn) {
        const ctx = ctxIn || await loadContext();
        const report = { assigned: [], already: [], unmatched: [], noAsset: [] };
        for (const device of devices || []) {
            if (!device || !device.report) continue;
            const s = core.summarize(device.report);
            const asset = findLinkedAsset(device, ctx.assets);
            const match = matchUserForDevice(device, ctx.users);
            const row = { device_id: device.device_id, hostname: s.hostname || device.device_id, account: match.account ? match.account.raw : '', asset, user: match.user, reason: match.reason, suggestions: match.suggestions || [] };
            if (!asset) { report.noAsset.push(row); continue; }
            if (asset.user_id) {
                row.currentUser = ctx.users.find(u => String(u.id) === String(asset.user_id)) || null;
                row.conflict = !!(match.user && String(match.user.id) !== String(asset.user_id));
                // Máy Agent đã gán trước khi có ghi "ngày cấp phát" -> bổ sung
                if (!row.conflict && match.user && !asset.assigned_date && asset.user_name === match.user.name) {
                    const fill = { assigned_date: todayLocal() };
                    await LocalDB.from('assets').update(fill).eq('id', asset.id);
                    Object.assign(asset, fill);
                }
                report.already.push(row);
                continue;
            }
            if (!match.user) { report.unmatched.push(row); continue; }
            // Quản trị đã bỏ gán thủ công -> không tự gán lại, để vào danh sách kiểm tra
            if (asset.agent_user_manual) {
                row.suggestions = [match.user];
                row.reason = 'Đã bỏ gán thủ công — không tự gán lại';
                row.user = null;
                report.unmatched.push(row);
                continue;
            }
            const patch = { user_id: match.user.id, user_name: match.user.name, assigned_date: todayLocal() };
            if (!asset.status || asset.status === 'Stock') patch.status = 'Active';
            await LocalDB.from('assets').update(patch).eq('id', asset.id);
            Object.assign(asset, patch);
            await addHistory(asset.id, 'Agent: Gán người dùng', safe(`Gán cho ${match.user.name} theo tài khoản Windows ${match.account.raw} trên máy ${s.hostname}`));
            report.assigned.push(row);
        }
        return report;
    }

    /**
     * Đồng bộ danh sách thiết bị vào tài sản.
     * options.forceCreateIds: tạo tài sản cho các thiết bị này dù tắt tự động
     * options.forceUpdate: cập nhật cấu hình dù tắt tự động
     */
    async function syncDevices(devices, options) {
        const opts = options || {};
        const settings = getSettings();
        const ctx = await loadContext();
        ctx.sharedSerials = sharedSerialSet(devices);
        const createdMap = readJson(CREATED_MAP_KEY, {}) || {};
        const result = { created: [], linked: [], updated: 0, changes: [] };

        for (const device of devices || []) {
            if (!device || !device.report) continue;
            const forceCreate = opts.forceCreateIds && opts.forceCreateIds.indexOf(device.device_id) !== -1;
            let asset = findLinkedAsset(device, ctx.assets);
            let justLinked = false;
            if (!asset) {
                asset = findAssetBySerial(device, ctx.assets, ctx);
                if (asset) {
                    justLinked = true;
                    result.linked.push({ device_id: device.device_id, asset });
                    await addHistory(asset.id, 'Agent: Liên kết', safe(`Liên kết với máy ${core.summarize(device.report).hostname} (khớp serial)`));
                }
            }
            if (asset) {
                const r = await updateAssetFromDevice(asset, device, ctx, { updateConfig: settings.autoUpdate || opts.forceUpdate || justLinked || forceCreate });
                if (r.updated) result.updated++;
                if (r.changes.length) result.changes.push({ asset, changes: r.changes });
                continue;
            }
            // Người dùng đã xóa tài sản do Agent tạo -> không tự tạo lại (trừ khi bấm thủ công)
            const previouslyCreated = createdMap[device.device_id] && !ctx.assets.some(a => String(a.id) === String(createdMap[device.device_id]));
            if (forceCreate || (settings.autoCreate && !previouslyCreated)) {
                const created = await createAssetForDevice(device, ctx);
                result.created.push({ device_id: device.device_id, asset: created });
            }
        }
        if (settings.autoAssignUser !== false) {
            try {
                result.userAssign = await assignUsersFromAgent(devices, ctx);
            } catch (e) {
                console.warn('Agent: lỗi gán người dùng', e);
            }
        }
        return result;
    }

    async function linkDeviceToAsset(device, assetId) {
        const ctx = await loadContext();
        const target = ctx.assets.find(a => String(a.id) === String(assetId));
        if (!target) throw new Error('Không tìm thấy tài sản');
        // Gỡ liên kết cũ (nếu thiết bị đang gắn tài sản khác)
        for (const a of ctx.assets) {
            if (a.agent_device_id && String(a.agent_device_id).toLowerCase() === device.device_id && String(a.id) !== String(assetId)) {
                await LocalDB.from('assets').update({ agent_device_id: null }).eq('id', a.id);
            }
        }
        await updateAssetFromDevice(target, device, ctx, { updateConfig: true });
        await addHistory(target.id, 'Agent: Liên kết', safe(`Liên kết thủ công với máy ${core.summarize(device.report).hostname}`));
        return target;
    }

    async function unlinkDevice(device) {
        const ctx = await loadContext();
        const asset = findLinkedAsset(device, ctx.assets);
        if (!asset) return null;
        await LocalDB.from('assets').update({ agent_device_id: null }).eq('id', asset.id);
        await addHistory(asset.id, 'Agent: Gỡ liên kết', safe(`Gỡ liên kết với máy ${core.summarize(device.report).hostname}`));
        // Không tự tạo lại tài sản mới cho thiết bị này
        const map = readJson(CREATED_MAP_KEY, {}) || {};
        map[device.device_id] = map[device.device_id] || -1;
        writeJson(CREATED_MAP_KEY, map);
        return asset;
    }

    window.QLTSAgentSync = {
        getSettings,
        saveSettings,
        api,
        fetchDevices,
        getLocalDevices,
        saveLocalReport,
        updateLocalDevice,
        removeLocalDevice,
        syncDevices,
        linkDeviceToAsset,
        unlinkDevice,
        loadContext,
        findLinkedAsset,
        matchUserForDevice,
        assignUsersFromAgent
    };

    // Trang Danh sách tài sản: tự đồng bộ thiết bị Agent khi mở trang
    document.addEventListener('DOMContentLoaded', () => {
        if (!document.getElementById('assetTableBody')) return;
        setTimeout(async () => {
            try {
                const { devices } = await fetchDevices();
                if (!devices.length) return;
                const result = await syncDevices(devices);
                const assignedCount = (result.userAssign && result.userAssign.assigned.length) || 0;
                if (!result.created.length && !result.updated && !result.linked.length && !assignedCount) return;
                if (typeof window.fetchAllData === 'function') await window.fetchAllData();
                if (typeof window.applyAssetFilters === 'function') window.applyAssetFilters();
                if (result.created.length || result.linked.length || assignedCount) {
                    const msg = [
                        result.created.length ? `thêm ${result.created.length} tài sản mới` : '',
                        result.linked.length ? `liên kết ${result.linked.length} tài sản` : '',
                        assignedCount ? `gán người dùng cho ${assignedCount} máy` : ''
                    ].filter(Boolean).join(', ');
                    showMiniToast(`Windows Agent: đã ${msg}.`);
                }
            } catch (e) {
                console.warn('Agent sync:', e);
            }
        }, 600);
    });

    function showMiniToast(text) {
        const el = document.createElement('div');
        el.className = 'fixed bottom-4 right-4 z-[100] max-w-sm px-4 py-3 rounded-lg shadow-lg bg-slate-800 text-white text-sm flex items-center gap-2';
        el.innerHTML = '<i class="fa-solid fa-satellite-dish text-sky-400"></i>';
        const span = document.createElement('span');
        span.textContent = text;
        el.appendChild(span);
        document.body.appendChild(el);
        setTimeout(() => el.remove(), 5000);
    }
}());
