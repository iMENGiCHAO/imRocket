package com.imengichao.imrocketlink;

import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Locale;

import javax.net.ssl.X509TrustManager;

/**
 * 证书指纹固定工具：只信任 SHA-256 指纹与配对链接一致的服务器证书。
 * 纯 Java 实现，不依赖 Android API，可在 JVM 上直接做单元测试。
 */
public class PinTrust implements X509TrustManager {
    private final String expectedFingerprint;

    public PinTrust(String expectedFingerprint) {
        this.expectedFingerprint = normalizeFingerprint(expectedFingerprint);
    }

    public static String normalizeFingerprint(String raw) {
        String hex = raw == null ? "" : raw.toUpperCase(Locale.US).replaceAll("[^0-9A-F]", "");
        if (hex.length() != 64) return "";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < hex.length(); i += 2) {
            if (i > 0) sb.append(':');
            sb.append(hex, i, i + 2);
        }
        return sb.toString();
    }

    public static String sha256Fingerprint(X509Certificate cert) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] digest = md.digest(cert.getEncoded());
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < digest.length; i++) {
            if (i > 0) sb.append(':');
            sb.append(String.format(Locale.US, "%02X", digest[i] & 0xff));
        }
        return sb.toString();
    }

    public static boolean constantTimeEquals(String a, String b) {
        if (a == null || b == null) return false;
        byte[] x = a.getBytes(java.nio.charset.StandardCharsets.UTF_8);
        byte[] y = b.getBytes(java.nio.charset.StandardCharsets.UTF_8);
        if (x.length != y.length) return false;
        int diff = 0;
        for (int i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
        return diff == 0;
    }

    @Override
    public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
        throw new CertificateException("pinMismatch: client certificates are not accepted");
    }

    @Override
    public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
        if (expectedFingerprint == null || expectedFingerprint.isEmpty()) {
            throw new CertificateException("pinMismatch: expected fingerprint missing");
        }
        if (chain == null || chain.length == 0) throw new CertificateException("pinMismatch: empty certificate chain");
        try {
            String actual = sha256Fingerprint(chain[0]);
            if (!constantTimeEquals(actual, expectedFingerprint)) {
                throw new CertificateException("pinMismatch: server certificate fingerprint differs");
            }
        } catch (CertificateException e) {
            throw e;
        } catch (Exception e) {
            throw new CertificateException("pinMismatch: unable to compute fingerprint", e);
        }
    }

    @Override
    public X509Certificate[] getAcceptedIssuers() {
        return new X509Certificate[0];
    }
}
