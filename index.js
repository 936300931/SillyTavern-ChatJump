/*
 * 楼层跳转（像素爱心）—— SillyTavern 第三方扩展
 *
 * 右侧屏幕边缘挂一个像素爱心小悬浮窗：
 *   - 收起时只有爱心贴边（略微缩小、半透明），不挡视线；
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

const defaultSettings = {
    x: 1,           // 水平位置：0 贴左边 ~ 1 贴右边（占可移动范围的比例）
    y: 0.5,         // 垂直位置：0 顶部 ~ 1 底部（占可移动范围的比例）
    docked: true,   // 是否收起
    posVer: 2,      // 位置格式版本（v1 只能上下挪，v2 可随意拖到屏幕任意位置）
    opacity: 70,    // 收起时的透明度（10~100）
    theme: 'pink',  // 爱心配色
    btnBg: 'dark',  // 跳转按钮底色：dark 深色 / light 白色
    paletteVer: 2,  // 配色/透明度格式版本
};

function getSettings() {
    if (!extension_settings[MODULE_NAME]) {
        extension_settings[MODULE_NAME] = {};
    }
    const s = extension_settings[MODULE_NAME];
    for (const key of Object.keys(defaultSettings)) {
        if (s[key] === undefined) s[key] = defaultSettings[key];
    }
    if (s.posVer !== 2) {
        s.x = 1;
        s.posVer = 2;
    }
    if (s.paletteVer !== 2) {
        // 老版本的 42% 太淡，统一抬到 70%；顺便补上默认配色
        s.opacity = 70;
        s.theme = s.theme || 'pink';
        s.paletteVer = 2;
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

// 可切换的配色：h = 高光，'#' = 主色，d = 暗部
// btn：跳转按钮跟着一起换色；ink = 深色底上的箭头色，inkLight = 白底上的箭头色，line = 描边
const THEMES = {
    pink:   { label: '粉色', colors: { h: '#ffc2d4', '#': '#ff5c8a', d: '#d92e63' },
              btn: { ink: '#ffb3c8', inkLight: '#d63a72', line: '#d92e63', lineLight: '#d92e63' } },
    blue:   { label: '淡蓝', colors: { h: '#d8ecff', '#': '#78c2ff', d: '#4a93d6' },
              btn: { ink: '#a5d8ff', inkLight: '#2f7fd0', line: '#4a93d6', lineLight: '#4a93d6' } },
    black:  { label: '黑色', colors: { h: '#7a7a7a', '#': '#2b2b2b', d: '#111111' },
              btn: { ink: '#ededed', inkLight: '#2b2b2b', line: '#5e5e5e', lineLight: '#2b2b2b' } },
    white:  { label: '白色', colors: { h: '#ffffff', '#': '#f4f4f4', d: '#cfcfcf' },
              btn: { ink: '#ffffff', inkLight: '#6b7178', line: '#8a9095', lineLight: '#b0b5ba' } },
    red:    { label: '红色', colors: { h: '#ffbcbc', '#': '#ff3b30', d: '#c21b12' },
              btn: { ink: '#ff9a90', inkLight: '#c21b12', line: '#c21b12', lineLight: '#c21b12' } },
    green:  { label: '绿色', colors: { h: '#cdf7da', '#': '#3ecf7a', d: '#1f8a4c' },
              btn: { ink: '#7ce8a8', inkLight: '#1f8a4c', line: '#1f8a4c', lineLight: '#1f8a4c' } },
    yellow: { label: '黄色', colors: { h: '#fff6c2', '#': '#ffd23f', d: '#d9a300' },
              btn: { ink: '#ffe07a', inkLight: '#a37b00', line: '#d9a300', lineLight: '#b89100' } },
};

let activeTheme = 'pink';

// 跳转按钮的箭头也用像素格子画（7×9，'#' = 有像素）：
// 带箭杆 = 跨楼翻一层，只有三角 = 本楼首尾
const ICONS = {
    prev: [
        '...#...',
        '..###..',
        '.#####.',
        '#######',
        '...#...',
        '...#...',
        '...#...',
        '...#...',
        '...#...',
    ],
    mesTop: [
        '.......',
        '.......',
        '.......',
        '...#...',
        '..###..',
        '.#####.',
        '#######',
        '.......',
        '.......',
    ],
    mesBottom: [
        '.......',
        '.......',
        '.......',
        '#######',
        '.#####.',
        '..###..',
        '...#...',
        '.......',
        '.......',
    ],
    next: [
        '...#...',
        '...#...',
        '...#...',
        '...#...',
        '...#...',
        '#######',
        '.#####.',
        '..###..',
        '...#...',
    ],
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

function heartSvg(unit, themeName) {
    const key = THEMES[themeName] ? themeName : (THEMES[activeTheme] ? activeTheme : 'pink');
    return pixelSvg(HEART, unit, THEMES[key].colors);
}

// 像素箭头：填充色走 currentColor，所以换配色 / 换底色只要改 CSS 变量
function iconSvg(name) {
    const grid = ICONS[name] || ICONS.mesTop;
    const unit = 2;
    const w = grid[0].length * unit;
    const h = grid.length * unit;
    let rects = '';
    grid.forEach((row, y) => {
        for (let x = 0; x < row.length; x++) {
            if (row[x] !== '#') continue;
            rects += `<rect x="${x * unit}" y="${y * unit}" width="${unit}" height="${unit}"/>`;
        }
    });
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" fill="currentColor" shape-rendering="crispEdges" aria-hidden="true">${rects}</svg>`;
}

/* 跳转按钮跟着爱心一起换色；底色可切深色 / 白色 */
function applyButtonStyle() {
    if (!widget) return;
    const t = THEMES[activeTheme] || THEMES.pink;
    const light = getSettings().btnBg === 'light';
    const st = widget.style;
    st.setProperty('--pj-btn-bg', light ? '#ffffff' : '#1a181e');
    st.setProperty('--pj-btn-bg2', light ? '#f0eee7' : '#332c39');
    st.setProperty('--pj-btn-line', light ? t.btn.lineLight : t.btn.line);
    st.setProperty('--pj-btn-ink', light ? t.btn.inkLight : t.btn.ink);
    st.setProperty('--pj-btn-shadow', light ? 'rgba(0, 0, 0, .3)' : 'rgba(0, 0, 0, .55)');
}

