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

importScripts('config.js');

const CFG = self.PLUS_CONFIG;
let isSyncing = false;

function decodeToken(token) {
  if (!token) return null;
  try {
    const payload = JSON.parse(atob(token));
    if (!payload || !payload.uid) return null;
    if (payload.exp && payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

async function clearAuthState() {
  await chrome.storage.local.remove(['authToken', 'authUser', 'authState']);
  await chrome.storage.local.set({
    syncStatus: 'idle',
    syncError: ''
  });
  await chrome.alarms.clear(CFG.SYNC_ALARM_NAME);
}

async function getValidToken() {
  const { authToken } = await chrome.storage.local.get(['authToken']);
  if (!authToken) return null;
  if (!decodeToken(authToken)) {
    await clearAuthState();
    return null;
  }
  return authToken;
}

async function ensureSyncAlarm() {
  const token = await getValidToken();
  const { remoteSyncEnabled = false } = await chrome.storage.local.get(['remoteSyncEnabled']);
  if (token && remoteSyncEnabled) {
    const existing = await chrome.alarms.get(CFG.SYNC_ALARM_NAME);
    if (!existing) {
      chrome.alarms.create(CFG.SYNC_ALARM_NAME, {
        periodInMinutes: CFG.SYNC_PERIOD_MINUTES
      });
    }
  } else {
    await chrome.alarms.clear(CFG.SYNC_ALARM_NAME);
  }
}

async function startLogin() {
  const state = (crypto && crypto.randomUUID)
    ? crypto.randomUUID()
    : `${Date.now()}_${Math.random().toString(36).slice(2)}`;
  await chrome.storage.local.set({ authState: state });

  const redirectUrl = chrome.runtime.getURL('auth-callback.html');
  const loginUrl = new URL(CFG.LOGIN_URL);
  loginUrl.searchParams.set('app', CFG.SSO_APP_ID);
  loginUrl.searchParams.set('redirect', redirectUrl);
  loginUrl.searchParams.set('state', state);

  await chrome.tabs.create({ url: loginUrl.href });
  return { ok: true };
}

async function logout(syncCenter = false) {
  await clearAuthState();
  if (syncCenter) {
    const redirectUrl = chrome.runtime.getURL('auth-callback.html');
    const logoutUrl = new URL(CFG.LOGIN_URL);
    logoutUrl.searchParams.set('action', 'logout');
    logoutUrl.searchParams.set('app', CFG.SSO_APP_ID);
    logoutUrl.searchParams.set('redirect', redirectUrl);
    await chrome.tabs.create({ url: logoutUrl.href });
  }
  return { ok: true };
}

async function refreshUserInfo() {
  const token = await getValidToken();
  if (!token) {
    return { ok: false, error: '未登录或登录已过期' };
  }

  try {
    const res = await fetch(CFG.API_USERINFO, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` }
    });
    if (res.status === 401) {
      await clearAuthState();
      return { ok: false, error: '登录已过期，请重新登录' };
    }
    if (!res.ok) {
      return { ok: false, error: `获取用户信息失败 (${res.status})` };
    }
    const user = await res.json();
    await chrome.storage.local.set({
      authUser: user,
      authUpdatedAt: Date.now()
    });
    return { ok: true, user };
  } catch (err) {
    return { ok: false, error: err.message || '网络异常' };
  }
}

async function setSyncMeta(syncStatus, syncError = '', extra = {}) {
  await chrome.storage.local.set({
    syncStatus,
    syncError,
    ...extra
  });
}

// 从云端拉取 WearOS 等远程端下发的最新名单配置
async function pullRemoteState({ force = false } = {}) {
  const token = await getValidToken();
  const { remoteSyncEnabled = false, localUpdatedAt = 0 } = await chrome.storage.local.get([
    'remoteSyncEnabled',
    'localUpdatedAt'
  ]);

  if (!token || (!remoteSyncEnabled && !force)) {
    return { ok: false, skipped: true };
  }

  try {
    const url = new URL(CFG.API_REMOTE_STATE);
    if (localUpdatedAt > 0) {
      url.searchParams.set('since', String(localUpdatedAt));
    }

    const res = await fetch(url.href, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` }
    });

    if (res.status === 401) {
      await clearAuthState();
      return { ok: false, error: '登录已过期，请重新登录' };
    }
    if (res.status === 404 || res.status === 501) {
      await setSyncMeta('not_ready', '远程同步接口尚未上线');
      return { ok: false, notReady: true, error: '远程同步接口尚未上线' };
    }
    if (res.status === 204) {
      await setSyncMeta('synced', '', { lastSyncAt: Date.now() });
      return { ok: true, changed: false };
    }
    if (!res.ok) {
      const msg = `拉取失败 (${res.status})`;
      await setSyncMeta('error', msg);
      return { ok: false, error: msg };
    }

    const data = await res.json();
    if (!data || data.changed === false) {
      await setSyncMeta('synced', '', { lastSyncAt: Date.now() });
      return { ok: true, changed: false, remoteUpdatedAt: data?.updatedAt || 0 };
    }

    const remoteUpdatedAt = Number(data.updatedAt) || 0;
    if (remoteUpdatedAt > localUpdatedAt) {
      const patch = {
        localUpdatedAt: remoteUpdatedAt,
        lastSyncAt: Date.now(),
        syncStatus: 'synced',
        syncError: ''
      };
      if (typeof data.enableCustom === 'boolean') patch.enableCustom = data.enableCustom;
      if (data.mode === 'replace' || data.mode === 'modify') patch.mode = data.mode;
      if (Array.isArray(data.customList)) patch.customList = data.customList;
      if (data.modifyConfig && typeof data.modifyConfig === 'object') {
        patch.modifyConfig = data.modifyConfig;
      }
      await chrome.storage.local.set(patch);
      return { ok: true, changed: true, applied: true, remoteUpdatedAt };
    }

    await setSyncMeta('synced', '', { lastSyncAt: Date.now() });
    return { ok: true, changed: false, remoteUpdatedAt };
  } catch (err) {
    const msg = err.message || '网络异常';
    await setSyncMeta('error', msg);
    return { ok: false, error: msg };
  }
}

// 将本机名单配置与捕获到的原始班级名单推送至云端，供 WearOS 远程管理读取
async function pushRemoteState({ force = false } = {}) {
  const token = await getValidToken();
  const items = await chrome.storage.local.get({
    remoteSyncEnabled: false,
    enableCustom: false,
    mode: 'replace',
    customList: [],
    modifyConfig: {},
    originalClasses: [],
    localUpdatedAt: 0
  });

  if (!token || (!items.remoteSyncEnabled && !force)) {
    return { ok: false, skipped: true };
  }

  const updatedAt = items.localUpdatedAt || Date.now();
  const payload = {
    enableCustom: items.enableCustom,
    mode: items.mode,
    customList: items.customList,
    modifyConfig: items.modifyConfig,
    originalClasses: items.originalClasses,
    updatedAt,
    source: 'extension'
  };

  try {
    const res = await fetch(CFG.API_REMOTE_STATE, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });

    if (res.status === 401) {
      await clearAuthState();
      return { ok: false, error: '登录已过期，请重新登录' };
    }
    if (res.status === 404 || res.status === 501) {
      await setSyncMeta('not_ready', '远程同步接口尚未上线');
      return { ok: false, notReady: true, error: '远程同步接口尚未上线' };
    }
    if (!res.ok) {
      const msg = `推送失败 (${res.status})`;
      await setSyncMeta('error', msg);
      return { ok: false, error: msg };
    }

    const data = await res.json().catch(() => ({}));
    await setSyncMeta('synced', '', {
      localUpdatedAt: Number(data.updatedAt) || updatedAt,
      lastSyncAt: Date.now()
    });
    return { ok: true };
  } catch (err) {
    const msg = err.message || '网络异常';
    await setSyncMeta('error', msg);
    return { ok: false, error: msg };
  }
}

