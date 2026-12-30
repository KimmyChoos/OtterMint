import AuthenticationServices
import Foundation
import OSLog

/// Zero-PII 30-entry ring buffer + OSLog diagnostics for OtterMint sign-in.
/// Never logs emails, subjects, authorization codes, state, verifiers, or device keys.
nonisolated struct AuthDiagnostics: Sendable {
    struct Entry: Equatable, Sendable {
        let timestamp: Date
        let stage: String
        let outcome: String
        let detail: String
    }

    static let maxEntries = 30
    private(set) var entries: [Entry] = []

    mutating func record(stage: String, outcome: String, detail: String = "") {
        let safeStage = Self.sanitizeField(stage)
        let safeOutcome = Self.sanitizeField(outcome)
        let safeDetail = detail.trimmingCharacters(in: .whitespacesAndNewlines)
        entries.append(Entry(timestamp: Date(), stage: safeStage, outcome: safeOutcome, detail: safeDetail))
        if entries.count > Self.maxEntries {
            entries.removeFirst(entries.count - Self.maxEntries)
        }
        let logger = Logger(subsystem: "com.justinchoo.OtterMint", category: "auth")
        if safeDetail.isEmpty {
            logger.notice("\(safeStage, privacy: .public) outcome=\(safeOutcome, privacy: .public)")
        } else {
            logger.notice("\(safeStage, privacy: .public) outcome=\(safeOutcome, privacy: .public) \(safeDetail, privacy: .public)")
        }
    }

    func formattedReport(app: String = "OtterMint", version: String? = nil, osVersion: String? = nil) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        var lines = ["\(app) sign-in diagnostics (redacted)"]
        var meta: [String] = []
        if let version, !version.isEmpty { meta.append("app=\(version)") }
        if let osVersion, !osVersion.isEmpty { meta.append("os=\(osVersion)") }
        if !meta.isEmpty { lines.append(meta.joined(separator: " ")) }
        if entries.isEmpty {
            lines.append("(no events recorded)")
        } else {
            for entry in entries {
                let suffix = entry.detail.isEmpty ? "" : " \(entry.detail)"
                lines.append("\(formatter.string(from: entry.timestamp)) \(entry.stage) outcome=\(entry.outcome)\(suffix)")
            }
        }
        return lines.joined(separator: "\n")
    }

    static func redactedURL(_ url: URL) -> String {
        let scheme = url.scheme ?? "unknown"
        let host = url.host() ?? "none"
        let path = url.path().isEmpty ? "" : url.path()
        return "\(scheme)://\(host)\(path)"
    }

    static func redactedError(_ error: any Error) -> String {
        if error is CancellationError { return "CancellationError" }
        if let authError = error as? ASWebAuthenticationSessionError {
            let name = switch authError.code {
            case .canceledLogin: "canceledLogin"
            case .presentationContextNotProvided: "presentationContextNotProvided"
            case .presentationContextInvalid: "presentationContextInvalid"
            @unknown default: "other"
            }
            return "ASWebAuthenticationSessionError(code=\(authError.code.rawValue),\(name))"
        }
        if let urlError = error as? URLError {
            return "URLError(code=\(urlError.code.rawValue))"
        }
        if let signInError = error as? SignInError {
            return "SignInError.\(signInError)"
        }
        let ns = error as NSError
        return "domain=\(sanitizeField(ns.domain)) code=\(ns.code)"
    }

    static func redactedCallback(
        _ callbackURL: URL,
        expectedRedirect: URL,
        expectedState: String
    ) -> String {
        let schemeMatch = callbackURL.scheme == expectedRedirect.scheme
        let hostMatch = callbackURL.host() == expectedRedirect.host()
        let items = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let stateMatch = items.first(where: { $0.name == "state" })?.value == expectedState
        let hasCode = items.first(where: { $0.name == "code" })?.value?.isEmpty == false
        let rawError = items.first(where: { $0.name == "error" })?.value
        let safeError = rawError.map { sanitizeToken($0) } ?? "none"
        let category = if rawError == "access_denied", schemeMatch, hostMatch, stateMatch {
            refusalCategory(items.first(where: { $0.name == "error_description" })?.value)
        } else {
            "none"
        }
        return "schemeMatch=\(schemeMatch) hostMatch=\(hostMatch) stateMatch=\(stateMatch) hasCode=\(hasCode) error=\(safeError) category=\(category)"
    }

    private static func refusalCategory(_ rawDescription: String?) -> String {
        let description = (rawDescription ?? "").replacingOccurrences(of: "+", with: " ").lowercased()
        if description.contains("google did not complete") { return "google_refused" }
        if description.contains("expired") || description.contains("could not be verified") { return "expired" }
        if description.contains("verified") { return "email_unverified" }
        if description.contains("domain") { return "domain_not_allowed" }
        if description.contains("no longer has access") { return "revoked_member" }
        return "not_authorized"
    }

    private static func sanitizeToken(_ raw: String) -> String {
        let allowed = raw.range(of: #"^[A-Za-z0-9_.-]{1,48}$"#, options: .regularExpression) != nil
        return allowed ? raw.lowercased() : "other"
    }

    private static func sanitizeField(_ raw: String) -> String {
        let filtered = raw.unicodeScalars.filter {
            CharacterSet.alphanumerics.contains($0) || $0 == "." || $0 == "_" || $0 == "-"
        }
        return String(String.UnicodeScalarView(filtered)).prefix(64).description
    }
}
