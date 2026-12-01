// =================================================================
// agent-core.js — Logic dùng chung cho Windows Agent (Browser + Node)
// - Tóm tắt báo cáo cấu hình (summary)
// - Dấu vân tay phần cứng (fingerprint) để phát hiện thay đổi
// - So sánh baseline / snapshot (diff)
// - Cảnh báo sức khỏe (ổ đĩa, pin, dung lượng, antivirus, kích hoạt)
// - Sinh nội dung "Cấu hình" cho danh sách tài sản
// =================================================================
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.QLTSAgentCore = factory();
    }
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const GB = 1024 * 1024 * 1024;

    function toArray(value) {
        if (Array.isArray(value)) return value;
        if (value === null || value === undefined) return [];
        return [value];
    }

    function num(value) {
        const n = Number(value);
        return Number.isFinite(n) ? n : null;
    }

    function clean(value) {
        if (value === null || value === undefined) return '';
        return String(value).trim();
    }

    // Định dạng dung lượng theo kiểu hiển thị của Windows (GiB nhưng ghi "GB")
    function formatBytes(bytes, digits) {
        const n = num(bytes);
        if (n === null || n <= 0) return '—';
        const d = digits === undefined ? 1 : digits;
        if (n >= 1024 * GB) return (n / (1024 * GB)).toFixed(d).replace(/\.0+$/, '') + ' TB';
        if (n >= GB) return (n / GB).toFixed(d).replace(/\.0+$/, '') + ' GB';
        if (n >= 1024 * 1024) return Math.round(n / (1024 * 1024)) + ' MB';
        return Math.round(n / 1024) + ' KB';
    }

    // RAM hiển thị theo bội số chuẩn (15.7 GB usable -> 16 GB installed)
    function formatRamGb(bytes) {
        const n = num(bytes);
        if (!n) return '—';
        const gb = n / GB;
        return (gb >= 4 ? Math.round(gb) : Math.round(gb * 10) / 10) + ' GB';
    }

    // Lọc các card màn hình ảo (Remote/Mirror/Parsec...) khi tóm tắt
    const VIRTUAL_GPU_RE = /(mirror|remote display|virtual|basic display|basic render|parsec|meta virtual|idd|citrix|spacedesk|displaylink usb)/i;

    function physicalGpus(report) {
        const gpus = toArray(report && report.gpus);
        const real = gpus.filter(g => g && g.name && !VIRTUAL_GPU_RE.test(g.name));
        return real.length ? real : gpus.filter(g => g && g.name);
    }

    function internalDisks(report) {
        const disks = toArray(report && report.disks);
        const internal = disks.filter(d => d && String(d.bus_type || '').toUpperCase() !== 'USB');
        return internal.length ? internal : disks;
    }

    function primaryBattery(report) {
        const list = toArray(report && report.battery).filter(Boolean);
        return list.length ? list[0] : null;
    }

    function isLaptop(report) {
        const ff = clean(report && report.system && report.system.form_factor).toLowerCase();
        if (ff === 'laptop') return true;
        if (ff === 'desktop' || ff === 'server') return false;
        return !!primaryBattery(report);
    }

    function diskLabel(d) {
        const parts = [formatBytes(d.size_bytes, 0)];
        const type = [clean(d.bus_type) === 'NVMe' ? 'NVMe' : '', clean(d.media_type) && clean(d.media_type) !== 'Unspecified' ? clean(d.media_type) : '']
            .filter(Boolean).join(' ');
        if (type) parts.push(type);
        if (d.model) parts.push('(' + clean(d.model) + ')');
        return parts.join(' ');
    }

    function memoryTypeLabel(report) {
        const mods = toArray(report && report.memory && report.memory.modules);
        const types = Array.from(new Set(mods.map(m => clean(m.type)).filter(t => t && t !== 'Unknown')));
        const speeds = mods.map(m => num(m.configured_mhz) || num(m.speed_mhz)).filter(Boolean);
        const speed = speeds.length ? Math.max.apply(null, speeds) : null;
        return [types.join('/'), speed ? speed + ' MHz' : ''].filter(Boolean).join(' ');
    }

    function osLabel(report) {
        const os = (report && report.os) || {};
        const name = clean(os.name).replace(/^Microsoft\s+/i, '');
        return [name, clean(os.display_version), os.build ? '(build ' + clean(os.build) + ')' : ''].filter(Boolean).join(' ');
    }

    // ---------------- SUMMARY ----------------
    function summarize(report) {
        const r = report || {};
        const sys = r.system || {};
        const mem = r.memory || {};
        const disks = internalDisks(r);
        const bat = primaryBattery(r);
        const totalDisk = disks.reduce((s, d) => s + (num(d.size_bytes) || 0), 0);
        const worstDisk = disks.reduce((worst, d) => {
            const rank = healthRank(d.health);
            return rank > worst.rank ? { rank, health: d.health } : worst;
        }, { rank: 0, health: disks.length ? 'Healthy' : null });
        const gpus = physicalGpus(r).map(g => clean(g.name));
        return {
            hostname: clean(sys.hostname),
            manufacturer: clean(sys.manufacturer),
            model: clean(sys.model),
            serial: clean(sys.serial),
            form_factor: clean(sys.form_factor) || (bat ? 'Laptop' : 'Desktop'),
            logged_in_user: clean(sys.logged_in_user),
            cpu: clean(r.cpu && r.cpu.name),
            ram_bytes: num(mem.total_bytes) || num(mem.usable_bytes),
            ram_label: formatRamGb(num(mem.total_bytes) || num(mem.usable_bytes)),
            ram_type: memoryTypeLabel(r),
            ram_slots: (mem.slots_total ? (toArray(mem.modules).length + '/' + mem.slots_total) : ''),
            disk_bytes: totalDisk,
            disk_label: totalDisk ? formatBytes(totalDisk, 0) : '—',
            disk_count: disks.length,
            disk_health: worstDisk.health,
            gpu: gpus.join(', '),
            os: osLabel(r),
            battery_health: bat ? num(bat.health_pct) : null,
            battery_charge: bat ? num(bat.charge_pct) : null,
            battery_cycles: bat ? num(bat.cycle_count) : null,
            ip: firstIp(r),
            mac: firstMac(r)
        };
    }

    function firstIp(r) {
        const nics = toArray(r && r.network);
        for (const n of nics) {
            const ips = toArray(n.ips).filter(ip => ip && ip.indexOf(':') === -1 && !/^169\.254\./.test(ip));
            if (ips.length) return ips[0];
        }
        return '';
    }

    function firstMac(r) {
        const nics = toArray(r && r.network).filter(n => n && n.mac);
        const connected = nics.find(n => toArray(n.ips).length);
        return clean((connected || nics[0] || {}).mac);
    }

    function healthRank(health) {
        const h = clean(health).toLowerCase();
        if (!h) return 0;
        if (h === 'healthy' || h === 'ok') return 1;
        if (h === 'warning' || h === 'pred fail') return 2;
        if (h === 'unknown') return 1;
        return 3; // Unhealthy / Error
    }

    // ---------------- FINGERPRINT ----------------
    // Chỉ giữ thông tin phần cứng ổn định để so sánh thay đổi
    function fingerprint(report) {
        const r = report || {};
        const mem = r.memory || {};
        return {
            cpu: clean(r.cpu && r.cpu.name),
            ram_total: formatRamGb(num(mem.total_bytes) || num(mem.usable_bytes)),
            ram_modules: toArray(mem.modules)
                .map(m => [clean(m.slot), formatRamGb(m.capacity_bytes), clean(m.part_number)].filter(Boolean).join(' '))
                .sort(),
            disks: internalDisks(r)
                .map(d => [clean(d.model), formatBytes(d.size_bytes, 0), clean(d.serial)].filter(Boolean).join(' | '))
                .sort(),
            mainboard: [clean(r.mainboard && r.mainboard.manufacturer), clean(r.mainboard && r.mainboard.product), clean(r.mainboard && r.mainboard.serial) ? '(' + clean(r.mainboard.serial) + ')' : ''].filter(Boolean).join(' '),
            bios: [clean(r.bios && r.bios.manufacturer), clean(r.bios && r.bios.version)].filter(Boolean).join(' '),
            gpus: physicalGpus(r).map(g => clean(g.name)).sort(),
            // Chỉ tên + phiên bản tính năng (22H2...), bỏ số build để bản cập nhật hàng tháng không bị tính là thay đổi
            os: [clean(r.os && r.os.name).replace(/^Microsoft\s+/i, ''), clean(r.os && r.os.display_version)].filter(Boolean).join(' '),
            serial: clean(r.system && r.system.serial)
        };
    }

    const FP_LABELS = {
        cpu: 'CPU',
        ram_total: 'Tổng RAM',
        ram_modules: 'Thanh RAM',
        disks: 'Ổ đĩa',
        mainboard: 'Mainboard',
        bios: 'BIOS',
        gpus: 'Card màn hình',
        os: 'Hệ điều hành',
        serial: 'Serial máy'
    };

    function fpValue(v) {
        if (Array.isArray(v)) return v.length ? v.join('; ') : '—';
        return v || '—';
    }

    // Trả về danh sách thay đổi giữa 2 fingerprint
    function diffFingerprint(before, after, options) {
        const opts = options || {};
        const changes = [];
        if (!before || !after) return changes;
        Object.keys(FP_LABELS).forEach(key => {
            if (opts.ignore && opts.ignore.indexOf(key) !== -1) return;
            const a = fpValue(before[key]);
            const b = fpValue(after[key]);
            if (a !== b) changes.push({ field: key, label: FP_LABELS[key], from: a, to: b });
        });
        return changes;
    }

    // ---------------- ALERTS ----------------
    // level: 'critical' | 'warning' | 'info'
    function computeAlerts(report) {
        const r = report || {};
        const alerts = [];
        internalDisks(r).forEach(d => {
            const name = clean(d.model) || ('Disk ' + d.number);
            const rank = healthRank(d.health);
            if (rank >= 3) alerts.push({ level: 'critical', type: 'disk', text: `Ổ đĩa ${name} báo lỗi sức khỏe (${d.health})` });
            else if (rank === 2) alerts.push({ level: 'warning', type: 'disk', text: `Ổ đĩa ${name} có cảnh báo sức khỏe (${d.health})` });
            const wear = num(d.wear_pct);
            if (wear !== null && wear >= 90) alerts.push({ level: 'critical', type: 'disk', text: `Ổ SSD ${name} đã hao mòn ${wear}%` });
            else if (wear !== null && wear >= 70) alerts.push({ level: 'warning', type: 'disk', text: `Ổ SSD ${name} đã hao mòn ${wear}%` });
            const temp = num(d.temperature_c);
            if (temp !== null && temp >= 70) alerts.push({ level: 'warning', type: 'disk', text: `Ổ đĩa ${name} nhiệt độ cao (${temp}°C)` });
        });
        toArray(r.volumes).forEach(v => {
            const size = num(v.size_bytes);
            const free = num(v.free_bytes);
            if (!size || free === null) return;
            const pct = free / size * 100;
            if (pct < 5) alerts.push({ level: 'critical', type: 'volume', text: `Phân vùng ${v.letter} gần đầy (còn ${formatBytes(free)} ~ ${pct.toFixed(1)}%)` });
            else if (pct < 10) alerts.push({ level: 'warning', type: 'volume', text: `Phân vùng ${v.letter} sắp đầy (còn ${formatBytes(free)} ~ ${pct.toFixed(1)}%)` });
        });
        toArray(r.battery).filter(Boolean).forEach(b => {
            const h = num(b.health_pct);
            if (h === null) return;
            if (h < 50) alerts.push({ level: 'critical', type: 'battery', text: `Pin chai nặng: sức khỏe còn ${h}%` });
            else if (h < 70) alerts.push({ level: 'warning', type: 'battery', text: `Pin đã chai: sức khỏe còn ${h}%` });
        });
        const av = toArray(r.antivirus).filter(Boolean);
        if (r.antivirus !== undefined && r.antivirus !== null && r.os && !/server/i.test(clean(r.os.name))) {
            if (!av.length) alerts.push({ level: 'warning', type: 'security', text: 'Không phát hiện phần mềm diệt virus' });
            else if (!av.some(a => a.enabled)) alerts.push({ level: 'critical', type: 'security', text: 'Phần mềm diệt virus đang bị tắt' });
            else if (!av.some(a => a.enabled && a.up_to_date !== false)) alerts.push({ level: 'warning', type: 'security', text: 'Cơ sở dữ liệu diệt virus chưa cập nhật' });
        }
        const act = r.os && r.os.activation;
        if (act && act.status && act.status !== 'Licensed') {
            alerts.push({ level: 'warning', type: 'license', text: `Windows chưa kích hoạt (${act.status})` });
        }
        return alerts;
    }

    // ---------------- ASSET CONFIG TEXT ----------------
    // Cùng định dạng với cột "Cấu hình" hiện có: "- Chip: ...\n- Ram: ..."
    function buildConfigText(report) {
        const r = report || {};
        const s = summarize(r);
        const lines = [];
        if (s.cpu) lines.push('- Chip: ' + s.cpu);
        if (s.ram_bytes) {
            const extra = [s.ram_type, s.ram_slots ? s.ram_slots + ' khe' : ''].filter(Boolean).join(', ');
            lines.push('- Ram: ' + s.ram_label + (extra ? ' (' + extra + ')' : ''));
        }
        const gpus = physicalGpus(r).map(g => clean(g.name) + (num(g.memory_bytes) && num(g.memory_bytes) >= 512 * 1024 * 1024 ? ' ' + formatBytes(g.memory_bytes, 0) : ''));
        if (gpus.length) lines.push('- Card màn hình: ' + gpus.join(', '));
        const disks = internalDisks(r);
        if (disks.length) lines.push('- Ổ cứng: ' + disks.map(diskLabel).join(' + '));
        const mb = r.mainboard || {};
        if (clean(mb.product)) lines.push('- Mainboard: ' + [clean(mb.manufacturer), clean(mb.product)].filter(Boolean).join(' '));
        if (s.os) lines.push('- HĐH: ' + s.os);
        if (s.serial) lines.push('- Serial: ' + s.serial);
        return lines.join('\n');
    }

    function brandLabel(report) {
        const sys = (report && report.system) || {};
        const manu = clean(sys.manufacturer);
        const model = clean(sys.model);
        if (!manu) return model;
        if (!model) return manu;
        return model.toLowerCase().indexOf(manu.toLowerCase().split(' ')[0]) === 0 ? model : manu + ' ' + model;
    }

    // Bỏ danh sách phần mềm khỏi báo cáo (dùng cho danh sách thiết bị/lịch sử)
    function stripHeavy(report) {
        if (!report || typeof report !== 'object') return report;
        const copy = Object.assign({}, report);
        delete copy.software;
        return copy;
    }

    return {
        GB,
        toArray,
        formatBytes,
        formatRamGb,
        summarize,
        fingerprint,
        diffFingerprint,
        computeAlerts,
        buildConfigText,
        brandLabel,
        physicalGpus,
        internalDisks,
        primaryBattery,
        isLaptop,
        osLabel,
        healthRank,
        stripHeavy,
        FP_LABELS
    };
}));