// 执行一次完整双向同步：先拉取远端判断版本，若本地较新则推送
async function syncNow() {
  if (isSyncing) return { ok: false, busy: true };
  isSyncing = true;
  try {
    await setSyncMeta('syncing', '');
    const pullRes = await pullRemoteState({ force: true });
    if (pullRes.notReady || !pullRes.ok) {
      return pullRes;
    }
    if (pullRes.applied) {
      return { ok: true, direction: 'pull' };
    }
    const { localUpdatedAt = 0 } = await chrome.storage.local.get(['localUpdatedAt']);
    if (!pullRes.remoteUpdatedAt || localUpdatedAt > pullRes.remoteUpdatedAt) {
      const pushRes = await pushRemoteState({ force: true });
      return pushRes.ok ? { ok: true, direction: 'push' } : pushRes;
    }
    return { ok: true, direction: 'noop' };
  } finally {
    isSyncing = false;
  }
}

chrome.runtime.onInstalled.addListener(() => {
  ensureSyncAlarm();
});

chrome.runtime.onStartup.addListener(() => {
  ensureSyncAlarm();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === CFG.SYNC_ALARM_NAME) {
    pullRemoteState();
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return false;

  (async () => {
    switch (message.type) {
      case 'START_LOGIN':
        return startLogin();
      case 'LOGOUT':
        return logout(Boolean(message.syncCenter));
      case 'REFRESH_USER':
        return refreshUserInfo();
      case 'AUTH_LOGIN_SUCCESS':
        await ensureSyncAlarm();
        return syncNow();
      case 'AUTH_LOGGED_OUT':
        await clearAuthState();
        return { ok: true };
      case 'SET_REMOTE_SYNC': {
        const enabled = Boolean(message.enabled);
        await chrome.storage.local.set({ remoteSyncEnabled: enabled });
        await ensureSyncAlarm();
        if (enabled) {
          return syncNow();
        }
        await setSyncMeta('idle', '');
        return { ok: true };
      }
      case 'SYNC_NOW':
        return syncNow();
      case 'PUSH_STATE':
        return pushRemoteState();
      case 'PULL_IF_ENABLED':
        return pullRemoteState();
      default:
        return { ok: false, error: 'Unknown message type' };
    }
  })()
    .then(sendResponse)
    .catch((err) => sendResponse({ ok: false, error: err.message || 'Internal error' }));

  return true;
});
