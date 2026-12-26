import Foundation
import Carbon

/// Carbon 全局快捷键：无需辅助功能（Accessibility）权限即可工作。
/// 读取 settings.json 的 shortcuts 字段（与 Studio / v1.4.2 设置完全兼容）。
final class HotkeyManager {
    private var refs: [EventHotKeyRef] = []
    private var handlerRef: EventHandlerRef?
    private var actions: [UInt32: () -> Void] = [:]
    private static let signature: OSType = 0x494D5254 // 'IMRT'

    static let shared = HotkeyManager()
    private var didInstall = false

    private init() {}

    func configure(actions: [UInt32: () -> Void]) {
        self.actions = actions
        installIfNeeded()
    }

    func reload(settings: [String: Any]) {
        unregisterAll()
        guard let sc = settings["shortcuts"] as? [String: Any] else { return }
        let enabled = (sc["enable"] as? Bool) ?? ((sc["enable"] as? NSNumber)?.boolValue ?? false)
        guard enabled else { return }

        let defaults: [String: String] = [
            "showWindow": "Option+Command+R",
            "toggleConnection": "Option+Command+C",
            "toggleSysProxy": "Option+Command+P",
            "toggleMode": "Option+Command+M",
            "runLeakDrill": "Option+Command+L"
        ]
        var seen = Set<String>()
        var nextID: UInt32 = 1
        for key in ["showWindow", "toggleConnection", "toggleSysProxy", "toggleMode", "runLeakDrill"] {
            let accel = ((sc[key] as? String) ?? defaults[key] ?? "").trimmingCharacters(in: .whitespaces)
            if accel.isEmpty || seen.contains(accel) { continue }
            seen.insert(accel)
            guard let parsed = Self.parseAccelerator(accel) else { continue }
            guard actions[nextID] != nil else { nextID += 1; continue }
            var ref: EventHotKeyRef? = nil
            let hkID = EventHotKeyID(signature: HotkeyManager.signature, id: nextID)
            let status = RegisterEventHotKey(parsed.code, parsed.mods, hkID, GetApplicationEventTarget(), 0, &ref)
            if status == noErr, let r = ref {
                refs.append(r)
            }
            nextID += 1
        }
    }

    func unregisterAll() {
        for r in refs { UnregisterEventHotKey(r) }
        refs.removeAll()
    }

    private func installIfNeeded() {
        guard !didInstall else { return }
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let cb: EventHandlerUPP = { (_, event, _) -> OSStatus in
            guard let event = event else { return OSStatus(eventNotHandledErr) }
            var hkID = EventHotKeyID()
            let st = GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil, MemoryLayout<EventHotKeyID>.size, nil, &hkID)
            guard st == noErr, hkID.signature == HotkeyManager.signature else { return OSStatus(eventNotHandledErr) }
            let id = hkID.id
            DispatchQueue.main.async { HotkeyManager.shared.actions[id]?() }
            return noErr
        }
        let status = InstallEventHandler(GetApplicationEventTarget(), cb, 1, &spec, nil, &handlerRef)
        if status == noErr { didInstall = true }
    }

    // MARK: - 加速键字符串 -> Carbon 虚拟键码 + 修饰键掩码（纯函数，可离线测试）

    static func parseAccelerator(_ input: String) -> (code: UInt32, mods: UInt32)? {
        let parts = input.split(separator: "+", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
        guard !parts.isEmpty else { return nil }
        var mods: UInt32 = 0
        var mainToken: String?
        for p in parts {
            switch p {
            case "command", "cmd", "commandorcontrol": mods |= UInt32(cmdKey)
            case "control", "ctrl": mods |= UInt32(controlKey)
            case "option", "alt": mods |= UInt32(optionKey)
            case "shift": mods |= UInt32(shiftKey)
            default:
                if mainToken != nil { return nil }
                mainToken = p
            }
        }
        guard let main = mainToken, mods != 0 else { return nil }
        let table: [String: UInt32] = [
            "a": 0x00, "s": 0x01, "d": 0x02, "f": 0x03, "h": 0x04, "g": 0x05, "z": 0x06, "x": 0x07,
            "c": 0x08, "v": 0x09, "b": 0x0B, "q": 0x0C, "w": 0x0D, "e": 0x0E, "r": 0x0F, "y": 0x10,
            "t": 0x11, "1": 0x12, "2": 0x13, "3": 0x14, "4": 0x15, "6": 0x16, "5": 0x17, "=": 0x18, "equal": 0x18,
            "9": 0x19, "7": 0x1A, "-": 0x1B, "minus": 0x1B, "8": 0x1C, "0": 0x1D, "]": 0x1E, "bracketright": 0x1E,
            "o": 0x1F, "u": 0x20, "[": 0x21, "bracketleft": 0x21, "i": 0x22, "p": 0x23, "enter": 0x24, "return": 0x24,
            "l": 0x25, "j": 0x26, "'": 0x27, "quote": 0x27, "k": 0x28, ";": 0x29, "semicolon": 0x29,
            "\\": 0x2A, "backslash": 0x2A, ",": 0x2B, "comma": 0x2B, "/": 0x2C, "slash": 0x2C,
            "n": 0x2D, "m": 0x2E, ".": 0x2F, "period": 0x2F, "tab": 0x30, "space": 0x31, "`": 0x32, "backquote": 0x32,
            "backspace": 0x33, "escape": 0x35,
            "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
            "left": 123, "right": 124, "down": 125, "up": 126
        ]
        guard let code = table[main] else { return nil }
        return (code, mods)
    }
}
