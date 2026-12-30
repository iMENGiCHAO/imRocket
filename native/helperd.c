/*
 * iMrocket 持久化特权助手（macOS LaunchDaemon，本地未签名）
 *
 * 目标：TUN 模式首次使用只弹一次管理员授权安装本助手；之后开启/关闭 TUN、
 * 内核崩溃后自动重启、pf 级 TUN 断网保护都由本助手以 root 执行，不再弹窗。
 *
 * 安全边界：
 *  - 只监听 root 拥有的 Unix socket，校验对端 uid 必须等于安装用户；
 *  - 只允许固定命令（PING/STATUS/START/STOP/KILLSWITCH），不执行任意 shell/命令；
 *  - 内核路径、数据目录、配置路径全部来自 root 拥有的 helper.conf，请求不能改路径；
 *  - 不读取/保存/打印用户密码；
 *  - 无 Developer ID 签名，仅面向本机安装使用，不依赖 SMAppService。
 *
 * 用法：imrocket-helperd [--config /Library/Application Support/iMrocket/helper.conf] [--foreground]
 */
#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <libproc.h>
#include <limits.h>
#include <poll.h>
#include <pwd.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/sysctl.h>
#include <sys/types.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define HELPER_PROTOCOL 3
#define DEFAULT_CONFIG "/Library/Application Support/iMrocket/helper.conf"
#define DEFAULT_SOCKET "/var/run/imrocket-helper.sock"
#define DEFAULT_PF_CONF "/etc/pf.conf"
#define DEFAULT_PF_ANCHOR_FILE "/etc/pf.anchors/com.imengichao.imrocket.killswitch"
#define DEFAULT_PF_ANCHOR_NAME "com.imengichao.imrocket.killswitch"
#define PFCTL "/sbin/pfctl"

typedef struct {
  uid_t uid;
  char home[PATH_MAX];
  char bin[PATH_MAX];
  char config[PATH_MAX];
  char log[PATH_MAX];
  char pidfile[PATH_MAX];
  char stopfile[PATH_MAX];
  char socket_path[PATH_MAX];
  char statefile[PATH_MAX];
  char pf_conf[PATH_MAX];
  char pf_anchor_file[PATH_MAX];
  char pf_anchor_name[128];
  int pf_enabled;
} HelperConfig;

static HelperConfig g_cfg;
static volatile sig_atomic_t g_terminate = 0;
static pid_t g_core_pid = 0;
static pid_t g_app_pid = 0;
static int g_ks_enabled = 0;
static int g_ks_active = 0;

static void on_signal(int sig) { (void)sig; g_terminate = 1; }

static void set_defaults(HelperConfig *c) {
  memset(c, 0, sizeof(*c));
  c->pf_enabled = 1;
  snprintf(c->socket_path, sizeof(c->socket_path), "%s", DEFAULT_SOCKET);
  snprintf(c->pf_conf, sizeof(c->pf_conf), "%s", DEFAULT_PF_CONF);
  snprintf(c->pf_anchor_file, sizeof(c->pf_anchor_file), "%s", DEFAULT_PF_ANCHOR_FILE);
  snprintf(c->pf_anchor_name, sizeof(c->pf_anchor_name), "%s", DEFAULT_PF_ANCHOR_NAME);
}

static void helper_log(const char *fmt, ...) {
  char path[PATH_MAX];
  if (!g_cfg.home[0]) return;
  snprintf(path, sizeof(path), "%s/helperd.log", g_cfg.home);
  int fd = open(path, O_WRONLY | O_CREAT | O_APPEND, 0644);
  if (fd < 0) return;
  if (geteuid() == 0 && g_cfg.uid != 0) {
    struct passwd *pw = getpwuid(g_cfg.uid);
    if (pw) { (void)fchown(fd, g_cfg.uid, pw->pw_gid); }
  }
  char ts[64];
  time_t now = time(NULL);
  struct tm tmv;
  localtime_r(&now, &tmv);
  strftime(ts, sizeof(ts), "%Y-%m-%dT%H:%M:%S", &tmv);
  dprintf(fd, "[%s helperd pid=%d] ", ts, (int)getpid());
  va_list ap;
  va_start(ap, fmt);
  vdprintf(fd, fmt, ap);
  va_end(ap);
  dprintf(fd, "\n");
  close(fd);
}

static int copy_string(char *dst, size_t cap, const char *src) {
  if (!src || !src[0] || strlen(src) >= cap) return 0;
  snprintf(dst, cap, "%s", src);
  return 1;
}

