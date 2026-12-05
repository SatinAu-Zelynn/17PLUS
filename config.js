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

(function (root) {
  const ACCOUNT_ORIGIN = 'https://account.satinau.cn';

  root.PLUS_CONFIG = {
    ACCOUNT_ORIGIN,
    SSO_APP_ID: '17plus',
    DEFAULT_AVATAR: 'https://satinau.cn/public/guest.png',
    LOGIN_URL: `${ACCOUNT_ORIGIN}/login.html`,
    ACCOUNT_CENTER_URL: `${ACCOUNT_ORIGIN}/`,
    SUPPORT_URL: 'https://support.satinau.cn/17plus/',
    API_USERINFO: `${ACCOUNT_ORIGIN}/api/sso/userinfo`,
    // 远程管理名单云端同步接口（供后续 WearOS 远程端与后端联调使用）
    API_REMOTE_STATE: `${ACCOUNT_ORIGIN}/api/17plus/state`,
    SYNC_ALARM_NAME: '17plus_remote_sync',
    SYNC_PERIOD_MINUTES: 1
  };
})(typeof self !== 'undefined' ? self : window);
