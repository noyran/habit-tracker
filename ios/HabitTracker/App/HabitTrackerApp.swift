import SwiftUI
import WidgetKit

@main
struct HabitTrackerApp: App {
    @StateObject private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(model)
                .tint(Theme.accent)
        }
    }
}
