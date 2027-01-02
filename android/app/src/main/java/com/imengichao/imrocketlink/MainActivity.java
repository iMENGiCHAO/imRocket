package com.imengichao.imrocketlink;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.ValueCallback;
import android.widget.FrameLayout;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Iterator;
import java.util.Locale;

import javax.net.ssl.HostnameVerifier;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSession;
import javax.net.ssl.TrustManager;

/**
 * iMrocket Link — Android 远程控制伴侣。
 * 使用系统 WebView 承载共用移动界面；所有对 Mac 的 HTTPS 请求都经过本类的证书指纹固定网络桥，
 * 避免网页层 CORS 与本机自签证书校验问题，同时确保不会连接到指纹不匹配的设备。
 */
public class MainActivity extends Activity {
    private static final String PREFS = "imrocket_link";
    private static final String KEY_CONFIG = "config";
    private static final String ASSET_URL = "file:///android_asset/www/index.html";

    private WebView webView;
    private SharedPreferences prefs;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private String initialLink = "";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        configureWindow();

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(isNightMode() ? Color.BLACK : Color.rgb(242, 242, 247));
        webView = new WebView(this);
        webView.setBackgroundColor(Color.TRANSPARENT);
        configureWebView();
        root.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);

        handleIntent(getIntent());
        webView.loadUrl(ASSET_URL);
    }

    private boolean isNightMode() {
        return (getResources().getConfiguration().uiMode & android.content.res.Configuration.UI_MODE_NIGHT_MASK)
                == android.content.res.Configuration.UI_MODE_NIGHT_YES;
    }

    private void configureWindow() {
        Window window = getWindow();
        boolean night = isNightMode();
        int bg = night ? Color.BLACK : Color.rgb(242, 242, 247);
        window.setStatusBarColor(bg);
        window.setNavigationBarColor(bg);
        View decor = window.getDecorView();
        int flags = decor.getSystemUiVisibility();
        if (!night) {
            flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        } else {
            flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            flags &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        }
        decor.setSystemUiVisibility(flags);
    }

    private void configureWebView() {
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(false);
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setTextZoom(100);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setVerticalScrollBarEnabled(false);
        webView.setHorizontalScrollBarEnabled(false);
        webView.addJavascriptInterface(new Bridge(), "imrocketNative");
        webView.setWebChromeClient(new WebChromeClient());
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && "imrocketlink".equalsIgnoreCase(uri.getScheme())) {
                    handleIntent(new Intent(Intent.ACTION_VIEW, uri));
                    return true;
                }
                return !ASSET_URL.equals(uri == null ? null : uri.toString());
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (!initialLink.isEmpty()) {
                    String link = initialLink;
                    initialLink = "";
                    view.evaluateJavascript("window.__incomingPairingLink && window.__incomingPairingLink(" + JSONObject.quote(link) + ")", null);
                }
            }
        });
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIntent(intent);
        if (webView != null && !initialLink.isEmpty()) {
            String link = initialLink;
            initialLink = "";
            webView.evaluateJavascript("window.__incomingPairingLink && window.__incomingPairingLink(" + JSONObject.quote(link) + ")", null);
        }
    }

    private void handleIntent(Intent intent) {
        if (intent == null) return;
        Uri data = intent.getData();
        if (data != null && "imrocketlink".equalsIgnoreCase(data.getScheme())) {
            initialLink = data.toString();
        }
    }

    @Override
    public void onBackPressed() {
        if (webView == null) { super.onBackPressed(); return; }
        webView.evaluateJavascript("window.__handleBack ? String(window.__handleBack()) : 'false'", new ValueCallback<String>() {
            @Override
            public void onReceiveValue(String value) {
                if (!"\"true\"".equals(value) && !"true".equals(value)) {
                    finish();
                }
            }
        });
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.removeJavascriptInterface("imrocketNative");
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private static String formEncode(JSONObject form) throws Exception {
        StringBuilder sb = new StringBuilder();
        Iterator<String> keys = form.keys();
        while (keys.hasNext()) {
            String k = keys.next();
            if (sb.length() > 0) sb.append('&');
            sb.append(URLEncoder.encode(k, "UTF-8")).append('=').append(URLEncoder.encode(form.optString(k, ""), "UTF-8"));
        }
        return sb.toString();
    }

    private static String readAll(InputStream in) throws Exception {
        if (in == null) return "";
        StringBuilder sb = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
            char[] buf = new char[4096];
            int n;
            while ((n = reader.read(buf)) != -1) sb.append(buf, 0, n);
        }
        return sb.toString();
    }

    private void deliverResponse(final String id, final JSONObject result) {
        final String script = "window.__nativeResponse && window.__nativeResponse(" + JSONObject.quote(id) + "," + JSONObject.quote(result.toString()) + ")";
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                if (webView != null) webView.evaluateJavascript(script, null);
            }
        });
    }

    private class Bridge {
        @JavascriptInterface
        public String getConfig() {
            return prefs.getString(KEY_CONFIG, "");
        }

        @JavascriptInterface
        public boolean saveConfig(String raw) {
            try {
                JSONObject c = new JSONObject(raw);
                String host = c.optString("host", "").trim();
                int port = c.optInt("port", 0);
                String token = c.optString("token", "").trim();
                String fp = PinTrust.normalizeFingerprint(c.optString("fingerprint", ""));
                if (host.isEmpty() || port < 1024 || port > 65535 || token.length() < 16 || fp.isEmpty()) return false;
                JSONObject clean = new JSONObject();
                clean.put("host", host);
                clean.put("port", port);
                clean.put("token", token);
                clean.put("fingerprint", fp);
                String certPem = c.optString("certPem", "");
                if (certPem.contains("BEGIN CERTIFICATE") && certPem.length() <= 4096) clean.put("certPem", certPem);
                prefs.edit().putString(KEY_CONFIG, clean.toString()).apply();
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean clearConfig() {
            prefs.edit().remove(KEY_CONFIG).apply();
            return true;
        }

        @JavascriptInterface
        public String getInitialLink() {
            String link = initialLink;
            initialLink = "";
            return link == null ? "" : link;
        }

        @JavascriptInterface
        public boolean copyToClipboard(String text) {
            try {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm == null) return false;
                final String clipText = text == null ? "" : text;
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        cm.setPrimaryClip(ClipData.newPlainText("iMrocket Link", clipText));
                    }
                });
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public String pasteFromClipboard() {
            try {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm == null || !cm.hasPrimaryClip() || cm.getPrimaryClip() == null) return "";
                ClipData clip = cm.getPrimaryClip();
                if (clip.getItemCount() == 0) return "";
                CharSequence text = clip.getItemAt(0).coerceToText(MainActivity.this);
                return text == null ? "" : text.toString();
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public String getAppVersion() {
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (Exception e) {
                return "1.4.1";
            }
        }

        @JavascriptInterface
        public void request(final String id, final String method, final String path, final String formJson, final int timeoutMs) {
            final String rawConfig = prefs.getString(KEY_CONFIG, "");
            new Thread(new Runnable() {
                @Override
                public void run() {
                JSONObject result = new JSONObject();
                HttpsURLConnection conn = null;
                try {
                    JSONObject cfg = new JSONObject(rawConfig);
                    String host = cfg.getString("host");
                    int port = cfg.getInt("port");
                    String token = cfg.getString("token");
                    String expectedFp = PinTrust.normalizeFingerprint(cfg.getString("fingerprint"));
                    JSONObject form = new JSONObject(formJson == null || formJson.isEmpty() ? "{}" : formJson);

                    String cleanPath = path == null ? "" : path.replaceAll("^/+", "");
                    String verb = method == null ? "GET" : method.toUpperCase(Locale.US);
                    String qs = formEncode(form);
                    if ("GET".equals(verb) && !qs.isEmpty()) {
                        cleanPath += (cleanPath.contains("?") ? "&" : "?") + qs;
                    }
                    URL url = new URL("https://" + host + ":" + port + "/api/" + cleanPath);

                    SSLContext ssl = SSLContext.getInstance("TLS");
                    ssl.init(null, new TrustManager[]{new PinTrust(expectedFp)}, new SecureRandom());
                    conn = (HttpsURLConnection) url.openConnection();
                    conn.setSSLSocketFactory(ssl.getSocketFactory());
                    conn.setHostnameVerifier(new HostnameVerifier() {
                        @Override
                        public boolean verify(String hostname, SSLSession session) {
                            // 证书身份由 SHA-256 指纹固定校验；自签证书通常不含 IP SAN，因此不再叠加主机名校验。
                            return true;
                        }
                    });
                    int timeout = timeoutMs > 0 ? timeoutMs : 15000;
                    conn.setConnectTimeout(Math.min(timeout, 10000));
                    conn.setReadTimeout(timeout);
                    conn.setRequestMethod(verb);
                    conn.setInstanceFollowRedirects(false);
                    conn.setRequestProperty("Accept", "application/json");
                    conn.setRequestProperty("Authorization", "Bearer " + token);
                    conn.setRequestProperty("Connection", "close");

                    if (!"GET".equals(verb)) {
                        conn.setDoOutput(true);
                        conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded; charset=utf-8");
                        byte[] body = qs.getBytes(StandardCharsets.UTF_8);
                        conn.setFixedLengthStreamingMode(body.length);
                        try (OutputStream out = conn.getOutputStream()) {
                            out.write(body);
                            out.flush();
                        }
                    }

                    int status = conn.getResponseCode();
                    InputStream stream = status >= 200 && status < 400 ? conn.getInputStream() : conn.getErrorStream();
                    String body = readAll(stream);
                    result.put("ok", true);
                    result.put("status", status);
                    result.put("body", body);
                } catch (Exception e) {
                    boolean pinMismatch = false;
                    Throwable t = e;
                    while (t != null) {
                        String msg = t.getMessage();
                        if (msg != null && msg.contains("pinMismatch")) { pinMismatch = true; break; }
                        t = t.getCause();
                    }
                    try {
                        result.put("ok", false);
                        result.put("pinMismatch", pinMismatch);
                        result.put("error", pinMismatch ? "证书指纹不匹配" : (e.getMessage() == null ? "网络请求失败" : e.getMessage()));
                    } catch (Exception ignored) { }
                } finally {
                    if (conn != null) conn.disconnect();
                }
                deliverResponse(id, result);
                }
            }, "imrocket-link-http").start();
        }
    }
}
