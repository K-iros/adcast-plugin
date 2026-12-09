# 把一个命令放到后台、脱离终端运行（本机没有 setsid 命令，用 os.setsid 代替）：
# 子进程开新会话、没有控制终端，输出写日志，父进程打印子进程 PID 就退出——终端标签或桌面 App 重启都带不走它。
# 用法：python3 scripts/detach.py <日志文件> <命令> [参数...]
import os, sys

def main():
    log, cmd = sys.argv[1], sys.argv[2:]
    if not cmd:
        raise SystemExit('用法：python3 scripts/detach.py <日志文件> <命令> [参数...]')
    pid = os.fork()
    if pid:
        print(pid)
        return
    os.setsid()
    fd = os.open(log, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o644)
    os.dup2(fd, 1)
    os.dup2(fd, 2)
    nul = os.open(os.devnull, os.O_RDONLY)
    os.dup2(nul, 0)
    os.execvp(cmd[0], cmd)

main()
