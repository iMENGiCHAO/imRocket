import Cocoa

// 客户端超时提前关闭 socket 时，禁止内核以 SIGPIPE 终止常驻代理管理进程
signal(SIGPIPE, SIG_IGN)

// 冷启动极速控制面：第一行即启动 AF_UNIX 监听响应 /ping，把控制面可用时间压缩到接近 dyld 加载时间
EarlyControlState.shared.startEarly()

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()
