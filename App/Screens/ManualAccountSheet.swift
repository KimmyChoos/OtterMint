import SwiftUI

struct ManualAccountSheet: View {
    let existing: ManualAccount?
    let onSave: (ManualAccountInput) async -> Bool
    let onDelete: (Int) async -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var type = "asset"
    @State private var subtype = ""
    @State private var balance = ""
    @State private var notes = ""
    @State private var saving = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section("Account details") {
                    TextField("Name (e.g. Home equity)", text: $name)
                        .accessibilityIdentifier("manual-account-name")
                    Picker("Type", selection: $type) {
                        Text("Asset").tag("asset")
                        Text("Liability").tag("liability")
                    }
                    .pickerStyle(.segmented)
                    TextField("Subtype (optional)", text: $subtype)
                    TextField("Balance (USD)", text: $balance)
                        .keyboardType(.decimalPad)
                        .accessibilityIdentifier("manual-account-balance")
                    TextField("Notes (optional)", text: $notes)
                }

                if let error {
                    Section {
                        Text(error)
                            .foregroundStyle(Color(.negative))
                            .font(.subheadline)
                    }
                }

                if let existing {
                    Section {
                        Button("Delete account", role: .destructive) {
                            Task {
                                await onDelete(existing.id)
                                dismiss()
                            }
                        }
                        .accessibilityIdentifier("manual-account-delete-button")
                    }
                }
            }
            .navigationTitle(existing == nil ? "Add manual account" : "Edit manual account")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        Task { await save() }
                    }
                    .disabled(saving || name.trimmingCharacters(in: .whitespaces).isEmpty || Double(balance) == nil)
                    .accessibilityIdentifier("manual-account-save-button")
                }
            }
            .onAppear {
                if let existing {
                    name = existing.name
                    type = existing.type
                    subtype = existing.subtype ?? ""
                    balance = existing.balance
                    notes = existing.notes ?? ""
                }
            }
        }
    }

    private func save() async {
        guard let numeric = Double(balance.trimmingCharacters(in: .whitespaces)), numeric.isFinite else {
            error = "Enter a valid balance."
            return
        }
        saving = true
        defer { saving = false }
        let ok = await onSave(
            ManualAccountInput(
                id: existing?.id,
                name: name.trimmingCharacters(in: .whitespaces),
                type: type,
                subtype: subtype.trimmingCharacters(in: .whitespaces).isEmpty ? nil : subtype.trimmingCharacters(in: .whitespaces),
                balance: String(format: "%.2f", numeric),
                notes: notes.trimmingCharacters(in: .whitespaces).isEmpty ? nil : notes.trimmingCharacters(in: .whitespaces)
            )
        )
        if ok {
            dismiss()
        } else {
            error = "Couldn’t save account. Check inputs and try again."
        }
    }
}