static int load_config(const char *path, HelperConfig *c) {
  set_defaults(c);
  FILE *fp = fopen(path, "r");
  if (!fp) return -1;
  char line[4096];
  int have_uid = 0;
  while (fgets(line, sizeof(line), fp)) {
    char *nl = strpbrk(line, "\r\n");
    if (nl) *nl = '\0';
    char *eq = strchr(line, '=');
    if (!eq) continue;
    *eq = '\0';
    const char *k = line;
    const char *v = eq + 1;
    if (!strcmp(k, "uid")) {
      char *end = NULL;
      long uid = strtol(v, &end, 10);
      if (end && *end == '\0' && uid >= 0 && uid < 100000) {
        c->uid = (uid_t)uid;
        have_uid = 1;
      }
    } else if (!strcmp(k, "home")) copy_string(c->home, sizeof(c->home), v);
    else if (!strcmp(k, "bin")) copy_string(c->bin, sizeof(c->bin), v);
    else if (!strcmp(k, "config")) copy_string(c->config, sizeof(c->config), v);
    else if (!strcmp(k, "log")) copy_string(c->log, sizeof(c->log), v);
    else if (!strcmp(k, "pidfile")) copy_string(c->pidfile, sizeof(c->pidfile), v);
    else if (!strcmp(k, "stopfile")) copy_string(c->stopfile, sizeof(c->stopfile), v);
    else if (!strcmp(k, "socket")) copy_string(c->socket_path, sizeof(c->socket_path), v);
    else if (!strcmp(k, "pf_conf")) copy_string(c->pf_conf, sizeof(c->pf_conf), v);
    else if (!strcmp(k, "pf_anchor_file")) copy_string(c->pf_anchor_file, sizeof(c->pf_anchor_file), v);
    else if (!strcmp(k, "pf_anchor_name")) copy_string(c->pf_anchor_name, sizeof(c->pf_anchor_name), v);
    else if (!strcmp(k, "statefile")) copy_string(c->statefile, sizeof(c->statefile), v);
    else if (!strcmp(k, "pf_enabled")) c->pf_enabled = atoi(v) != 0;
  }
  fclose(fp);
  if (!have_uid || !c->home[0] || !c->bin[0]) return -1;
  if (!c->statefile[0]) {
    /* 默认与 root 拥有的 helper.conf 同目录，持久化 appPid / 断网保护开关以支持助手崩溃重启恢复 */
    char dir[PATH_MAX];
    snprintf(dir, sizeof(dir), "%s", path);
    char *slash = strrchr(dir, '/');
    if (slash && slash != dir) {
      *slash = '\0';
      if (snprintf(c->statefile, sizeof(c->statefile), "%s/helper.state", dir) >= (int)sizeof(c->statefile)) return -1;
    } else {
      snprintf(c->statefile, sizeof(c->statefile), "helper.state");
    }
  }
  if (!c->config[0]) {
    if (snprintf(c->config, sizeof(c->config), "%s/config.yaml", c->home) >= (int)sizeof(c->config)) return -1;
  }
  if (!c->log[0]) {
    if (snprintf(c->log, sizeof(c->log), "%s/core-elevated.log", c->home) >= (int)sizeof(c->log)) return -1;
  }
  if (!c->pidfile[0]) {
    if (snprintf(c->pidfile, sizeof(c->pidfile), "%s/core-elevated.pid", c->home) >= (int)sizeof(c->pidfile)) return -1;
  }
  if (!c->stopfile[0]) {
    if (snprintf(c->stopfile, sizeof(c->stopfile), "%s/core.stop", c->home) >= (int)sizeof(c->stopfile)) return -1;
  }
  return 0;
}

static int pid_alive(pid_t pid) {
  if (pid <= 1) return 0;
  if (kill(pid, 0) == 0) return 1;
  return errno == EPERM;
}

/* 核心进程是否已退出；对子进程会顺手 waitpid 回收僵尸，避免 kill(pid,0) 把僵尸当存活 */
static int child_done(pid_t pid) {
  if (pid <= 1) return 1;
  int status = 0;
  pid_t r = waitpid(pid, &status, WNOHANG);
  if (r == pid) return 1;
  if (r < 0 && errno == ECHILD) return !pid_alive(pid);
  return !pid_alive(pid);
}

static int pid_owned_by_uid(pid_t pid, uid_t uid) {
  if (pid <= 1) return 0;
  struct proc_bsdinfo info;
  memset(&info, 0, sizeof(info));
  int rc = proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, sizeof(info));
  if (rc <= 0) return 0;
  return info.pbi_uid == uid;
}

static void remove_quiet(const char *path) {
  if (path && path[0]) unlink(path);
}

static void write_pidfile(pid_t pid) {
  FILE *fp = fopen(g_cfg.pidfile, "w");
  if (!fp) return;
  fprintf(fp, "%d\n", (int)pid);
  fclose(fp);
  if (geteuid() == 0 && g_cfg.uid != 0) {
    struct passwd *pw = getpwuid(g_cfg.uid);
    if (pw) { (void)chown(g_cfg.pidfile, g_cfg.uid, pw->pw_gid); }
  }
  chmod(g_cfg.pidfile, 0644);
}

