import SwiftUI

struct AccountSheet: View {
    let session: MintSession
    @Bindable var faceID: FaceIDLock
    @Bindable var store: MintStore

    @Environment(\.dismiss) private var dismiss
    @State private var leavingPhone: DevicePhone?
    @State private var confirmingDelete = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section("Account & Security") {
                    LabeledContent("Google sign-in", value: session.me?.googleLinked == true ? "Connected" : "Checking…")
                    if let name = session.me?.name {
                        LabeledContent("Name", value: name)
                    }
                    if let email = session.me?.email {
                        LabeledContent("Email", value: email)
                    }
                    if faceID.isAvailable {
                        Toggle(
                            "Lock OtterMint with Face ID",
                            isOn: Binding(
                                get: { faceID.isEnabled },
                                set: { next in
                                    Task {
                                        let ok = await faceID.setEnabled(next)
                                        error = ok ? nil : faceID.lastError
                                    }
                                }
                            )
                        )
                        .accessibilityIdentifier("toggle-faceid-lock")
                    }
                }

                if let error {
                    Section {
                        Label(error, systemImage: "exclamationmark.triangle")
                            .foregroundStyle(Color(.negative))
                    }
                }

                if let apps = session.me?.connectedApps, !apps.isEmpty {
                    Section("Connected Otter apps") {
                        ForEach(apps) { app in
                            Toggle(
                                "Allow \(app.name) read access",
                                isOn: Binding(
                                    get: { app.enabled },
                                    set: { next in
                                        Task {
                                            let ok = await session.toggleConnectedApp(clientId: app.clientId, enabled: next)
                                            if !ok {
                                                error = "Couldn’t update access for \(app.name)."
                                            }
                                        }
                                    }
                                )
                            )
                            .accessibilityIdentifier("toggle-grant-\(app.clientId)")
                        }
                    }
                }

                Section("Manage") {
                    NavigationLink("Household group") {
                        HouseholdSettingsView(store: store)
                    }
                    .accessibilityIdentifier("nav-household-settings")

                    NavigationLink("Read-only share links") {
                        ShareLinksView(store: store)
                    }
                    .accessibilityIdentifier("nav-share-links")

                    NavigationLink("Category rules") {
                        CategoryRulesView(store: store)
                    }
                    .accessibilityIdentifier("nav-category-rules")

                    NavigationLink("Privacy policy") {
                        PrivacySheet()
                    }
                    .accessibilityIdentifier("nav-privacy")
                }

                if let phones = session.me?.phones, !phones.isEmpty {
                    Section("Your phones") {
                        ForEach(phones) { phone in
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(phone.name)
                                        .font(.body.weight(.medium))
                                    Text(phone.current ? "This phone" : "Added \(phone.added.formatted(date: .abbreviated, time: .shortened))")
                                        .font(.caption)
                                        .foregroundStyle(Color(.textSecondary))
                                }
                                Spacer()
                                Button("Sign out", role: .destructive) {
                                    leavingPhone = phone
                                }
                                .accessibilityIdentifier(phone.current ? "sign-out-this-phone" : "sign-out-phone-\(phone.id)")
                            }
                        }
                    }
                }

                Section("Danger zone") {
                    Button("Delete account", role: .destructive) {
                        confirmingDelete = true
                    }
                    .accessibilityIdentifier("delete-account-button")
                }
            }
            .navigationTitle("Account & Face ID")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                        .accessibilityIdentifier("account-sheet-done")
                }
            }
        }
        .task { await session.refreshMe() }
        .confirmationDialog(
            "Sign out this phone?",
            isPresented: Binding(get: { leavingPhone != nil }, set: { if !$0 { leavingPhone = nil } }),
            titleVisibility: .visible,
            presenting: leavingPhone
        ) { phone in
            Button("Sign out", role: .destructive) {
                if phone.current {
                    dismiss()
                    Task { await session.signOutCurrentPhone(faceID: faceID) }
                } else {
                    Task {
                        if !(await session.signOut(phone: phone)) {
                            error = "Couldn’t sign out that phone right now."
                        }
                    }
                }
            }
        } message: { phone in
            Text(phone.current
                ? "You’ll return to Sign in on this iPhone."
                : "That phone will need to sign in with Google again.")
        }
        .confirmationDialog(
            "Permanently delete account?",
            isPresented: $confirmingDelete,
            titleVisibility: .visible
        ) {
            Button("Delete account", role: .destructive) {
                Task {
                    if faceID.isAvailable {
                        let confirmed = await faceID.confirmAction(reason: "Confirm account deletion")
                        if !confirmed {
                            error = faceID.lastError
                            return
                        }
                    }
                    if await session.deleteAccount(faceID: faceID) {
                        dismiss()
                    } else {
                        error = "Couldn’t delete account right now."
                    }
                }
            }
        } message: {
            Text("This revokes connected bank tokens and removes all accounts, transactions, holdings, share links, and device sessions.")
        }
    }
}
