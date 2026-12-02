// =================================================================
// doc-editor.js — Cho phép chỉnh sửa trực tiếp các văn bản hành chính (biên bản bàn giao / thu hồi,
// biên bản báo cáo...) trước khi in / lưu PDF.
// - Tự gắn nút "Chỉnh sửa" cạnh nút In trong mọi modal có khung .official-document-preview
// - Bật: toàn bộ văn bản sửa được (thiết bị, cấu hình, phụ kiện, cam kết, tên người ký...); thêm/bớt dòng bằng Enter/Delete
// - "Khôi phục": trả về nội dung gốc do hệ thống tạo
// - Đóng modal: tự khôi phục nội dung gốc để lần mở sau hệ thống điền dữ liệu đúng
// =================================================================
(function () {
    'use strict';

    const BTN_BASE = 'px-3 py-2 rounded-lg text-xs font-bold flex items-center gap-1.5 shadow-sm transition no-print';
    const BTN_OFF = BTN_BASE + ' bg-amber-500 hover:bg-amber-600 text-white';
    const BTN_ON = BTN_BASE + ' bg-emerald-600 hover:bg-emerald-700 text-white';

    function setup(printBtn) {
        const modal = printBtn.closest('[id$="Modal"], [id$="modal"]');
        if (!modal || modal.dataset.docEditor) return;
        const doc = modal.querySelector('.official-document-preview');
        if (!doc) return;
        modal.dataset.docEditor = '1';

        let original = null;   // nội dung gốc lúc bắt đầu sửa
        let editing = false;

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = BTN_OFF;
        editBtn.title = 'Sửa trực tiếp nội dung biên bản trước khi in';

        const resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.className = BTN_BASE + ' bg-slate-200 hover:bg-slate-300 text-slate-700 dark:bg-slate-600 dark:hover:bg-slate-500 dark:text-slate-100 hidden';
        resetBtn.innerHTML = '<i class="fa-solid fa-rotate-left"></i><span>Khôi phục</span>';
        resetBtn.title = 'Bỏ mọi chỉnh sửa, trả về nội dung gốc';

        function render() {
            editBtn.className = editing ? BTN_ON : BTN_OFF;
            editBtn.innerHTML = editing
                ? '<i class="fa-solid fa-check"></i><span>Xong</span>'
                : '<i class="fa-solid fa-pen-to-square"></i><span>Chỉnh sửa</span>';
            resetBtn.classList.toggle('hidden', original === null);
        }

        function setEditing(on) {
            editing = on;
            if (on && original === null) original = doc.innerHTML;
            doc.contentEditable = on ? 'true' : 'false';
            doc.spellcheck = false;
            doc.classList.toggle('doc-editing', on);
            if (on) doc.focus();
            render();
        }

        function restore() {
            if (original !== null) doc.innerHTML = original;
            original = null;
            setEditing(false);
        }

        editBtn.addEventListener('click', () => setEditing(!editing));
        resetBtn.addEventListener('click', restore);

        // Dán chỉ lấy chữ thuần (tránh dán cả định dạng web làm lệch mẫu A4)
        doc.addEventListener('paste', (e) => {
            if (!editing) return;
            e.preventDefault();
            const text = (e.clipboardData || window.clipboardData).getData('text/plain');
            document.execCommand('insertText', false, text);
        });

        // Trước khi hệ thống điền dữ liệu mới (đổi Bàn giao/Thu hồi, mở biên bản khác) -> trả nội dung gốc
        modal.querySelectorAll('button').forEach(b => {
            if (b === editBtn || b === resetBtn || b === printBtn) return;
            if (/Mode|Tab|close-modal/.test(b.id + ' ' + b.className)) {
                b.addEventListener('click', () => { if (original !== null) restore(); }, true);
            }
        });
        // Chọn tài sản / loại báo cáo khác trong modal -> khôi phục trước khi hệ thống vẽ lại
        modal.addEventListener('change', (e) => {
            if (e.target && e.target.tagName === 'SELECT' && !doc.contains(e.target) && original !== null) restore();
        }, true);
        // Đóng / ẩn modal -> khôi phục
        new MutationObserver(() => {
            if (modal.classList.contains('hidden') && original !== null) restore();
        }).observe(modal, { attributes: true, attributeFilter: ['class'] });

        // Chừa chỗ cho nút X (đặt tuyệt đối ở góc phải) để không đè lên nút In
        if (modal.querySelector('.close-modal.absolute')) printBtn.parentNode.style.marginRight = '2.75rem';
        printBtn.parentNode.insertBefore(resetBtn, printBtn);
        printBtn.parentNode.insertBefore(editBtn, printBtn);
        render();
    }

    function init() {
        document.querySelectorAll('button[onclick*="window.print"]').forEach(setup);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