/* 校验 PID 确实是用配置里的同一内核二进制、同一 home/config 拉起的内核，避免 PID 复用误杀 */
static int same_path(const char *a, const char *b) {
  if (!a || !b || !a[0] || !b[0]) return 0;
  if (!strcmp(a, b)) return 1;
  char ra[PATH_MAX], rb[PATH_MAX];
  if (!realpath(a, ra) || !realpath(b, rb)) return 0;
  return strcmp(ra, rb) == 0;
}

static int pid_matches_core(pid_t pid) {
  if (pid <= 1) return 0;
  char exe[PATH_MAX];
  memset(exe, 0, sizeof(exe));
  if (proc_pidpath(pid, exe, sizeof(exe)) <= 0 || !same_path(exe, g_cfg.bin)) return 0;
  int mib[3] = { CTL_KERN, KERN_PROCARGS2, (int)pid };
  size_t sz = 0;
  if (sysctl(mib, 3, NULL, &sz, NULL, 0) != 0 || sz <= sizeof(int) || sz > 1024 * 1024) return 0;
  char *buf = malloc(sz);
  if (!buf) return 0;
  if (sysctl(mib, 3, buf, &sz, NULL, 0) != 0) { free(buf); return 0; }
  int ok = 0;
  if (sz > sizeof(int) && *(int *)buf > 0) {
    char *p = buf + sizeof(int), *end = buf + sz;
    char *args[64];
    int n = 0;
    while (p < end && n < 64) {
      while (p < end && *p == '\0') p++;
      if (p >= end) break;
      args[n++] = p;
      while (p < end && *p != '\0') p++;
    }
    if (n >= 4 && same_path(args[0], g_cfg.bin)) {
      int has_d = 0, has_f = 0, has_D = 0, has_c = 0;
      for (int i = 1; i + 1 < n; i++) {
        if (!strcmp(args[i], "-d") && same_path(args[i + 1], g_cfg.home)) has_d = 1;
        if (!strcmp(args[i], "-f") && same_path(args[i + 1], g_cfg.config)) has_f = 1;
        if (!strcmp(args[i], "-D") && same_path(args[i + 1], g_cfg.home)) has_D = 1;
        if (!strcmp(args[i], "-c") && same_path(args[i + 1], g_cfg.config)) has_c = 1;
      }
      ok = (has_d && has_f) || (has_D && has_c);
    }
  }
  free(buf);
  return ok;
}

/* 持久化 appPid / 断网保护开关：助手被强杀后由 launchd 拉起时恢复状态，避免丢 appPid 或误判 pf 未启用 */
static int read_state(pid_t *app_pid, int *ks_enabled) {
  *app_pid = 0;
  *ks_enabled = 0;
  if (!g_cfg.statefile[0]) return 0;
  FILE *fp = fopen(g_cfg.statefile, "r");
  if (!fp) return 0;
  char line[256];
  while (fgets(line, sizeof(line), fp)) {
    char *nl = strpbrk(line, "\r\n");
    if (nl) *nl = '\0';
    char *eq = strchr(line, '=');
    if (!eq) continue;
    *eq = '\0';
    const char *v = eq + 1;
    if (!strcmp(line, "app_pid")) *app_pid = (pid_t)strtol(v, NULL, 10);
    else if (!strcmp(line, "ks_enabled")) *ks_enabled = atoi(v) != 0;
  }
  fclose(fp);
  return 1;
}

static void write_state(void) {
  if (!g_cfg.statefile[0]) return;
  char tmp[PATH_MAX];
  if (snprintf(tmp, sizeof(tmp), "%s.tmp", g_cfg.statefile) >= (int)sizeof(tmp)) return;
  int fd = open(tmp, O_WRONLY | O_CREAT | O_TRUNC, 0600);
  if (fd < 0) return;
  char buf[128];
  int n = snprintf(buf, sizeof(buf), "app_pid=%d\nks_enabled=%d\n", (int)g_app_pid, g_ks_enabled);
  if (n > 0) {
    size_t off = 0;
    while (off < (size_t)n) {
      ssize_t w = write(fd, buf + off, (size_t)n - off);
      if (w <= 0) break;
      off += (size_t)w;
    }
  }
  /* 运行态状态文件只用于崩溃后恢复 app_pid/ks_enabled，绝不能 fsync：
     磁盘繁忙时 fsync 会卡死特权助手主线程，导致所有 TUN 启停请求超时无响应。 */
  close(fd);
  if (geteuid() == 0) (void)chown(tmp, 0, 0);
  chmod(tmp, 0600);
  (void)rename(tmp, g_cfg.statefile);
}

