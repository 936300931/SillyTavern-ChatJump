/*
 * 楼层跳转（像素爱心）—— SillyTavern 第三方扩展
 *
 * 右侧屏幕边缘挂一个像素爱心小悬浮窗：
 *   - 收起时只有爱心贴边（26px 宽），不挡视线；
 *   - 点一下爱心展开，出现四个小按钮（点完自动收回）：
 *       ⤒ 上一层      跳到上面那条消息
 *       ▲ 本楼顶      当前这层长回复的开头
 *       ▼ 本楼底      当前这层长回复的结尾
 *       ⤓ 下一层      跳到下面那条消息
 *   - 拖动爱心可以上下挪位置，位置会记住，刷新也在原处。
 * 只做跳转，不读写聊天内容，不消耗任何额度。
 */

import { extension_settings } from '../../../extensions.js';
import { saveSettingsDebounced } from '../../../../script.js';

const MODULE_NAME = 'chat-jump';
const WIDGET_ID = 'pj-widget';
const EDGE_ID = 'pj-edge';   // 收起后露在屏幕边缘的极窄把手（点它把爱心叫出来）

const defaultSettings = {
    y: 0.5,         // 悬浮窗垂直位置：0 顶部 ~ 1 底部（占视口高度比例）
    docked: true,   // 是否收起贴边
    hintShown: false, // 是否已经提示过「爱心收起在哪」
};

function getSettings() {
    if (!extension_settings[MODULE_NAME]) {
        extension_settings[MODULE_NAME] = {};
    }
    const s = extension_settings[MODULE_NAME];
    for (const key of Object.keys(defaultSettings)) {
        if (s[key] === undefined) s[key] = defaultSettings[key];
    }
    return s;
}

/* ---------------- 像素图 ---------------- */

// 13×10 的像素爱心：h = 高光，d = 暗部，其余 = 主色
const HEART = [
    '..hhh...hhh..',
    '.h###h.h###h.',
    'h###########d',
    '############d',
    '###########dd',
    '.##########d.',
    '..########d..',
    '...######d...',
    '....####d....',
    '......d......',
];

const COLORS = { h: '#ffc2d4', '#': '#ff5c8a', d: '#d92e63' };

// 跳转图标用方形端点的折线（带箭杆 = 跨楼翻一层，单尖无杆 = 本楼首尾），小尺寸也分得清
const ICONS = {
    prev: '<path d="M8 14 L8 5"/><path d="M4 9 L8 5 L12 9"/>',
    mesTop: '<path d="M4 11 L8 6 L12 11"/>',
    mesBottom: '<path d="M4 5 L8 10 L12 5"/>',
    next: '<path d="M8 2 L8 11"/><path d="M4 7 L8 11 L12 7"/>',
};

function pixelSvg(grid, unit, colors) {
    const w = grid[0].length * unit;
    const h = grid.length * unit;
    let rects = '';
    grid.forEach((row, y) => {
        for (let x = 0; x < row.length; x++) {
            const ch = row[x];
            const fill = colors[ch];
            if (!fill) continue;
            rects += `<rect x="${x * unit}" y="${y * unit}" width="${unit}" height="${unit}" fill="${fill}"/>`;
        }
    });
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" shape-rendering="crispEdges" aria-hidden="true">${rects}</svg>`;
}

function heartSvg(unit) {
    return pixelSvg(HEART, unit, COLORS);
}

function iconSvg(name) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">${ICONS[name]}</svg>`;
}

/* ---------------- 滚动 ---------------- */

function chatEl() {
    return document.getElementById('chat');
}

function mesList() {
    const chat = chatEl();
    return chat ? Array.from(chat.querySelectorAll('.mes')) : [];
}

function hasChat() {
    return mesList().length > 0;
}

function maxScroll(el) {
    return Math.max(0, el.scrollHeight - el.clientHeight);
}

let lastAnim = 0;

/** 缓动滚动：先快后慢，400ms；新的跳转会打断旧动画，不会来回抢位置 */
function animateScroll(el, to, ms = 400) {
    const target = Math.min(maxScroll(el), Math.max(0, to));
    const from = el.scrollTop;
    const delta = target - from;
    // 酒馆/浏览器可能给聊天窗设了 scroll-behavior:smooth，会跟逐帧赋值打架，看起来一顿一顿
    const prevBehavior = el.style.scrollBehavior || '';
    el.style.scrollBehavior = 'auto';
    if (Math.abs(delta) < 1) {
        el.scrollTop = target;
        el.style.scrollBehavior = prevBehavior;
        return;
    }
    const token = ++lastAnim;
    const t0 = performance.now();
    function step(now) {
        if (token !== lastAnim) return;
        const p = Math.min(1, (now - t0) / ms);
        const e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
        el.scrollTop = from + delta * e;
        if (p < 1) requestAnimationFrame(step);
        else el.style.scrollBehavior = prevBehavior;
    }
    requestAnimationFrame(step);
}

