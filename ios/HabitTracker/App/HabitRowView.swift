import SwiftUI

struct HabitRowView: View {
    @EnvironmentObject private var model: AppModel
    let habit: Habit
    let onEdit: () -> Void

    var body: some View {
        let snap = model.snapshot
        let today = model.today
        let status = snap.status(habit, today, today: today)
        let value = snap.value(habit.id, today)
        let target = snap.target(habit)
        let streak = snap.currentStreak(habit, today: today)
        let week = DateKey.week(of: today)

        HStack(spacing: 12) {
            Button(action: onEdit) {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 6) {
                        Text(habit.name).font(.body.weight(.semibold)).foregroundStyle(.primary)
                        if streak > 0 {
                            Text("🔥\(streak)").font(.caption.weight(.bold)).foregroundStyle(Theme.gold)
                        }
                    }
                    if !habit.note.isEmpty || status == .off {
                        Text(status == .off ? "Сегодня по графику отдых" : habit.note)
                            .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                    HStack(spacing: 4) {
                        ForEach(Array(week.enumerated()), id: \.offset) { i, day in
                            VStack(spacing: 2) {
                                StatusBadge(status: snap.status(habit, day, today: today), size: 16)
                                Text(DateKey.shortWeekdays[i]).font(.system(size: 9))
                                    .foregroundStyle(day == today ? Theme.accent : .secondary)
                            }
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)

            if habit.type == .counter {
                HStack(spacing: 8) {
                    Button { model.adjust(habit, by: -1) } label: {
                        Image(systemName: "minus.circle").font(.title2)
                    }
                    .buttonStyle(.borderless)
                    .disabled(value == 0)
                    .accessibilityLabel("Минус один")

                    Text("\(value)/\(target)")
                        .font(.subheadline.weight(.bold).monospacedDigit())
                        .foregroundStyle(value >= target ? Theme.gold : .primary)
                        .frame(minWidth: 36)

                    Button { model.adjust(habit, by: 1) } label: {
                        Image(systemName: "plus.circle.fill").font(.title2)
                    }
                    .buttonStyle(.borderless)
                    .disabled(value >= 99)
                    .accessibilityLabel("Плюс один")
                }
            } else {
                Button { model.tap(habit) } label: {
                    StatusBadge(status: status, size: 40)
                }
                .buttonStyle(.borderless)
                .sensoryFeedback(.success, trigger: status == .done)
                .accessibilityLabel(status == .done ? "Снять отметку: \(habit.name)" : "Отметить выполненной: \(habit.name)")
            }
        }
        .padding(.vertical, 4)
    }
}
