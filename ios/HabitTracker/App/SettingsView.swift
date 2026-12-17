import SwiftUI

/// Подключение к Supabase и вход по коду из письма (тот же аккаунт, что на сайте).
struct SettingsView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss

    @State private var url = SupabaseConfig.savedURL
    @State private var key = SupabaseConfig.savedKey
    @State private var email = ""
    @State private var code = ""
    @State private var codeSent = false
    @State private var busy = false
    @State private var message: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    LabeledContent("Статус", value: model.syncState.text)
                    if model.pendingCount > 0 {
                        LabeledContent("Не отправлено", value: "\(model.pendingCount)")
                    }
                }

                Section {
                    TextField("https://xxxx.supabase.co", text: $url)
                        .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    TextField("Публичный ключ (anon / publishable)", text: $key)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                    Button("Сохранить") {
                        model.saveConfig(url: url, key: key)
                        message = SupabaseConfig.current == nil ? "Проверь адрес: он должен начинаться с https://" : "Сохранено"
                    }
                } header: {
                    Text("Supabase")
                } footer: {
                    Text("Те же значения, что в web/config.js. Это публичный ключ: данные защищены правилами доступа (RLS). Секретный ключ сюда не вводи.")
                }

                Section("Аккаунт") {
                    if let current = model.email {
                        LabeledContent("Вход выполнен", value: current)
                        Button("Синхронизировать сейчас") { Task { await model.sync() } }
                        Button("Выйти", role: .destructive) { model.signOut() }
                    } else if !codeSent {
                        TextField("Почта", text: $email)
                            .keyboardType(.emailAddress).textContentType(.emailAddress)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                        Button("Получить код") { run { try await model.sendCode(to: email.trimmed); codeSent = true } }
                            .disabled(busy || !email.contains("@"))
                    } else {
                        Text("Код отправлен на \(email.trimmed)").font(.footnote).foregroundStyle(.secondary)
                        TextField("Код из письма", text: $code)
                            .keyboardType(.numberPad).textContentType(.oneTimeCode)
                        Button("Войти") { run { try await model.verify(email: email.trimmed, code: code.trimmed); code = "" } }
                            .disabled(busy || code.trimmed.isEmpty)
                        Button("Другая почта") { codeSent = false; code = "" }
                    }
                }

                if let message {
                    Section { Text(message).font(.footnote) }
                }

                Section("Виджет") {
                    Text("Добавь виджет «Привычки» на экран «Домой» и отмечай привычки прямо в нём. iOS сама решает, как часто обновлять виджет: обычно это происходит в течение нескольких минут, но мгновенного обновления Apple не гарантирует.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
            .navigationTitle("Настройки")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Готово") { dismiss() } }
            }
            .disabled(busy)
            .overlay { if busy { ProgressView() } }
        }
    }

    private func run(_ action: @escaping @MainActor () async throws -> Void) {
        busy = true
        message = nil
        Task {
            do { try await action() } catch { message = error.localizedDescription }
            busy = false
        }
    }
}

private extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}