/* 运行固定系统命令，返回 exit code；stderr/stdout 统一丢弃或追加到 helperd.log */
static int run_fixed(char *const argv[], int quiet) {
  pid_t pid = fork();
  if (pid < 0) return -1;
  if (pid == 0) {
    int devnull = open("/dev/null", O_RDWR);
    if (devnull >= 0) {
      dup2(devnull, STDIN_FILENO);
      if (quiet) {
        dup2(devnull, STDOUT_FILENO);
        dup2(devnull, STDERR_FILENO);
      }
      if (devnull > 2) close(devnull);
    }
    execv(argv[0], argv);
    _exit(127);
  }
  int status = 0;
  /* 关键修复：pfctl 在异常 pf 状态下可能永久阻塞，绝不能让特权助手卡在启动清理里听不到 socket。
     最多等 2 秒，超时强制结束子进程并按失败处理，保证 helper 仍能及时进入事件循环提供 TUN 启动服务。 */
  struct timespec t0, tn;
  clock_gettime(CLOCK_MONOTONIC, &t0);
  for (;;) {
    pid_t r = waitpid(pid, &status, WNOHANG);
    if (r == pid) break;
    if (r < 0) {
      if (errno == EINTR) continue;
      return -1;
    }
    clock_gettime(CLOCK_MONOTONIC, &tn);
    long elapsed_ms = (tn.tv_sec - t0.tv_sec) * 1000L + (tn.tv_nsec - t0.tv_nsec) / 1000000L;
    if (elapsed_ms >= 2000) {
      helper_log("command timeout: %s", argv[0]);
      kill(pid, SIGKILL);
      /* 回收也设上限：极端情况下子进程卡在内核态时不能把助手主线程拖死 */
      int reap;
      for (reap = 0; reap < 100; reap++) {
        if (waitpid(pid, &status, WNOHANG) == pid) break;
        usleep(10000);
      }
      return 124;
    }
    usleep(20000);
  }
  if (WIFEXITED(status)) return WEXITSTATUS(status);
  if (WIFSIGNALED(status)) return 128 + WTERMSIG(status);
  return -1;
}

static int file_contains(const char *path, const char *needle) {
  FILE *fp = fopen(path, "r");
  if (!fp) return 0;
  char buf[8192];
  int found = 0;
  while (fgets(buf, sizeof(buf), fp)) {
    if (strstr(buf, needle)) { found = 1; break; }
  }
  fclose(fp);
  return found;
}

/* 首次启用时把 anchor 引用追加进 /etc/pf.conf（保留原文件备份一次） */
static int ensure_pf_anchor_reference(int *added) {
  *added = 0;
  char ref[PATH_MAX];
  snprintf(ref, sizeof(ref), "anchor \"%s\"", g_cfg.pf_anchor_name);
  if (file_contains(g_cfg.pf_conf, ref)) return 0;

  /* 备份一次，避免重复覆盖最初的系统配置 */
  char backup[PATH_MAX];
  if (snprintf(backup, sizeof(backup), "%s.imrocket.bak", g_cfg.pf_conf) >= (int)sizeof(backup)) return -1;
  if (access(backup, F_OK) != 0) {
    FILE *src = fopen(g_cfg.pf_conf, "r");
    if (!src) return -1;
    FILE *dst = fopen(backup, "w");
    if (!dst) { fclose(src); return -1; }
    char buf[4096];
    size_t n;
    while ((n = fread(buf, 1, sizeof(buf), src)) > 0) {
      if (fwrite(buf, 1, n, dst) != n) { fclose(src); fclose(dst); return -1; }
    }
    fclose(src);
    fclose(dst);
    chmod(backup, 0644);
  }

  /* 原文件已有结尾换行时不再多插空行，卸载时按行过滤即可逐字节还原原始 pf.conf */
  int needs_nl = 1;
  FILE *tail = fopen(g_cfg.pf_conf, "rb");
  if (tail) {
    if (fseek(tail, 0, SEEK_END) == 0) {
      long sz = ftell(tail);
      if (sz > 0 && fseek(tail, -1, SEEK_END) == 0) {
        int ch = fgetc(tail);
        if (ch == '\n') needs_nl = 0;
      }
    }
    fclose(tail);
  }
  FILE *fp = fopen(g_cfg.pf_conf, "a");
  if (!fp) return -1;
  fprintf(fp, "%s# iMrocket kill switch anchor (managed by com.imengichao.imrocket.helper)\n%s\n", needs_nl ? "\n" : "", ref);
  fclose(fp);
  *added = 1;
  return 0;
}

