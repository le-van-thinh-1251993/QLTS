// =================================================================
// page-agents.js — Trang "Windows Agent"
// Danh sách thiết bị, chi tiết cấu hình, tải bộ cài, quản lý Enrollment Token
// =================================================================
(function () {
    'use strict';

    const core = window.QLTSAgentCore;
    const sync = window.QLTSAgentSync;
    const DEPLOY_PREFS_KEY = 'qlts_agent_deploy_prefs';
    const REFRESH_MS = 60 * 1000;

    const state = {
        source: 'loading',      // server | local | error
        error: null,
        info: null,
        infoError: null,
        devices: [],
        intervalHours: 4,
        tokens: [],
        assets: [],
        tab: 'devices',
        detail: null,           // { device, tab, swQuery }
        loading: false
    };

    // ---------------- Tiện ích ----------------
    const $ = (id) => document.getElementById(id);

    function esc(value) {
        if (value === null || value === undefined) return '';
        return String(value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function dash(value) {
        return (value === null || value === undefined || value === '') ? '<span class="text-slate-400">—</span>' : esc(value);
    }

    function fmtDateTime(iso) {
        if (!iso) return '—';
        const d = new Date(iso);
        if (isNaN(d.getTime())) return '—';
        return d.toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' });
    }

    function fmtDate(iso) {
        if (!iso) return '—';
        const d = new Date(iso);
        if (isNaN(d.getTime())) return '—';
        return d.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' });
    }

    function relTime(iso) {
        if (!iso) return '—';
        const diff = Date.now() - new Date(iso).getTime();
        if (isNaN(diff)) return '—';
        const m = Math.round(diff / 60000);
        if (m < 1) return 'vừa xong';
        if (m < 60) return `${m} phút trước`;
        const h = Math.round(m / 60);
        if (h < 24) return `${h} giờ trước`;
        const d = Math.round(h / 24);
        if (d < 30) return `${d} ngày trước`;
        return fmtDate(iso);
    }

    function isOnline(device) {
        if (device.source === 'import') return false;
        const last = new Date(device.last_seen).getTime();
        return !isNaN(last) && (Date.now() - last) <= (state.intervalHours * 2 + 1) * 3600 * 1000;
    }

    function toast(message, type) {
        const host = $('agentToastHost');
        if (!host) return;
        const palette = {
            success: 'bg-emerald-600 text-white',
            error: 'bg-rose-600 text-white',
            warning: 'bg-amber-500 text-white',
            info: 'bg-slate-800 text-white'
        };
        const icons = { success: 'fa-circle-check', error: 'fa-circle-exclamation', warning: 'fa-triangle-exclamation', info: 'fa-circle-info' };
        const el = document.createElement('div');
        const t = palette[type] ? type : 'info';
        el.className = `pointer-events-auto max-w-sm w-full sm:w-auto px-4 py-3 rounded-lg shadow-lg text-sm flex items-start gap-2.5 transition-all duration-300 ${palette[t]}`;
        el.innerHTML = `<i class="fa-solid ${icons[t]} mt-0.5"></i><span class="flex-1 whitespace-pre-line"></span>`;
        el.querySelector('span').textContent = message;
        host.appendChild(el);
        setTimeout(() => { el.style.opacity = '0'; }, 4200);
        setTimeout(() => el.remove(), 4600);
    }

    async function copyText(text) {
        try {
            if (navigator.clipboard && window.isSecureContext) {
                await navigator.clipboard.writeText(text);
                return true;
            }
        } catch (e) { /* fallback */ }
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        let ok = false;
        try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
        ta.remove();
        return ok;
    }

    function downloadBlob(content, filename, type) {
        const blob = content instanceof Blob ? content : new Blob([content], { type: type || 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
    }

    function openModal(id) {
        const m = $(id);
        if (!m) return;
        m.classList.remove('hidden');
        m.classList.add('flex');
        m.setAttribute('aria-hidden', 'false');
        m.style.pointerEvents = '';
    }

    function closeModal(id) {
        const m = $(id);
        if (!m) return;
        m.classList.add('hidden');
        m.classList.remove('flex');
        m.setAttribute('aria-hidden', 'true');
    }

    function isModalOpen(id) {
        const m = $(id);
        return !!m && !m.classList.contains('hidden');
    }

    // Hộp thoại xác nhận (trả về Promise<boolean>)
    function confirmDialog(title, message, okLabel, okClass) {
        return new Promise(resolve => {
            const modal = $('agentConfirmModal');
            $('agentConfirmTitle').textContent = title;
            $('agentConfirmMessage').textContent = message;
            const okBtn = $('agentConfirmOk');
            okBtn.textContent = okLabel || 'Đồng ý';
            okBtn.className = 'px-5 py-2 text-white rounded-lg font-medium ' + (okClass || 'bg-rose-600 hover:bg-rose-700');
            let done = false;
            const finish = (value) => {
                if (done) return;
                done = true;
                observer.disconnect();
                okBtn.onclick = null;
                $('agentConfirmCancel').onclick = null;
                closeModal('agentConfirmModal');
                resolve(value);
            };
            // Đóng bằng ESC / click nền (handler toàn cục) -> coi như Hủy
            const observer = new MutationObserver(() => { if (modal.classList.contains('hidden')) finish(false); });
            okBtn.onclick = () => finish(true);
            $('agentConfirmCancel').onclick = () => finish(false);
            openModal('agentConfirmModal');
            observer.observe(modal, { attributes: true, attributeFilter: ['class'] });
            setTimeout(() => okBtn.focus(), 30);
        });
    }

    // ---------------- Badge ----------------
    function healthBadge(health) {
        const h = String(health || '').trim();
        const rank = core.healthRank(h);
        if (!h) return '<span class="text-slate-400">—</span>';
        const label = { healthy: 'Tốt', warning: 'Cảnh báo', unhealthy: 'Lỗi', unknown: 'Không rõ' }[h.toLowerCase()] || h;
        const cls = rank >= 3 ? 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300'
            : rank === 2 ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300'
                : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300';
        return `<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold ${cls}">${esc(label)}</span>`;
    }

    function pctColor(pct, invert) {
        // invert=true: giá trị cao là xấu (dung lượng đã dùng, độ chai)
        const v = invert ? pct : 100 - pct;
        if (v >= 90) return 'bg-rose-500';
        if (v >= 75) return 'bg-amber-500';
        return invert ? 'bg-sky-500' : 'bg-emerald-500';
    }

    function bar(pct, colorClass) {
        const p = Math.max(0, Math.min(100, Number(pct) || 0));
        return `<div class="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden"><div class="h-full rounded-full ${colorClass}" style="width:${p}%"></div></div>`;
    }

    function batteryVerdict(wear) {
        if (wear === null || wear === undefined) return { text: 'Không rõ', cls: 'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300' };
        if (wear < 20) return { text: 'Pin tốt', cls: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300' };
        if (wear < 30) return { text: 'Chai nhẹ', cls: 'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300' };
        if (wear < 50) return { text: 'Chai nhiều', cls: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300' };
        return { text: 'Nên thay pin', cls: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300' };
    }

    function statusDot(device) {
        if (device.source === 'import') return '<span class="inline-flex items-center gap-1.5 text-[11px] text-slate-500"><span class="w-2 h-2 rounded-full bg-slate-400"></span>Nhập file</span>';
        return isOnline(device)
            ? '<span class="inline-flex items-center gap-1.5 text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold"><span class="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>Hoạt động</span>'
            : '<span class="inline-flex items-center gap-1.5 text-[11px] text-slate-500"><span class="w-2 h-2 rounded-full bg-slate-400"></span>Quá hạn gửi</span>';
    }

    function osShort(report) {
        const os = (report && report.os) || {};
        return [String(os.name || '').replace(/^Microsoft\s+/i, ''), os.display_version].filter(Boolean).join(' ') || '—';
    }

    // ---------------- Dữ liệu dẫn xuất ----------------
    function deviceInfo(device) {
        if (device._info) return device._info;
        const r = device.report || {};
        const summary = core.summarize(r);
        const alerts = core.computeAlerts(r);
        const baselineChanges = device.baseline && device.baseline.fp ? core.diffFingerprint(device.baseline.fp, core.fingerprint(r)) : [];
        device._info = { summary, alerts, baselineChanges, laptop: core.isLaptop(r) };
        return device._info;
    }

    function assetFor(device) {
        return state.assets.find(a => a.agent_device_id && String(a.agent_device_id).toLowerCase() === device.device_id) || null;
    }

    // Người dùng của tài sản: lấy theo user_id trong mục Nhân sự (giống trang Tài sản).
    // user_name chỉ là bản sao cũ — trang Tài sản không cập nhật trường này khi gán/đổi người.
    function assetUser(asset) {
        if (!asset || asset.user_id === null || asset.user_id === undefined || asset.user_id === '') return null;
        return (state.assignUsers || []).find(u => String(u.id) === String(asset.user_id)) || null;
    }

    function assetUserName(asset) {
        if (!asset || asset.user_id === null || asset.user_id === undefined || asset.user_id === '') return '';
        const u = assetUser(asset);
        return u ? u.name : (asset.user_name || `Nhân sự #${asset.user_id}`);
    }

    function assetStatusText(status) {
        const map = window.STATUS_MAP || {};
        return (map[status] && map[status].text) || status || '';
    }

    // ---------------- Tải dữ liệu ----------------
    async function loadInfo() {
        try {
            state.info = await sync.api('info');
            state.infoError = null;
            state.intervalHours = state.info.interval_hours || 4;
        } catch (e) {
            state.info = null;
            state.infoError = e;
        }
    }

    async function loadTokens() {
        if (!state.info) { state.tokens = []; return; }
        try {
            const data = await sync.api('tokens');
            state.tokens = data.tokens || [];
        } catch (e) {
            state.tokens = [];
        }
    }

    async function loadDevices(options) {
        const opts = options || {};
        const res = await sync.fetchDevices();
        state.source = res.source;
        state.error = res.error || null;
        state.intervalHours = res.interval_hours || state.intervalHours;
        state.devices = (res.devices || []).map(d => Object.assign({}, d, { device_id: String(d.device_id).toLowerCase() }))
            .sort((a, b) => String(b.last_seen || '').localeCompare(String(a.last_seen || '')));
        if (state.devices.length) {
            try {
                const result = await sync.syncDevices(state.devices);
                state.userAssign = result.userAssign || null;
                const assignedNow = state.userAssign ? state.userAssign.assigned.length : 0;
                if (!opts.silent || result.created.length || result.linked.length || assignedNow) reportSync(result, true);
            } catch (e) {
                console.error('Agent sync error', e);
                toast('Lỗi đồng bộ tài sản: ' + e.message, 'error');
            }
        }
        const ctx = await sync.loadContext();
        state.assets = ctx.assets;
        state.assignUsers = ctx.users;
        state.assignDepts = null;
        await ensureAssignLookups();
    }

    function reportSync(result, quietIfNothing) {
        const parts = [];
        const names = (items) => {
            const list = items.map(it => {
                const d = state.devices.find(x => x.device_id === String(it.device_id).toLowerCase());
                return (d && deviceInfo(d).summary.hostname) || (it.asset && (it.asset.asset_code || it.asset.name)) || it.device_id;
            });
            return list.length > 5 ? list.slice(0, 5).join(', ') + ` … (+${list.length - 5})` : list.join(', ');
        };
        if (result.created.length) parts.push(`Thêm mới ${result.created.length} tài sản: ${names(result.created)}`);
        if (result.linked.length) parts.push(`Liên kết ${result.linked.length} tài sản có sẵn (khớp serial): ${names(result.linked)}`);
        if (result.changes.length) parts.push(`${result.changes.length} máy thay đổi cấu hình`);
        const ua = result.userAssign;
        if (ua && ua.assigned.length) parts.push(`Gán người dùng cho ${ua.assigned.length} máy theo tài khoản Windows`);
        if (ua && ua.assigned.length && ua.unmatched.length) parts.push(`${ua.unmatched.length} máy chưa xác định người dùng — bấm "Gán người dùng" để kiểm tra`);
        if (!parts.length) {
            if (!quietIfNothing) toast('Danh sách tài sản đã được cập nhật theo dữ liệu Agent mới nhất.', 'success');
            return;
        }
        toast(parts.join('\n'), 'success');
    }

    async function loadAll(options) {
        if (state.loading) return;
        state.loading = true;
        const btn = $('agentRefreshBtn');
        if (btn) btn.querySelector('i').classList.add('fa-spin');
        try {
            await loadInfo();
            await Promise.all([loadTokens(), loadDevices(options)]);
        } finally {
            state.loading = false;
            if (btn) btn.querySelector('i').classList.remove('fa-spin');
        }
        renderAll();
    }

    // ---------------- Render chung ----------------
    // ---------------- Gán người dùng theo tài khoản Windows ----------------
    function assignNeedsReview(ua) {
        if (!ua) return 0;
        return ua.unmatched.length + ua.noAsset.length + ua.already.filter(r => r.conflict).length;
    }

    function renderAssignBadge() {
        const badge = $('agentAssignBadge');
        if (!badge) return;
        const n = assignNeedsReview(state.userAssign);
        badge.textContent = n;
        badge.classList.toggle('hidden', !n);
        badge.title = n ? `${n} máy cần kiểm tra người dùng` : '';
    }

    async function runUserAssign(open) {
        try {
            const ctx = await sync.loadContext();
            state.assignUsers = ctx.users;
            try {
                const dres = await LocalDB.from('departments').select('*');
                state.assignDepts = new Map(((dres && dres.data) || []).map(d => [String(d.id), d.name]));
            } catch (e) { state.assignDepts = new Map(); }
            state.userAssign = await sync.assignUsersFromAgent(state.devices, ctx);
            state.assets = ctx.assets;
            if (state.userAssign.assigned.length) toast(`Đã gán người dùng cho ${state.userAssign.assigned.length} máy.`, 'success');
        } catch (e) {
            toast('Không gán được người dùng: ' + e.message, 'error');
            return;
        }
        renderAll();
        if (open) {
            renderAssignModal();
            openModal('agentAssignModal');
        }
    }

    // Ô chọn nhân sự có tìm kiếm (Choices.js) — giống modal Tài sản / License
    const userPickers = new Map();

    function destroyUserPickers(scopeEl) {
        userPickers.forEach((inst, el) => {
            if (!scopeEl || scopeEl.contains(el) || !document.body.contains(el)) {
                try { inst.destroy(); } catch (e) { /* ignore */ }
                userPickers.delete(el);
            }
        });
    }

    function initUserPicker(selectEl, selectedId, suggestIds) {
        if (!selectEl) return null;
        const users = (state.assignUsers || [])
            .filter(u => u.status !== 'Đã nghỉ việc' || String(u.id) === String(selectedId))
            .slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'vi'));
        const depts = state.assignDepts || new Map();
        const sug = new Set((suggestIds || []).map(String));
        const toChoice = (u) => ({
            value: String(u.id),
            label: `${sug.has(String(u.id)) ? '★ ' : ''}${u.name}${u.department_id != null && depts.get(String(u.department_id)) ? ' — ' + depts.get(String(u.department_id)) : ''}`,
            customProperties: { email: u.email || '', code: u.employee_code || '' }
        });
        const ordered = users.filter(u => sug.has(String(u.id))).concat(users.filter(u => !sug.has(String(u.id))));
        if (typeof window.Choices !== 'function') {
            selectEl.innerHTML = '<option value="">— Chọn nhân sự —</option>' + ordered.map(u => { const c = toChoice(u); return `<option value="${esc(c.value)}">${esc(c.label)}</option>`; }).join('');
            if (selectedId != null) selectEl.value = String(selectedId);
            return null;
        }
        const inst = new window.Choices(selectEl, {
            placeholder: true,
            placeholderValue: 'Chọn nhân sự...',
            searchPlaceholderValue: 'Tìm tên, email, mã NV...',
            searchFields: ['label', 'value', 'customProperties.email', 'customProperties.code'],
            searchResultLimit: 20,
            shouldSort: false,
            searchEnabled: true,
            itemSelectText: '',
            position: 'bottom',
            noResultsText: 'Không tìm thấy nhân sự',
            noChoicesText: 'Chưa có nhân sự — thêm ở mục Nhân sự'
        });
        inst.setChoices([{ value: '', label: 'Chọn nhân sự...', placeholder: true }].concat(ordered.map(toChoice)), 'value', 'label', true);
        if (selectedId != null && selectedId !== '') inst.setChoiceByValue(String(selectedId));
        userPickers.set(selectEl, inst);
        return inst;
    }

    async function ensureAssignLookups() {
        if (state.assignUsers && state.assignUsers.length && state.assignDepts && state.assignDepts.size) { state._lookupLoaded = true; return; }
        try {
            const [ures, dres] = await Promise.all([LocalDB.from('users').select('*'), LocalDB.from('departments').select('*')]);
            state.assignUsers = (ures && ures.data) || [];
            state.assignDepts = new Map(((dres && dres.data) || []).map(d => [String(d.id), d.name]));
        } catch (e) { /* giữ nguyên */ }
        state._lookupLoaded = true;
    }

    function userOptionLabel(u, depts) {
        const dept = depts && u.department_id != null ? depts.get(String(u.department_id)) : '';
        return `${u.name}${u.email ? ' — ' + u.email : ''}${dept ? ' (' + dept + ')' : ''}`;
    }

    function renderAssignModal() {
        const body = $('agentAssignBody');
        const ua = state.userAssign;
        if (!body || !ua) return;
        destroyUserPickers(body);
        const users = (state.assignUsers || []).slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'vi'));
        const depts = state.assignDepts || new Map();
        const assetLink = (a) => a ? `<a href="assets.html?q=${encodeURIComponent(a.asset_code || a.name)}" class="font-mono text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline">${esc(a.asset_code || a.name)}</a>` : '<span class="text-xs text-slate-400 italic">Chưa vào tài sản</span>';
        const acct = (r) => r.account ? `<code class="text-xs px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-700">${esc(r.account)}</code>` : '<span class="text-xs text-slate-400 italic">không có</span>';
        const section = (title, cls, rows, headers, empty) => `
            <div>
                <h4 class="font-semibold mb-2 ${cls}">${title} <span class="text-slate-400 font-normal">(${rows.length})</span></h4>
                ${rows.length ? `<div class="border rounded-lg dark:border-slate-700"><table class="w-full text-left">
                    <thead class="bg-slate-50 dark:bg-slate-700/50 text-[11px] uppercase text-slate-500 dark:text-slate-400"><tr>${headers.map(h => `<th class="px-3 py-2 font-semibold">${h}</th>`).join('')}</tr></thead>
                    <tbody class="divide-y dark:divide-slate-700">${rows.join('')}</tbody></table></div>` : `<p class="text-xs text-slate-400 italic">${empty}</p>`}
            </div>`;

        const picker = (r) => {
            const sugIds = (r.suggestions || []).map(u => String(u.id)).join(',');
            return `<div class="flex items-center gap-2 min-w-[320px]">
                <div class="flex-1 min-w-0 text-xs"><select id="assignSel-${esc(r.device_id)}" data-user-picker data-suggest="${esc(sugIds)}"></select></div>
                <button data-assign-asset="${esc(r.asset.id)}" data-device-id="${esc(r.device_id)}" class="px-2.5 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white whitespace-nowrap">Gán</button>
            </div>`;
        };

        const review = ua.unmatched.map(r => `<tr>
                <td class="px-3 py-2 font-semibold whitespace-nowrap">${esc(r.hostname)}</td>
                <td class="px-3 py-2">${acct(r)}</td>
                <td class="px-3 py-2 text-xs text-amber-700 dark:text-amber-300">${esc(r.reason)}${r.suggestions.length ? '<br><span class="text-slate-500 dark:text-slate-400">Gợi ý: ' + r.suggestions.map(u => esc(u.name)).join(', ') + '</span>' : ''}</td>
                <td class="px-3 py-2">${assetLink(r.asset)}</td>
                <td class="px-3 py-2">${picker(r)}</td>
            </tr>`);
        const conflicts = ua.already.filter(r => r.conflict).map(r => `<tr>
                <td class="px-3 py-2 font-semibold whitespace-nowrap">${esc(r.hostname)}</td>
                <td class="px-3 py-2">${acct(r)} → <b>${esc(r.user.name)}</b></td>
                <td class="px-3 py-2 text-xs">Tài sản đang gán: <b>${esc(r.currentUser ? r.currentUser.name : assetUserName(r.asset) || '?')}</b></td>
                <td class="px-3 py-2">${assetLink(r.asset)}</td>
            </tr>`);
        const noAsset = ua.noAsset.map(r => `<tr>
                <td class="px-3 py-2 font-semibold whitespace-nowrap">${esc(r.hostname)}</td>
                <td class="px-3 py-2">${acct(r)}</td>
                <td class="px-3 py-2 text-xs">${r.user ? 'Sẽ gán cho <b>' + esc(r.user.name) + '</b> khi thêm vào tài sản' : esc(r.reason)}</td>
            </tr>`);
        const done = ua.assigned.concat(ua.already.filter(r => !r.conflict)).map(r => {
            const u = r.currentUser || r.user;
            return `<tr>
                <td class="px-3 py-2 font-semibold whitespace-nowrap">${esc(r.hostname)}</td>
                <td class="px-3 py-2">${acct(r)}</td>
                <td class="px-3 py-2">${u ? esc(u.name) : esc(assetUserName(r.asset))}${ua.assigned.indexOf(r) !== -1 ? ' <span class="ml-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">vừa gán</span>' : ''}</td>
                <td class="px-3 py-2">${assetLink(r.asset)}</td>
            </tr>`;
        });

        body.innerHTML = [
            section('<i class="fa-solid fa-circle-question text-amber-500 mr-1"></i>Cần kiểm tra — chưa xác định được người dùng', 'text-amber-700 dark:text-amber-300', review, ['Máy', 'Tài khoản Windows', 'Lý do', 'Tài sản', 'Gán thủ công'], 'Không có máy nào cần kiểm tra.'),
            conflicts.length ? section('<i class="fa-solid fa-code-compare text-rose-500 mr-1"></i>Tài khoản Windows khác người đang gán', 'text-rose-700 dark:text-rose-300', conflicts, ['Máy', 'Tài khoản → Nhân sự', 'Hiện tại', 'Tài sản'], '') : '',
            noAsset.length ? section('<i class="fa-solid fa-box-open text-slate-400 mr-1"></i>Máy chưa vào danh sách tài sản', 'text-slate-600 dark:text-slate-300', noAsset, ['Máy', 'Tài khoản Windows', 'Ghi chú'], '') : '',
            section('<i class="fa-solid fa-circle-check text-emerald-500 mr-1"></i>Đã có người dùng', 'text-emerald-700 dark:text-emerald-300', done, ['Máy', 'Tài khoản Windows', 'Người dùng', 'Tài sản'], 'Chưa có máy nào.')
        ].join('');
        body.querySelectorAll('select[data-user-picker]').forEach(sel => {
            const sug = (sel.dataset.suggest || '').split(',').filter(Boolean);
            initUserPicker(sel, sug.length === 1 ? sug[0] : null, sug);
        });
    }

    async function manualAssign(assetId, deviceId) {
        const sel = $('assignSel-' + deviceId);
        const userId = sel && sel.value;
        if (!userId) { toast('Chọn nhân sự trước khi gán.', 'warning'); return; }
        const user = (state.assignUsers || []).find(u => String(u.id) === String(userId));
        const asset = state.assets.find(a => String(a.id) === String(assetId));
        if (!user || !asset) return;
        const today = new Date();
        const patch = { user_id: user.id, user_name: user.name, assigned_date: `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}` };
        if (!asset.status || asset.status === 'Stock') patch.status = 'Active';
        try {
            await LocalDB.from('assets').update(patch).eq('id', asset.id);
            await LocalDB.from('asset_history').insert({ asset_id: asset.id, action: 'Gán người dùng', description: `Gán cho ${user.name} (kiểm tra tài khoản Windows trên trang Agent)`, created_by_name: 'Quản trị' });
            toast(`Đã gán ${asset.asset_code || asset.name} cho ${user.name}.`, 'success');
        } catch (e) {
            toast('Không gán được: ' + e.message, 'error');
            return;
        }
        await runUserAssign(false);
        renderAssignModal();
    }

    function renderAll() {
        renderAssignBadge();
        renderBanner();
        renderStats();
        renderDevices();
        renderTokens();
        renderTokenPicker();
        renderServerSuggestions();
        renderCmdPreview();
    }

    function renderBanner() {
        const el = $('agentServerBanner');
        if (!el) return;
        const box = (cls, icon, html) => `<div class="flex items-start gap-3 p-3.5 rounded-xl border text-sm ${cls}"><i class="fa-solid ${icon} mt-0.5"></i><div class="flex-1 min-w-0 leading-relaxed">${html}</div></div>`;
        if (state.info) {
            const urls = (state.info.lan_urls || []).map(u => `<code class="px-1.5 py-0.5 rounded bg-white/70 dark:bg-slate-900/40 font-mono text-xs">${esc(u.url)}</code>`).join(' ');
            if (state.info.lan_access) {
                el.innerHTML = box('bg-emerald-50 border-emerald-200 text-emerald-800 dark:bg-emerald-900/20 dark:border-emerald-800 dark:text-emerald-200', 'fa-circle-check',
                    `<b>Máy chủ Agent sẵn sàng nhận dữ liệu trong mạng LAN.</b> Địa chỉ cho máy nhân viên: ${urls || '<i>không tìm thấy IP LAN</i>'}`);
            } else {
                el.innerHTML = box('bg-sky-50 border-sky-200 text-sky-800 dark:bg-sky-900/20 dark:border-sky-800 dark:text-sky-200', 'fa-circle-info',
                    `<b>Máy chủ Agent đang chạy — hiện chỉ nhận dữ liệu từ chính máy này</b> (thử nghiệm được ngay). Để máy khác trong mạng gửi về, chạy máy chủ bằng <code class="px-1.5 py-0.5 rounded bg-white/70 dark:bg-slate-900/40 font-mono text-xs">npm run start:lan</code>${urls ? ' rồi dùng địa chỉ ' + urls : ''}.`);
            }
            return;
        }
        if (state.infoError && state.infoError.status === 403) {
            el.innerHTML = box('bg-amber-50 border-amber-200 text-amber-800 dark:bg-amber-900/20 dark:border-amber-800 dark:text-amber-200', 'fa-lock',
                `<b>Bạn đang mở trang từ máy khác.</b> API quản trị Agent (token, danh sách thiết bị) chỉ cho phép trên máy chủ. Đặt biến môi trường <code class="font-mono text-xs">AGENT_ADMIN_LAN=1</code> khi chạy máy chủ để mở cho LAN tin cậy.`);
            return;
        }
        el.innerHTML = box('bg-amber-50 border-amber-200 text-amber-800 dark:bg-amber-900/20 dark:border-amber-800 dark:text-amber-200', 'fa-plug-circle-xmark',
            `<b>Chế độ Offline — không có máy chủ Agent.</b> Trang đang chạy trên host tĩnh nên Agent không gửi trực tiếp được. Bạn vẫn có thể tải Agent (để trống URL máy chủ), chạy trên máy cần thu thập rồi bấm <b>Nhập file JSON</b>. Để nhận dữ liệu tự động, chạy QLTS bằng <code class="font-mono text-xs">npm start</code>.`);
    }

    function renderStats() {
        const devices = state.devices;
        const linked = devices.filter(d => assetFor(d)).length;
        const online = devices.filter(isOnline).length;
        const changed = devices.filter(d => deviceInfo(d).baselineChanges.length).length;
        const alerts = devices.filter(d => deviceInfo(d).alerts.some(a => a.level !== 'info')).length;
        $('agentStatTotal').textContent = devices.length;
        $('agentStatOnline').textContent = online;
        $('agentStatLinked').textContent = linked;
        $('agentStatChanged').textContent = changed;
        $('agentStatAlerts').textContent = alerts;
        $('agentTabDeviceCount').textContent = devices.length;
    }

    // ---------------- Tab ----------------
    function setTab(tab) {
        state.tab = tab;
        document.querySelectorAll('.agent-tab').forEach(btn => {
            const active = btn.dataset.agentTab === tab;
            btn.classList.toggle('border-sky-600', active);
            btn.classList.toggle('text-sky-700', active);
            btn.classList.toggle('dark:text-sky-400', active);
            btn.classList.toggle('border-transparent', !active);
            btn.classList.toggle('text-slate-500', !active);
            btn.classList.toggle('dark:text-slate-400', !active);
            btn.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        document.querySelectorAll('.agent-panel').forEach(p => p.classList.toggle('hidden', p.id !== `agentPanel-${tab}`));
    }

    // ---------------- Danh sách thiết bị ----------------
    const NEW_DEVICE_MS = 24 * 3600 * 1000;
    function addedAgoMs(d) {
        const t = Date.parse(d.first_seen || '');
        return isNaN(t) ? Infinity : Date.now() - t;
    }
    function isNewDevice(d) { return addedAgoMs(d) <= NEW_DEVICE_MS; }

    function sortDevices(list) {
        const mode = ($('agentDeviceSort') && $('agentDeviceSort').value) || 'last_seen';
        const byStr = (k) => (a, b) => String(b[k] || '').localeCompare(String(a[k] || ''));
        if (mode === 'first_seen') return list.sort(byStr('first_seen'));
        if (mode === 'name') {
            const name = d => String(deviceInfo(d).summary.hostname || d.device_id || '');
            return list.sort((a, b) => name(a).localeCompare(name(b), 'vi', { numeric: true }));
        }
        return list.sort(byStr('last_seen'));
    }

    function filteredDevices() {
        const q = ($('agentDeviceSearch').value || '').trim().toLowerCase();
        const f = $('agentDeviceFilter').value;
        return sortDevices(state.devices.filter(d => {
            const info = deviceInfo(d);
            const s = info.summary;
            const asset = assetFor(d);
            if (f === 'new24h' && addedAgoMs(d) > NEW_DEVICE_MS) return false;
            if (f === 'new7d' && addedAgoMs(d) > 7 * NEW_DEVICE_MS) return false;
            if (f === 'online' && !isOnline(d)) return false;
            if (f === 'offline' && isOnline(d)) return false;
            if (f === 'alerts' && !info.alerts.some(a => a.level !== 'info')) return false;
            if (f === 'changed' && !info.baselineChanges.length) return false;
            if (f === 'unlinked' && asset) return false;
            if (f === 'linked' && !asset) return false;
            if (f === 'laptop' && !info.laptop) return false;
            if (f === 'desktop' && info.laptop) return false;
            if (!q) return true;
            const hay = [s.hostname, s.model, s.manufacturer, s.serial, s.cpu, s.os, s.ip, s.mac, s.logged_in_user, d.last_ip, d.device_id,
                asset && asset.asset_code, asset && asset.name, assetUserName(asset)].join(' ').toLowerCase();
            return hay.indexOf(q) !== -1;
        }));
    }

    function renderDevices() {
        const tbody = $('agentDeviceTbody');
        if (!tbody) return;
        const cur = $('agentDeviceFilter').value;
        document.querySelectorAll('.agent-stat-card').forEach(c => {
            const on = c.dataset.statFilter === cur;
            c.classList.toggle('ring-2', on);
            c.classList.toggle('ring-sky-400', on);
            c.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        const list = filteredDevices();
        if (!state.devices.length) {
            tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-14 text-center">
                <div class="mx-auto w-14 h-14 rounded-2xl bg-sky-50 dark:bg-sky-900/30 text-sky-500 flex items-center justify-center text-2xl mb-3"><i class="fa-solid fa-satellite-dish"></i></div>
                <p class="font-semibold text-slate-700 dark:text-slate-200">Chưa có thiết bị nào gửi dữ liệu</p>
                <p class="text-xs text-slate-500 dark:text-slate-400 mt-1 mb-4">Tải Agent và chạy trên máy cần thu thập — thiết bị sẽ xuất hiện tại đây và tự động thêm vào danh sách tài sản.</p>
                <button data-act="go-deploy" class="px-4 py-2 bg-sky-600 hover:bg-sky-700 text-white text-sm font-semibold rounded-lg"><i class="fa-solid fa-download mr-1.5"></i>Tải Agent</button>
            </td></tr>`;
            return;
        }
        if (!list.length) {
            tbody.innerHTML = '<tr><td colspan="7" class="px-4 py-10 text-center text-slate-400">Không có thiết bị khớp bộ lọc.</td></tr>';
            return;
        }
        tbody.innerHTML = list.map(d => {
            const info = deviceInfo(d);
            const s = info.summary;
            const asset = assetFor(d);
            const crit = info.alerts.filter(a => a.level === 'critical').length;
            const warn = info.alerts.length - crit;
            const badges = [
                isNewDevice(d) ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300" title="Ghi nhận lần đầu: ${esc(fmtDateTime(d.first_seen))} (${esc(relTime(d.first_seen))})"><i class="fa-solid fa-star mr-0.5"></i>MỚI</span>` : '',
                crit ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300" title="${esc(info.alerts.map(a => a.text).join('\n'))}"><i class="fa-solid fa-circle-exclamation mr-0.5"></i>${crit}</span>` : '',
                warn ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300" title="${esc(info.alerts.map(a => a.text).join('\n'))}"><i class="fa-solid fa-triangle-exclamation mr-0.5"></i>${warn}</span>` : '',
                info.baselineChanges.length ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300" title="Khác cấu hình chuẩn: ${esc(info.baselineChanges.map(c => c.label).join(', '))}"><i class="fa-solid fa-code-compare mr-0.5"></i>Đổi cấu hình</span>` : ''
            ].join(' ');
            const bat = s.battery_health;
            const batCell = bat === null || bat === undefined
                ? `<span class="text-xs text-slate-400">${info.laptop ? 'Không đọc được' : '—'}</span>`
                : `<div class="w-24"><div class="flex justify-between text-xs mb-1"><b>${bat}%</b><span class="text-slate-400">${s.battery_cycles !== null ? s.battery_cycles + ' lần' : ''}</span></div>${bar(bat, pctColor(bat, false))}</div>`;
            const assetCell = asset
                ? `<a href="assets.html?q=${encodeURIComponent(asset.asset_code || asset.name)}" class="font-mono text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline">${esc(asset.asset_code || asset.name)}</a>
                   <div class="text-[11px] ${assetUserName(asset) ? 'text-slate-600 dark:text-slate-300' : 'text-slate-400 italic'}">${esc(assetUserName(asset) || 'Chưa gán người dùng')}</div>`
                : `<span class="text-[11px] text-slate-400 italic block mb-1">Chưa vào tài sản</span>
                   <button data-act="create-asset" data-id="${esc(d.device_id)}" class="px-2 py-0.5 text-[11px] font-semibold rounded bg-indigo-50 text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-900/40 dark:text-indigo-300"><i class="fa-solid fa-plus mr-0.5"></i>Thêm</button>`;
            const act = d.report && d.report.os && d.report.os.activation;
            return `<tr class="hover:bg-slate-50 dark:hover:bg-slate-700/40 cursor-pointer" data-act="open" data-id="${esc(d.device_id)}">
                <td class="px-3 py-3">
                    <div class="flex items-start gap-3">
                        <span class="w-9 h-9 shrink-0 rounded-lg ${info.laptop ? 'bg-sky-50 text-sky-600 dark:bg-sky-900/30 dark:text-sky-400' : 'bg-indigo-50 text-indigo-600 dark:bg-indigo-900/30 dark:text-indigo-400'} flex items-center justify-center"><i class="fa-solid ${info.laptop ? 'fa-laptop' : 'fa-desktop'}"></i></span>
                        <div class="min-w-0">
                            <div class="font-semibold text-slate-800 dark:text-slate-100 flex flex-wrap items-center gap-1.5">${esc(s.hostname || d.device_id)} ${badges}</div>
                            <div class="text-xs text-slate-500 dark:text-slate-400 truncate max-w-[200px]" title="${esc(core.brandLabel(d.report))}">${dash(core.brandLabel(d.report))}</div>
                            <div class="text-[11px] font-mono text-slate-400">${s.serial ? 'SN: ' + esc(s.serial) : ''}</div>
                        </div>
                    </div>
                </td>
                <td class="px-3 py-3">
                    <div class="text-xs text-slate-700 dark:text-slate-200 truncate max-w-[220px]" title="${esc(s.cpu)}">${dash(s.cpu)}</div>
                    <div class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5"><b class="text-slate-700 dark:text-slate-200">RAM ${esc(s.ram_label)}</b>${s.ram_type ? ' · ' + esc(s.ram_type) : ''}${s.ram_slots ? ' · ' + esc(s.ram_slots) + ' khe' : ''}</div>
                    <div class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate max-w-[220px]" title="${esc(s.os)}${act ? ' — ' + (act.status === 'Licensed' ? 'Đã kích hoạt' : 'Chưa kích hoạt') : ''}"><i class="fa-brands fa-windows mr-1 ${act ? (act.status === 'Licensed' ? 'text-emerald-500' : 'text-amber-500') : 'text-slate-400'}"></i>${esc(osShort(d.report))}</div>
                </td>
                <td class="px-3 py-3">
                    <div class="text-xs font-semibold">${esc(s.disk_label)} <span class="font-normal text-slate-400">· ${s.disk_count} ổ</span></div>
                    <div class="mt-1">${healthBadge(s.disk_health)}</div>
                </td>
                <td class="px-3 py-3">${batCell}</td>
                <td class="px-3 py-3">
                    ${statusDot(d)}
                    <div class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5" title="${esc(fmtDateTime(d.last_seen))}">${esc(relTime(d.last_seen))}</div>
                    <div class="text-[11px] font-mono text-slate-400">${esc(s.ip || d.last_ip || '')}</div>
                </td>
                <td class="px-3 py-3">${assetCell}</td>
                <td class="px-3 py-3 text-right whitespace-nowrap">
                    <button data-act="open" data-id="${esc(d.device_id)}" title="Xem chi tiết" class="w-8 h-8 inline-flex items-center justify-center rounded-md text-sky-600 hover:bg-sky-50 dark:hover:bg-sky-900/40"><i class="fa-solid fa-eye"></i></button>
                    <button data-act="download-json" data-id="${esc(d.device_id)}" title="Tải dữ liệu JSON" class="w-8 h-8 inline-flex items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-700"><i class="fa-solid fa-file-arrow-down"></i></button>
                    <button data-act="delete-device" data-id="${esc(d.device_id)}" title="Xóa thiết bị" class="w-8 h-8 inline-flex items-center justify-center rounded-md text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/40"><i class="fa-solid fa-trash"></i></button>
                </td>
            </tr>`;
        }).join('');
    }

    async function getFullDevice(deviceId) {
        const device = state.devices.find(d => d.device_id === deviceId);
        if (!device) return null;
        if (state.source !== 'server') return device;
        try {
            const data = await sync.api('devices/' + encodeURIComponent(deviceId));
            return Object.assign({}, data.device, { device_id: String(data.device.device_id).toLowerCase() });
        } catch (e) {
            toast('Không tải được chi tiết: ' + e.message, 'error');
            return device;
        }
    }

    async function handleDeviceAction(act, id) {
        if (act === 'go-deploy') { setTab('deploy'); return; }
        const device = state.devices.find(d => d.device_id === id);
        if (!device) return;
        if (act === 'open') { openDetail(id); return; }
        if (act === 'download-json') {
            const full = await getFullDevice(id);
            const s = deviceInfo(device).summary;
            downloadBlob(JSON.stringify(full.report, null, 2), `QLTS_${s.hostname || id}.json`, 'application/json');
            return;
        }
        if (act === 'create-asset') {
            try {
                const result = await sync.syncDevices([device], { forceCreateIds: [id] });
                const ctx = await sync.loadContext();
                state.assets = ctx.assets;
                const created = result.created[0] || result.linked[0];
                toast(created ? `Đã thêm vào tài sản: ${created.asset.asset_code}` : 'Thiết bị đã có tài sản liên kết.', 'success');
                renderAll();
                if (state.detail && state.detail.device.device_id === id) renderDetail();
            } catch (e) {
                toast('Không thêm được tài sản: ' + e.message, 'error');
            }
            return;
        }
        if (act === 'delete-device') {
            const s = deviceInfo(device).summary;
            const ok = await confirmDialog('Xóa thiết bị khỏi Windows Agent?',
                `Máy: ${s.hostname}\nDữ liệu cấu hình của Agent sẽ bị xóa. Tài sản đã liên kết trong danh sách tài sản vẫn được giữ nguyên.\nNếu Agent vẫn đang cài trên máy, máy sẽ đăng ký lại ở lần gửi kế tiếp (khi token còn hiệu lực).`,
                'Xóa thiết bị');
            if (!ok) return;
            try {
                if (state.source === 'server') await sync.api('devices/' + encodeURIComponent(id), { method: 'DELETE' });
                else sync.removeLocalDevice(id);
                state.devices = state.devices.filter(d => d.device_id !== id);
                if (state.detail && state.detail.device.device_id === id) closeDetail();
                renderAll();
                toast('Đã xóa thiết bị.', 'success');
            } catch (e) {
                toast('Không xóa được: ' + e.message, 'error');
            }
        }
    }

    // ---------------- Chi tiết thiết bị ----------------
    const DETAIL_TABS = [
        { id: 'overview', icon: 'fa-gauge', label: 'Tổng quan' },
        { id: 'hardware', icon: 'fa-microchip', label: 'Cấu hình' },
        { id: 'disks', icon: 'fa-hard-drive', label: 'Ổ đĩa' },
        { id: 'battery', icon: 'fa-battery-three-quarters', label: 'Pin' },
        { id: 'network', icon: 'fa-network-wired', label: 'Mạng & Màn hình' },
        { id: 'software', icon: 'fa-cubes', label: 'Phần mềm' },
        { id: 'history', icon: 'fa-clock-rotate-left', label: 'Lịch sử thay đổi' }
    ];

    async function openDetail(deviceId, tab) {
        const base = state.devices.find(d => d.device_id === deviceId);
        if (!base) { toast('Không tìm thấy thiết bị.', 'warning'); return; }
        state.detail = { device: base, tab: tab || 'overview', swQuery: '', loadingFull: state.source === 'server' };
        renderDetail();
        openModal('agentDeviceModal');
        try { history.replaceState(null, '', '#device=' + encodeURIComponent(deviceId)); } catch (e) { /* ignore */ }
        if (state.source === 'server') {
            const full = await getFullDevice(deviceId);
            if (state.detail && state.detail.device.device_id === deviceId && full) {
                state.detail.device = full;
                state.detail.loadingFull = false;
                renderDetail();
            }
        }
    }

    function closeDetail() {
        state.detail = null;
        closeModal('agentDeviceModal');
        try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* ignore */ }
    }

    function card(title, icon, body, extraHead) {
        return `<div class="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden">
            <div class="px-4 py-2.5 border-b border-slate-100 dark:border-slate-700 flex items-center justify-between gap-2">
                <h4 class="text-sm font-bold text-slate-700 dark:text-slate-200"><i class="fa-solid ${icon} text-sky-500 mr-2"></i>${title}</h4>${extraHead || ''}
            </div>
            <div class="p-4">${body}</div>
        </div>`;
    }

    function kv(rows) {
        return `<dl class="grid grid-cols-[minmax(90px,38%)_1fr] gap-x-3 gap-y-1.5 text-xs">${rows
            .filter(r => r)
            .map(([k, v, mono]) => `<dt class="text-slate-500 dark:text-slate-400">${esc(k)}</dt><dd class="text-slate-800 dark:text-slate-100 text-right break-words ${mono ? 'font-mono' : ''}">${v === null || v === undefined || v === '' ? '<span class="text-slate-400">—</span>' : v}</dd>`)
            .join('')}</dl>`;
    }

    function tile(label, value, sub, extra) {
        return `<div class="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 shadow-sm min-w-0">
            <p class="text-[11px] text-slate-500 dark:text-slate-400">${esc(label)}</p>
            <p class="text-xl font-bold text-sky-700 dark:text-sky-400 font-mono mt-1 truncate" title="${esc(String(value).replace(/<[^>]+>/g, ''))}">${value}</p>
            ${sub ? `<p class="text-[11px] text-slate-400 mt-1 truncate">${sub}</p>` : ''}
            ${extra || ''}
        </div>`;
    }

    function table(headers, rows, emptyText) {
        if (!rows.length) return `<p class="text-xs text-slate-400 text-center py-4">${esc(emptyText || 'Không có dữ liệu')}</p>`;
        return `<div class="overflow-x-auto -mx-4 -mb-4"><table class="w-full text-xs text-left">
            <thead class="bg-slate-50 dark:bg-slate-700/60 text-[10px] uppercase tracking-wide text-slate-500 dark:text-slate-300"><tr>${headers.map(h => `<th class="px-3 py-2 font-bold whitespace-nowrap">${h}</th>`).join('')}</tr></thead>
            <tbody class="divide-y divide-slate-100 dark:divide-slate-700/60">${rows.map(r => `<tr class="hover:bg-slate-50/70 dark:hover:bg-slate-700/30">${r.map(c => `<td class="px-3 py-2 align-top">${c}</td>`).join('')}</tr>`).join('')}</tbody>
        </table></div>`;
    }

    // Máy cài Windows bằng ghost (không sysprep) trùng mã với máy khác: server đã tách riêng theo MAC/ổ cứng
    function cloneNotice(d) {
        const nameOf = id => {
            const x = (state.devices || []).find(v => v.device_id === id);
            return x && x.report && x.report.system && x.report.system.hostname ? x.report.system.hostname : id;
        };
        const siblings = (state.devices || []).filter(v => v.device_id !== d.device_id &&
            ((d.clone_of && (v.device_id === d.clone_of || v.clone_of === d.clone_of)) || v.clone_of === d.device_id));
        if (!d.clone_of && !siblings.length && !d.clone_conflict) return '';
        const names = siblings.map(v => esc(nameOf(v.device_id))).join(', ');
        return `<p class="mt-1 text-[11px] text-amber-700 dark:text-amber-300"><i class="fa-solid fa-clone mr-1"></i>Windows cài bằng ghost/clone, trùng mã máy (MachineGuid)${names ? ' với: <b>' + names + '</b>' : ' với máy khác'}. Hệ thống đã tách riêng theo MAC và serial ổ cứng.</p>`;
    }

    // PowerShell ConvertTo-Json gửi mảng 1 phần tử thành object (vd. laptop chỉ có 1 pin) -> chuẩn hóa về mảng
    function normalizeReport(report) {
        const r = Object.assign({}, report || {});
        const arr = core.toArray;
        ['battery', 'gpus', 'disks', 'volumes', 'network', 'monitors', 'antivirus', 'software'].forEach(k => {
            if (r[k] !== undefined) r[k] = arr(r[k]);
        });
        if (r.memory && r.memory.modules !== undefined) r.memory = Object.assign({}, r.memory, { modules: arr(r.memory.modules) });
        if (r.network) r.network = r.network.map(n => n && typeof n === 'object'
            ? Object.assign({}, n, { ips: arr(n.ips), gateway: arr(n.gateway), dns: arr(n.dns) }) : n).filter(Boolean);
        return r;
    }

    function renderDetail() {
        if (!state.detail) return;
        const d = state.detail.device;
        d._info = null;
        const info = deviceInfo(d);
        const s = info.summary;
        const r = normalizeReport(d.report);
        const asset = assetFor(d);
        const hasBattery = !!core.primaryBattery(r);

        $('agentDeviceHeader').innerHTML = `<div class="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div class="flex items-center gap-3 min-w-0">
                <span class="w-11 h-11 shrink-0 rounded-xl ${info.laptop ? 'bg-sky-50 text-sky-600 dark:bg-sky-900/30 dark:text-sky-400' : 'bg-indigo-50 text-indigo-600 dark:bg-indigo-900/30 dark:text-indigo-400'} flex items-center justify-center text-xl"><i class="fa-solid ${info.laptop ? 'fa-laptop' : 'fa-desktop'}"></i></span>
                <div class="min-w-0">
                    <div class="flex flex-wrap items-center gap-2"><h3 class="text-lg font-bold text-slate-800 dark:text-slate-100">${esc(s.hostname)}</h3>${statusDot(d)}
                        ${asset ? `<a href="assets.html?q=${encodeURIComponent(asset.asset_code || asset.name)}" class="px-2 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-indigo-50 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300 hover:underline"><i class="fa-solid fa-link mr-1"></i>${esc(asset.asset_code)}</a>` : ''}</div>
                    <p class="text-xs text-slate-500 dark:text-slate-400 truncate">${esc(core.brandLabel(r))}${s.serial ? ' · SN ' + esc(s.serial) : ''} · Cập nhật ${esc(fmtDateTime(d.last_seen))}</p>
                    ${cloneNotice(d)}
                </div>
            </div>
            <div class="flex flex-wrap items-center gap-2">
                <button data-dact="baseline" class="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700"><i class="fa-solid fa-shield-halved mr-1"></i>Đặt làm cấu hình chuẩn</button>
                <button data-dact="download-json" class="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700"><i class="fa-solid fa-file-arrow-down mr-1"></i>JSON</button>
                <button data-dact="close" class="w-8 h-8 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700 dark:hover:text-slate-200" title="Đóng (Esc)"><i class="fa-solid fa-xmark text-lg"></i></button>
            </div>
        </div>`;

        const swCount = Array.isArray(r.software) ? r.software.length : (d.software_count || 0);
        $('agentDeviceTabs').innerHTML = DETAIL_TABS
            .filter(t => t.id !== 'battery' || hasBattery || info.laptop)
            .map(t => {
                const active = state.detail.tab === t.id;
                const count = t.id === 'software' ? ` <span class="px-1.5 rounded-full text-[10px] bg-slate-100 dark:bg-slate-700">${swCount}</span>`
                    : t.id === 'history' && info.baselineChanges.length ? ' <span class="w-2 h-2 inline-block rounded-full bg-violet-500"></span>' : '';
                return `<button data-dtab="${t.id}" class="shrink-0 px-3 py-2.5 text-xs sm:text-sm font-semibold border-b-2 -mb-px whitespace-nowrap ${active ? 'border-sky-600 text-sky-700 dark:text-sky-400' : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'}"><i class="fa-solid ${t.icon} mr-1.5"></i>${t.label}${count}</button>`;
            }).join('');

        const renderers = { overview: detailOverview, hardware: detailHardware, disks: detailDisks, battery: detailBattery, network: detailNetwork, software: detailSoftware, history: detailHistory };
        const fn = renderers[state.detail.tab] || detailOverview;
        destroyUserPickers($('agentDeviceBody'));
        $('agentDeviceBody').innerHTML = fn(d, info, r, asset);
        if (state.detail.tab === 'software') bindSoftwareSearch();
        const userSel = $('agentAssignUserSelect');
        if (userSel) {
            if (!state._lookupLoaded) {
                // Chưa có danh sách nhân sự -> tải rồi vẽ lại
                if (!state._lookupLoading) {
                    state._lookupLoading = true;
                    ensureAssignLookups().finally(() => { state._lookupLoading = false; if (state.detail) renderDetail(); });
                }
            } else {
                initUserPicker(userSel, userSel.dataset.selected || null, (userSel.dataset.suggest || '').split(',').filter(Boolean));
            }
        }
    }

    function detailOverview(d, info, r, asset) {
        const s = info.summary;
        const sys = r.system || {};
        const os = r.os || {};
        const act = os.activation || null;
        const bat = core.primaryBattery(r);
        const alerts = info.alerts.slice();
        if (info.baselineChanges.length) alerts.unshift({ level: 'warning', text: `Cấu hình khác so với cấu hình chuẩn: ${info.baselineChanges.map(c => c.label).join(', ')}` });

        const alertBox = alerts.length
            ? `<div class="mb-4 space-y-1.5">${alerts.map(a => `<div class="flex items-start gap-2 px-3 py-2 rounded-lg text-xs border ${a.level === 'critical' ? 'bg-rose-50 border-rose-200 text-rose-700 dark:bg-rose-900/20 dark:border-rose-800 dark:text-rose-300' : 'bg-amber-50 border-amber-200 text-amber-800 dark:bg-amber-900/20 dark:border-amber-800 dark:text-amber-200'}"><i class="fa-solid ${a.level === 'critical' ? 'fa-circle-exclamation' : 'fa-triangle-exclamation'} mt-0.5"></i><span>${esc(a.text)}</span></div>`).join('')}</div>`
            : `<div class="mb-4 flex items-center gap-2 px-3 py-2 rounded-lg text-xs border bg-emerald-50 border-emerald-200 text-emerald-700 dark:bg-emerald-900/20 dark:border-emerald-800 dark:text-emerald-300"><i class="fa-solid fa-circle-check"></i>Không phát hiện vấn đề về sức khỏe phần cứng.</div>`;

        const tiles = `<div class="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
            ${tile('CPU', esc((r.cpu && r.cpu.cores) ? `${r.cpu.cores}C / ${r.cpu.threads}T` : '—'), esc(s.cpu))}
            ${tile('Bộ nhớ RAM', esc(s.ram_label), esc([s.ram_type, s.ram_slots ? s.ram_slots + ' khe' : ''].filter(Boolean).join(' · ')))}
            ${tile('Ổ đĩa', esc(s.disk_label), `${s.disk_count} ổ · ${s.disk_health ? 'Sức khỏe: ' + esc({ Healthy: 'Tốt', Warning: 'Cảnh báo', Unhealthy: 'Lỗi' }[s.disk_health] || s.disk_health) : ''}`)}
            ${bat ? tile('Sức khỏe pin', esc(bat.health_pct !== null && bat.health_pct !== undefined ? bat.health_pct + '%' : '—'), `Chai ${bat.wear_pct !== null && bat.wear_pct !== undefined ? esc(bat.wear_pct) + '%' : '—'} · ${bat.cycle_count !== null && bat.cycle_count !== undefined ? esc(bat.cycle_count) + ' chu kỳ' : '—'}`)
                : tile('Hệ điều hành', esc(os.display_version || '—'), esc(String(os.name || '').replace(/^Microsoft\s+/i, '')))}
        </div>`;

        const sysCard = card('Hệ thống', 'fa-computer', kv([
            ['Tên máy', esc(sys.hostname)],
            ['Hãng', esc(sys.manufacturer)],
            ['Model', esc(sys.model) + (sys.model_code ? ` <span class="text-slate-400">(${esc(sys.model_code)})</span>` : '')],
            ['Serial', esc(sys.serial), true],
            ['Loại máy', esc({ Laptop: 'Laptop', Desktop: 'Máy bàn (Desktop)', Server: 'Máy chủ', Virtual: 'Máy ảo' }[sys.form_factor] || sys.form_factor)],
            ['Domain', esc(sys.part_of_domain ? sys.domain : (sys.domain ? sys.domain + ' (Workgroup)' : ''))],
            ['Người dùng', esc(sys.logged_in_user || sys.last_user)],
            ['IP / MAC', esc([s.ip || d.last_ip, s.mac].filter(Boolean).join(' · ')), true],
            ['UUID', esc(sys.uuid), true]
        ]));

        const osCard = card('Hệ điều hành', 'fa-brands fa-windows', kv([
            ['Phiên bản', esc(String(os.name || '').replace(/^Microsoft\s+/i, ''))],
            ['Version', esc([os.display_version, os.build ? 'build ' + os.build : ''].filter(Boolean).join(' · '))],
            ['Kiến trúc', esc(os.architecture)],
            ['Kích hoạt', act ? (act.status === 'Licensed'
                ? `<span class="text-emerald-600 dark:text-emerald-400 font-semibold"><i class="fa-solid fa-circle-check mr-1"></i>Đã kích hoạt</span>`
                : `<span class="text-amber-600 font-semibold">${esc(act.status)}</span>`) : null],
            ['Kênh / Key', act ? esc([act.channel, act.partial_key ? '*****-' + act.partial_key : ''].filter(Boolean).join(' · ')) : null, true],
            ['Ngày cài Win', esc(fmtDate(os.install_date))],
            ['Khởi động lúc', esc(fmtDateTime(os.last_boot)) + (os.uptime_hours ? ` <span class="text-slate-400">(${esc(os.uptime_hours)} giờ)</span>` : '')],
            ['Antivirus', (r.antivirus || []).length ? (r.antivirus || []).map(a => `<span class="${a.enabled ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600'}">${esc(a.name)}${a.enabled ? '' : ' (tắt)'}</span>`).join('<br>') : null]
        ]));

        let assetBody;
        if (asset) {
            assetBody = kv([
                ['Mã tài sản', `<a class="text-indigo-600 dark:text-indigo-400 hover:underline font-semibold" href="assets.html?q=${encodeURIComponent(asset.asset_code || asset.name)}">${esc(asset.asset_code)}</a>`, true],
                ['Tên', esc(asset.name)],
                ['Trạng thái', esc(assetStatusText(asset.status))],
                ['Người dùng', assetUserName(asset) ? `<b>${esc(assetUserName(asset))}</b>` : '<span class="italic text-slate-400">Chưa gán</span>'],
                ['Vị trí', esc(asset.location)]
            ]) + (() => {
                const users = (state.assignUsers || []).slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'vi'));
                const match = sync.matchUserForDevice(d, users);
                const suggest = match.user || (match.suggestions || [])[0] || null;
                const prefillId = asset.user_id != null && asset.user_id !== '' ? asset.user_id : (suggest ? suggest.id : '');
                const sugIds = [match.user].concat(match.suggestions || []).filter(Boolean).map(u => String(u.id)).join(',');
                const hint = match.account
                    ? `Tài khoản Windows <code class="px-1 rounded bg-slate-100 dark:bg-slate-700">${esc(match.account.raw)}</code>${suggest ? ' → gợi ý <b>' + esc(suggest.name) + '</b>' : ' — không tìm thấy nhân sự trùng'}`
                    : 'Agent không đọc được tài khoản đăng nhập';
                return `<div class="mt-4 pt-3 border-t border-slate-100 dark:border-slate-700">
                    <label class="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">${asset.user_id ? 'Đổi người dùng' : 'Gán người dùng'}</label>
                    <div class="flex gap-2 items-start">
                        <div class="flex-1 min-w-0 text-xs"><select id="agentAssignUserSelect" data-selected="${esc(prefillId)}" data-suggest="${esc(sugIds)}"></select></div>
                        <button data-dact="assign-user" class="px-3 h-10 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white whitespace-nowrap"><i class="fa-solid fa-user-check mr-1"></i>Gán</button>
                        ${asset.user_id ? '<button data-dact="unassign-user" title="Bỏ gán người dùng (đưa về kho)" class="px-2.5 h-9 text-xs font-semibold rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/30"><i class="fa-solid fa-user-xmark"></i></button>' : ''}
                    </div>
                    <p class="text-[11px] text-slate-500 dark:text-slate-400 mt-1">${hint}</p>
                </div>`;
            })() + `<div class="flex flex-wrap gap-2 mt-4">
                <a href="assets.html?q=${encodeURIComponent(asset.asset_code || asset.name)}" class="px-3 py-1.5 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white"><i class="fa-solid fa-arrow-up-right-from-square mr-1"></i>Mở tài sản</a>
                <button data-dact="sync-asset" class="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-700"><i class="fa-solid fa-arrows-rotate mr-1"></i>Cập nhật cấu hình</button>
                <button data-dact="unlink" class="px-3 py-1.5 text-xs font-semibold rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/30"><i class="fa-solid fa-link-slash mr-1"></i>Gỡ liên kết</button>
            </div>`;
        } else {
            const options = state.assets
                .filter(a => !a.agent_device_id)
                .map(a => `<option value="${esc(a.asset_code || '')} — ${esc(a.name || '')}${assetUserName(a) ? ' — ' + esc(assetUserName(a)) : ''}" data-id="${esc(a.id)}"></option>`).join('');
            assetBody = `<p class="text-xs text-slate-500 dark:text-slate-400 mb-3">Thiết bị chưa có trong danh sách tài sản.</p>
                <button data-dact="create-asset" class="w-full px-3 py-2 text-sm font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white"><i class="fa-solid fa-plus mr-1"></i>Thêm vào danh sách tài sản</button>
                <div class="relative my-3 text-center"><span class="px-2 bg-white dark:bg-slate-800 text-[11px] text-slate-400 relative z-10">hoặc liên kết với tài sản có sẵn</span><div class="absolute inset-x-0 top-1/2 border-t border-slate-200 dark:border-slate-700"></div></div>
                <div class="flex gap-2">
                    <input id="agentLinkAssetInput" list="agentLinkAssetList" placeholder="Gõ mã / tên tài sản..." class="flex-1 min-w-0 h-9 px-2.5 text-xs border border-slate-300 rounded-lg dark:bg-slate-700 dark:border-slate-600 dark:text-slate-100">
                    <datalist id="agentLinkAssetList">${options}</datalist>
                    <button data-dact="link" class="px-3 h-9 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-700 whitespace-nowrap">Liên kết</button>
                </div>`;
        }
        // overflow-visible để danh sách chọn nhân sự không bị cắt
        const assetCard = card('Tài sản liên kết', 'fa-link', assetBody).replace('overflow-hidden', 'overflow-visible');

        return alertBox + tiles + `<div class="grid grid-cols-1 lg:grid-cols-3 gap-4">${sysCard}${osCard}${assetCard}</div>`;
    }

    function fpRows(fp, compareTo) {
        if (!fp) return '<p class="text-xs text-slate-400 py-4 text-center">Chưa có cấu hình chuẩn.</p>';
        const fields = ['cpu', 'ram_total', 'ram_modules', 'disks', 'mainboard', 'bios', 'gpus', 'os'];
        return `<dl class="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5 text-xs">${fields.map(k => {
            const v = Array.isArray(fp[k]) ? (fp[k].length ? fp[k].join('<br>') : '—') : esc(fp[k] || '—');
            const val = Array.isArray(fp[k]) ? fp[k].map(esc).join('<br>') || '—' : v;
            const differs = compareTo && JSON.stringify(compareTo[k] || null) !== JSON.stringify(fp[k] || null);
            return `<dt class="text-slate-500 dark:text-slate-400">${esc(core.FP_LABELS[k])}</dt><dd class="text-right font-mono break-words ${differs ? 'text-amber-600 dark:text-amber-400 font-semibold' : 'text-slate-800 dark:text-slate-100'}">${differs ? '<i class="fa-solid fa-code-compare mr-1"></i>' : ''}${val}</dd>`;
        }).join('')}</dl>`;
    }

    function detailHardware(d, info, r) {
        const fp = core.fingerprint(r);
        const baseline = d.baseline;
        const mem = r.memory || {};
        const cpu = r.cpu || {};
        const mb = r.mainboard || {};
        const bios = r.bios || {};
        const mods = mem.modules || [];
        const compare = `<div class="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-4">
            ${card('Cấu hình chuẩn (Baseline)', 'fa-shield-halved', fpRows(baseline && baseline.fp, null),
                baseline ? `<span class="text-[11px] text-slate-400">Xác nhận: ${esc(fmtDateTime(baseline.at))} (${esc(baseline.by || '')})</span>` : '')}
            ${card('Cấu hình thực tế (Snapshot gần nhất)', 'fa-camera', fpRows(fp, baseline && baseline.fp),
                `<span class="text-[11px] text-slate-400">Thu thập: ${esc(fmtDateTime(r.collected_at || d.last_seen))}</span>`)}
        </div>`;

        const ramTiles = `<div class="grid grid-cols-2 gap-3 mb-3">
            ${tile('Dung lượng tổng', esc(core.formatRamGb(mem.total_bytes)), esc([core.summarize(r).ram_type, mem.usable_bytes ? 'Khả dụng ' + core.formatBytes(mem.usable_bytes) : ''].filter(Boolean).join(' · ')))}
            ${tile('Số thanh RAM', esc(`${mods.length}${mem.slots_total ? ' / ' + mem.slots_total : ''} khe`), mem.max_capacity_bytes ? 'Hỗ trợ tối đa ' + esc(core.formatBytes(mem.max_capacity_bytes, 0)) : '')}
        </div>`;
        const ramTable = table(['Khe', 'Dung lượng', 'Loại', 'Bus', 'Hãng', 'Part number'], mods.map(m => [
            esc(m.slot || m.bank || '—'),
            `<b>${esc(core.formatRamGb(m.capacity_bytes))}</b>`,
            esc([m.type, m.form_factor].filter(Boolean).join(' ')),
            esc(m.configured_mhz && m.configured_mhz !== m.speed_mhz ? `${m.configured_mhz} / ${m.speed_mhz} MHz` : (m.speed_mhz ? m.speed_mhz + ' MHz' : '—')),
            esc(m.manufacturer || '—'),
            `<span class="font-mono">${esc(m.part_number || '—')}</span>`
        ]), 'Không đọc được thông tin thanh RAM');

        const gpuTable = table(['Card màn hình', 'VRAM', 'Driver', 'Độ phân giải'], (r.gpus || []).map(g => [
            esc(g.name),
            esc(g.memory_bytes ? core.formatBytes(g.memory_bytes, 0) : '—'),
            esc([g.driver_version, g.driver_date ? fmtDate(g.driver_date) : ''].filter(Boolean).join(' · ')),
            esc([g.resolution, g.refresh_hz ? g.refresh_hz + 'Hz' : ''].filter(Boolean).join(' @ ') || '—')
        ]), 'Không có card màn hình');

        return compare + `<div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
            ${card('Bộ nhớ RAM', 'fa-memory', ramTiles + ramTable)}
            <div class="space-y-4">
                ${card('CPU', 'fa-microchip', kv([
                    ['Tên', esc(cpu.name)],
                    ['Nhân / Luồng', cpu.cores ? esc(`${cpu.cores} nhân / ${cpu.threads} luồng`) : null],
                    ['Xung tối đa', cpu.max_mhz ? esc((cpu.max_mhz / 1000).toFixed(2) + ' GHz') : null],
                    ['Socket', esc(cpu.sockets > 1 ? `${cpu.sockets} × ${cpu.socket || ''}` : cpu.socket)]
                ]))}
                ${card('Mainboard & BIOS', 'fa-server', kv([
                    ['Mainboard', esc([mb.manufacturer, mb.product].filter(Boolean).join(' '))],
                    ['Serial board', esc(mb.serial), true],
                    ['BIOS', esc([bios.manufacturer, bios.version].filter(Boolean).join(' · '))],
                    ['Ngày BIOS', esc(fmtDate(bios.release_date))],
                    ['Chế độ boot', bios.uefi === true ? 'UEFI' : (bios.uefi === false ? 'Legacy BIOS' : null)]
                ]))}
            </div>
        </div><div class="mt-4">${card('Card màn hình (GPU)', 'fa-display', gpuTable)}</div>`;
    }

    function detailDisks(d, info, r) {
        const disks = r.disks || [];
        const noSmart = disks.length && !disks.some(x => x.smart_available);
        const diskTable = table(['STT', 'Model', 'Loại', 'Dung lượng', 'Sức khỏe', 'Nhiệt độ', 'Hao mòn', 'Giờ chạy', 'Serial', 'Phân vùng'], disks.map((x, i) => [
            String(i + 1),
            `<b class="text-slate-800 dark:text-slate-100">${esc(x.model)}</b>${x.firmware ? `<div class="text-[10px] text-slate-400">FW ${esc(x.firmware)}</div>` : ''}`,
            esc([x.bus_type, x.media_type && x.media_type !== 'Unspecified' ? x.media_type : ''].filter(Boolean).join(' ')),
            `<span class="font-mono">${esc(core.formatBytes(x.size_bytes, 0))}</span>`,
            healthBadge(x.health),
            x.temperature_c ? `<span class="${x.temperature_c >= 70 ? 'text-rose-600 font-bold' : ''}">${esc(x.temperature_c)}°C</span>` : '<span class="text-slate-400">—</span>',
            x.wear_pct !== null && x.wear_pct !== undefined ? `<span class="${x.wear_pct >= 70 ? 'text-amber-600 font-bold' : ''}">${esc(x.wear_pct)}%</span>` : '<span class="text-slate-400">—</span>',
            x.power_on_hours ? esc(Number(x.power_on_hours).toLocaleString('vi-VN') + ' h') : '<span class="text-slate-400">—</span>',
            `<span class="font-mono text-[11px]">${esc(x.serial || '—')}</span>`,
            esc((x.volumes || []).join(', ') || '—')
        ]), 'Không đọc được thông tin ổ đĩa');

        const vols = (r.volumes || []).map(v => {
            const used = (v.size_bytes || 0) - (v.free_bytes || 0);
            const pct = v.size_bytes ? used / v.size_bytes * 100 : 0;
            const disk = disks.find(x => x.number === v.disk_number);
            return `<div class="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 shadow-sm">
                <div class="flex items-center justify-between gap-2 mb-2">
                    <div class="flex items-center gap-2 min-w-0"><span class="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300 font-mono text-xs font-bold">${esc(v.letter)}</span>
                        <span class="text-xs font-semibold truncate">${esc(v.label || 'Local Disk')}</span>
                        <span class="text-[10px] px-1 rounded border border-slate-200 dark:border-slate-600 text-slate-500">${esc(v.file_system || '')}</span></div>
                    <span class="text-xs font-bold font-mono ${pct >= 90 ? 'text-rose-600' : pct >= 75 ? 'text-amber-600' : 'text-sky-600'}">${pct.toFixed(1)}%</span>
                </div>
                ${bar(pct, pctColor(pct, true))}
                <div class="flex justify-between text-[11px] text-slate-500 dark:text-slate-400 mt-2 font-mono"><span>Đã dùng: <b class="text-slate-700 dark:text-slate-200">${esc(core.formatBytes(used))}</b></span><span>Trống: <b class="text-emerald-600">${esc(core.formatBytes(v.free_bytes))}</b> / ${esc(core.formatBytes(v.size_bytes))}</span></div>
                ${disk ? `<div class="text-[10px] text-slate-400 mt-1.5"><i class="fa-solid fa-hard-drive mr-1"></i>Disk ${esc(disk.number)}: ${esc(disk.model)}</div>` : ''}
            </div>`;
        }).join('');

        return (noSmart ? `<div class="mb-4 flex items-start gap-2 px-3 py-2 rounded-lg text-xs border bg-sky-50 border-sky-200 text-sky-800 dark:bg-sky-900/20 dark:border-sky-800 dark:text-sky-200"><i class="fa-solid fa-circle-info mt-0.5"></i>Nhiệt độ, hao mòn SSD, số giờ chạy chỉ đọc được khi Agent chạy với quyền Administrator (chế độ "Cài đặt chạy định kỳ" chạy bằng SYSTEM).</div>` : '')
            + card(`Ổ đĩa vật lý (${disks.length})`, 'fa-hard-drive', diskTable)
            + `<h4 class="text-sm font-bold text-slate-700 dark:text-slate-200 mt-5 mb-3"><i class="fa-solid fa-chart-pie text-sky-500 mr-2"></i>Phân vùng (${(r.volumes || []).length})</h4>`
            + (vols ? `<div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">${vols}</div>` : '<p class="text-xs text-slate-400">Không có phân vùng.</p>');
    }

    function detailBattery(d, info, r) {
        const list = (r.battery || []).filter(Boolean);
        if (!list.length) {
            return `<div class="text-center py-12 text-slate-400"><i class="fa-solid fa-battery-empty text-4xl mb-3"></i><p class="text-sm">Không đọc được thông tin pin trên máy này.</p></div>`;
        }
        return list.map((b, i) => {
            const verdict = batteryVerdict(b.wear_pct);
            const charge = b.charge_pct;
            const statusText = b.charging ? 'Đang sạc' : (b.ac_online ? 'Đang cắm sạc' : 'Đang dùng pin');
            return `<div class="${i ? 'mt-5' : ''}">
                <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <h4 class="text-sm font-bold text-slate-700 dark:text-slate-200"><i class="fa-solid fa-car-battery text-amber-500 mr-2"></i>Tình trạng pin ${list.length > 1 ? '#' + (i + 1) : ''} <span class="font-normal text-xs text-slate-500">· ${esc([b.name, b.chemistry].filter(Boolean).join(' · '))}</span></h4>
                    <span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800">${esc(statusText)}</span>
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    ${tile('Mức pin hiện tại', charge !== null && charge !== undefined ? esc(charge + '%') : '—', '', charge !== null && charge !== undefined ? `<div class="mt-2">${bar(charge, pctColor(charge, false))}</div>` : '')}
                    ${tile('Độ chai pin (Wear Level)', b.wear_pct !== null && b.wear_pct !== undefined ? esc(b.wear_pct + '%') : '—', '', `<span class="inline-block mt-2 px-2 py-0.5 rounded text-[11px] font-semibold ${verdict.cls}">${verdict.text}</span>`)}
                    ${tile('Sức khỏe / Dung lượng sạc đầy', b.health_pct !== null && b.health_pct !== undefined ? esc(b.health_pct + '%') : '—', b.full_mwh && b.designed_mwh ? esc(`${Number(b.full_mwh).toLocaleString('vi-VN')} / ${Number(b.designed_mwh).toLocaleString('vi-VN')} mWh`) : '')}
                    ${tile('Số chu kỳ sạc (Cycle Count)', b.cycle_count !== null && b.cycle_count !== undefined ? esc(b.cycle_count + ' lần') : '—', 'Ghi nhận từ ACPI/WMI')}
                </div>
                <div class="mt-3">${card('Thông tin chi tiết', 'fa-circle-info', kv([
                    ['Tên pin', esc(b.name)],
                    ['Nhà sản xuất', esc(b.manufacturer)],
                    ['Hóa học', esc(b.chemistry)],
                    ['Serial', esc(b.serial), true],
                    ['Dung lượng thiết kế', b.designed_mwh ? esc(Number(b.designed_mwh).toLocaleString('vi-VN') + ' mWh') : null],
                    ['Dung lượng sạc đầy', b.full_mwh ? esc(Number(b.full_mwh).toLocaleString('vi-VN') + ' mWh') : null],
                    ['Dung lượng còn lại', b.remaining_mwh ? esc(Number(b.remaining_mwh).toLocaleString('vi-VN') + ' mWh') : null],
                    ['Điện áp', b.voltage_mv ? esc((b.voltage_mv / 1000).toFixed(2) + ' V') : null]
                ]))}</div>
            </div>`;
        }).join('');
    }

    function detailNetwork(d, info, r) {
        const nics = table(['Adapter', 'MAC', 'IP', 'Gateway / DNS', 'Tốc độ / Trạng thái'], (r.network || []).map(n => [
            `<b>${esc(n.connection || n.name)}</b><div class="text-[10px] text-slate-400">${esc(n.name)}</div>`,
            `<span class="font-mono">${esc(n.mac)}</span>`,
            `<span class="font-mono">${(n.ips || []).map(esc).join('<br>') || '—'}</span>${n.dhcp === true ? '<div class="text-[10px] text-slate-400">DHCP</div>' : n.dhcp === false ? '<div class="text-[10px] text-slate-400">IP tĩnh</div>' : ''}`,
            `<span class="font-mono text-[11px]">${(n.gateway || []).map(esc).join(', ') || '—'}<br><span class="text-slate-400">${(n.dns || []).map(esc).join(', ')}</span></span>`,
            `${n.status === 'Connected' ? '<span class="text-emerald-600 dark:text-emerald-400 font-semibold">Đã kết nối</span>' : `<span class="text-slate-400">${esc(n.status === 'Media disconnected' || n.status === 'Disconnected' ? 'Không kết nối' : n.status)}</span>`}${n.speed_mbps ? `<div class="text-[11px]">${esc(n.speed_mbps >= 1000 ? (n.speed_mbps / 1000) + ' Gbps' : n.speed_mbps + ' Mbps')}</div>` : ''}${n.wireless ? '<div class="text-[10px] text-sky-500"><i class="fa-solid fa-wifi mr-1"></i>Wi-Fi</div>' : ''}`
        ]), 'Không có card mạng');
        const mons = table(['Màn hình', 'Hãng', 'Kích thước', 'Năm SX', 'Serial'], (r.monitors || []).map(m => [
            `<b>${esc(m.name || m.product_code || 'Màn hình')}</b>${m.internal ? ' <span class="text-[10px] text-slate-400">(tích hợp)</span>' : ''}`,
            esc(m.manufacturer || '—'),
            esc(m.size_inch ? m.size_inch + '"' : '—'),
            esc(m.year || '—'),
            `<span class="font-mono">${esc(m.serial || '—')}</span>`
        ]), 'Không đọc được thông tin màn hình');
        const avs = (r.antivirus || []).map(a => `<div class="flex items-center justify-between gap-2 py-1.5 text-xs border-b last:border-0 border-slate-100 dark:border-slate-700"><span class="font-semibold">${esc(a.name)}</span><span>${a.enabled ? '<span class="text-emerald-600 dark:text-emerald-400">Đang bật</span>' : '<span class="text-rose-600">Đang tắt</span>'} · ${a.up_to_date === false ? '<span class="text-amber-600">Chưa cập nhật</span>' : '<span class="text-slate-500">Đã cập nhật</span>'}</span></div>`).join('');
        return card('Card mạng', 'fa-network-wired', nics, r.wifi_ssid ? `<span class="text-[11px] text-slate-500"><i class="fa-solid fa-wifi text-sky-500 mr-1"></i>${esc(r.wifi_ssid)}</span>` : '')
            + `<div class="grid grid-cols-1 lg:grid-cols-3 gap-4 mt-4"><div class="lg:col-span-2">${card('Màn hình', 'fa-display', mons)}</div>${card('Bảo mật (Antivirus)', 'fa-shield-virus', avs || '<p class="text-xs text-slate-400">Không có dữ liệu</p>')}</div>`;
    }

    function softwareRows(list, q) {
        const query = (q || '').toLowerCase();
        const filtered = query ? list.filter(s => [s.name, s.publisher, s.version].join(' ').toLowerCase().indexOf(query) !== -1) : list;
        return { filtered, html: filtered.map((s, i) => `<tr class="hover:bg-slate-50/70 dark:hover:bg-slate-700/30">
            <td class="px-3 py-2 text-slate-400">${i + 1}</td>
            <td class="px-3 py-2 font-semibold text-slate-800 dark:text-slate-100">${esc(s.name)}</td>
            <td class="px-3 py-2 font-mono">${esc(s.version || '—')}</td>
            <td class="px-3 py-2">${esc(s.publisher || '—')}</td>
            <td class="px-3 py-2 whitespace-nowrap">${esc(s.install_date ? fmtDate(s.install_date) : '—')}</td>
            <td class="px-3 py-2 text-right whitespace-nowrap">${s.size_mb ? esc(s.size_mb >= 1024 ? (s.size_mb / 1024).toFixed(1) + ' GB' : s.size_mb + ' MB') : '—'}</td>
        </tr>`).join('') };
    }

    function detailSoftware(d, info, r) {
        if (state.detail.loadingFull) return '<p class="text-center text-slate-400 py-10"><i class="fa-solid fa-spinner fa-spin mr-2"></i>Đang tải danh sách phần mềm...</p>';
        const list = Array.isArray(r.software) ? r.software : [];
        if (!list.length) return '<p class="text-center text-slate-400 py-10">Không có dữ liệu phần mềm (Agent chạy với -NoSoftware hoặc dữ liệu đã bị lược bớt).</p>';
        const rows = softwareRows(list, state.detail.swQuery);
        return `<div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
                <div class="relative w-full sm:max-w-xs"><i class="fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-xs"></i>
                <input id="agentSwSearch" value="${esc(state.detail.swQuery)}" placeholder="Tìm phần mềm, nhà phát hành..." class="w-full h-9 pl-8 pr-3 text-xs border border-slate-300 rounded-lg dark:bg-slate-700 dark:border-slate-600 dark:text-slate-100"></div>
                <span id="agentSwCount" class="text-xs text-slate-500">${rows.filtered.length} / ${list.length} phần mềm</span>
            </div>
            <div class="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 overflow-x-auto">
                <table class="w-full text-xs text-left">
                    <thead class="bg-slate-50 dark:bg-slate-700/60 text-[10px] uppercase tracking-wide text-slate-500 dark:text-slate-300"><tr>
                        <th class="px-3 py-2">#</th><th class="px-3 py-2">Tên phần mềm</th><th class="px-3 py-2">Phiên bản</th><th class="px-3 py-2">Nhà phát hành</th><th class="px-3 py-2">Ngày cài</th><th class="px-3 py-2 text-right">Dung lượng</th>
                    </tr></thead>
                    <tbody id="agentSwTbody" class="divide-y divide-slate-100 dark:divide-slate-700/60">${rows.html}</tbody>
                </table>
            </div>`;
    }

    function bindSoftwareSearch() {
        const input = $('agentSwSearch');
        if (!input) return;
        input.addEventListener('input', () => {
            state.detail.swQuery = input.value;
            const list = core.toArray(state.detail.device.report && state.detail.device.report.software);
            const rows = softwareRows(list, input.value);
            $('agentSwTbody').innerHTML = rows.html;
            $('agentSwCount').textContent = `${rows.filtered.length} / ${list.length} phần mềm`;
        });
    }

    function detailHistory(d, info, r) {
        const hist = (d.history || []).slice();
        let timeline;
        if (state.detail.loadingFull) {
            timeline = '<p class="text-center text-slate-400 py-6"><i class="fa-solid fa-spinner fa-spin mr-2"></i>Đang tải...</p>';
        } else if (!hist.length) {
            timeline = '<p class="text-xs text-slate-400 text-center py-4">Chưa có lịch sử.</p>';
        } else {
            timeline = `<ol class="relative border-l-2 border-slate-200 dark:border-slate-700 ml-2 space-y-4">${hist.map((h, i) => {
                const prev = hist[i - 1];
                const changes = prev ? core.diffFingerprint(prev.fp, h.fp) : [];
                return { h, i, changes };
            }).reverse().map(({ h, i, changes }) => `<li class="ml-4">
                <span class="absolute -left-[7px] mt-1 w-3 h-3 rounded-full ${i === 0 ? 'bg-sky-500' : 'bg-violet-500'} ring-4 ring-white dark:ring-slate-900"></span>
                <p class="text-xs font-semibold text-slate-700 dark:text-slate-200">${esc(fmtDateTime(h.at))}</p>
                ${i === 0 ? '<p class="text-xs text-slate-500">Ghi nhận cấu hình lần đầu</p>'
                    : changes.map(c => `<div class="mt-1 text-xs"><b>${esc(c.label)}:</b> <span class="line-through text-rose-500/80">${esc(c.from)}</span> <i class="fa-solid fa-arrow-right text-slate-400 mx-1"></i> <span class="text-emerald-600 dark:text-emerald-400">${esc(c.to)}</span></div>`).join('')}
            </li>`).join('')}</ol>`;
        }
        const baselineInfo = d.baseline
            ? (info.baselineChanges.length
                ? `<div class="space-y-1.5">${info.baselineChanges.map(c => `<div class="text-xs p-2 rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800"><b>${esc(c.label)}</b><div class="mt-0.5"><span class="text-slate-500">Chuẩn:</span> ${esc(c.from)}</div><div><span class="text-slate-500">Hiện tại:</span> <span class="text-amber-700 dark:text-amber-300 font-semibold">${esc(c.to)}</span></div></div>`).join('')}
                   <button data-dact="baseline" class="mt-2 w-full px-3 py-1.5 text-xs font-semibold rounded-lg bg-sky-600 hover:bg-sky-700 text-white"><i class="fa-solid fa-check mr-1"></i>Chấp nhận cấu hình hiện tại làm chuẩn</button></div>`
                : '<p class="text-xs text-emerald-600 dark:text-emerald-400"><i class="fa-solid fa-circle-check mr-1"></i>Cấu hình hiện tại khớp cấu hình chuẩn.</p>')
            : '<p class="text-xs text-slate-400">Chưa có cấu hình chuẩn.</p>';
        const meta = kv([
            ['Lần đầu ghi nhận', esc(fmtDateTime(d.first_seen))],
            ['Lần gửi gần nhất', esc(fmtDateTime(d.last_seen))],
            ['Số lần gửi', esc(d.report_count)],
            ['Nguồn', esc(d.source === 'import' ? 'Nhập file JSON' : 'Agent gửi trực tiếp')],
            ['Phiên bản Agent', esc(r.agent_version)],
            ['Quyền Admin', r.is_admin ? 'Có' : 'Không'],
            ['Thời gian thu thập', r.collect_ms ? esc((r.collect_ms / 1000).toFixed(1) + ' giây') : null],
            ['Mã thiết bị', `<span class="text-[10px]">${esc(d.device_id)}</span>`, true]
        ]);
        return `<div class="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div class="lg:col-span-2">${card('Dòng thời gian thay đổi phần cứng', 'fa-timeline', timeline)}</div>
            <div class="space-y-4">${card('So với cấu hình chuẩn', 'fa-shield-halved', baselineInfo, d.baseline ? `<span class="text-[10px] text-slate-400">${esc(fmtDate(d.baseline.at))}</span>` : '')}${card('Thông tin Agent', 'fa-satellite-dish', meta)}</div>
        </div>`;
    }

    async function handleDetailAction(act) {
        if (!state.detail) return;
        const d = state.detail.device;
        const id = d.device_id;
        if (act === 'close') { closeDetail(); return; }
        if (act === 'download-json') { await handleDeviceAction('download-json', id); return; }
        if (act === 'create-asset') { await handleDeviceAction('create-asset', id); return; }
        if (act === 'baseline') {
            const ok = await confirmDialog('Đặt làm cấu hình chuẩn?', 'Cấu hình phần cứng hiện tại sẽ được dùng làm chuẩn để so sánh và cảnh báo thay đổi (RAM, ổ đĩa, CPU, mainboard...).', 'Xác nhận', 'bg-sky-600 hover:bg-sky-700');
            if (!ok) return;
            const by = (window.currentUserProfile && (window.currentUserProfile.full_name || window.currentUserProfile.name)) || 'Quản trị viên';
            try {
                let baseline;
                if (state.source === 'server') {
                    baseline = (await sync.api(`devices/${encodeURIComponent(id)}/baseline`, { method: 'POST', body: { by } })).baseline;
                } else {
                    baseline = { at: new Date().toISOString(), by, fp: core.fingerprint(d.report) };
                    sync.updateLocalDevice(id, { baseline });
                }
                d.baseline = baseline;
                const listItem = state.devices.find(x => x.device_id === id);
                if (listItem) { listItem.baseline = baseline; listItem._info = null; }
                toast('Đã cập nhật cấu hình chuẩn.', 'success');
                renderAll();
                renderDetail();
            } catch (e) {
                toast('Lỗi: ' + e.message, 'error');
            }
            return;
        }
        if (act === 'sync-asset') {
            await sync.syncDevices([d], { forceUpdate: true });
            state.assets = (await sync.loadContext()).assets;
            toast('Đã cập nhật cột Cấu hình của tài sản.', 'success');
            renderAll();
            renderDetail();
            return;
        }
        if (act === 'assign-user' || act === 'unassign-user') {
            const asset = assetFor(d);
            if (!asset) return;
            let user = null;
            if (act === 'assign-user') {
                const sel = $('agentAssignUserSelect');
                const val = sel ? sel.value : '';
                user = val ? (state.assignUsers || []).find(u => String(u.id) === String(val)) : null;
                if (!user) { toast('Vui lòng chọn nhân sự.', 'warning'); return; }
                if (String(asset.user_id) === String(user.id)) { toast(`Tài sản đã gán cho ${user.name}.`, 'info'); return; }
            } else {
                const ok = await confirmDialog('Bỏ gán người dùng?', `Tài sản ${asset.asset_code || asset.name} sẽ không còn gán cho ${assetUserName(asset) || 'người dùng hiện tại'} và chuyển về Tồn kho.`, 'Bỏ gán');
                if (!ok) return;
            }
            const today = new Date();
            const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
            const patch = user
                ? Object.assign({ user_id: user.id, user_name: user.name, assigned_date: todayStr }, (!asset.status || asset.status === 'Stock') ? { status: 'Active' } : {})
                : { user_id: null, user_name: '', status: 'Stock', assigned_date: null, agent_user_manual: true };
            try {
                await LocalDB.from('assets').update(patch).eq('id', asset.id);
                await LocalDB.from('asset_history').insert({
                    asset_id: asset.id,
                    action: user ? 'Gán người dùng' : 'Thu hồi',
                    description: user ? `Gán cho ${user.name} (từ trang Windows Agent)` : `Bỏ gán ${assetUserName(asset)} (từ trang Windows Agent)`,
                    created_by_name: (window.currentUserProfile && (window.currentUserProfile.full_name || window.currentUserProfile.name)) || 'Quản trị'
                });
                state.assets = (await sync.loadContext()).assets;
                try {
                    const ctx = await sync.loadContext();
                    state.assignUsers = ctx.users;
                    state.userAssign = await sync.assignUsersFromAgent(state.devices, ctx);
                    state.assets = ctx.assets;
                } catch (e) { /* badge cập nhật ở lần làm mới sau */ }
                toast(user ? `Đã gán ${asset.asset_code || asset.name} cho ${user.name}.` : 'Đã bỏ gán người dùng.', 'success');
                renderAll();
                renderDetail();
            } catch (e) {
                toast('Lỗi: ' + e.message, 'error');
            }
            return;
        }
        if (act === 'unlink') {
            const ok = await confirmDialog('Gỡ liên kết tài sản?', 'Tài sản vẫn được giữ trong danh sách nhưng sẽ không còn được Agent cập nhật cấu hình.', 'Gỡ liên kết');
            if (!ok) return;
            await sync.unlinkDevice(d);
            state.assets = (await sync.loadContext()).assets;
            toast('Đã gỡ liên kết.', 'success');
            renderAll();
            renderDetail();
            return;
        }
        if (act === 'link') {
            const input = $('agentLinkAssetInput');
            const val = (input && input.value || '').trim();
            const opt = Array.from(document.querySelectorAll('#agentLinkAssetList option')).find(o => o.value === val);
            const assetId = opt ? opt.dataset.id : null;
            if (!assetId) { toast('Vui lòng chọn tài sản trong danh sách gợi ý.', 'warning'); if (input) input.focus(); return; }
            try {
                const asset = await sync.linkDeviceToAsset(d, assetId);
                state.assets = (await sync.loadContext()).assets;
                toast(`Đã liên kết với ${asset.asset_code}.`, 'success');
                renderAll();
                renderDetail();
            } catch (e) {
                toast('Lỗi: ' + e.message, 'error');
            }
        }
    }

    // ---------------- Triển khai (bộ cài) ----------------
    function deployPrefs() {
        try { return JSON.parse(localStorage.getItem(DEPLOY_PREFS_KEY) || '{}') || {}; } catch (e) { return {}; }
    }

    function saveDeployPrefs() {
        try {
            localStorage.setItem(DEPLOY_PREFS_KEY, JSON.stringify({
                server: $('agentServerUrl').value.trim(),
                mode: currentMode(),
                interval: $('agentInterval').value,
                insecure: $('agentInsecure').checked
            }));
        } catch (e) { /* ignore */ }
    }

    function currentMode() {
        const el = document.querySelector('input[name="agentMode"]:checked');
        return el ? el.value : 'once';
    }

    function deployValues() {
        return {
            server: $('agentServerUrl').value.trim().replace(/\/+$/, ''),
            token: $('agentTokenInput').value.trim(),
            mode: currentMode(),
            interval: parseInt($('agentInterval').value, 10) || 4,
            insecure: $('agentInsecure').checked
        };
    }

    function renderServerSuggestions() {
        const host = $('agentServerSuggestions');
        if (!host) return;
        const urls = [];
        (state.info && state.info.lan_urls || []).forEach(u => urls.push({ url: u.url, label: `LAN (${u.name})` }));
        if (/^https?:/.test(location.origin)) urls.push({ url: location.origin, label: 'Địa chỉ đang mở' });
        const seen = new Set();
        const chips = urls.filter(u => !seen.has(u.url) && seen.add(u.url)).map(u =>
            `<button type="button" data-server="${esc(u.url)}" class="px-2 py-0.5 rounded-md text-[11px] border border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:border-sky-400 hover:text-sky-700"><span class="text-slate-400">${esc(u.label)}:</span> <span class="font-mono">${esc(u.url)}</span></button>`).join('');
        const v = deployValues();
        let warn = '';
        const lanOrigins = (state.info && state.info.lan_urls || []).map(u => u.url.replace(/:\d+$/, ''));
        if (state.info && !state.info.lan_access && lanOrigins.indexOf(v.server.replace(/:\d+(\/.*)?$/, '').replace(/\/.*$/, '')) !== -1) {
            warn = '<p class="w-full text-[11px] text-rose-600 dark:text-rose-400 mt-1"><i class="fa-solid fa-circle-exclamation mr-1"></i>Máy chủ đang chỉ nhận kết nối nội bộ — Agent sẽ KHÔNG gửi được qua IP LAN. Chạy máy chủ bằng <code>npm run start:lan</code> trước.</p>';
        } else if (/\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(v.server)) {
            warn = '<p class="w-full text-[11px] text-amber-600 dark:text-amber-400 mt-1"><i class="fa-solid fa-triangle-exclamation mr-1"></i>Địa chỉ localhost chỉ dùng để thử trên chính máy này. Máy khác cần IP LAN và máy chủ chạy <code>npm run start:lan</code>.</p>';
        } else if (!v.server) {
            warn = '<p class="w-full text-[11px] text-slate-500 mt-1"><i class="fa-solid fa-circle-info mr-1"></i>Để trống: Agent chỉ lưu file JSON ra Desktop để nhập tay.</p>';
        }
        host.innerHTML = chips + warn;
    }

    function renderTokenPicker() {
        const sel = $('agentTokenPicker');
        if (!sel) return;
        const active = state.tokens.filter(t => t.state === 'active');
        sel.innerHTML = '<option value="">— Chọn token —</option>' + active.map(t => `<option value="${esc(t.token)}">${esc(t.name)} (${t.used}/${t.max_uses})</option>`).join('');
        sel.disabled = !active.length;
        const current = $('agentTokenInput').value.trim();
        if (current && active.some(t => t.token === current)) sel.value = current;
        // Tự điền token mới nhất nếu ô đang trống
        if (!current && active.length) {
            $('agentTokenInput').value = active[0].token;
            sel.value = active[0].token;
        }
    }

    function psQuote(value) {
        return "'" + String(value).replace(/'/g, "''") + "'";
    }

    function buildCommands() {
        const v = deployValues();
        const args = [];
        if (v.server) args.push('-Server ' + psQuote(v.server));
        if (v.token) args.push('-Token ' + psQuote(v.token));
        if (v.mode === 'install') args.push('-Install', '-IntervalHours ' + v.interval);
        if (v.insecure) args.push('-Insecure');
        const scriptUrl = (v.server || location.origin) + '/agent/qlts-agent.ps1';
        const direct = `powershell -NoProfile -ExecutionPolicy Bypass -File "\\\\SERVER\\Share\\qlts-agent.ps1" ${args.join(' ')}`;
        const online = `powershell -NoProfile -ExecutionPolicy Bypass -Command "& ([scriptblock]::Create((New-Object Net.WebClient).DownloadString('${scriptUrl}'))) ${args.join(' ').replace(/"/g, '\\"')}"`;
        return { direct, online };
    }

    function renderCmdPreview() {
        const el = $('agentCmdPreview');
        if (!el) return;
        const c = buildCommands();
        el.textContent = `# Tải script trực tiếp từ máy chủ QLTS và chạy (RMM / Run as admin):\n${c.online}\n\n# Hoặc chạy từ thư mục chia sẻ (GPO Startup Script):\n${c.direct}`;
    }

    async function fetchAgentScript() {
        const res = await fetch('agent/qlts-agent.ps1', { cache: 'no-store' });
        if (!res.ok) throw new Error('Không tải được agent/qlts-agent.ps1 (' + res.status + ')');
        return (await res.text()).replace(/^\uFEFF/, '');
    }

    function validateDeploy(requireToken) {
        const v = deployValues();
        if (v.server && !/^https?:\/\/[^\s/]+/i.test(v.server)) {
            toast('URL máy chủ không hợp lệ (phải bắt đầu bằng http:// hoặc https://).', 'warning');
            $('agentServerUrl').focus();
            return null;
        }
        if (v.server && /[%"&^<>|]/.test(v.server)) {
            toast('URL máy chủ chứa ký tự không hợp lệ.', 'warning');
            return null;
        }
        if (requireToken && v.server && !v.token) {
            toast('Vui lòng nhập hoặc tạo Enrollment Token.', 'warning');
            $('agentTokenInput').focus();
            return null;
        }
        if (v.token && !/^[A-Za-z0-9-]+$/.test(v.token)) {
            toast('Token chỉ gồm chữ, số và dấu gạch ngang.', 'warning');
            return null;
        }
        if (requireToken && v.server && !/^ENROLL-/i.test(v.token)) {
            toast(`"${v.token}" không phải token hợp lệ (token có dạng ENROLL-QLTS-...).
Có thể bạn đã nhập TÊN đợt triển khai — hãy chọn token ở ô bên cạnh.`, 'error');
            $('agentTokenInput').focus();
            return null;
        }
        if (state.info && v.server) {
            // Token phải là mã ENROLL-... đang hiệu lực (không phải tên đợt triển khai)
            if (requireToken) {
                const t = state.tokens.find(x => x.token === v.token);
                if (!t) {
                    const byName = state.tokens.find(x => x.name === v.token);
                    toast(byName
                        ? `"${v.token}" là TÊN đợt triển khai, không phải token.\nHãy chọn token ở ô bên cạnh (dạng ENROLL-QLTS-...).`
                        : 'Token không tồn tại trên máy chủ. Hãy chọn token ở ô bên cạnh hoặc tạo token mới.', 'error');
                    $('agentTokenInput').focus();
                    return null;
                }
                if (t.state !== 'active') {
                    toast('Token này đã hết hạn / hết lượt / bị thu hồi. Hãy tạo token mới.', 'error');
                    return null;
                }
            }
            // Server đang chỉ nhận localhost mà URL lại là IP LAN -> Agent sẽ không kết nối được
            const lanOrigins = (state.info.lan_urls || []).map(u => u.url.replace(/:\d+$/, ''));
            const target = v.server.replace(/:\d+(\/.*)?$/, '').replace(/\/.*$/, '');
            if (!state.info.lan_access && lanOrigins.indexOf(target) !== -1) {
                toast('Máy chủ đang chạy chế độ chỉ nhận kết nối nội bộ (npm start) nên Agent không gửi được qua IP LAN.\nHãy chạy máy chủ bằng "npm run start:lan", hoặc dùng URL http://localhost:' + state.info.port + ' nếu chỉ thử trên máy này.', 'error');
                $('agentServerUrl').focus();
                return null;
            }
        }
        return v;
    }

    async function downloadBat() {
        const v = validateDeploy(true);
        if (!v) return;
        saveDeployPrefs();
        let script;
        try { script = await fetchAgentScript(); } catch (e) { toast(e.message, 'error'); return; }
        const lines = [
            '@echo off',
            'setlocal',
            'title QLTS Windows Agent',
            'rem ==== QLTS Windows Agent - bo cai 1-Click (tao tu trang Windows Agent) ====',
            'set "QLTS_SELF=%~f0"',
            `set "QLTS_SERVER=${v.server}"`,
            `set "QLTS_TOKEN=${v.token}"`,
            `set "QLTS_MODE=${v.mode}"`,
            `set "QLTS_INTERVAL=${v.interval}"`,
            `set "QLTS_INSECURE=${v.insecure ? '1' : '0'}"`,
            'set "QLTS_LOG=%PUBLIC%\\QLTS-Agent-log.txt"',
            'if /I not "%QLTS_MODE%"=="install" goto run',
            'net session >nul 2>&1',
            'if not errorlevel 1 goto run',
            'echo  Che do CAI DAT can quyen Administrator - dang yeu cau quyen...',
            'rem Chep ra thu muc Public de cua so Admin luon doc duoc file (tranh loi o mang/thu muc chia se)',
            'copy /y "%~f0" "%PUBLIC%\\QLTS-Agent-Setup.bat" >nul 2>&1',
            'if errorlevel 1 (set "QLTS_ELEV=%~f0") else (set "QLTS_ELEV=%PUBLIC%\\QLTS-Agent-Setup.bat")',
            'powershell -NoProfile -Command "try { Start-Process -FilePath $env:QLTS_ELEV -Verb RunAs -ErrorAction Stop; exit 0 } catch { exit 1 }"',
            'if errorlevel 1 goto noadmin',
            'echo  Da mo cua so Administrator moi, vui long xem ket qua o cua so do.',
            'timeout /t 6 >nul',
            'exit /b 0',
            ':noadmin',
            'echo  Khong duoc cap quyen Administrator: chuyen sang che do CHAY 1 LAN - van gui du lieu, khong cai lich dinh ky.',
            'set "QLTS_MODE=once"',
            ':run',
            'echo.',
            'echo  QLTS Windows Agent - dang thu thap cau hinh may, vui long cho 10-60 giay...',
            'echo.',
            `powershell -NoProfile -ExecutionPolicy Bypass -Command "try{Start-Transcript -Path $env:QLTS_LOG -Force|Out-Null}catch{}; $t=[IO.File]::ReadAllText($env:QLTS_SELF); $m='#'+'##QLTS-AGENT-PS1###'; $i=$t.IndexOf($m); $sb=[ScriptBlock]::Create($t.Substring($i+$m.Length)); $a=@{Server=$env:QLTS_SERVER; Token=$env:QLTS_TOKEN; IntervalHours=[int]$env:QLTS_INTERVAL}; if($env:QLTS_MODE -eq 'install'){$a.Install=$true}; if($env:QLTS_INSECURE -eq '1'){$a.Insecure=$true}; & $sb @a; exit $LASTEXITCODE"`,
            'set "RC=%ERRORLEVEL%"',
            'echo.',
            'if "%RC%"=="0" (echo  [OK] Hoan tat. Ban co the dong cua so nay.) else (echo  [!] Co loi - ma %RC%. Chi tiet: %QLTS_LOG%)',
            'echo.',
            'pause',
            'exit /b %RC%',
            '###QLTS-AGENT-PS1###'
        ];
        const content = lines.join('\r\n') + '\r\n' + script.replace(/\r?\n/g, '\r\n');
        const name = v.mode === 'install' ? 'QLTS-Agent-Setup.bat' : 'QLTS-Agent-RunOnce.bat';
        downloadBlob(content, name, 'application/octet-stream');
        toast(`Đã tải ${name}. Copy sang máy cần thu thập và chạy (double-click).`, 'success');
    }

    async function downloadPs1() {
        try {
            const script = await fetchAgentScript();
            downloadBlob(script.replace(/\r?\n/g, '\r\n'), 'qlts-agent.ps1', 'text/plain');
        } catch (e) {
            toast(e.message, 'error');
        }
    }

    // ---------------- Token ----------------
    function tokenStateBadge(t) {
        const map = {
            active: ['Hiệu lực', 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-800'],
            revoked: ['Đã thu hồi', 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-700 dark:text-slate-300 dark:border-slate-600'],
            expired: ['Hết hạn', 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800'],
            exhausted: ['Hết lượt', 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-900/30 dark:text-rose-300 dark:border-rose-800']
        };
        const [text, cls] = map[t.state] || [t.state, ''];
        return `<span class="px-2 py-0.5 rounded-md border text-[11px] font-semibold ${cls}">${esc(text)}</span>`;
    }

    function maskToken(token) {
        const s = String(token || '');
        return s.length > 18 ? s.slice(0, 14) + '…' + s.slice(-4) : s;
    }

    function renderTokens() {
        const tbody = $('agentTokenTbody');
        if (!tbody) return;
        const form = $('agentTokenForm');
        const disabled = !state.info;
        Array.from(form.elements).forEach(el => { el.disabled = disabled; });
        if (disabled) {
            tbody.innerHTML = `<tr><td colspan="6" class="px-4 py-8 text-center text-xs text-slate-400"><i class="fa-solid fa-plug-circle-xmark mr-1"></i>Cần máy chủ QLTS (npm start) để quản lý Enrollment Token.</td></tr>`;
            return;
        }
        if (!state.tokens.length) {
            tbody.innerHTML = '<tr><td colspan="6" class="px-4 py-8 text-center text-xs text-slate-400">Chưa có token. Tạo token đầu tiên ở form phía trên.</td></tr>';
            return;
        }
        tbody.innerHTML = state.tokens.map(t => `<tr class="hover:bg-slate-50 dark:hover:bg-slate-700/40">
            <td class="px-4 py-3 font-semibold min-w-[140px]">${esc(t.name)}<div class="text-[10px] font-normal text-slate-400">Tạo ${esc(fmtDateTime(t.created_at))}</div></td>
            <td class="px-4 py-3 whitespace-nowrap"><span class="font-mono text-xs" title="${esc(t.token)}">${esc(maskToken(t.token))}</span>
                <button data-tact="copy" data-id="${esc(t.id)}" title="Sao chép" class="ml-1 text-slate-400 hover:text-sky-600"><i class="fa-regular fa-copy"></i></button></td>
            <td class="px-4 py-3 text-center font-mono text-xs whitespace-nowrap">${esc(t.used)} / ${esc(t.max_uses)}</td>
            <td class="px-4 py-3 text-xs whitespace-nowrap">${t.expires_at ? esc(fmtDate(t.expires_at)) : '<span class="text-slate-400">Không hết hạn</span>'}</td>
            <td class="px-4 py-3">${tokenStateBadge(t)}</td>
            <td class="px-4 py-3 text-right whitespace-nowrap">
                ${t.state === 'active' ? `<button data-tact="use" data-id="${esc(t.id)}" class="px-2 py-1 text-[11px] font-semibold rounded bg-sky-50 text-sky-700 hover:bg-sky-100 dark:bg-sky-900/40 dark:text-sky-300">Dùng để tải Agent</button>
                <button data-tact="edit" data-id="${esc(t.id)}" class="px-2 py-1 text-[11px] font-semibold rounded bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-700 dark:text-slate-200">Sửa giới hạn</button>
                <button data-tact="revoke" data-id="${esc(t.id)}" class="px-2 py-1 text-[11px] font-semibold rounded bg-rose-50 text-rose-600 hover:bg-rose-100 dark:bg-rose-900/30 dark:text-rose-300">Thu hồi</button>` : ''}
                <button data-tact="delete" data-id="${esc(t.id)}" title="Xóa token" class="w-7 h-7 inline-flex items-center justify-center rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/30"><i class="fa-solid fa-trash text-xs"></i></button>
            </td>
        </tr>`).join('');
    }

    async function createToken(e) {
        e.preventDefault();
        const name = $('agentTokenName').value.trim();
        if (!name) { toast('Vui lòng nhập tên đợt triển khai.', 'warning'); $('agentTokenName').focus(); return; }
        try {
            const data = await sync.api('tokens', { method: 'POST', body: { name, max_uses: $('agentTokenMax').value, days: $('agentTokenDays').value } });
            const t = data.token;
            $('agentTokenName').value = '';
            const box = $('agentNewTokenBox');
            box.innerHTML = `<p class="text-xs font-semibold text-amber-800 dark:text-amber-200 mb-2">Token mới cho "${esc(t.name)}" — hiệu lực đến ${esc(fmtDate(t.expires_at))}, tối đa ${esc(t.max_uses)} máy:</p>
                <div class="flex flex-wrap items-center gap-2">
                    <code class="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-amber-200 dark:border-amber-700 font-mono text-sm select-all">${esc(t.token)}</code>
                    <button data-tact="copy" data-id="${esc(t.id)}" class="px-3 py-1.5 text-xs font-semibold rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 hover:bg-slate-50"><i class="fa-regular fa-copy mr-1"></i>Sao chép</button>
                    <button data-tact="use" data-id="${esc(t.id)}" class="px-3 py-1.5 text-xs font-semibold rounded-lg bg-sky-600 hover:bg-sky-700 text-white"><i class="fa-solid fa-download mr-1"></i>Dùng để tải Agent</button>
                </div>`;
            box.classList.remove('hidden');
            await loadTokens();
            renderTokens();
            renderTokenPicker();
            toast('Đã tạo Enrollment Token.', 'success');
        } catch (err) {
            toast('Không tạo được token: ' + err.message, 'error');
        }
    }

    function openTokenEdit(t) {
        $('agentTokenEditId').value = t.id;
        $('agentTokenEditName').value = t.name;
        $('agentTokenEditMax').value = t.max_uses;
        $('agentTokenEditMax').min = Math.max(1, t.used || 0);
        $('agentTokenEditUsed').textContent = `(đã dùng ${t.used})`;
        const noExp = !t.expires_at;
        $('agentTokenEditNoExpiry').checked = noExp;
        $('agentTokenEditExpiry').disabled = noExp;
        $('agentTokenEditExpiry').value = t.expires_at ? toDateInput(t.expires_at) : toDateInput(new Date(Date.now() + 365 * 86400000).toISOString());
        $('agentTokenEditError').classList.add('hidden');
        openModal('agentTokenEditModal');
        setTimeout(() => $('agentTokenEditMax').focus(), 30);
    }

    function toDateInput(iso) {
        const d = new Date(iso);
        const pad = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }

    async function saveTokenEdit(e) {
        e.preventDefault();
        const id = $('agentTokenEditId').value;
        const t = state.tokens.find(x => x.id === id);
        const err = $('agentTokenEditError');
        const fail = (msg, field) => { err.textContent = msg; err.classList.remove('hidden'); if (field) $(field).focus(); };
        if (!t) { closeModal('agentTokenEditModal'); return; }
        const name = $('agentTokenEditName').value.trim();
        const max = parseInt($('agentTokenEditMax').value, 10);
        const minMax = Math.max(1, t.used || 0);
        if (!name) return fail('Vui lòng nhập tên đợt triển khai.', 'agentTokenEditName');
        if (!(max >= minMax && max <= 100000)) return fail(`Số máy tối đa phải từ ${minMax} đến 100000.`, 'agentTokenEditMax');
        const body = { name, max_uses: max };
        if ($('agentTokenEditNoExpiry').checked) {
            body.expires_at = null;
        } else {
            const v = $('agentTokenEditExpiry').value;
            if (!v) return fail('Vui lòng chọn ngày hết hạn hoặc tích "Không hết hạn".', 'agentTokenEditExpiry');
            const end = new Date(v + 'T23:59:59');
            if (end.getTime() < Date.now()) return fail('Ngày hết hạn phải từ hôm nay trở đi.', 'agentTokenEditExpiry');
            body.expires_at = end.toISOString();
        }
        try {
            await sync.api(`tokens/${encodeURIComponent(id)}/update`, { method: 'POST', body });
        } catch (ex) {
            return fail(ex.message);
        }
        closeModal('agentTokenEditModal');
        await loadTokens();
        renderTokens();
        renderTokenPicker();
        toast(`Đã cập nhật token "${name}": tối đa ${max} máy, ${body.expires_at ? 'hết hạn ' + fmtDate(body.expires_at) : 'không hết hạn'}.`, 'success');
    }

    async function handleTokenAction(act, id) {
        const t = state.tokens.find(x => x.id === id);
        if (!t) return;
        if (act === 'copy') {
            const ok = await copyText(t.token);
            toast(ok ? 'Đã sao chép token.' : 'Không sao chép được, hãy chọn và copy thủ công.', ok ? 'success' : 'warning');
            return;
        }
        if (act === 'use') {
            $('agentTokenInput').value = t.token;
            renderTokenPicker();
            renderCmdPreview();
            setTab('deploy');
            $('agentServerUrl').focus();
            return;
        }
        if (act === 'edit') { openTokenEdit(t); return; }
        if (act === 'revoke') {
            const ok = await confirmDialog('Thu hồi token?', `Token "${t.name}" sẽ không dùng được để đăng ký máy mới. Các máy đã đăng ký vẫn tiếp tục gửi dữ liệu bình thường.`, 'Thu hồi');
            if (!ok) return;
            try { await sync.api(`tokens/${encodeURIComponent(id)}/revoke`, { method: 'POST', body: {} }); } catch (e) { toast(e.message, 'error'); return; }
        }
        if (act === 'delete') {
            const ok = await confirmDialog('Xóa token?', `Xóa vĩnh viễn token "${t.name}". Các máy đã đăng ký không bị ảnh hưởng.`, 'Xóa');
            if (!ok) return;
            try { await sync.api(`tokens/${encodeURIComponent(id)}`, { method: 'DELETE' }); } catch (e) { toast(e.message, 'error'); return; }
        }
        if ($('agentTokenInput').value.trim() === t.token) $('agentTokenInput').value = '';
        await loadTokens();
        renderTokens();
        renderTokenPicker();
        renderCmdPreview();
        toast(act === 'revoke' ? 'Đã thu hồi token.' : 'Đã xóa token.', 'success');
    }

    // ---------------- Nhập file JSON ----------------
    async function importFiles(files) {
        const reports = [];
        const errors = [];
        for (const file of Array.from(files || [])) {
            try {
                const text = (await file.text()).replace(/^\uFEFF/, '');
                const data = JSON.parse(text);
                const list = Array.isArray(data) ? data : [data];
                list.forEach(r => {
                    if (!r || !r.device_id || !r.system) throw new Error('không phải báo cáo QLTS Agent');
                    reports.push(r);
                });
            } catch (e) {
                errors.push(`${file.name}: ${e.message}`);
            }
        }
        if (reports.length) {
            try {
                if (state.info) {
                    await sync.api('import', { method: 'POST', body: { reports } });
                } else {
                    reports.forEach(r => sync.saveLocalReport(r));
                }
                await loadDevices();
                renderAll();
                toast(`Đã nhập ${reports.length} báo cáo cấu hình.`, 'success');
            } catch (e) {
                errors.push(e.message);
            }
        }
        if (errors.length) toast('Không nhập được:\n' + errors.join('\n'), 'error');
    }

    // ---------------- Khởi tạo ----------------
    function bindEvents() {
        document.querySelectorAll('.agent-tab').forEach(btn => btn.addEventListener('click', () => {
            setTab(btn.dataset.agentTab);
            try { history.replaceState(null, '', btn.dataset.agentTab === 'devices' ? location.pathname : '#' + btn.dataset.agentTab); } catch (e) { /* ignore */ }
        }));
        $('agentRefreshBtn').addEventListener('click', () => loadAll());
        $('agentAssignBtn').addEventListener('click', () => runUserAssign(true));
        $('agentAssignClose').addEventListener('click', () => closeModal('agentAssignModal'));
        $('agentAssignBody').addEventListener('click', (e) => {
            const btn = e.target.closest('[data-assign-asset]');
            if (btn) manualAssign(btn.dataset.assignAsset, btn.dataset.deviceId);
        });
        $('agentGoDeployBtn').addEventListener('click', () => setTab('deploy'));
        $('agentImportBtn').addEventListener('click', () => $('agentImportInput').click());
        $('agentImportInput').addEventListener('change', async (e) => {
            await importFiles(e.target.files);
            e.target.value = '';
        });

        $('agentDeviceSearch').addEventListener('input', renderDevices);
        const applyStatFilter = (card) => {
            const f = card.dataset.statFilter;
            // Bấm lại ô đang chọn -> bỏ lọc
            $('agentDeviceFilter').value = ($('agentDeviceFilter').value === f && f !== 'all') ? 'all' : f;
            setTab('devices');
            renderDevices();
            $('agentPanel-devices').scrollIntoView({ behavior: 'smooth', block: 'start' });
        };
        document.querySelectorAll('.agent-stat-card').forEach(card => {
            card.addEventListener('click', () => applyStatFilter(card));
            card.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); applyStatFilter(card); } });
        });
        $('agentDeviceFilter').addEventListener('change', renderDevices);
        if ($('agentDeviceSort')) $('agentDeviceSort').addEventListener('change', renderDevices);
        $('agentDeviceTbody').addEventListener('click', (e) => {
            const btn = e.target.closest('[data-act]');
            if (!btn) return;
            if (e.target.closest('a')) return;
            e.stopPropagation();
            handleDeviceAction(btn.dataset.act, btn.dataset.id);
        });

        const settings = sync.getSettings();
        $('agentAutoCreate').checked = !!settings.autoCreate;
        $('agentAutoUpdate').checked = !!settings.autoUpdate;
        $('agentAutoCreate').addEventListener('change', async (e) => {
            sync.saveSettings({ autoCreate: e.target.checked });
            if (e.target.checked && state.devices.length) {
                const result = await sync.syncDevices(state.devices);
                state.assets = (await sync.loadContext()).assets;
                reportSync(result, true);
                renderAll();
            }
        });
        $('agentAutoUpdate').addEventListener('change', (e) => sync.saveSettings({ autoUpdate: e.target.checked }));
        $('agentSyncAllBtn').addEventListener('click', async () => {
            if (!state.devices.length) { toast('Chưa có thiết bị để đồng bộ.', 'info'); return; }
            const unlinked = state.devices.filter(d => !assetFor(d)).map(d => d.device_id);
            const result = await sync.syncDevices(state.devices, { forceCreateIds: unlinked, forceUpdate: true });
            state.assets = (await sync.loadContext()).assets;
            reportSync(result, false);
            renderAll();
        });

        // Chi tiết thiết bị
        $('agentDeviceModal').addEventListener('click', (e) => {
            const tabBtn = e.target.closest('[data-dtab]');
            if (tabBtn) {
                state.detail.tab = tabBtn.dataset.dtab;
                renderDetail();
                $('agentDeviceBody').scrollTop = 0;
                return;
            }
            const btn = e.target.closest('[data-dact]');
            if (btn) handleDetailAction(btn.dataset.dact);
        });
        // Modal bị đóng bởi handler toàn cục (ESC / click nền) -> dọn trạng thái
        new MutationObserver(() => {
            if ($('agentDeviceModal').classList.contains('hidden') && state.detail) {
                state.detail = null;
                try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* ignore */ }
            }
        }).observe($('agentDeviceModal'), { attributes: true, attributeFilter: ['class'] });

        // Triển khai
        const prefs = deployPrefs();
        $('agentServerUrl').value = prefs.server || (/^https?:/.test(location.origin) ? location.origin : '');
        if (prefs.mode === 'once' || prefs.mode === 'install') {
            const radio = document.querySelector(`input[name="agentMode"][value="${prefs.mode}"]`);
            if (radio) radio.checked = true;
        }
        if (prefs.interval) $('agentInterval').value = prefs.interval;
        $('agentInsecure').checked = !!prefs.insecure;
        ['agentServerUrl', 'agentTokenInput', 'agentInterval', 'agentInsecure'].forEach(id => {
            $(id).addEventListener('input', () => { renderCmdPreview(); renderServerSuggestions(); });
            $(id).addEventListener('change', () => { saveDeployPrefs(); renderCmdPreview(); renderServerSuggestions(); });
        });
        document.querySelectorAll('input[name="agentMode"]').forEach(r => r.addEventListener('change', () => { saveDeployPrefs(); renderCmdPreview(); }));
        $('agentTokenPicker').addEventListener('change', (e) => {
            if (e.target.value) $('agentTokenInput').value = e.target.value;
            renderCmdPreview();
        });
        $('agentServerSuggestions').addEventListener('click', (e) => {
            const chip = e.target.closest('[data-server]');
            if (!chip) return;
            $('agentServerUrl').value = chip.dataset.server;
            saveDeployPrefs();
            renderServerSuggestions();
            renderCmdPreview();
        });
        $('agentDownloadBatBtn').addEventListener('click', downloadBat);
        $('agentDownloadPs1Btn').addEventListener('click', downloadPs1);
        $('agentCopyCmdBtn').addEventListener('click', async () => {
            if (!validateDeploy(true)) return;
            const ok = await copyText(buildCommands().online);
            toast(ok ? 'Đã sao chép lệnh PowerShell.' : 'Không sao chép được.', ok ? 'success' : 'warning');
        });

        // Token
        $('agentTokenForm').addEventListener('submit', createToken);
        $('agentTokenEditForm').addEventListener('submit', saveTokenEdit);
        document.querySelectorAll('[data-close-token-edit]').forEach(b => b.addEventListener('click', () => closeModal('agentTokenEditModal')));
        $('agentTokenEditNoExpiry').addEventListener('change', (e) => { $('agentTokenEditExpiry').disabled = e.target.checked; });
        const tokenClick = (e) => {
            const btn = e.target.closest('[data-tact]');
            if (btn) handleTokenAction(btn.dataset.tact, btn.dataset.id);
        };
        $('agentTokenTbody').addEventListener('click', tokenClick);
        $('agentNewTokenBox').addEventListener('click', tokenClick);
    }

    function applyHash() {
        const hash = decodeURIComponent(location.hash || '');
        if (hash.startsWith('#device=')) {
            setTab('devices');
            openDetail(hash.slice(8).toLowerCase());
        } else if (hash === '#deploy' || hash === '#tokens') {
            setTab(hash.slice(1));
        }
    }

    async function init() {
        if (!$('agentContent') || !core || !sync) return;
        bindEvents();
        setTab('devices');
        await loadAll();
        if (!location.hash && !state.devices.length) setTab('deploy');
        applyHash();
        setInterval(async () => {
            if (document.hidden || state.loading || isModalOpen('agentConfirmModal')) return;
            if (state.source !== 'server') return;
            await loadInfo();
            await loadDevices({ silent: true });
            renderStats();
            renderDevices();
            renderBanner();
        }, REFRESH_MS);
    }

    window.QLTSPageAgents = { reload: loadAll, openDetail };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
}());
