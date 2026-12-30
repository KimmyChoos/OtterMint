import SwiftUI

@main
struct OtterMintApp: App {
    @Environment(\.scenePhase) private var scenePhase
    @State private var session: MintSession
    @State private var faceID = FaceIDLock()
    @State private var store: MintStore
    @State private var refreshID = 0

    init() {
        let client = MintClient()
        _session = State(initialValue: MintSession(client: client))
        _store = State(initialValue: MintStore(client: client))
    }

    var body: some Scene {
        WindowGroup {
            Group {
                if faceID.isLocked && session.screen != .signIn {
                    LockedView(session: session, faceID: faceID)
                } else if session.screen != .ready {
                    SignInView(session: session) {
                        refreshID += 1
                    }
                } else {
                    RootTabView(session: session, faceID: faceID, store: store)
                }
            }
            .onOpenURL { url in
                session.handleIncomingURL(url)
            }
            .task(id: (scenePhase == .active && !session.signingIn) ? refreshID : -1) {
                guard scenePhase == .active, !session.signingIn else { return }
                await session.bootstrap()
                if session.screen == .ready {
                    await store.loadAll()
                }
            }
            .onChange(of: phaseKey, initial: true) {
                if scenePhase == .background {
                    faceID.didEnterBackground()
                } else if scenePhase == .active {
                    faceID.didBecomeActive()
                }
            }
            .onChange(of: session.screen) {
                if session.screen == .ready {
                    Task { await store.loadAll() }
                } else if session.screen == .signIn {
                    store.reset()
                }
            }
        }
    }

    private var phaseKey: String {
        switch scenePhase {
        case .active: "active"
        case .inactive: "inactive"
        case .background: "background"
        @unknown default: "unknown"
        }
    }
}
