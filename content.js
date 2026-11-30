/*
  Copyright 2026 缎金SatinAu

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.
*/

// 注入拦截脚本 (Hook)
// 保持尽早注入，以确保能拦截到最早的 XHR 初始化
const script = document.createElement('script');
script.src = chrome.runtime.getURL('hook.js');
script.onload = function() {
    this.remove();
};
(document.head || document.documentElement).appendChild(script);

// === 配置同步逻辑 ===
// hook.js 运行在页面上下文，无法直接访问 chrome.storage
// content.js 负责从 chrome.storage 读取配置并写入 window.localStorage 供 hook.js 使用

function isContextValid() {
    try {
        return Boolean(chrome && chrome.runtime && chrome.runtime.id);
    } catch {
        return false;
    }
}

function safeSendMessage(msg) {
    if (!isContextValid()) return;
    try {
        chrome.runtime.sendMessage(msg).catch(() => {});
    } catch {}
}

function updateLocalStorage(key, value) {
    if (value === undefined || value === null) {
        localStorage.removeItem(key);
    } else {
        localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
    }
}

let cachedUISettings = {
    enableAnimation: true,
    enableBlur: true,
    hideAiChat: true
};

function applyUISettings(items) {
    if (items) {
        cachedUISettings = {
            enableAnimation: items.enableAnimation !== false,
            enableBlur: items.enableBlur !== false,
            hideAiChat: items.hideAiChat !== false
        };
    }

    const updateClasses = () => {
        const root = document.documentElement;
        if (!root) return;
        root.classList.toggle('plus-disable-anim', !cachedUISettings.enableAnimation);
        root.classList.toggle('plus-disable-blur', !cachedUISettings.enableBlur);
        root.classList.toggle('plus-hide-ai', cachedUISettings.hideAiChat);
    };

    updateClasses();

    // 网页加载各阶段持续确保 class 存在，防止被页面原生 HTML 覆盖
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', updateClasses, { once: true });
    }
}

// 监听根节点 class 变动，防止页面框架（Vue/Element 等）挂载时重写冲掉插件标记
const classObserver = new MutationObserver(() => {
    const root = document.documentElement;
    if (!root) return;
    const disableAnim = !cachedUISettings.enableAnimation;
    const disableBlur = !cachedUISettings.enableBlur;
    const hideAi = cachedUISettings.hideAiChat;

    if (root.classList.contains('plus-disable-anim') !== disableAnim ||
        root.classList.contains('plus-disable-blur') !== disableBlur ||
        root.classList.contains('plus-hide-ai') !== hideAi) {
        root.classList.toggle('plus-disable-anim', disableAnim);
        root.classList.toggle('plus-disable-blur', disableBlur);
        root.classList.toggle('plus-hide-ai', hideAi);
    }
});

if (document.documentElement) {
    classObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
} else {
    document.addEventListener('DOMContentLoaded', () => {
        classObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    }, { once: true });
}

function applyAllSettings(items) {
    if (!items || typeof items !== 'object') return;
    if (typeof items.enableCustom === 'boolean') {
        updateLocalStorage('17PLUS_ENABLE', items.enableCustom ? 'true' : 'false');
    }
    if (items.mode) {
        updateLocalStorage('17PLUS_MODE', items.mode);
    }
    if (Array.isArray(items.customList)) {
        updateLocalStorage('17PLUS_LIST_REPLACE', items.customList);
    }
    if (items.modifyConfig && typeof items.modifyConfig === 'object') {
        updateLocalStorage('17PLUS_CONFIG_MODIFY', items.modifyConfig);
    }
    if ('nextRollCall' in items) {
        updateLocalStorage('17PLUS_NEXT_ROLLCALL', items.nextRollCall || null);
    }
    if (
        'enableAnimation' in items ||
        'enableBlur' in items ||
        'hideAiChat' in items
    ) {
        applyUISettings({
            enableAnimation: 'enableAnimation' in items ? items.enableAnimation : cachedUISettings.enableAnimation,
            enableBlur: 'enableBlur' in items ? items.enableBlur : cachedUISettings.enableBlur,
            hideAiChat: 'hideAiChat' in items ? items.hideAiChat : cachedUISettings.hideAiChat
        });
    }
    // 通知页面内 hook.js 免刷新实时热更新名单与点名目标
    window.postMessage({ type: '17PLUS_CONFIG_UPDATED' }, '*');
}