static int write_anchor_rules(int block) {
  char dir[PATH_MAX];
  snprintf(dir, sizeof(dir), "%s", g_cfg.pf_anchor_file);
  char *slash = strrchr(dir, '/');
  if (slash && slash != dir) {
    *slash = '\0';
    if (mkdir(dir, 0755) != 0 && errno != EEXIST) return -1;
  }
  FILE *fp = fopen(g_cfg.pf_anchor_file, "w");
  if (!fp) return -1;
  if (block) {
    /* 断网保护：入站响应放行（否则 anchor 默认策略会误拦 TUN 回包与回环连接）；
     * 出站仅允许回环、TUN 虚拟网卡、root 发起的代理上游连接、DHCP，其余一律阻断。 */
    fprintf(fp, "pass in quick all\n");
    fprintf(fp, "pass out quick on lo0 all\n");
    fprintf(fp, "pass out quick on { ");
    for (int i = 0; i < 16; i++) fprintf(fp, "utun%d%s", i, i == 15 ? "" : " ");
    fprintf(fp, " } all\n");
    fprintf(fp, "pass out quick all user root\n");
    fprintf(fp, "pass out quick proto udp from any port 68 to any port 67 keep state\n");
    fprintf(fp, "block drop out quick all\n");
  }
  fclose(fp);
  chmod(g_cfg.pf_anchor_file, 0644);
  return 0;
}

/* 启用/解除 pf 级 TUN 断网保护 */
static int apply_killswitch(int enable, char *err, size_t errcap) {
  if (!g_cfg.pf_enabled) {
    /* 测试模式：只记录逻辑状态，不碰系统防火墙 */
    g_ks_active = enable ? 1 : 0;
    return 0;
  }
  if (geteuid() != 0) {
    snprintf(err, errcap, "需要 root 权限控制 pf");
    return -1;
  }
  if (enable) {
    int added = 0;
    if (ensure_pf_anchor_reference(&added) != 0) {
      snprintf(err, errcap, "无法写入 pf.conf anchor 引用");
      return -1;
    }
    if (write_anchor_rules(1) != 0) {
      snprintf(err, errcap, "无法写入 pf anchor 规则文件");
      return -1;
    }
    if (added) {
      char *reload[] = { PFCTL, "-f", g_cfg.pf_conf, NULL };
      if (run_fixed(reload, 1) != 0) {
        snprintf(err, errcap, "pfctl 重新加载 pf.conf 失败");
        return -1;
      }
    }
    char *pf_enable[] = { PFCTL, "-E", NULL };
    (void)run_fixed(pf_enable, 1);
    char *load[] = { PFCTL, "-a", g_cfg.pf_anchor_name, "-f", g_cfg.pf_anchor_file, NULL };
    if (run_fixed(load, 1) != 0) {
      snprintf(err, errcap, "pfctl 加载断网保护规则失败");
      return -1;
    }
    g_ks_active = 1;
    helper_log("killswitch enabled");
    return 0;
  }
  if (write_anchor_rules(0) != 0) {
    snprintf(err, errcap, "无法清空 pf anchor 规则文件");
    return -1;
  }
  /* 同时清空规则与状态表：只删规则会留下旧放行状态，可能让既有连接继续绕过断网保护 */
  char *flush[] = { PFCTL, "-a", g_cfg.pf_anchor_name, "-F", "all", NULL };
  if (run_fixed(flush, 1) != 0) {
    snprintf(err, errcap, "pfctl 清空断网保护规则失败");
    return -1;
  }
  /* macOS 的 -F all 对 anchor 只清规则不清状态，需显式 -F states，避免旧放行状态在下次启用时复活 */
  char *flush_states[] = { PFCTL, "-a", g_cfg.pf_anchor_name, "-F", "states", NULL };
  (void)run_fixed(flush_states, 1);
  g_ks_active = 0;
  helper_log("killswitch disabled");
  return 0;
}

static void dispose_core(int graceful) {
  pid_t pid = g_core_pid;
  if (pid > 0 && !child_done(pid)) {
    if (graceful) {
      kill(pid, SIGTERM);
      for (int i = 0; i < 15; i++) {
        if (child_done(pid)) break;
        usleep(100000);
      }
    }
    if (!child_done(pid)) {
      kill(pid, SIGKILL);
      for (int i = 0; i < 10; i++) {
        if (child_done(pid)) break;
        usleep(100000);
      }
    }
  }
  g_core_pid = 0;
  remove_quiet(g_cfg.pidfile);
  remove_quiet(g_cfg.stopfile);
}

