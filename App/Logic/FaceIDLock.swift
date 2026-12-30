import Foundation
import LocalAuthentication
import Observation

/// Native in-app Face ID / passcode lock using Apple's LocalAuthentication framework.
@MainActor @Observable
final class FaceIDLock {
    private static let enabledKey = "ottermint.faceid.enabled"
    static let relockInterval: TimeInterval = 15

    private(set) var isEnabled: Bool
    private(set) var isLocked: Bool
    private(set) var lastError: String?
    private var backgroundedAt: Date?

    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        #if DEBUG
        if UITestLaunch.resetFaceID {
            defaults.removeObject(forKey: Self.enabledKey)
        }
        #endif
        let enabled = defaults.bool(forKey: Self.enabledKey)
        isEnabled = enabled
        isLocked = enabled
    }

    var isAvailable: Bool {
        if UITestLaunch.simulateFaceID || UITestLaunch.failFaceID {
            return true
        }
        let context = LAContext()
        var error: NSError?
        return context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error)
    }

    func didEnterBackground(at date: Date = .now) {
        backgroundedAt = date
    }

    func didBecomeActive(at date: Date = .now) {
        defer { backgroundedAt = nil }
        guard isEnabled, let backgroundedAt else { return }
        if date.timeIntervalSince(backgroundedAt) >= Self.relockInterval {
            isLocked = true
        }
    }

    func unlock() async -> Bool {
        guard isLocked else { return true }
        let ok = await evaluate(reason: "Unlock OtterMint")
        if ok {
            lastError = nil
            isLocked = false
        }
        return ok
    }

    func confirmAction(reason: String) async -> Bool {
        await evaluate(reason: reason)
    }

    func setEnabled(_ on: Bool) async -> Bool {
        if !on {
            defaults.set(false, forKey: Self.enabledKey)
            isEnabled = false
            isLocked = false
            lastError = nil
            return true
        }
        let ok = await evaluate(reason: "Turn on Face ID lock for OtterMint")
        if ok {
            defaults.set(true, forKey: Self.enabledKey)
            isEnabled = true
            isLocked = false
            lastError = nil
        }
        return ok
    }

    func reset() {
        defaults.removeObject(forKey: Self.enabledKey)
        isEnabled = false
        isLocked = false
        lastError = nil
        backgroundedAt = nil
    }

    private func evaluate(reason: String) async -> Bool {
        if UITestLaunch.failFaceID {
            lastError = "Face ID wasn’t recognized. Try again."
            return false
        }
        if UITestLaunch.simulateFaceID {
            lastError = nil
            return true
        }
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
            lastError = "Face ID or a passcode isn’t set up on this iPhone."
            return false
        }
        do {
            let ok = try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)
            if !ok {
                lastError = "Face ID wasn’t completed. Try again."
            }
            return ok
        } catch {
            lastError = "Face ID wasn’t completed. Try again."
            return false
        }
    }
}
