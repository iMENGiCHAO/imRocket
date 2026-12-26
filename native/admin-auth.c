/*
 * iMrocket管理员授权助手（macOS）
 *
 * 为什么不用 osascript：
 *   `do shell script ... with administrator privileges` 弹出的系统窗口标题固定显示
 *   osascript，中文说明只能放在正文里。本助手进程自身命名为「iMrocket授权」，
 *   系统授权窗口的标题与说明均为中文，普通用户看不到英文命令或脚本引擎名称。
 *
 * 工作方式：
 *   1. 通过 Security.framework 的 AuthorizationCopyRights 弹出系统原生授权窗口，
 *      窗口提示语使用调用方传入的纯中文 prompt；
 *   2. 以 root 执行 `/bin/sh -c <command>`，通过一次性结果文件等待命令结束并透传退出码。
 *      不使用通信管道，避免 launchd 托管的 TUN 内核继承管道导致父进程一直等待。
 *   3. 密码只由用户在系统窗口输入，本助手不读取、不保存、不打印任何凭据。
 *
 * 用法：iMrocket授权 "<中文提示>" "<shell 命令>"
 * 退出码：0 成功；2 授权会话创建失败；3 用户取消/授权失败；4 提权执行失败；5 等待超时。
 */
#include <Security/Authorization.h>
#include <Security/AuthorizationTags.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#define AUTH_TIMEOUT_SECONDS 112.0

static double monotonicSeconds(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (double)ts.tv_sec + (double)ts.tv_nsec / 1e9;
}

static void removeQuiet(const char *path) {
  if (path && path[0]) unlink(path);
}

int main(int argc, char *argv[]) {
  if (argc != 3) {
    fprintf(stderr, "用法错误：需要中文提示与待执行命令两个参数\n");
    return 64;
  }
  const char *prompt = argv[1];
  const char *command = argv[2];
  if (!prompt[0] || !command[0]) {
    fprintf(stderr, "用法错误：提示与命令不能为空\n");
    return 64;
  }

  char marker[] = "/tmp/.imrocket-auth-XXXXXX";
  int markerFd = mkstemp(marker);
  if (markerFd < 0) {
    fprintf(stderr, "无法创建授权结果文件：%s\n", strerror(errno));
    return 2;
  }
  close(markerFd);
  chmod(marker, 0600);

  size_t scriptSize = strlen(command) + strlen(marker) + 256;
  char *script = (char *)malloc(scriptSize);
  if (!script) {
    removeQuiet(marker);
    fprintf(stderr, "内存不足\n");
    return 2;
  }
  /* 子进程标准输入输出全部重定向到空设备；结果文件由 root shell 写入退出码。 */
  snprintf(script, scriptSize,
           "exec </dev/null >/dev/null 2>&1\n"
           "%s\n"
           "xjh_rc=$?\n"
           "printf '%%s\\n' \"$xjh_rc\" > '%s'\n"
           "exit \"$xjh_rc\"\n",
           command, marker);

  AuthorizationRef auth = NULL;
  OSStatus st = AuthorizationCreate(NULL, kAuthorizationEmptyEnvironment, kAuthorizationFlagDefaults, &auth);
  if (st != errAuthorizationSuccess) {
    removeQuiet(marker);
    free(script);
    fprintf(stderr, "无法创建管理员授权会话（%d）\n", (int)st);
    return 2;
  }

  AuthorizationItem envItems[1];
  envItems[0].name = kAuthorizationEnvironmentPrompt;
  envItems[0].valueLength = strlen(prompt);
  envItems[0].value = (void *)prompt;
  envItems[0].flags = 0;
  AuthorizationEnvironment env = { 1, envItems };
  AuthorizationItem right = { kAuthorizationRightExecute, 0, NULL, 0 };
  AuthorizationRights rights = { 1, &right };

  st = AuthorizationCopyRights(auth, &rights, &env,
      kAuthorizationFlagInteractionAllowed | kAuthorizationFlagExtendRights | kAuthorizationFlagPreAuthorize, NULL);
  if (st != errAuthorizationSuccess) {
    if (st == errAuthorizationCanceled) {
      fprintf(stderr, "User canceled. (-128)\n");
    } else {
      fprintf(stderr, "Authorization failed (%d)\n", (int)st);
    }
    removeQuiet(marker);
    free(script);
    AuthorizationFree(auth, kAuthorizationFlagDestroyRights);
    return 3;
  }

  char *toolArgs[3];
  toolArgs[0] = "-c";
  toolArgs[1] = script;
  toolArgs[2] = NULL;
  st = AuthorizationExecuteWithPrivileges(auth, "/bin/sh", kAuthorizationFlagDefaults, toolArgs, NULL);
  if (st != errAuthorizationSuccess) {
    removeQuiet(marker);
    free(script);
    AuthorizationFree(auth, kAuthorizationFlagDestroyRights);
    fprintf(stderr, "Privileged execution failed (%d)\n", (int)st);
    return 4;
  }

  int exitCode = -1;
  double deadline = monotonicSeconds() + AUTH_TIMEOUT_SECONDS;
  while (monotonicSeconds() < deadline) {
    int fd = open(marker, O_RDONLY);
    if (fd >= 0) {
      char buf[32];
      ssize_t n = read(fd, buf, sizeof(buf) - 1);
      close(fd);
      if (n > 0) {
        buf[n] = '\0';
        exitCode = atoi(buf);
        break;
      }
    }
    usleep(40000);
  }

  removeQuiet(marker);
  free(script);
  AuthorizationFree(auth, kAuthorizationFlagDestroyRights);

  if (exitCode < 0) {
    fprintf(stderr, "User timeout\n");
    return 5;
  }
  if (exitCode > 255) exitCode = 1;
  if (exitCode != 0) fprintf(stderr, "Privileged command failed (exit code %d)\n", exitCode);
  return exitCode;
}