static int start_core(pid_t app_pid, char *err, size_t errcap) {
  if (pid_alive(g_core_pid)) {
    snprintf(err, errcap, "内核已在运行");
    return -1;
  }
  g_core_pid = 0;
  if (!g_cfg.bin[0] || access(g_cfg.bin, X_OK) != 0) {
    snprintf(err, errcap, "内核二进制不可执行");
    return -1;
  }
  if (!g_cfg.home[0] || access(g_cfg.home, F_OK) != 0) {
    snprintf(err, errcap, "数据目录不存在");
    return -1;
  }
  if (app_pid > 1 && pid_owned_by_uid(app_pid, g_cfg.uid) && pid_alive(app_pid)) {
    g_app_pid = app_pid;
  } else if (app_pid != 0) {
    snprintf(err, errcap, "无效的主程序进程");
    return -1;
  } else {
    g_app_pid = 0;
  }

  remove_quiet(g_cfg.stopfile);
  remove_quiet(g_cfg.pidfile);
  pid_t pid = fork();
  if (pid < 0) {
    snprintf(err, errcap, "fork 失败");
    return -1;
  }
  if (pid == 0) {
    (void)setsid();
    int devnull = open("/dev/null", O_RDONLY);
    if (devnull >= 0) { dup2(devnull, STDIN_FILENO); if (devnull > 2) close(devnull); }
    int logfd = open(g_cfg.log, O_WRONLY | O_CREAT | O_APPEND, 0644);
    if (logfd >= 0) {
      dup2(logfd, STDOUT_FILENO);
      dup2(logfd, STDERR_FILENO);
      if (logfd > 2) close(logfd);
    }
    if (g_cfg.home[0]) chdir(g_cfg.home);
    size_t cfg_len = strlen(g_cfg.config);
    int is_singbox = (cfg_len > 5 && !strcasecmp(g_cfg.config + cfg_len - 5, ".json"));
    if (is_singbox) {
      char cache_path[PATH_MAX];
      if (snprintf(cache_path, sizeof(cache_path), "%s/singbox-cache.db", g_cfg.home) < (int)sizeof(cache_path)) {
        int cfd = open(cache_path, O_CREAT | O_RDWR, 0666);
        if (cfd >= 0) { (void)fchmod(cfd, 0666); close(cfd); }
      }
      char *argv_sb[] = { g_cfg.bin, "-D", g_cfg.home, "-c", g_cfg.config, "run", NULL };
      execv(g_cfg.bin, argv_sb);
    } else {
      char *argv[] = { g_cfg.bin, "-d", g_cfg.home, "-f", g_cfg.config, NULL };
      execv(g_cfg.bin, argv);
    }
    _exit(127);
  }
  g_core_pid = pid;
  write_pidfile(pid);
  helper_log("core started pid=%d app=%d", (int)pid, (int)g_app_pid);
  /* 短暂确认 exec 没立刻失败（高负载下不在启动阶段阻塞过久） */
  usleep(80000);
  if (child_done(g_core_pid)) {
    g_core_pid = 0;
    remove_quiet(g_cfg.pidfile);
    snprintf(err, errcap, "内核启动后立即退出");
    return -1;
  }
  return 0;
}

/* 监控核心/主程序/停止信号；返回后继续 poll 监听 */
static void monitor_once(void) {
  if (g_core_pid > 0 && child_done(g_core_pid)) {
    helper_log("core exited unexpectedly pid=%d ks_enabled=%d ks_active=%d", (int)g_core_pid, g_ks_enabled, g_ks_active);
    g_core_pid = 0;
    remove_quiet(g_cfg.pidfile);
    /* pf 规则在开启断网保护期间始终生效，内核退出瞬间无需重新加载即可继续阻断非 TUN 出站 */
  }
  int stop_exists = access(g_cfg.stopfile, F_OK) == 0;
  int app_gone = g_app_pid > 0 && !pid_alive(g_app_pid);
  if (stop_exists || app_gone) {
    helper_log("stopping core (%s)", stop_exists ? "stop file" : "app exited");
    /* 主动停止内核或主程序消失都必须解除 pf 断网保护，避免没有 TUN 时把用户永久锁在断网状态 */
    dispose_core(1);
    if (g_ks_enabled || g_ks_active) {
      char err[256] = {0};
      (void)apply_killswitch(0, err, sizeof(err));
      g_ks_enabled = 0;
    }
    g_app_pid = 0;
    write_state();
  }
  /* 启用了断网保护但 pf 尚未生效（例如上次 pfctl 暂时失败）：周期重试直到重新挂上 */
  if (g_ks_enabled && g_cfg.pf_enabled && !g_ks_active) {
    char err[256] = {0};
    (void)apply_killswitch(1, err, sizeof(err));
  }
}

static void send_line(int fd, const char *fmt, ...) {
  char buf[8192];
  va_list ap;
  va_start(ap, fmt);
  int n = vsnprintf(buf, sizeof(buf), fmt, ap);
  va_end(ap);
  if (n < 0) return;
  if (n >= (int)sizeof(buf)) n = (int)sizeof(buf) - 1;
  size_t off = 0;
  while (off < (size_t)n) {
    ssize_t w = write(fd, buf + off, (size_t)n - off);
    if (w <= 0) break;
    off += (size_t)w;
  }
}

