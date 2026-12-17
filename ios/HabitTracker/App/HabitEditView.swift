import SwiftUI

/// Создание и редактирование привычки (те же поля, что на сайте).
struct HabitEditView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss

    let original: Habit?
    @State private var name: String
    @State private var note: String
    @State private var details: String
    @State private var type: HabitType
    @State private var target: Int
    @State private var category: String
    @State private var days: Set<Int>
    @State private var confirmDelete = false

    init(habit: Habit?) {
        original = habit
        _name = State(initialValue: habit?.name ?? "")
        _note = State(initialValue: habit?.note ?? "")
        _details = State(initialValue: habit?.details ?? "")
        _type = State(initialValue: habit?.type ?? .check)
        _target = State(initialValue: habit?.type == .counter ? (habit?.target ?? 3) : 3)
        _category = State(initialValue: habit?.category ?? "")
        _days = State(initialValue: Set(habit?.days ?? Array(0...6)))
    }

    private var trimmedName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Название", text: $name)
                    TextField("Заметка, например «20 раз»", text: $note)
                }
                Section("Тип") {
                    Picker("Тип", selection: $type) {
                        Text("Да / нет").tag(HabitType.check)
                        Text("Счётчик").tag(HabitType.counter)
                    }
                    .pickerStyle(.segmented)
                    if type == .counter {
                        Stepper("Раз в день: \(target)", value: $target, in: 1...99)
                    }
                }
                Section {
                    HStack(spacing: 6) {
                        ForEach(0..<7, id: \.self) { i in
                            let on = days.contains(i)
                            Button {
                                if on { days.remove(i) } else { days.insert(i) }
                            } label: {
                                Text(DateKey.shortWeekdays[i])
                                    .font(.caption.weight(.semibold))
                                    .frame(maxWidth: .infinity, minHeight: 34)
                                    .background(on ? Theme.accent.opacity(0.15) : Color.secondary.opacity(0.08),
                                                in: RoundedRectangle(cornerRadius: 9))
                                    .foregroundStyle(on ? Theme.accent : Color.secondary)
                            }
                            .buttonStyle(.borderless)
                            .accessibilityAddTraits(on ? .isSelected : [])
                        }
                    }
                } header: {
                    Text("Дни")
                } footer: {
                    Text("В дни вне графика привычка не считается пропущенной.")
                }
                Section("Дополнительно") {
                    TextField("Категория", text: $category)
                    TextField("Описание", text: $details, axis: .vertical).lineLimit(2...6)
                }
                if let original {
                    Section {
                        Button("Удалить привычку", role: .destructive) { confirmDelete = true }
                    }
                    .confirmationDialog("Удалить «\(original.name)» вместе с историей?", isPresented: $confirmDelete, titleVisibility: .visible) {
                        Button("Удалить", role: .destructive) {
                            model.delete(original)
                            dismiss()
                        }
                    }
                }
            }
            .navigationTitle(original == nil ? "Новая привычка" : "Привычка")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Отмена") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Сохранить", action: save).disabled(trimmedName.isEmpty || days.isEmpty)
                }
            }
        }
    }

    private func save() {
        var h = original ?? Habit(name: trimmedName)
        h.name = String(trimmedName.prefix(80))
        h.note = String(note.prefix(120))
        h.details = String(details.prefix(2000))
        h.type = type
        h.target = type == .counter ? target : 1
        h.category = String(category.trimmingCharacters(in: .whitespaces).prefix(40))
        h.days = days.sorted()
        model.save(h)
        dismiss()
    }
}