function syncSettings() {
    if (!isContextValid()) return;
    try {
    chrome.storage.local.get({
        customList: [],
        enableCustom: false,
        mode: 'replace',
        modifyConfig: { add: [], del: [], rename: {} },
        nextRollCall: null,
        enableAnimation: true,
        enableBlur: true,
        hideAiChat: true
    }, (items) => {
        applyAllSettings(items);
    });
    } catch {}
}

// 初始化同步
syncSettings();

// 监听变化
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local') {
        syncSettings();
    }
});

// 与 background Service Worker 保持实时长连接，驱动低延迟长轮询
let realtimePort = null;
let realtimePingTimer = null;

function connectRealtimePort() {
    if (!isContextValid()) return;
    try {
        realtimePort = chrome.runtime.connect({ name: '17plus-realtime' });
        realtimePort.onMessage.addListener((msg) => {
            if (msg && msg.type === 'APPLY_SETTINGS') {
                if (msg.settings) {
                    applyAllSettings(msg.settings);
                } else {
                    syncSettings();
                }
            }
        });
        if (realtimePingTimer) clearInterval(realtimePingTimer);
        realtimePingTimer = setInterval(() => {
            try {
                realtimePort?.postMessage({ type: 'PING' });
            } catch {}
        }, 20000);

        realtimePort.onDisconnect.addListener(() => {
            realtimePort = null;
            if (realtimePingTimer) {
                clearInterval(realtimePingTimer);
                realtimePingTimer = null;
            }
            // Service Worker 重启后自动重连（扩展被重载导致上下文失效时不再重试）
            if (!isContextValid()) return;
            setTimeout(() => {
                if (!document.hidden && isContextValid()) {
                    connectRealtimePort();
                }
            }, 1500);
        });
    } catch {}
}

connectRealtimePort();

document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !realtimePort && isContextValid()) {
        connectRealtimePort();
        safeSendMessage({ type: 'PULL_IF_ENABLED' });
    }
});

// 保存网页捕获的班级及学生名单，并在内容变化时通知后台同步至云端（供 WearOS 远程管理读取）
function saveCapturedClasses(classes) {
    if (!Array.isArray(classes) || classes.length === 0 || !isContextValid()) return;
    try {
        chrome.storage.local.get({ originalClasses: [] }, (items) => {
            const prevSerialized = JSON.stringify(items.originalClasses || []);
            const nextSerialized = JSON.stringify(classes);
            if (prevSerialized === nextSerialized) return;

            chrome.storage.local.set({ originalClasses: classes }, () => {
                safeSendMessage({ type: 'PUSH_STATE', reason: 'classes_captured' });
            });
        });
    } catch {}
}

// 监听网页内 hook.js 回传的事件（捕获名单 / 定向点名已消费）
window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data) return;
    if (event.data.type === '17PLUS_CAPTURED_CLASSES' && Array.isArray(event.data.classes)) {
        saveCapturedClasses(event.data.classes);
    } else if (event.data.type === '17PLUS_ROLLCALL_CONSUMED') {
        safeSendMessage({ type: 'CLEAR_NEXT_ROLLCALL' });
    }
});

try {
    const cachedClasses = localStorage.getItem('17PLUS_ORIGINAL_CLASSES');
    if (cachedClasses) {
        saveCapturedClasses(JSON.parse(cachedClasses));
    }
} catch (e) {}

// 页面进入作业平台时触发一次轻量远端拉取，以便及时同步 WearOS 端的远程修改
safeSendMessage({ type: 'PULL_IF_ENABLED' });
