#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void sanitize(const char *svc, char *out, size_t cap) {
    size_t j = 0;
    for (size_t i = 0; svc[i] && j + 1 < cap; i++) {
        char c = svc[i];
        out[j++] = (c == ' ' || c == '/') ? '_' : c;
    }
    out[j] = 0;
}

static void path_for(const char *dir, const char *svc, const char *type, char *out, size_t cap) {
    char s[512];
    sanitize(svc, s, sizeof(s));
    snprintf(out, cap, "%s/%s.%s", dir, s, type);
}

static int read_state(const char *file, int *en, char *srv, size_t scap, int *port) {
    *en = 0; srv[0] = 0; *port = 0;
    FILE *f = fopen(file, "r");
    if (!f) return 0;
    if (fscanf(f, "%d", en) != 1) { fclose(f); return 0; }
    fgetc(f);
    if (!fgets(srv, (int)scap, f)) { fclose(f); return 0; }
    srv[strcspn(srv, "\r\n")] = 0;
    if (fscanf(f, "%d", port) != 1) *port = 0;
    fclose(f);
    return 1;
}

static int write_state(const char *file, int en, const char *srv, int port) {
    FILE *f = fopen(file, "w");
    if (!f) return 1;
    fprintf(f, "%d\n%s\n%d\n", en, srv, port);
    fclose(f);
    return 0;
}

int main(int argc, char **argv) {
    if (argc < 2) return 1;
    const char *dir = getenv("FAKE_NS_DIR");
    if (!dir) return 2;
    const char *cmd = argv[1];

    if (strcmp(cmd, "-listnetworkserviceorder") == 0) {
        puts("(1) Wi-Fi");
        puts("(Hardware Port: Wi-Fi, Device: en0)");
        puts("");
        puts("(2) USB 10/100/1000 LAN");
        puts("(Hardware Port: USB 10/100/1000 LAN, Device: en5)");
        puts("");
        return 0;
    }
    if (strcmp(cmd, "-listallnetworkservices") == 0) {
        puts("An asterisk (*) denotes that a network service is disabled.");
        char sp[600]; snprintf(sp, sizeof(sp), "%s/services", dir);
        FILE *sf = fopen(sp, "r");
        if (sf) { char line[256]; while (fgets(line, sizeof(line), sf)) fputs(line, stdout); fclose(sf); }
        else { puts("Wi-Fi"); puts("USB 10/100/1000 LAN"); }
        return 0;
    }
    if (argc < 3) return 1;
    const char *svc = argv[2];
    const char *type = NULL, *set_cmd = NULL, *state_cmd = NULL;
    if (strcmp(cmd, "-getwebproxy") == 0) type = "http";
    else if (strcmp(cmd, "-getsecurewebproxy") == 0) type = "https";
    else if (strcmp(cmd, "-getsocksfirewallproxy") == 0) type = "socks";
    else if (strcmp(cmd, "-setwebproxy") == 0) { type = "http"; set_cmd = cmd; }
    else if (strcmp(cmd, "-setsecurewebproxy") == 0) { type = "https"; set_cmd = cmd; }
    else if (strcmp(cmd, "-setsocksfirewallproxy") == 0) { type = "socks"; set_cmd = cmd; }
    else if (strcmp(cmd, "-setwebproxystate") == 0) { type = "http"; state_cmd = cmd; }
    else if (strcmp(cmd, "-setsecurewebproxystate") == 0) { type = "https"; state_cmd = cmd; }
    else if (strcmp(cmd, "-setsocksfirewallproxystate") == 0) { type = "socks"; state_cmd = cmd; }
    (void)set_cmd; (void)state_cmd;
    if (!type) return 1;

    char file[800]; path_for(dir, svc, type, file, sizeof(file));
    if (cmd[1] == 'g' && cmd[2] == 'e') {
        int en, port; char srv[512];
        read_state(file, &en, srv, sizeof(srv), &port);
        printf("Enabled: %s\nServer: %s\nPort: %d\nAuthenticated Proxy Enabled: 0\n", en ? "Yes" : "No", srv, port);
        return 0;
    }
    if (strstr(cmd, "proxystate")) {
        if (argc < 4) return 1;
        int en, port; char srv[512];
        read_state(file, &en, srv, sizeof(srv), &port);
        return write_state(file, strcmp(argv[3], "on") == 0 ? 1 : 0, srv, port);
    }
    if (argc < 5) return 1;
    return write_state(file, 1, argv[3], atoi(argv[4]));
}
