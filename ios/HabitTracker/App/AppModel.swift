import Foundation
import Network
import WidgetKit

enum SyncState: Equatable {
    case notConfigured
    case signedOut
    case offline
    case syncing
    case synced(Date)
    case failed(String)

    var text: String {
        switch self {
        case .notConfigured: return "Только на устройстве"
        case .signedOut: return "Не выполнен вход"
        case .offline: return "Нет интернета"
        case .syncing: return "Синхронизация…"
        case .synced(let d): return "Синхронизировано \(d.formatted(date: .omitted, time: .shortened))"
        case .failed(let m): return "Ошибка: \(m)"
        }
    }
}

@MainActor
final class AppModel: ObservableObject {
    @Published private(set) var snapshot = SharedStore.load()
    @Published private(set) var today = DateKey.today
    @Published private(set) var syncState: SyncState = .notConfigured
    @Published private(set) var isOnline = true
    @Published private(set) var email: String? = SessionStore.load()?.email

    private let monitor = NWPathMonitor()
    private var isSyncing = false
    private var syncAgain = false

    init() {
        monitor.pathUpdateHandler = { [weak self] path in
            let online = path.status == .satisfied
            Task { @MainActor in
                guard let self else { return }
                let cameOnline = online && !self.isOnline
                self.isOnline = online
                if cameOnline { await self.sync() } else if !online { self.refreshIdleState() }
            }
        }
        monitor.start(queue: DispatchQueue(label: "habit-tracker.network"))
        refreshIdleState()
    }

    var habits: [Habit] { snapshot.sortedHabits }
    var progress: (done: Int, total: Int) { snapshot.todayProgress(today: today) }
    var pendingCount: Int { snapshot.queue.count }

    func reload() {
        snapshot = SharedStore.load()
        today = DateKey.today
        email = SessionStore.load()?.email
    }

    // MARK: Действия

    func tap(_ habit: Habit, day: String? = nil) {
        let d = day ?? today
        snapshot = SharedStore.update { $0.tap(habit, day: d) }
        changed()
    }

    func adjust(_ habit: Habit, by delta: Int) {
        let v = snapshot.value(habit.id, today) + delta
        snapshot = SharedStore.update { $0.setValue(habit.id, day: today, value: v) }
        changed()
    }

    func save(_ habit: Habit) {
        snapshot = SharedStore.update { $0.upsert(habit) }
        changed()
    }

    func delete(_ habit: Habit) {
        snapshot = SharedStore.update { $0.delete(habit.id) }
        changed()
    }

    private func changed() {
        WidgetCenter.shared.reloadAllTimelines()
        Task { await sync() }
    }

    // MARK: Синхронизация

    private func refreshIdleState() {
        if SupabaseConfig.current == nil { syncState = .notConfigured }
        else if SessionStore.load() == nil { syncState = .signedOut }
        else if !isOnline { syncState = .offline }
    }

    func sync() async {
        guard SupabaseConfig.current != nil, SessionStore.load() != nil else { refreshIdleState(); return }
        guard isOnline else { syncState = .offline; return }
        if isSyncing { syncAgain = true; return }
        isSyncing = true
        syncState = .syncing
        defer { isSyncing = false }
        repeat {
            syncAgain = false
            do {
                let outcome = try await SyncEngine.sync()
                reload()
                switch outcome {
                case .synced: syncState = .synced(Date())
                case .signedOut: syncState = .signedOut
                case .notConfigured: syncState = .notConfigured
                }
                WidgetCenter.shared.reloadAllTimelines()
            } catch {
                reload()
                syncState = isOnline ? .failed(error.localizedDescription) : .offline
                return
            }
        } while syncAgain
    }

    // MARK: Вход

    func saveConfig(url: String, key: String) {
        SupabaseConfig.save(url: url, key: key)
        refreshIdleState()
    }

    func sendCode(to email: String) async throws {
        guard let cfg = SupabaseConfig.current else { throw SupabaseError(status: 0, message: "Сначала укажи адрес и ключ Supabase", code: nil) }
        try await SupabaseService(config: cfg).sendOTP(email: email)
    }

    func verify(email: String, code: String) async throws {
        guard let cfg = SupabaseConfig.current else { return }
        let session = try await SupabaseService(config: cfg).verifyOTP(email: email, code: code)
        SessionStore.save(session)
        self.email = session.email
        await sync()
    }

    func signOut() {
        SessionStore.clear()
        email = nil
        refreshIdleState()
        WidgetCenter.shared.reloadAllTimelines()
    }
}