/** 当前“这一层楼”：和聊天窗口重叠面积最大的那条消息 */
function currentMes() {
    const chat = chatEl();
    const list = mesList();
    if (!chat || !list.length) return null;
    const chatRect = chat.getBoundingClientRect();
    let best = null;
    let bestOverlap = -1;
    for (const mes of list) {
        const r = mes.getBoundingClientRect();
        const overlap = Math.min(r.bottom, chatRect.bottom) - Math.max(r.top, chatRect.top);
        if (overlap > bestOverlap) {
            bestOverlap = overlap;
            best = mes;
        }
    }
    return bestOverlap > 0 ? best : null;
}

/** 某条消息相对聊天内容顶部的滚动位置 */
function mesOffset(chat, mes, edge) {
    const chatRect = chat.getBoundingClientRect();
    const r = mes.getBoundingClientRect();
    const base = chat.scrollTop + (r.top - chatRect.top);
    return edge === 'bottom' ? base + r.height - chat.clientHeight + 12 : base - 8;
}

function notify(msg) {
    if (window.toastr && typeof window.toastr.info === 'function') {
        window.toastr.info(msg, '楼层跳转');
    }
}

/** 当前这层楼在列表里的序号；识别不到就兜底到最新一楼 */
function currentIndex() {
    const list = mesList();
    const mes = currentMes();
    const i = mes ? list.indexOf(mes) : -1;
    return i >= 0 ? i : list.length - 1;
}

/** 上一层：跳到上面那条消息的开头；已经在第一层就停在最顶 */
function jumpPrev() {
    const chat = chatEl();
    const list = mesList();
    if (!chat || !list.length) return notify('这里还没有对话');
    const i = currentIndex();
    if (i <= 0) {
        animateScroll(chat, 0);
        return notify('已经是第一层了');
    }
    animateScroll(chat, mesOffset(chat, list[i - 1], 'top'));
}

/** 下一层：跳到下面那条消息的开头；已经是最新一层就停在最底 */
function jumpNext() {
    const chat = chatEl();
    const list = mesList();
    if (!chat || !list.length) return notify('这里还没有对话');
    const i = currentIndex();
    if (i >= list.length - 1) {
        animateScroll(chat, maxScroll(chat));
        return notify('已经是最新一层了');
    }
    animateScroll(chat, mesOffset(chat, list[i + 1], 'top'));
}

function jumpMesTop() {
    const chat = chatEl();
    if (!chat || !hasChat()) return notify('这里还没有对话');
    const mes = currentMes() || mesList()[0];
    if (!mes) return;
    const target = mesOffset(chat, mes, 'top');
    // 已经在这层楼开头附近：顺势再往上翻一层
    if (chat.scrollTop <= target + 4) return jumpPrev();
    animateScroll(chat, target);
}

function jumpMesBottom() {
    const chat = chatEl();
    if (!chat || !hasChat()) return notify('这里还没有对话');
    const list = mesList();
    const mes = currentMes() || list[list.length - 1];
    if (!mes) return;
    animateScroll(chat, mesOffset(chat, mes, 'bottom'));
}

/* ---------------- 悬浮窗 ---------------- */

let hideTimer = 0;
let widget = null;
let edgeHandle = null;

function applyPosition(el) {
    const s = getSettings();
    const h = window.innerHeight || 800;
    const top = Math.min(h - 60, Math.max(8, s.y * h));
    el.style.top = top + 'px';
    if (edgeHandle) {
        // 把手比爱心矮一截，垂直居中对着爱心，看起来像从屏幕边上露出来的一条缝
        edgeHandle.style.top = Math.max(4, top - 10) + 'px';
    }
}

function setDocked(docked) {
    const s = getSettings();
    s.docked = docked;
    if (!widget) return;
    widget.classList.toggle('pj-docked', docked);
    if (edgeHandle) edgeHandle.classList.toggle('pj-hidden', !docked);
    saveSettingsDebounced();
}

function scheduleDock() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => setDocked(true), 5000);
}