function setBtnBg(mode) {
    const s = getSettings();
    s.btnBg = mode === 'light' ? 'light' : 'dark';
    saveSettingsDebounced();
    applyButtonStyle();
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

/** 可移动范围的尺寸：左右 0 ~ maxLeft，上下 8 ~ maxTop+8 */
function limits(el) {
    const vw = window.innerWidth || 400;
    const vh = window.innerHeight || 800;
    const w = el.offsetWidth || 34;
    const h = el.offsetHeight || 26;
    return {
        maxLeft: Math.max(0, vw - w - 8),
        topMin: 8,
        maxTop: Math.max(0, vh - h - 16),
    };
}

function applyPosition(el) {
    const s = getSettings();
    const l = limits(el);
    const left = Math.min(l.maxLeft, Math.max(0, (s.x ?? 1) * l.maxLeft));
    const top = l.topMin + Math.min(1, Math.max(0, s.y ?? .5)) * l.maxTop;
    el.style.right = 'auto';   // 关键：left / right 同时存在时宽度会被压扁，爱心可能被挤到屏幕外
    el.style.left = left + 'px';
    el.style.top = top + 'px';
}

/** 记住当前位置（存成可移动范围的比例，换机型/转屏都在合理位置） */
function savePosition(el) {
    const l = limits(el);
    const left = parseFloat(el.style.left);
    const top = parseFloat(el.style.top);
    const s = getSettings();
    s.x = l.maxLeft > 0 && isFinite(left) ? Math.min(1, Math.max(0, left / l.maxLeft)) : s.x;
    s.y = l.maxTop > 0 && isFinite(top) ? Math.min(1, Math.max(0, (top - l.topMin) / l.maxTop)) : s.y;
    saveSettingsDebounced();
}

/** 元素是否已经不在可视区域内（找不到了） */
function isLost(el) {
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth || 400;
    const vh = window.innerHeight || 800;
    if (!r.width || !r.height) return true;
    return r.right < 6 || r.left > vw - 6 || r.bottom < 6 || r.top > vh - 6;
}

/** 把爱心放回右上角（默认位置） */
function resetPosition() {
    const s = getSettings();
    s.x = 1;
    s.y = 0.16;
    s.docked = true;
    saveSettingsDebounced();
    if (!widget) return;
    applyPosition(widget);
    widget.classList.add('pj-docked');
}

function setDocked(docked) {
    const s = getSettings();
    s.docked = docked;
    if (!widget) return;
    widget.classList.toggle('pj-docked', docked);
    if (!docked) {
        // 爱心离顶部太近时，四个按钮改成向下弹，不然会跑出屏幕
        const r = widget.getBoundingClientRect();
        const need = 4 * 27 + 3 * 5 + 14;
        widget.classList.toggle('pj-menu-below', r.top < need);
    }
    saveSettingsDebounced();
}

function scheduleDock() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => setDocked(true), 5000);
}

