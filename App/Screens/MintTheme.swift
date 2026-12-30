import SwiftUI

enum MintSpace {
    static let xs: CGFloat = 4
    static let sm: CGFloat = 8
    static let md: CGFloat = 12
    static let lg: CGFloat = 16
    static let xl: CGFloat = 24
    static let xxl: CGFloat = 32
}

enum MintRadius {
    static let control: CGFloat = 12
    static let tile: CGFloat = 16
    static let card: CGFloat = 20
}

extension View {
    func mintCard(padding: CGFloat = MintSpace.lg, prominent: Bool = false) -> some View {
        self
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                prominent ? Color(.surfaceProminent) : Color(.surface),
                in: RoundedRectangle(cornerRadius: MintRadius.card, style: .continuous)
            )
            .overlay(
                RoundedRectangle(cornerRadius: MintRadius.card, style: .continuous)
                    .strokeBorder(prominent ? Color.clear : Color(.borderLine), lineWidth: 1)
            )
    }

    func mintScreenBackground() -> some View {
        self
            .background(Color(.canvas).ignoresSafeArea())
            .tint(.accentColor)
    }
}
