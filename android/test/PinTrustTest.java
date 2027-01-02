import com.imengichao.imrocketlink.PinTrust;

import java.io.FileInputStream;
import java.security.cert.Certificate;
import java.security.cert.CertificateException;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;

public class PinTrustTest {
    private static int passed = 0;
    private static int failed = 0;

    private static void check(boolean cond, String label) {
        if (cond) {
            passed++;
            System.out.println("PASS  " + label);
        } else {
            failed++;
            System.out.println("FAIL  " + label);
        }
    }

    public static void main(String[] args) throws Exception {
        if (args.length < 1) {
            System.err.println("usage: PinTrustTest <cert.pem>");
            System.exit(2);
        }
        CertificateFactory cf = CertificateFactory.getInstance("X.509");
        X509Certificate cert;
        try (FileInputStream in = new FileInputStream(args[0])) {
            cert = (X509Certificate) cf.generateCertificate(in);
        }
        X509Certificate[] chain = new X509Certificate[]{cert};
        String fp = PinTrust.sha256Fingerprint(cert);
        check(fp.matches("^([0-9A-F]{2}:){31}[0-9A-F]{2}$"), "sha256Fingerprint 生成 32 段大写冒号指纹");
        check(PinTrust.normalizeFingerprint(fp.replace(":", "").toLowerCase()).equals(fp), "normalizeFingerprint 接受无分隔小写输入");
        check(PinTrust.normalizeFingerprint("abc").isEmpty(), "normalizeFingerprint 拒绝长度不足的指纹");

        PinTrust matched = new PinTrust(fp);
        matched.checkServerTrusted(chain, "RSA");
        check(true, "匹配指纹通过 checkServerTrusted");
        check(matched.getAcceptedIssuers().length == 0, "不返回额外信任 CA（不接受其他证书）");

        String wrongFp = "00:" + fp.substring(3);
        boolean mismatchRejected = false;
        try {
            new PinTrust(wrongFp).checkServerTrusted(chain, "RSA");
        } catch (CertificateException e) {
            mismatchRejected = e.getMessage() != null && e.getMessage().contains("pinMismatch");
        }
        check(mismatchRejected, "不匹配指纹被拒绝并抛出 pinMismatch");

        boolean badFormatRejected = false;
        try {
            new PinTrust("not-a-fingerprint").checkServerTrusted(chain, "RSA");
        } catch (CertificateException e) {
            badFormatRejected = true;
        }
        check(badFormatRejected, "非法指纹格式不接受任何证书");

        boolean clientRejected = false;
        try {
            matched.checkClientTrusted(chain, "RSA");
        } catch (CertificateException e) {
            clientRejected = true;
        }
        check(clientRejected, "客户端证书校验始终拒绝");

        System.out.println("PINTRUST PASS=" + passed + " FAIL=" + failed);
        if (failed > 0) System.exit(1);
    }
}
