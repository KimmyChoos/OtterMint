import SwiftUI

struct OtterMintMark: View {
    var size: CGFloat = 34

    var body: some View {
        ZStack {
            Circle()
                .fill(Color(.surfaceProminent))
            Circle()
                .strokeBorder(Color.accentColor, lineWidth: size * 0.09)
                .padding(size * 0.08)
            HStack(alignment: .bottom, spacing: size * 0.07) {
                RoundedRectangle(cornerRadius: size * 0.04)
                    .fill(Color.accentColor.opacity(0.8))
                    .frame(width: size * 0.11, height: size * 0.20)
                RoundedRectangle(cornerRadius: size * 0.04)
                    .fill(Color.accentColor)
                    .frame(width: size * 0.11, height: size * 0.30)
                RoundedRectangle(cornerRadius: size * 0.04)
                    .fill(Color(.positive))
                    .frame(width: size * 0.11, height: size * 0.40)
            }
            .offset(y: size * 0.02)
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

struct MintSectionHeader: View {
    let title: String
    var subtitle: String? = nil
    var trailing: AnyView? = nil

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: MintSpace.sm) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.system(.title3, design: .serif, weight: .regular))
                    .foregroundStyle(Color(.textPrimary))
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.caption)
                        .foregroundStyle(Color(.textSecondary))
                }
            }
            Spacer()
            if let trailing { trailing }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

struct MintStatTile: View {
    let label: String
    let value: String
    var detail: String? = nil
    var valueColor: Color = Color(.textPrimary)

    var body: some View {
        VStack(alignment: .leading, spacing: MintSpace.xs) {
            Text(label)
                .font(.caption)
                .foregroundStyle(Color(.textSecondary))
            Text(value)
                .font(.system(.title3, design: .default, weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(valueColor)
                .lineLimit(1)
                .minimumScaleFactor(0.75)
            if let detail, !detail.isEmpty {
                Text(detail)
                    .font(.caption2)
                    .foregroundStyle(Color(.textMuted))
                    .lineLimit(1)
            }
        }
        .padding(MintSpace.md)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.surfaceRaised), in: RoundedRectangle(cornerRadius: MintRadius.tile, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

struct MintDeltaBadge: View {
    let text: String
    let isPositive: Bool
    var neutral: Bool = false
    var onProminent: Bool = false

    private var foregroundColor: Color {
        if neutral { return Color(.textSecondary) }
        if onProminent {
            return isPositive ? Color(.positiveOnProminent) : Color(.negativeOnProminent)
        }
        return isPositive ? Color(.positive) : Color(.negative)
    }

    private var backgroundColor: Color {
        if neutral { return Color(.surfaceRaised).opacity(0.14) }
        return foregroundColor.opacity(onProminent ? 0.18 : 0.14)
    }

    var body: some View {
        HStack(spacing: 3) {
            if !neutral {
                Image(systemName: isPositive ? "arrow.up.right" : "arrow.down.right")
                    .font(.caption2.bold())
            }
            Text(text)
                .font(.caption.weight(.semibold))
                .monospacedDigit()
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .foregroundStyle(foregroundColor)
        .background(backgroundColor, in: Capsule())
    }
}

struct MintEmptyState: View {
    let icon: String
    let title: String
    let message: String
    var actionTitle: String? = nil
    var action: (() -> Void)? = nil

    var body: some View {
        VStack(spacing: MintSpace.md) {
            Image(systemName: icon)
                .font(.title2)
                .foregroundStyle(Color(.textMuted))
            Text(title)
                .font(.headline)
                .foregroundStyle(Color(.textPrimary))
            Text(message)
                .font(.subheadline)
                .foregroundStyle(Color(.textSecondary))
                .multilineTextAlignment(.center)
            if let actionTitle, let action {
                Button(action: action) {
                    Text(actionTitle)
                        .foregroundStyle(Color(.textOnAccent))
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.regular)
            }
        }
        .padding(MintSpace.xl)
        .frame(maxWidth: .infinity)
        .mintCard()
    }
}

struct MintPrivacyMark: View {
    var message: String = "Private to your household via Otter ID. No tracking."

    var body: some View {
        HStack(spacing: MintSpace.sm) {
            Image(systemName: "lock.fill")
                .font(.caption)
                .foregroundStyle(Color(.textMuted))
            Text(message)
                .font(.caption)
                .foregroundStyle(Color(.textMuted))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, MintSpace.sm)
    }
}