/** 切换爱心配色 */
function applyTheme(name) {
    const s = getSettings();
    const key = THEMES[name] ? name : 'pink';
    s.theme = key;
    activeTheme = key;
    saveSettingsDebounced();
    if (!widget) return;
    for (const k of Object.keys(THEMES)) widget.classList.remove('pj-theme-' + k);
    widget.classList.add('pj-theme-' + key);
    const heart = widget.querySelector('.pj-heart');
    if (heart) heart.innerHTML = heartSvg(2, key);
    applyButtonStyle();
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
    activeTheme = THEMES[getSettings().theme] ? getSettings().theme : 'pink';
    heart.innerHTML = heartSvg(2, activeTheme);

    widget.appendChild(menu);
    widget.appendChild(heart);
    document.body.appendChild(widget);

    const s = getSettings();
    widget.style.setProperty('--pj-docked-opacity', Math.min(1, Math.max(.1, (s.opacity ?? 42) / 100)));
    widget.classList.add('pj-theme-' + activeTheme);
    widget.classList.toggle('pj-docked', s.docked !== false);
    applyButtonStyle();
    applyPosition(widget);

    /* 万一位置算出来在屏幕外（旧样式缓存、从别的机型同步设置等），直接复位，别让人找不到 */
    if (isLost(widget)) resetPosition();

    /* 爱心：轻点展开/收起，拖动改位置 */
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let startLeft = 0;
    let startTop = 0;
    let pointerId = 0;

    heart.addEventListener('pointerdown', (e) => {
        if (e.button !== undefined && e.button !== 0) return;
        pointerId = e.pointerId;
        dragging = true;
        moved = false;
        startX = e.clientX;
        startY = e.clientY;
        // 用已经写进 style 的数值，避开收起态 scale(.9) 带来的 1~2px 偏差
        const r = widget.getBoundingClientRect();
        startLeft = parseFloat(widget.style.left);
        startTop = parseFloat(widget.style.top);
        if (!isFinite(startLeft)) startLeft = r.left;
        if (!isFinite(startTop)) startTop = r.top;
        heart.setPointerCapture?.(e.pointerId);
        clearTimeout(hideTimer);
    });

    heart.addEventListener('pointermove', (e) => {
        if (!dragging || e.pointerId !== pointerId) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (!moved && Math.abs(dx) + Math.abs(dy) > 4) moved = true;
        if (!moved) return;
        const l = limits(widget);
        widget.style.left = Math.min(l.maxLeft, Math.max(0, startLeft + dx)) + 'px';
        widget.style.top = Math.min(l.topMin + l.maxTop, Math.max(l.topMin, startTop + dy)) + 'px';
    });

    const endDrag = (e) => {
        if (!dragging || (e.pointerId !== undefined && e.pointerId !== pointerId)) return;
        dragging = false;
        heart.releasePointerCapture?.(pointerId);
        if (moved) {
            savePosition(widget);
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

/* ---------------- 设置面板 ---------------- */

function buildSettingsUI() {
    if (document.getElementById('pj-settings')) return;
    const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!host) return;

    const box = document.createElement('details');
    box.id = 'pj-settings';
    box.className = 'pj-settings';
    box.open = true;   // 默认展开，找不到爱心时能马上看到「闪一下 / 复位」
    box.innerHTML = `
        <summary>楼层跳转（像素爱心）</summary>
        <div class="pj-body">
            <label class="pj-row">爱心颜色（跳转按钮同步）</label>
            <div class="pj-swatches"></div>
            <label class="pj-row">跳转按钮底色</label>
            <div class="pj-seg" id="pj-btnbg">
                <button type="button" data-mode="dark">深色</button>
                <button type="button" data-mode="light">白色</button>
            </div>
            <label class="pj-row">收起时透明度 <span class="pj-val">70</span>%</label>
            <input id="pj-opacity" type="range" min="10" max="100" step="5" value="70" />
            <div class="pj-btns">
                <button id="pj-blink" type="button">闪一下</button>
                <button id="pj-reset" type="button">复位到右上角</button>
            </div>
            <small>爱心可以拖到屏幕任意位置。找不到时点「闪一下」或「复位」。</small>
        </div>`;

    host.appendChild(box);

    const slider = box.querySelector('#pj-opacity');
    const val = box.querySelector('.pj-val');
    const swatches = box.querySelector('.pj-swatches');
    const s = getSettings();

    // 配色按钮
    for (const [key, theme] of Object.entries(THEMES)) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'pj-swatch';
        b.title = theme.label;
        b.setAttribute('aria-label', theme.label);
        b.dataset.theme = key;
        b.style.background = theme.colors['#'];
        b.addEventListener('click', () => {
            applyTheme(key);
            syncSwatches();
        });
        swatches.appendChild(b);
    }

    function syncSwatches() {
        const cur = getSettings().theme || 'pink';
        swatches.querySelectorAll('.pj-swatch').forEach((b) => {
            b.setAttribute('aria-pressed', String(b.dataset.theme === cur));
        });
    }
    syncSwatches();

    // 按钮底色：深色 / 白色
    const seg = box.querySelector('#pj-btnbg');
    function syncSeg() {
        const mode = getSettings().btnBg === 'light' ? 'light' : 'dark';
        seg.querySelectorAll('button').forEach((b) => {
            b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
        });
    }
    seg.querySelectorAll('button').forEach((b) => {
        b.addEventListener('click', () => {
            setBtnBg(b.dataset.mode);
            syncSeg();
        });
    });
    syncSeg();

    const cur = Math.min(100, Math.max(10, s.opacity ?? 70));
    slider.value = String(cur);
    val.textContent = String(cur);

    slider.addEventListener('input', () => {
        const v = Math.min(100, Math.max(10, Number(slider.value) || 70));
        val.textContent = String(v);
        const st = getSettings();
        st.opacity = v;
        if (widget) widget.style.setProperty('--pj-docked-opacity', String(v / 100));
        saveSettingsDebounced();
    });

    box.querySelector('#pj-blink').addEventListener('click', () => {
        if (!widget) return;
        if (isLost(widget)) resetPosition();
        setDocked(false);
        clearTimeout(hideTimer);
        hideTimer = setTimeout(() => setDocked(true), 1600);
    });

    box.querySelector('#pj-reset').addEventListener('click', () => {
        if (!widget) return;
        resetPosition();
        notify('爱心已复位到屏幕右上角');
    });
}

jQuery(function () {
    buildWidget();
    buildSettingsUI();
});
