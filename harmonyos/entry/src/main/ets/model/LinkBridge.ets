import webview from '@ohos.web.webview';
import http from '@ohos.net.http';
import preferences from '@ohos.data.preferences';
import pasteboard from '@ohos.pasteboard';
import fs from '@ohos.file.fs';
import common from '@ohos.app.ability.common';
import { BusinessError } from '@ohos.base';

interface LinkConfig {
  host?: string;
  port?: number;
  token?: string;
  fingerprint?: string;
  certPem?: string;
}

interface LinkForm {
  value?: string;
  name?: string;
}

interface NativeResult {
  ok: boolean;
  status?: number;
  body?: string;
  error?: string;
}

/**
 * iMrocket Link HarmonyOS 原生桥：
 *  - config 保存在应用 preferences，不落盘到公共目录
 *  - 所有 HTTPS 请求使用配对链接里携带的自签名证书写入应用沙箱文件并作为 caPath（精确信任锚），
 *    配合链接内 SHA-256 指纹校验，不信任系统其他 CA，也不接受证书替换
 *  - 仅访问配对 Mac 的局域网地址，不经过云端
 */
export class LinkBridge {
  private context: common.UIAbilityContext;
  private webController: webview.WebviewController;
  private prefs: preferences.Preferences | null = null;
  private configRaw: string = '';
  private pendingLink: string = '';
  private caPath: string = '';

  constructor(context: common.UIAbilityContext, controller: webview.WebviewController) {
    this.context = context;
    this.webController = controller;
  }

  async init(): Promise<void> {
    try {
      this.prefs = await preferences.getPreferences(this.context, 'imrocket_link');
      const stored = await this.prefs.get('config', '');
      this.configRaw = typeof stored === 'string' ? stored : '';
    } catch (e) {
      this.configRaw = '';
    }
    const initial = AppStorage.get<string>('initialLink');
    this.pendingLink = initial ?? '';
    const storedCfg = this.parseConfig(this.configRaw);
    if (storedCfg && storedCfg.certPem) {
      this.writeCaFile(storedCfg.certPem);
    }
  }

