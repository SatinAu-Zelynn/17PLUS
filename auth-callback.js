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

(async function () {
  const CFG = self.PLUS_CONFIG;
  const titleEl = document.getElementById('cbTitle');
  const descEl = document.getElementById('cbDesc');
  const avatarEl = document.getElementById('cbAvatar');
  const closeBtn = document.getElementById('cbCloseBtn');

  closeBtn.addEventListener('click', () => window.close());

  function showResult(title, desc, { avatarUrl = null, autoClose = false } = {}) {
    titleEl.textContent = title;
    descEl.textContent = desc;
    if (avatarUrl) {
      avatarEl.src = avatarUrl;
      avatarEl.style.display = 'inline-block';
    }
    closeBtn.style.display = 'inline-block';
    if (autoClose) {
      setTimeout(() => window.close(), 1200);
    }
  }

  function isTokenFormatValid(token) {
    try {
      const payload = JSON.parse(atob(token));
      return Boolean(payload && payload.uid && (!payload.exp || payload.exp > Date.now()));
    } catch {
      return false;
    }
  }

  const rawHash = window.location.hash || '';
  const params = new URLSearchParams(rawHash.replace(/^#/, ''));
  // 擦除 URL 中的敏感 token hash
  history.replaceState(null, '', window.location.pathname);

  if (params.get('sso_logout') === '1') {
    await chrome.storage.local.remove(['authToken', 'authUser', 'authState']);
    chrome.runtime.sendMessage({ type: 'AUTH_LOGGED_OUT' }).catch(() => {});
    showResult('已退出缎金账号', '本地登录凭证已清除，窗口即将自动关闭', { autoClose: true });
    return;
  }

  const token = params.get('sso_token');
  const returnedState = params.get('sso_state') || '';

  if (!token) {
    showResult('未获取到登录凭证', '请返回 17PLUS 扩展重新点击登录');
    return;
  }

  const stored = await chrome.storage.local.get(['authState']);
  if (stored.authState && returnedState !== stored.authState) {
    await chrome.storage.local.remove(['authState']);
    showResult('登录校验失败', '安全状态码 (state) 不匹配，请返回扩展重试');
    return;
  }
  await chrome.storage.local.remove(['authState']);

  if (!isTokenFormatValid(token)) {
    showResult('登录凭证无效或已过期', '请返回 17PLUS 扩展重新登录');
    return;
  }

  try {
    const res = await fetch(CFG.API_USERINFO, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!res.ok) {
      throw new Error(res.status === 401 ? '登录凭证已失效' : `接口返回异常 (${res.status})`);
    }
    const user = await res.json();

    await chrome.storage.local.set({
      authToken: token,
      authUser: user,
      authUpdatedAt: Date.now()
    });

    chrome.runtime.sendMessage({ type: 'AUTH_LOGIN_SUCCESS' }).catch(() => {});

    showResult(
      `欢迎回来，${user.nickname || '缎金用户'}`,
      '17PLUS 已成功绑定缎金账号，页面即将自动关闭',
      {
        avatarUrl: user.avatar || CFG.DEFAULT_AVATAR,
        autoClose: true
      }
    );
  } catch (err) {
    showResult('获取用户信息失败', err.message || '请检查网络连接后重试');
  }
})();
