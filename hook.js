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

(function() {
    console.log('[17PLUS] Hook injected (Enhanced Realtime Mode).');

    const originalJSONParse = JSON.parse;
    const originalRandom = Math.random;
    const originalGetItem = Storage.prototype.getItem;
    const originalSetItem = Storage.prototype.setItem;

    function lsGet(key) {
        return originalGetItem.call(localStorage, key);
    }

    function lsRemove(key) {
        localStorage.removeItem(key);
    }

    // === 读取配置工具函数 ===
    function getConfig() {
        try {
            const rawTarget = lsGet('17PLUS_NEXT_ROLLCALL');
            return {
                enabled: lsGet('17PLUS_ENABLE') === 'true',
                mode: lsGet('17PLUS_MODE') || 'replace', // 'replace' | 'modify'
                replaceList: originalJSONParse(lsGet('17PLUS_LIST_REPLACE') || '[]'),
                modifyConfig: originalJSONParse(lsGet('17PLUS_CONFIG_MODIFY') || '{"add":[],"del":[],"rename":{}}'),
                nextRollCall: rawTarget ? originalJSONParse(rawTarget) : null
            };
        } catch (e) { return null; }
    }

    // === 免刷新热更新与定向点名内存状态 ===
    let rawConfigClasses = [];          // [{ classId, studentList }]
    let rawRewardClasses = [];          // [{ classId, list }]
    const liveBindings = [];            // [{ type: 'config'|'reward', classId, listRef }]
    const pendingParseMap = new Map();  // responseText -> 'config' | 'reward'

    // RollCall 实际数据源（与 queryTodayMultiClassReward 响应结构严格一致）
    let lastRewardFullPool = [];        // [{ studentId, studentName, classId }]
    let currentRollCallPool = [];       // 本轮过滤已点学生后的真实候选池 g.value
    let activeRollCallStorageKey = null;
    let rollCallStartTime = 0;          // 对应 RollCall 内部 P = Date.now()
    let rollCallTargetHit = false;
    let rollCallFallbackTimer = null;
    const ROLLCALL_DURATION_MS = 500;   // 对应 RollCall 内部 V = 500

    const createConfigAdapter = () => ({
        nameField: 'stuName',
        idField: 'stuId',
        createItem: (name, idx, stuNo) => {
            const noStr = stuNo !== undefined ? String(stuNo).padStart(2, '0') : String(idx + 1).padStart(2, '0');
            return {
                stuId: 880000000 + idx,
                studentNumber: '2025' + noStr,
                stuName: name
            };
        }
    });

    const createRewardAdapter = () => ({
        nameField: 'studentName',
        idField: 'studentId',
        createItem: (name, idx) => ({
            studentId: 880000000 + idx,
            score: 0,
            isDefaultAvatorImg: 1,
            studentName: name,
            avatorUrl: 'https://cdn-jiaoxue.17zuoye.cn/jiaoxue-point-matrix-pen/icon/avator_default.png'
        })
    });

    function cloneJson(val) {
        return originalJSONParse(JSON.stringify(val));
    }

    // 读取当前 Vuex 中的激活班级 ID
    function getCurrentVuexClassId() {
        try {
            const appEl = document.querySelector('#app') || document.body.firstElementChild;
            return appEl?.__vue_app__?.config?.globalProperties?.$store?.state?.userInfo?.classId ?? null;
        } catch (e) {
            return null;
        }
    }

    // 严格按 RollCall 组件的顺序重建完整候选池 v.value（当前班置顶 + 各班 list 拼接）
    function rebuildRewardPool(rewardClasses) {
        if (!Array.isArray(rewardClasses)) return;
        const ordered = rewardClasses.map(cls => ({
            classId: cls.classId,
            list: Array.isArray(cls.list) ? cls.list : []
        }));
        const currentClassId = getCurrentVuexClassId();
        if (currentClassId !== null && currentClassId !== undefined) {
            const idx = ordered.findIndex(c => String(c.classId) === String(currentClassId));
            if (idx > 0) {
                ordered.unshift(ordered.splice(idx, 1)[0]);
            }
        }
        const pool = [];
        ordered.forEach(cls => {
            cls.list.forEach(stu => {
                if (stu && stu.studentName) {
                    pool.push({
                        studentId: stu.studentId,
                        studentName: stu.studentName,
                        classId: cls.classId
                    });
                }
            });
        });
        lastRewardFullPool = pool;
    }

    function readPendingRollCallTarget() {
        try {
            const raw = lsGet('17PLUS_NEXT_ROLLCALL');
            if (!raw) return null;
            const parsed = originalJSONParse(raw);
            return (parsed && parsed.name) ? parsed : null;
        } catch {
            return null;
        }
    }

    function findTargetIndexInPool(pool, target) {
        if (!Array.isArray(pool) || pool.length === 0 || !target || !target.name) return -1;
        if (target.classId) {
            const exact = pool.findIndex(
                s => s.studentName === target.name && String(s.classId) === String(target.classId)
            );
            if (exact !== -1) return exact;
        }
        return pool.findIndex(s => s.studentName === target.name);
    }

    function consumeRollCallTarget(targetName) {
        if (rollCallFallbackTimer) {
            clearTimeout(rollCallFallbackTimer);
            rollCallFallbackTimer = null;
        }
        rollCallTargetHit = false;
        rollCallStartTime = 0;
        if (lsGet('17PLUS_NEXT_ROLLCALL')) {
            lsRemove('17PLUS_NEXT_ROLLCALL');
            window.postMessage({ type: '17PLUS_ROLLCALL_CONSUMED' }, '*');
            console.log('[17PLUS] 定向点名已生效并自动重置:', targetName || '');
        }
    }

    function isRollCallMounted() {
        return Boolean(document.querySelector('.RollCall'));
    }

    // 拦截 localStorage.getItem：在 RollCall 的 z() 读取已点名单时精准同步候选池 g.value 与开始时间 P
    Storage.prototype.getItem = function(key) {
        const val = originalGetItem.call(this, key);
        try {
            if (
                this === localStorage &&
                typeof key === 'string' &&
                !key.startsWith('17PLUS_') &&
                key.includes('-') &&
                isRollCallMounted() &&
                lastRewardFullPool.length > 0
            ) {
                let calledIds = null;
                if (val === null) {
                    calledIds = [];
                } else if (val.startsWith('[') && val.endsWith(']')) {
                    const parsed = originalJSONParse(val);
                    if (Array.isArray(parsed)) {
                        calledIds = parsed;
                    }
                }

                if (calledIds !== null) {
                    activeRollCallStorageKey = key;
                    rollCallStartTime = Date.now();
                    rollCallTargetHit = false;

                    let effectiveCalledIds = [...calledIds];
                    const target = readPendingRollCallTarget();
                    if (target) {
                        const targetInFullIdx = findTargetIndexInPool(lastRewardFullPool, target);
                        if (targetInFullIdx !== -1) {
                            const targetId = lastRewardFullPool[targetInFullIdx].studentId;
                            // 若目标学生今日已被点过，临时从返回数组中剔除，确保 z() 不会把目标过滤掉
                            if (effectiveCalledIds.includes(targetId)) {
                                effectiveCalledIds = effectiveCalledIds.filter(id => id !== targetId);
                            }
                        }
                    }

                    const allCalled = lastRewardFullPool.every(s => effectiveCalledIds.includes(s.studentId));
                    if (allCalled || effectiveCalledIds.length === 0) {
                        currentRollCallPool = [...lastRewardFullPool];
                    } else {
                        currentRollCallPool = lastRewardFullPool.filter(s => !effectiveCalledIds.includes(s.studentId));
                    }

                    if (effectiveCalledIds.length !== calledIds.length) {
                        return JSON.stringify(effectiveCalledIds);
                    }
                }
            }
        } catch (e) {}
        return val;
    };

    // 拦截 localStorage.setItem：当 j(E.value) 写入最终中奖 studentId 时立即消费本次定向目标
    Storage.prototype.setItem = function(key, value) {
        const res = originalSetItem.call(this, key, value);
        try {
            if (
                this === localStorage &&
                activeRollCallStorageKey &&
                key === activeRollCallStorageKey &&
                rollCallTargetHit &&
                value !== '[]'
            ) {
                const target = readPendingRollCallTarget();
                consumeRollCallTarget(target ? target.name : '');
            }
        } catch (e) {}
        return res;
    };

    // 轻量包装 JSON.parse：仅在命中本插件登记的名单响应文本时，捕获页面解析后的数组引用
    JSON.parse = function(text, reviver) {
        const result = originalJSONParse.call(this, text, reviver);
        if (typeof text === 'string' && pendingParseMap.has(text)) {
            const type = pendingParseMap.get(text);
            pendingParseMap.delete(text);
            try {
                if (type === 'config' && result && result.data && Array.isArray(result.data.classList)) {
                    result.data.classList.forEach(cls => {
                        if (Array.isArray(cls.studentList)) {
                            liveBindings.push({ type: 'config', classId: cls.classId, listRef: cls.studentList });
                        }
                    });
                } else if (type === 'reward' && result && Array.isArray(result.data)) {
                    result.data.forEach(cls => {
                        if (Array.isArray(cls.list)) {
                            liveBindings.push({ type: 'reward', classId: cls.classId, listRef: cls.list });
                        }
                    });
                }
            } catch (e) {}
        }
        return result;
    };

    // 免刷新原地热更新页面已持有的名单数组与奖励池缓存
    function hotReloadRosters() {
        const config = getConfig();
        if (!config) return;

        const updatedRewardClasses = [];
        rawRewardClasses.forEach(rawCls => {
            const adapter = createRewardAdapter();
            const cloned = cloneJson(rawCls.list);
            const nextList = config.enabled
                ? applyListLogic(cloned, config, adapter, rawCls.classId)
                : cloned;
            updatedRewardClasses.push({ classId: rawCls.classId, list: nextList });
        });
        if (updatedRewardClasses.length > 0) {
            rebuildRewardPool(updatedRewardClasses);
        }

        liveBindings.forEach(binding => {
            const isConfig = binding.type === 'config';
            const sourceArr = isConfig ? rawConfigClasses : rawRewardClasses;
            const rawCls = sourceArr.find(c => String(c.classId) === String(binding.classId));
            if (!rawCls) return;
            const rawList = isConfig ? rawCls.studentList : rawCls.list;
            const adapter = isConfig ? createConfigAdapter() : createRewardAdapter();
            const clonedRaw = cloneJson(rawList);
            const nextList = config.enabled
                ? applyListLogic(clonedRaw, config, adapter, binding.classId)
                : clonedRaw;
            binding.listRef.splice(0, binding.listRef.length, ...nextList);
        });
    }

    window.addEventListener('message', (event) => {
        if (event.source !== window || !event.data) return;
        if (event.data.type === '17PLUS_CONFIG_UPDATED') {
            hotReloadRosters();
        }
    });

    // 定向随机点名：前 500ms 滚动阶段放行真随机展示正常动画，>= 500ms 定格瞬间精准命中目标学生
    Math.random = function() {
        try {
            const target = readPendingRollCallTarget();
            if (target && rollCallStartTime > 0 && isRollCallMounted()) {
                const elapsed = Date.now() - rollCallStartTime;
                if (elapsed >= ROLLCALL_DURATION_MS) {
                    const pool = currentRollCallPool.length > 0 ? currentRollCallPool : lastRewardFullPool;
                    const idx = findTargetIndexInPool(pool, target);
                    if (idx !== -1 && pool.length > 0) {
                        rollCallTargetHit = true;
                        if (rollCallFallbackTimer) clearTimeout(rollCallFallbackTimer);
                        rollCallFallbackTimer = setTimeout(() => {
                            consumeRollCallTarget(target.name);
                        }, 300);
                        return (idx + 0.5) / pool.length;
                    }
                }
            }
        } catch (e) {}
        return originalRandom.call(Math);
    };

    const originalXHR = window.XMLHttpRequest;
    const originalOpen = originalXHR.prototype.open;
    const originalSend = originalXHR.prototype.send;

    originalXHR.prototype.open = function(method, url) {
        this._url = url;
        return originalOpen.apply(this, arguments);
    };

    originalXHR.prototype.send = function(body) {
        this.addEventListener('readystatechange', function() {
            if (this.readyState === 4) {
                const config = getConfig();
                processResponse(this, config);
            }
        });
        return originalSend.apply(this, arguments);
    };

    function processResponse(xhr, config) {
        const url = xhr._url || '';

        // 班级配置接口 (queryConfigData)
        if (url.includes('queryConfigData.vpage')) {
            try {
                const json = originalJSONParse(xhr.responseText);
                if (json.data && json.data.classList) {
                    rawConfigClasses = cloneJson(
                        json.data.classList.map(cls => ({
                            classId: cls.classId,
                            studentList: cls.studentList || []
                        }))
                    );

                    // 无论是否启用名单修改，均捕获原始班级与学生名单供本地增删改与 WearOS 远程管理使用
                    const capturedClasses = json.data.classList.map(cls => {
                        const rawStudents = (cls.studentList || []).map(s => {
                            const numStr = String(s.studentNumber || '').slice(-2);
                            const sNo = parseInt(numStr, 10);
                            return {
                                name: s.stuName,
                                studentNumber: s.studentNumber,
                                studentNo: isNaN(sNo) ? 0 : sNo
                            };
                        }).filter(s => s.name);
                        return {
                            classId: cls.classId,
                            className: cls.className || `班级(${cls.classId})`,
                            students: rawStudents
                        };
                    });
                    notifyOriginalClasses(capturedClasses);

                    const adapter = createConfigAdapter();
                    if (config && config.enabled) {
                        json.data.classList.forEach(cls => {
                            cls.studentList = applyListLogic(cls.studentList, config, adapter, cls.classId);
                            cls.allHaveStuNumber = 1;
                        });
                        overrideResponse(xhr, json, 'config');
                    } else {
                        pendingParseMap.set(xhr.responseText, 'config');
                    }
                }
            } catch (e) { console.error('[17PLUS] Config patch error', e); }
        }

        // 奖励接口 (queryTodayMultiClassReward) — 同时也是 RollCall 真实学生数据源
        else if (url.includes('queryTodayMultiClassReward.vpage')) {
            try {
                const json = originalJSONParse(xhr.responseText);
                if (json.data && Array.isArray(json.data)) {
                    rawRewardClasses = cloneJson(
                        json.data.map(cls => ({
                            classId: cls.classId,
                            list: cls.list || []
                        }))
                    );

                    if (config && config.enabled) {
                        const adapter = createRewardAdapter();
                        json.data.forEach(cls => {
                            cls.list = applyListLogic(cls.list, config, adapter, cls.classId);
                        });
                        rebuildRewardPool(json.data);
                        overrideResponse(xhr, json, 'reward');
                    } else {
                        rebuildRewardPool(json.data);
                        pendingParseMap.set(xhr.responseText, 'reward');
                    }
                }
            } catch (e) { console.error('[17PLUS] Reward patch error', e); }
        }
    }

    /**
     * 通用名单处理逻辑
     * @param {Array} originalList 原始数据列表
     * @param {Object} config 全局配置对象
     * @param {Object} adapter 针对不同接口的字段适配器
     */
    function applyListLogic(originalList, config, adapter, classId) {
        let resultList = [];

        const getNo = (item) => {
            const num = parseInt(String(item.studentNumber || '').slice(-2), 10);
            return isNaN(num) ? 0 : num;
        };

        // 按 studentNumber 的最后两位学号升序排序
        let sortedOriginal = originalList ? [...originalList] : [];
        sortedOriginal.sort((a, b) => getNo(a) - getNo(b));

        // 获取原名单中最大的学号
        let maxOrigNo = 0;
        sortedOriginal.forEach(item => {
            const no = getNo(item);
            if (no > maxOrigNo) maxOrigNo = no;
        });

        // === 完全替换 ===
        if (config.mode === 'replace') {
            if (config.replaceList && config.replaceList.length > 0) {
                resultList = config.replaceList.map((name, i) => adapter.createItem(name, i));
            } else {
                resultList = sortedOriginal;
            }
        }

        // === 增删改 ===
        else if (config.mode === 'modify') {
            // 获取对应班级的配置，向前兼容旧版结构
            const classConfig = (config.modifyConfig && classId && config.modifyConfig[classId])
                ? config.modifyConfig[classId]
                : (config.modifyConfig && Array.isArray(config.modifyConfig.add) ? config.modifyConfig : { add: [], del: [], rename: {} });
            const { add, del, rename } = classConfig;

            // 复制按学号排好序的原始列表
            let currentList = [...sortedOriginal];

            // 执行删除 (Filter) - 删除某人后，其余人员保持原学号与顺序不变
            if (del && del.length > 0) {
                currentList = currentList.filter(item => {
                    const name = item[adapter.nameField];
                    return !del.includes(name);
                });
            }

            // 执行修改 (Map)
            if (rename) {
                currentList.forEach(item => {
                    const oldName = item[adapter.nameField];
                    if (rename[oldName]) {
                        item[adapter.nameField] = rename[oldName];
                    }
                });
            }

            // 执行添加 (Push) - 学号在原名单最大学号之后依次递增
            if (add && add.length > 0) {
                const newItems = add.map((name, i) => {
                    const newNo = maxOrigNo + 1 + i;
                    return adapter.createItem(name, i, newNo);
                });
                currentList = currentList.concat(newItems);
            }

            resultList = currentList;
        }

        return resultList;
    }

    function overrideResponse(xhr, json, parseType) {
        const newText = JSON.stringify(json);
        if (parseType) {
            pendingParseMap.set(newText, parseType);
        }
        Object.defineProperty(xhr, 'responseText', { value: newText });
        Object.defineProperty(xhr, 'response', { value: newText });
        console.log('[17PLUS] 名单数据已修改');
    }
})();

function notifyOriginalClasses(classes) {
    if (!Array.isArray(classes) || classes.length === 0) return;
    try {
        localStorage.setItem('17PLUS_ORIGINAL_CLASSES', JSON.stringify(classes));
    } catch (e) {}
    window.postMessage({ type: '17PLUS_CAPTURED_CLASSES', classes: classes }, '*');
}