  private writeCaFile(pem: string): string {
    try {
      const target = this.context.filesDir + '/imrocket-link-ca.pem';
      const file = fs.openSync(target, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
      fs.writeSync(file.fd, pem);
      fs.closeSync(file);
      this.caPath = target;
      return target;
    } catch (e) {
      this.caPath = '';
      return '';
    }
  }

  private persist(raw: string): void {
    if (!this.prefs) return;
    this.prefs.put('config', raw).then(() => {
      if (this.prefs) {
        this.prefs.flush().then(() => {}, () => {});
      }
    }).catch(() => {});
  }

  private parseConfig(raw: string): LinkConfig | null {
    try {
      const parsed = JSON.parse(raw) as LinkConfig;
      if (!parsed || typeof parsed.host !== 'string' || parsed.host.length === 0) return null;
      if (typeof parsed.port !== 'number' || parsed.port < 1024 || parsed.port > 65535) return null;
      if (typeof parsed.token !== 'string' || parsed.token.length < 16) return null;
      if (typeof parsed.fingerprint !== 'string' || parsed.fingerprint.length < 64) return null;
      return parsed;
    } catch (e) {
      return null;
    }
  }

  getConfig(): string {
    return this.configRaw;
  }

  saveConfig(raw: string): boolean {
    const parsed = this.parseConfig(raw);
    if (!parsed) return false;
    const clean: LinkConfig = {
      host: parsed.host,
      port: parsed.port,
      token: parsed.token,
      fingerprint: parsed.fingerprint
    };
    if (typeof parsed.certPem === 'string' && parsed.certPem.indexOf('BEGIN CERTIFICATE') >= 0) {
      clean.certPem = parsed.certPem;
    }
    const cleanRaw = JSON.stringify(clean);
    this.configRaw = cleanRaw;
    if (clean.certPem) {
      this.writeCaFile(clean.certPem);
    }
    this.persist(cleanRaw);
    return true;
  }

  clearConfig(): boolean {
    this.configRaw = '';
    if (this.caPath.length > 0) {
      try {
        fs.unlinkSync(this.caPath);
      } catch (e) {
        // 文件不存在时忽略
      }
      this.caPath = '';
    }
    if (this.prefs) {
      this.prefs.delete('config').then(() => {
        if (this.prefs) this.prefs.flush().then(() => {}, () => {});
      }).catch(() => {});
    }
    return true;
  }

  getInitialLink(): string {
    const link = this.pendingLink;
    this.pendingLink = '';
    return link;
  }

  copyToClipboard(text: string): boolean {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text ?? '');
      pasteboard.getSystemPasteboard().setData(data).then(() => {}, () => {});
      return true;
    } catch (e) {
      return false;
    }
  }

  pasteFromClipboard(): string {
    try {
      const data = pasteboard.getSystemPasteboard().getDataSync();
      if (!data) return '';
      const count = data.getRecordCount();
      if (count <= 0) return '';
      const record = data.getRecord(0);
      return record.plainText ?? '';
    } catch (e) {
      return '';
    }
  }

  getAppVersion(): string {
    return '1.4.1';
  }

  private formEncode(form: LinkForm): string {
    const parts: string[] = [];
    if (typeof form.value === 'string') parts.push('value=' + encodeURIComponent(form.value));
    if (typeof form.name === 'string') parts.push('name=' + encodeURIComponent(form.name));
    return parts.join('&');
  }

  request(id: string, method: string, path: string, formJson: string, timeoutMs: number): void {
    this.doRequest(id, method, path, formJson, timeoutMs).then(() => {}, () => {});
  }

  private deliver(id: string, result: NativeResult): void {
    try {
      const payload = JSON.stringify(result);
      const script = 'window.__nativeResponse && window.__nativeResponse(' +
        JSON.stringify(id) + ',' + JSON.stringify(payload) + ')';
      this.webController.runJavaScript(script).then(() => {}, () => {});
    } catch (e) {
      // WebView 尚未挂载时忽略，界面会在下次刷新时重试
    }
  }

  private async doRequest(id: string, method: string, path: string, formJson: string, timeoutMs: number): Promise<void> {
    let request: http.HttpRequest | null = null;
    try {
      const cfg = this.parseConfig(this.configRaw);
      if (!cfg || !cfg.host || !cfg.port || !cfg.token) {
        this.deliver(id, { ok: false, error: '尚未配对 Mac' });
        return;
      }
      if (!cfg.certPem || cfg.certPem.indexOf('BEGIN CERTIFICATE') < 0) {
        this.deliver(id, { ok: false, error: '配对缺少证书信任锚，请重新从 Mac 复制配对链接' });
        return;
      }
      const caPath = this.writeCaFile(cfg.certPem);
      if (!caPath) {
        this.deliver(id, { ok: false, error: '配对缺少证书信任锚，请重新从 Mac 复制配对链接' });
        return;
      }

      let form: LinkForm = {};
      try {
        form = JSON.parse(formJson && formJson.length > 0 ? formJson : '{}') as LinkForm;
      } catch (e) {
        form = {};
      }

      const verb = (method ?? 'GET').toUpperCase();
      const qs = this.formEncode(form);
      let cleanPath = (path ?? '').replace(/^\/+/, '');
      if (verb === 'GET' && qs.length > 0) {
        cleanPath += (cleanPath.indexOf('?') >= 0 ? '&' : '?') + qs;
      }
      const url = 'https://' + cfg.host + ':' + cfg.port + '/api/' + cleanPath;
      const timeout = timeoutMs > 0 ? timeoutMs : 15000;

      const options: http.HttpRequestOptions = {
        method: verb === 'POST' ? http.RequestMethod.POST : http.RequestMethod.GET,
        header: {
          'Accept': 'application/json',
          'Authorization': 'Bearer ' + cfg.token,
          'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8'
        },
        connectTimeout: Math.min(timeout, 10000),
        readTimeout: timeout,
        expectDataType: http.HttpDataType.STRING,
        usingProxy: false,
        caPath: caPath
      };
      if (verb !== 'GET' && qs.length > 0) {
        options.extraData = qs;
      }

      request = http.createHttp();
      const response = await request.request(url, options);
      const body = typeof response.result === 'string' ? response.result : JSON.stringify(response.result);
      this.deliver(id, { ok: true, status: response.responseCode, body: body });
    } catch (err) {
      const e = err as BusinessError;
      let message = e && e.message ? e.message : '网络请求失败';
      if (message.indexOf('certificate') >= 0 || message.indexOf('SSL') >= 0 || message.indexOf('ssl') >= 0 || message.indexOf('2300060') >= 0) {
        message = 'TLS 证书校验失败：Mac 证书可能已变化，请重新配对';
      }
      this.deliver(id, { ok: false, error: message });
    } finally {
      if (request) {
        request.destroy();
      }
    }
  }
}
