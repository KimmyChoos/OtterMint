import Foundation

nonisolated enum UITestLaunch {
    static var arguments: [String] { ProcessInfo.processInfo.arguments }

    static var isUITesting: Bool {
        #if DEBUG
        arguments.contains("-uiTesting")
        #else
        false
        #endif
    }

    static var useEphemeralAuth: Bool {
        #if DEBUG
        arguments.contains("-EphemeralAuth")
        #else
        false
        #endif
    }

    static var freshSession: Bool {
        #if DEBUG
        arguments.contains("-FreshSession")
        #else
        false
        #endif
    }

    static var simulateFaceID: Bool {
        #if DEBUG
        arguments.contains("-SimulateFaceID")
        #else
        false
        #endif
    }

    static var failFaceID: Bool {
        #if DEBUG
        arguments.contains("-FailFaceID")
        #else
        false
        #endif
    }

    static var resetFaceID: Bool {
        #if DEBUG
        arguments.contains("-ResetFaceID")
        #else
        false
        #endif
    }

    static var configuredBaseURL: URL {
        #if DEBUG
        let args = arguments
        if let idx = args.firstIndex(of: "-address"),
           args.indices.contains(idx + 1),
           let custom = URL(string: args[idx + 1]) {
            return custom
        }
        #endif
        return URL(string: "https://ottermint.otterholt.net")!
    }
}
