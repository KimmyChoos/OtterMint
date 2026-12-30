import Foundation

nonisolated struct GroupsResponse: Codable, Equatable, Sendable {
    let groups: [HouseholdGroup]
}

nonisolated struct GroupCreateResponse: Codable, Equatable, Sendable {
    let group: HouseholdGroup
}

nonisolated struct HouseholdGroup: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    let role: String
    let memberCount: Int
    let createdAt: String
}

nonisolated struct GroupMembersResponse: Codable, Equatable, Sendable {
    let members: [HouseholdMember]
}

nonisolated struct HouseholdMember: Codable, Equatable, Identifiable, Sendable {
    let id: Int
    let userId: String
    let role: String
    let joinedAt: String
    let displayName: String
    let email: String
}

nonisolated struct GroupInvitationsResponse: Codable, Equatable, Sendable {
    let invitations: [HouseholdInvitation]
}

nonisolated struct GroupInvitationCreateResponse: Codable, Equatable, Sendable {
    let invitation: HouseholdInvitation
}

nonisolated struct HouseholdInvitation: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let token: String
    let invitedEmail: String?
    let acceptedAt: String?
    let expiresAt: String
    let createdAt: String
}

nonisolated struct HouseholdAccountsResponse: Codable, Equatable, Sendable {
    let accounts: [LinkedAccount]
    let manualAccounts: [ManualAccount]
}

nonisolated struct ShareLinksResponse: Codable, Equatable, Sendable {
    let shareLinks: [ShareLinkItem]
}

nonisolated struct ShareLinkCreateResponse: Codable, Equatable, Sendable {
    let shareLink: ShareLinkItem
}

nonisolated struct ShareLinkItem: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let token: String
    let label: String?
    let includeNetWorth: Bool
    let includeBalances: Bool
    let includeTransactions: Bool
    let expiresAt: String?
    let createdAt: String
}

nonisolated struct InvitePreview: Codable, Equatable, Sendable {
    let groupId: String
    let groupName: String
    let inviterName: String
}