static void handle_request(int fd, char *line, uid_t peer_uid) {
  /* 去掉尾部换行/回车 */
  size_t len = strlen(line);
  while (len > 0 && (line[len - 1] == '\n' || line[len - 1] == '\r')) line[--len] = '\0';
  if (peer_uid != g_cfg.uid) {
    send_line(fd, "ERR\tAUTH\tpeer uid mismatch\n");
    return;
  }
  monitor_once();
  if (!strncmp(line, "PING", 4) && (line[4] == '\0' || line[4] == ' ')) {
    send_line(fd, "OK\tPING\t%d\t%s\t%s\t%d\t%d\t%d\t%d\n", HELPER_PROTOCOL,
              g_cfg.bin, g_cfg.home, g_ks_enabled, g_ks_active, pid_alive(g_core_pid) ? 1 : 0,
              (int)g_core_pid, (int)g_app_pid);
    return;
  }
  if (!strncmp(line, "STATUS", 6) && (line[6] == '\0' || line[6] == ' ')) {
    send_line(fd, "OK\tSTATUS\t%d\t%d\t%d\t%d\t%d\n", (int)g_core_pid,
              pid_alive(g_core_pid) ? 1 : 0, g_ks_enabled, g_ks_active, (int)g_app_pid);
    return;
  }
  if (!strncmp(line, "START", 5) && (line[5] == '\0' || line[5] == ' ')) {
    long pid_long = 0;
    if (line[5] == ' ') pid_long = strtol(line + 6, NULL, 10);
    char err[256] = {0};
    if (start_core((pid_t)pid_long, err, sizeof(err)) != 0) {
      send_line(fd, "ERR\tSTART\t%s\n", err[0] ? err : "启动失败");
      return;
    }
    write_state();
    send_line(fd, "OK\tSTART\t%d\t%d\n", (int)g_core_pid, (int)g_app_pid);
    return;
  }
  if (!strcmp(line, "STOP")) {
    dispose_core(1);
    if (g_ks_enabled || g_ks_active) {
      char err[256] = {0};
      if (apply_killswitch(0, err, sizeof(err)) != 0) {
        send_line(fd, "ERR\tSTOP\t%s\n", err[0] ? err : "解除断网保护失败");
        return;
      }
      g_ks_enabled = 0;
    }
    g_app_pid = 0;
    write_state();
    send_line(fd, "OK\tSTOP\n");
    return;
  }
  if (!strncmp(line, "KILLSWITCH", 10) && (line[10] == '\0' || line[10] == ' ')) {
    int want = 0;
    if (line[10] == ' ') want = atoi(line + 11) != 0;
    char err[256] = {0};
    if (apply_killswitch(want, err, sizeof(err)) != 0) {
      send_line(fd, "ERR\tKILLSWITCH\t%s\n", err[0] ? err : "断网保护操作失败");
      return;
    }
    g_ks_enabled = want ? 1 : 0;
    write_state();
    send_line(fd, "OK\tKILLSWITCH\t%d\t%d\n", g_ks_enabled, g_ks_active);
    return;
  }
  send_line(fd, "ERR\tBADCMD\tunknown command\n");
}

