import SwiftUI

struct LockedView: View {
    let session: MintSession
    let faceID: FaceIDLock

    var body: some View {
        VStack(alignment: .leading, spacing: MintSpace.xl) {
            HStack(spacing: MintSpace.md) {
                OtterMintMark(size: 38)
                Text("ottermint")
                    .font(.system(.title2, design: .serif, weight: .regular))
                    .foregroundStyle(Color(.textPrimary))
            }

            Image(systemName: "faceid")
                .font(.system(size: 46))
                .foregroundStyle(Color.accentColor)
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: MintSpace.sm) {
                Text("OtterMint is locked")
                    .font(.system(.largeTitle, design: .serif, weight: .regular))
                    .foregroundStyle(Color(.textPrimary))
                Text("Unlock with Face ID or your passcode to view household balances and transactions.")
                    .font(.body)
                    .foregroundStyle(Color(.textSecondary))
            }

            if let error = faceID.lastError {
                Label(error, systemImage: "exclamationmark.triangle.fill")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Color(.negative))
            }

            Button {
                Task { _ = await faceID.unlock() }
            } label: {
                Text("Unlock with Face ID")
                    .font(.headline)
                    .foregroundStyle(Color(.textOnAccent))
                    .frame(maxWidth: .infinity, minHeight: 50)
            }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier("unlock-with-faceid")

            Button("Sign out this phone") {
                Task { await session.signOutCurrentPhone(faceID: faceID) }
            }
            .buttonStyle(.plain)
            .foregroundStyle(Color(.textSecondary))
            .frame(minHeight: 44)
            .accessibilityIdentifier("locked-sign-out")

            Spacer()
        }
        .padding(MintSpace.xl)
        .frame(maxWidth: 480, alignment: .leading)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .mintScreenBackground()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("faceid-lock-screen")
        .task { _ = await faceID.unlock() }
    }
}
