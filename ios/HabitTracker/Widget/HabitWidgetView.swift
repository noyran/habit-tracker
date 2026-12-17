import SwiftUI
import WidgetKit
import AppIntents

struct HabitWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: HabitEntry

    var body: some View {
        switch family {
        case .accessoryCircular: CircularView(entry: entry)
        case .accessoryRectangular: RectangularView(entry: entry)
        case .systemSmall: ListView(entry: entry, limit: 3, showWeek: false, compact: true)
        case .systemLarge: ListView(entry: entry, limit: 8, showWeek: true, compact: false)
        default: ListView(entry: entry, limit: 4, showWeek: true, compact: false)
        }
    }
}

/// Кнопка-значок: отмечает привычку прямо из виджета (App Intent, iOS 17+).
private struct ToggleButton: View {
    let item: WidgetHabit
    let size: CGFloat

    var body: some View {
        Button(intent: ToggleHabitIntent(habitID: item.id)) {
            StatusBadge(status: item.status, value: item.value, target: item.target, isCounter: item.isCounter, size: size)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text("\(item.name): \(StatusBadge.label(item.status))"))
    }
}

private struct Header: View {
    let entry: HabitEntry
    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text("Сегодня").font(.headline)
            Spacer(minLength: 4)
            if entry.total > 0 {
                Text("\(entry.done)/\(entry.total)")
                    .font(.subheadline.weight(.semibold).monospacedDigit())
                    .foregroundStyle(entry.done == entry.total ? Theme.accent : Color.secondary)
            }
        }
    }
}

private struct ListView: View {
    let entry: HabitEntry
    let limit: Int
    let showWeek: Bool
    let compact: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: compact ? 6 : 7) {
            Header(entry: entry)
            if entry.items.isEmpty {
                Spacer(minLength: 0)
                Text(entry.configured ? "Нет привычек. Добавь их в приложении или на сайте." : "Открой приложение, чтобы добавить привычки.")
                    .font(.caption).foregroundStyle(.secondary)
                Spacer(minLength: 0)
            } else {
                ForEach(entry.items.prefix(limit)) { item in
                    HStack(spacing: 8) {
                        ToggleButton(item: item, size: compact ? 22 : 26)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(item.name)
                                .font(compact ? .caption.weight(.semibold) : .subheadline.weight(.semibold))
                                .lineLimit(1)
                                .foregroundStyle(item.status == .off ? .secondary : .primary)
                            if !compact && item.streak > 0 {
                                Text("🔥 \(item.streak)").font(.caption2.weight(.bold)).foregroundStyle(Theme.gold)
                            }
                        }
                        Spacer(minLength: 4)
                        if showWeek {
                            HStack(spacing: 3) {
                                ForEach(Array(item.week.enumerated()), id: \.offset) { _, st in
                                    StatusBadge(status: st, size: 13)
                                }
                            }
                        }
                    }
                }
                if entry.items.count > limit {
                    Text("и ещё \(entry.items.count - limit)").font(.caption2).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
            }
        }
    }
}

private struct RectangularView: View {
    let entry: HabitEntry
    var body: some View {
        let pending = entry.items.filter { $0.status == .pending }.map(\.name)
        VStack(alignment: .leading, spacing: 1) {
            Text("Привычки \(entry.done)/\(entry.total)").font(.headline).widgetAccentable()
            Text(pending.isEmpty ? (entry.total > 0 ? "Всё выполнено ✓" : "На сегодня ничего") : pending.joined(separator: ", "))
                .font(.caption)
                .lineLimit(2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct CircularView: View {
    let entry: HabitEntry
    var body: some View {
        Gauge(value: Double(entry.done), in: 0...Double(max(entry.total, 1))) {
            Image(systemName: "checkmark")
        } currentValueLabel: {
            Text("\(entry.done)/\(entry.total)").font(.caption.monospacedDigit())
        }
        .gaugeStyle(.accessoryCircularCapacity)
    }
}

#Preview(as: .systemMedium) {
    HabitWidget()
} timeline: {
    HabitEntry.sample
}
