import SwiftUI

/// Цвета в одном стиле с сайтом (web/css/style.css).
enum Theme {
    static let accent = Color(red: 0.184, green: 0.478, blue: 0.322)   // #2f7a52 — выполнено
    static let missed = Color(red: 0.851, green: 0.231, blue: 0.231)   // #d93b3b — не выполнено
    static let gold = Color(red: 0.725, green: 0.518, blue: 0.102)     // #b9841a — серии
    static let pendingFill = Color(red: 1.0, green: 0.969, blue: 0.878).opacity(0.25)
}

/// Значок статуса: зелёный с белой галочкой, красный с белым крестиком, рамка — «сегодня».
struct StatusBadge: View {
    let status: DayStatus
    var value: Int = 0
    var target: Int = 1
    var isCounter: Bool = false
    var size: CGFloat = 28

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: size * 0.3, style: .continuous)
        ZStack {
            switch status {
            case .done:
                shape.fill(Theme.accent)
                if isCounter && size >= 26 {
                    Text("\(value)").font(.system(size: size * 0.4, weight: .heavy)).foregroundStyle(.white)
                } else {
                    Image(systemName: "checkmark").font(.system(size: size * 0.5, weight: .heavy)).foregroundStyle(.white)
                }
            case .missed:
                shape.fill(Theme.missed)
                Image(systemName: "xmark").font(.system(size: size * 0.45, weight: .heavy)).foregroundStyle(.white)
            case .pending:
                shape.strokeBorder(Theme.accent, lineWidth: max(1.5, size * 0.07))
                if isCounter && value > 0 && size >= 26 {
                    Text("\(value)/\(target)").font(.system(size: size * 0.3, weight: .bold)).minimumScaleFactor(0.5)
                }
            case .off:
                shape.strokeBorder(Color.secondary.opacity(0.4), style: StrokeStyle(lineWidth: 1.2, dash: [3, 2]))
                Circle().fill(Color.secondary.opacity(0.6)).frame(width: size * 0.16, height: size * 0.16)
            case .before, .future:
                shape.strokeBorder(Color.secondary.opacity(0.2), lineWidth: 1.2)
            }
        }
        .frame(width: size, height: size)
        .accessibilityLabel(Text(Self.label(status)))
    }

    static func label(_ s: DayStatus) -> String {
        switch s {
        case .done: return "выполнено"
        case .missed: return "не выполнено"
        case .pending: return "ещё не отмечено"
        case .off: return "не по графику"
        case .before: return "до начала отслеживания"
        case .future: return "будущий день"
        }
    }
}
