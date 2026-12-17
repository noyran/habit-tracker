import AppIntents
import WidgetKit

/// Нажатие на привычку в виджете (iOS 17+). Выполняется в процессе виджета без открытия приложения:
/// меняет локальные данные сразу, а в облако отправляет, если есть интернет (иначе — позже, из очереди).
struct ToggleHabitIntent: AppIntent {
    static let title: LocalizedStringResource = "Отметить привычку"

    @Parameter(title: "ID привычки")
    var habitID: String

    init() {}

    init(habitID: String) {
        self.habitID = habitID
    }

    func perform() async throws -> some IntentResult {
        let id = habitID
        let today = DateKey.today
        SharedStore.update { s in
            guard let h = s.habit(id) else { return }
            s.tap(h, day: today)
        }
        // Только отправка (быстро). Ошибки сети не мешают: изменение останется в очереди.
        _ = try? await SyncEngine.sync(pushOnly: true)
        WidgetCenter.shared.reloadAllTimelines()
        return .result()
    }
}
