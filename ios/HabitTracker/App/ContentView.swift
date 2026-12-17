import SwiftUI
import WidgetKit

struct ContentView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase
    @State private var editing: Habit?
    @State private var creating = false
    @State private var showSettings = false

    var body: some View {
        NavigationStack {
            List {
                if model.habits.isEmpty {
                    ContentUnavailableView {
                        Label("Пока нет привычек", systemImage: "checkmark.circle")
                    } description: {
                        Text("Добавь первую привычку или войди в аккаунт, чтобы загрузить привычки с сайта.")
                    } actions: {
                        Button("Добавить привычку") { creating = true }.buttonStyle(.borderedProminent)
                        Button("Настроить синхронизацию") { showSettings = true }
                    }
                } else {
                    Section {
                        SummaryView(done: model.progress.done, total: model.progress.total, today: model.today)
                    }
                    Section("Сегодня") {
                        ForEach(model.habits) { habit in
                            HabitRowView(habit: habit, onEdit: { editing = habit })
                                .swipeActions(edge: .trailing) {
                                    Button("Изменить") { editing = habit }.tint(.gray)
                                }
                        }
                    }
                    Section {
                        LegendView()
                    }
                }
            }
            .navigationTitle("Привычки")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { showSettings = true } label: {
                        SyncBadge(state: model.syncState, pending: model.pendingCount)
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { creating = true } label: { Image(systemName: "plus") }
                        .accessibilityLabel("Новая привычка")
                }
            }
            .refreshable { await model.sync() }
            .sheet(item: $editing) { habit in
                HabitEditView(habit: habit).environmentObject(model)
            }
            .sheet(isPresented: $creating) {
                HabitEditView(habit: nil).environmentObject(model)
            }
            .sheet(isPresented: $showSettings) {
                SettingsView().environmentObject(model)
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                model.reload()  // подхватить отметки, сделанные в виджете
                Task { await model.sync() }
            } else if phase == .background {
                WidgetCenter.shared.reloadAllTimelines()
            }
        }
        .task {
            // Пока приложение открыто: раз в минуту проверяем смену дня и подтягиваем изменения с сайта.
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(60))
                model.reload()
                await model.sync()
            }
        }
    }
}

private struct SummaryView: View {
    let done: Int
    let total: Int
    let today: String

    var body: some View {
        HStack(spacing: 16) {
            ZStack {
                Circle().stroke(Color.secondary.opacity(0.2), lineWidth: 7)
                Circle()
                    .trim(from: 0, to: total > 0 ? CGFloat(done) / CGFloat(total) : 0)
                    .stroke(Theme.accent, style: StrokeStyle(lineWidth: 7, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                    .animation(.spring(duration: 0.4), value: done)
                Text("\(done)/\(total)").font(.headline.monospacedDigit())
            }
            .frame(width: 64, height: 64)
            VStack(alignment: .leading, spacing: 3) {
                Text(DateKey.date(from: today)?.formatted(.dateTime.weekday(.wide).day().month(.wide)).capitalized ?? today)
                    .font(.headline)
                Text(total == 0 ? "Сегодня по графику отдых" : done == total ? "Всё выполнено 🎉" : "Осталось: \(total - done)")
                    .font(.subheadline).foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 4)
    }
}

private struct SyncBadge: View {
    let state: SyncState
    let pending: Int

    var body: some View {
        HStack(spacing: 5) {
            Circle().fill(color).frame(width: 8, height: 8)
            Text(short).font(.caption)
        }
        .accessibilityLabel(state.text)
    }

    private var color: Color {
        switch state {
        case .synced: return Theme.accent
        case .syncing, .offline: return Theme.gold
        case .failed: return Theme.missed
        default: return .secondary
        }
    }

    private var short: String {
        switch state {
        case .notConfigured: return "Локально"
        case .signedOut: return "Войти"
        case .offline: return pending > 0 ? "Офлайн · \(pending)" : "Офлайн"
        case .syncing: return "Синхр…"
        case .synced: return "Синхр."
        case .failed: return "Ошибка"
        }
    }
}

private struct LegendView: View {
    var body: some View {
        HStack(spacing: 14) {
            item(.done, "выполнено")
            item(.missed, "не выполнено")
            item(.pending, "сегодня")
        }
        .font(.caption)
        .foregroundStyle(.secondary)
    }

    private func item(_ s: DayStatus, _ text: String) -> some View {
        HStack(spacing: 5) {
            StatusBadge(status: s, size: 16)
            Text(text)
        }
    }
}