const BUTTONS = [
    { key: 'prev', title: '上一层（上面那条消息）', handler: jumpPrev },
    { key: 'mesTop', title: '本楼顶（当前这层的开头）', handler: jumpMesTop },
    { key: 'mesBottom', title: '本楼底（当前这层的结尾）', handler: jumpMesBottom },
    { key: 'next', title: '下一层（下面那条消息）', handler: jumpNext },
];

function buildWidget() {
    if (document.getElementById(WIDGET_ID)) return;

    widget = document.createElement('div');
    widget.id = WIDGET_ID;

    const menu = document.createElement('div');
    menu.className = 'pj-menu';
    BUTTONS.forEach(({ key, title, handler }) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pj-btn pj-' + key;
        btn.title = title;
        btn.setAttribute('aria-label', title);
        btn.innerHTML = iconSvg(key);
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            handler();
            setDocked(true);
        });
        menu.appendChild(btn);
    });

    const heart = document.createElement('button');
    heart.type = 'button';
    heart.className = 'pj-heart';
    heart.title = '楼层跳转（可上下拖动）';
    heart.setAttribute('aria-label', '楼层跳转');
    heart.innerHTML = heartSvg(2);

    widget.appendChild(menu);
    widget.appendChild(heart);
    document.body.appendChild(widget);

    /* 屏幕边缘的极窄把手：收起时爱心整个滑出屏幕，只剩这条缝，点它把爱心叫回来 */
    edgeHandle = document.createElement('div');
    edgeHandle.id = EDGE_ID;
    edgeHandle.title = '点一下展开楼层跳转';
    edgeHandle.setAttribute('role', 'button');
    edgeHandle.setAttribute('aria-label', '展开楼层跳转');
    document.body.appendChild(edgeHandle);

    edgeHandle.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        setDocked(false);
        scheduleDock();
    });

    const s = getSettings();
    widget.classList.toggle('pj-docked', s.docked !== false);
    edgeHandle.classList.toggle('pj-hidden', s.docked === false);
    applyPosition(widget);

    // 第一次装好时提示一句，免得以为插件没反应
    if (!s.hintShown) {
        s.hintShown = true;
        saveSettingsDebounced();
        setTimeout(() => notify('爱心收在屏幕最右边那条粉色小条里，点一下它就滑出来'), 1500);
    }

    /* 爱心：轻点展开/收起，拖动改位置 */
    let dragging = false;
    let moved = false;
    let startY = 0;
    let startTop = 0;
    let pointerId = 0;

    heart.addEventListener('pointerdown', (e) => {
        if (e.button !== undefined && e.button !== 0) return;
        pointerId = e.pointerId;
        dragging = true;
        moved = false;
        startY = e.clientY;
        startTop = widget.getBoundingClientRect().top;
        heart.setPointerCapture?.(e.pointerId);
        clearTimeout(hideTimer);
    });

    heart.addEventListener('pointermove', (e) => {
        if (!dragging || e.pointerId !== pointerId) return;
        const dy = e.clientY - startY;
        if (!moved && Math.abs(dy) > 3) moved = true;
        if (!moved) return;
        const h = window.innerHeight || 800;
        const top = Math.min(h - 60, Math.max(8, startTop + dy));
        widget.style.top = top + 'px';
    });

    const endDrag = (e) => {
        if (!dragging || (e.pointerId !== undefined && e.pointerId !== pointerId)) return;
        dragging = false;
        heart.releasePointerCapture?.(pointerId);
        if (moved) {
            const h = window.innerHeight || 800;
            const s2 = getSettings();
            s2.y = Math.min(1, Math.max(0, widget.getBoundingClientRect().top / h));
            saveSettingsDebounced();
            applyPosition(widget);
            scheduleDock();
            return;
        }
        // 没拖动 = 单击：切换展开/收起
        const willDock = !widget.classList.contains('pj-docked');
        setDocked(willDock);
        if (!willDock) scheduleDock();
    };
    heart.addEventListener('pointerup', endDrag);
    heart.addEventListener('pointercancel', endDrag);

    /* 鼠标停在上面就别急着收回 */
    widget.addEventListener('pointerenter', () => clearTimeout(hideTimer));
    widget.addEventListener('pointerleave', () => {
        if (!widget.classList.contains('pj-docked')) scheduleDock();
    });

    /* 点别处收回 */
    document.addEventListener('pointerdown', (e) => {
        if (!widget.classList.contains('pj-docked') && !widget.contains(e.target)) {
            setDocked(true);
        }
    }, true);

    window.addEventListener('resize', () => applyPosition(widget));
}

jQuery(function () {
    buildWidget();
});
