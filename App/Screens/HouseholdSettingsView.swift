import SwiftUI

struct HouseholdSettingsView: View {
    @Bindable var store: MintStore
    @State private var newGroupName = ""
    @State private var inviteEmail = ""
    @State private var confirmingDisband = false

    var body: some View {
        Form {
            if let group = store.group {
                Section("Group") {
                    LabeledContent("Name", value: group.name)
                    LabeledContent("Your role", value: group.role.capitalized)
                    LabeledContent("Members", value: "\(group.memberCount)")
                }

                Section("Members") {
                    ForEach(store.groupMembers) { member in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(member.displayName)
                                    .font(.subheadline.weight(.medium))
                                Text(member.role.capitalized)
                                    .font(.caption)
                                    .foregroundStyle(Color(.textSecondary))
                            }
                            Spacer()
                            if group.role == "owner" && member.role != "owner" {
                                Button("Remove", role: .destructive) {
                                    Task { await store.removeMember(userId: member.userId) }
                                }
                            }
                        }
                    }
                }

                if group.role == "owner" {
                    Section("Invite household member") {
                        TextField("Email (optional)", text: $inviteEmail)
                            .keyboardType(.emailAddress)
                            .textInputAutocapitalization(.never)
                        Button("Create 7-day invite link") {
                            Task {
                                _ = await store.createInvite(
                                    email: inviteEmail.trimmingCharacters(in: .whitespaces).isEmpty ? nil : inviteEmail
                                )
                                inviteEmail = ""
                            }
                        }
                    }

                    if !store.groupInvitations.isEmpty {
                        Section("Invitations") {
                            ForEach(store.groupInvitations) { inv in
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(inv.invitedEmail ?? "Shareable invite link")
                                            .font(.subheadline)
                                        Text(inv.acceptedAt != nil ? "Accepted" : "Pending")
                                            .font(.caption)
                                            .foregroundStyle(Color(.textSecondary))
                                    }
                                    Spacer()
                                    if inv.acceptedAt == nil {
                                        Button("Copy") {
                                            UIPasteboard.general.string = "\(store.client.baseURL.absoluteString)/invite/\(inv.token)"
                                            store.toastMessage = "Invite link copied."
                                        }
                                        Button("Revoke", role: .destructive) {
                                            Task { await store.revokeInvite(token: inv.token) }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    Section {
                        Button("Disband group", role: .destructive) {
                            confirmingDisband = true
                        }
                    }
                }
            } else {
                Section("Create a household group") {
                    TextField("Group name (optional)", text: $newGroupName)
                    Button("Create group") {
                        Task {
                            _ = await store.createGroup(
                                name: newGroupName.trimmingCharacters(in: .whitespaces).isEmpty ? nil : newGroupName
                            )
                        }
                    }
                }
            }
        }
        .navigationTitle("Household")
        .navigationBarTitleDisplayMode(.inline)
        .task { await store.loadGroups() }
        .confirmationDialog("Disband household group?", isPresented: $confirmingDisband, titleVisibility: .visible) {
            Button("Disband", role: .destructive) {
                Task { await store.disbandGroup() }
            }
        }
    }
}
