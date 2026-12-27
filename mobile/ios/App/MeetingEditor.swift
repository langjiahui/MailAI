import SwiftUI
import EventKitUI
import MailAICore

/// The system editor controls calendar choice and save. The app never requests
/// read access, lists personal calendars or adds attendees from a message.
struct MeetingEditor: UIViewControllerRepresentable {
    let title: String
    let start: Date
    @Environment(\.dismiss) private var dismiss

    final class Coordinator: NSObject, EKEventEditViewDelegate {
        let finish: () -> Void
        let events = EKEventStore()
        init(finish: @escaping () -> Void) { self.finish = finish }
        func eventEditViewController(_ controller: EKEventEditViewController, didCompleteWith action: EKEventEditViewAction) { finish() }
    }
    func makeCoordinator() -> Coordinator { Coordinator { dismiss() } }
    func makeUIViewController(context: Context) -> EKEventEditViewController {
        let controller = EKEventEditViewController()
        let store = context.coordinator.events
        let event = EKEvent(eventStore: store)
        event.title = String(title.prefix(256))
        event.startDate = start
        event.endDate = start.addingTimeInterval(1800)
        controller.eventStore = store
        controller.event = event
        controller.editViewDelegate = context.coordinator
        return controller
    }
    func updateUIViewController(_ controller: EKEventEditViewController, context: Context) {}
}