int main(int argc, char **argv) {
  const char *config_path = DEFAULT_CONFIG;
  for (int i = 1; i < argc; i++) {
    if (!strcmp(argv[i], "--config") && i + 1 < argc) {
      config_path = argv[++i];
    } else if (!strcmp(argv[i], "--foreground") || !strcmp(argv[i], "--test")) {
      continue;
    } else if (!strcmp(argv[i], "--help")) {
      printf("usage: imrocket-helperd [--config <path>] [--foreground]\n");
      return 0;
    }
  }
  if (load_config(config_path, &g_cfg) != 0) {
    fprintf(stderr, "helperd: invalid config %s\n", config_path);
    return 2;
  }
  if (geteuid() != 0 && g_cfg.pf_enabled) {
    fprintf(stderr, "helperd: root required unless pf_enabled=0\n");
    return 3;
  }
  signal(SIGPIPE, SIG_IGN);
  signal(SIGTERM, on_signal);
  signal(SIGINT, on_signal);
  signal(SIGHUP, on_signal);

  int srv = socket(AF_UNIX, SOCK_STREAM, 0);
  if (srv < 0) { perror("socket"); return 4; }
  fcntl(srv, F_SETFD, FD_CLOEXEC);
  struct sockaddr_un addr;
  memset(&addr, 0, sizeof(addr));
  addr.sun_family = AF_UNIX;
  if (strlen(g_cfg.socket_path) >= sizeof(addr.sun_path)) { close(srv); return 5; }
  snprintf(addr.sun_path, sizeof(addr.sun_path), "%s", g_cfg.socket_path);
  remove_quiet(g_cfg.socket_path);
  if (bind(srv, (struct sockaddr *)&addr, sizeof(addr)) != 0) {
    perror("bind");
    close(srv);
    return 6;
  }
  chmod(g_cfg.socket_path, 0600);
  if (geteuid() == 0 && g_cfg.uid != 0) {
    struct passwd *pw = getpwuid(g_cfg.uid);
    if (pw) { (void)chown(g_cfg.socket_path, g_cfg.uid, pw->pw_gid); }
  }
  if (listen(srv, 16) != 0) {
    perror("listen");
    close(srv);
    return 7;
  }
  /* 助手被强杀后由 launchd 拉起：读取持久状态恢复 appPid/断网开关，并按精确参数校验接管旧内核 */
  pid_t saved_app = 0;
  int saved_ks = 0;
  int had_state = read_state(&saved_app, &saved_ks);
  pid_t adopt = 0;
  FILE *pf = fopen(g_cfg.pidfile, "r");
  if (pf) {
    long pid = 0;
    if (fscanf(pf, "%ld", &pid) == 1 && pid > 1 && pid_alive((pid_t)pid) && pid_matches_core((pid_t)pid)) {
      adopt = (pid_t)pid;
    }
    fclose(pf);
  }
  if (had_state && saved_app > 1 && pid_alive(saved_app)) {
    g_app_pid = saved_app;
    g_ks_enabled = saved_ks ? 1 : 0;
    if (adopt > 0) {
      g_core_pid = adopt;
      helper_log("adopted running core pid=%d app=%d ks_enabled=%d", (int)adopt, (int)saved_app, g_ks_enabled);
    }
    if (g_ks_enabled) {
      if (g_cfg.pf_enabled) {
        char err[256] = {0};
        if (apply_killswitch(1, err, sizeof(err)) != 0) {
          g_ks_active = 0;
          helper_log("killswitch restore failed: %s", err[0] ? err : "unknown");
        }
      } else {
        g_ks_active = 1;
      }
    }
  } else {
    /* 无有效主程序状态：清理上次异常退出遗留的内核与 pf 规则，避免重启后锁死网络 */
    if (adopt > 0) {
      helper_log("cleaning stale core pid=%d app=%d", (int)adopt, (int)saved_app);
      g_core_pid = adopt;
      dispose_core(1);
    }
    if (had_state || access(g_cfg.pf_anchor_file, F_OK) == 0) {
      if (g_cfg.pf_enabled) {
        char err[256] = {0};
        (void)apply_killswitch(0, err, sizeof(err));
      }
      g_ks_active = 0;
      helper_log("stale helper state cleared");
    }
    g_app_pid = 0;
    g_ks_enabled = 0;
    write_state();
  }
  helper_log("listening socket=%s uid=%u pf=%d ks_enabled=%d ks_active=%d core_pid=%d app_pid=%d",
             g_cfg.socket_path, (unsigned)g_cfg.uid, g_cfg.pf_enabled, g_ks_enabled, g_ks_active,
             (int)g_core_pid, (int)g_app_pid);

  while (!g_terminate) {
    struct pollfd pfd;
    pfd.fd = srv;
    pfd.events = POLLIN;
    pfd.revents = 0;
    int pr = poll(&pfd, 1, 200);
    if (pr < 0) {
      if (errno == EINTR) continue;
      break;
    }
    monitor_once();
    if (pr == 0) continue;
    if (!(pfd.revents & POLLIN)) continue;
    int cfd = accept(srv, NULL, NULL);
    if (cfd < 0) continue;
    fcntl(cfd, F_SETFD, FD_CLOEXEC);
    uid_t euid = (uid_t)-1;
    gid_t egid = (gid_t)-1;
    if (getpeereid(cfd, &euid, &egid) != 0) {
      close(cfd);
      continue;
    }
    struct timeval tv;
    tv.tv_sec = 2;
    tv.tv_usec = 0;
    setsockopt(cfd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    char line[1024];
    size_t used = 0;
    int got_newline = 0;
    while (used + 1 < sizeof(line)) {
      ssize_t r = read(cfd, line + used, 1);
      if (r <= 0) break;
      if (line[used] == '\n') { got_newline = 1; break; }
      used++;
    }
    line[used] = '\0';
    if (got_newline || used > 0) handle_request(cfd, line, euid);
    close(cfd);
  }
  if (g_core_pid > 0) {
    helper_log("helper terminating, stopping core pid=%d", (int)g_core_pid);
    dispose_core(1);
  }
  if (g_ks_enabled || g_ks_active) {
    char err[256] = {0};
    (void)apply_killswitch(0, err, sizeof(err));
    g_ks_enabled = 0;
  }
  g_app_pid = 0;
  g_ks_active = 0;
  write_state();
  close(srv);
  remove_quiet(g_cfg.socket_path);
  return 0;
}