// The rest timer on the lock screen and in the Dynamic Island (a Live Activity).
//
// Anthony, Dec 3, 2026, from a beta tester: "Would be cool if I could see the
// rest timer in between sets on my lock screen so I don't need the phone
// unlocked." The app starts and ends it (RestActivityPlugin in
// App/SceneDelegate.swift); this file only draws it.
//
// The countdown is drawn by the system from the end time, so it keeps counting
// while the app is asleep. The activity goes "stale" at the end time, and the
// system redraws it then: that is when it turns to "Rest is up".

import ActivityKit
import WidgetKit
import SwiftUI

// The same type is declared in App/SceneDelegate.swift. Keep the two in step:
// the app and this extension exchange it by name and by field.
struct RestTimerAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        var startedAt: Date
        var endsAt: Date
        var next: String
        // An interval timer (Dec 5 2026) names its phase instead of "Rest":
        // title "HARD · ROUND 3 OF 8", short "Hard", doneTitle "DONE",
        // doneShort "Done". Nil for a rest.
        var title: String? = nil
        var short: String? = nil
        var doneTitle: String? = nil
        var doneShort: String? = nil
    }
}

@main
struct RestTimerWidgetBundle: WidgetBundle {
    var body: some Widget {
        RestTimerLiveActivity()
    }
}

struct RestTimerLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: RestTimerAttributes.self) { context in
            RestTimerLockScreenView(state: context.state, isStale: context.isStale)
                .activityBackgroundTint(Color.black.opacity(0.82))
                .activitySystemActionForegroundColor(Color.white)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Label(context.state.short ?? "Rest", systemImage: "timer")
                        .font(.caption)
                        .foregroundColor(.secondary)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    RestCountdown(state: context.state, isStale: context.isStale)
                        .font(.title2.weight(.bold))
                        .frame(maxWidth: 80, alignment: .trailing)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(context.state.next.isEmpty ? "Next set" : context.state.next)
                        .font(.subheadline)
                        .lineLimit(1)
                }
            } compactLeading: {
                Image(systemName: "timer")
                    .foregroundColor(.red)
            } compactTrailing: {
                RestCountdown(state: context.state, isStale: context.isStale)
                    .frame(maxWidth: 44, alignment: .trailing)
            } minimal: {
                Image(systemName: "timer")
                    .foregroundColor(.red)
            }
        }
    }
}

/// True once the rest is over.
private func restIsUp(_ state: RestTimerAttributes.ContentState, _ isStale: Bool) -> Bool {
    return isStale || state.endsAt <= Date()
}

/// A valid range for the system's timer views (the start is never after the end).
private func restRange(_ state: RestTimerAttributes.ContentState) -> ClosedRange<Date> {
    return min(state.startedAt, state.endsAt)...state.endsAt
}

/// "1:23" counting down, then "Go".
struct RestCountdown: View {
    let state: RestTimerAttributes.ContentState
    let isStale: Bool

    var body: some View {
        if restIsUp(state, isStale) {
            Text(state.doneShort ?? "Go")
        } else {
            Text(timerInterval: restRange(state), countsDown: true)
                .monospacedDigit()
                .multilineTextAlignment(.trailing)
        }
    }
}

struct RestTimerLockScreenView: View {
    let state: RestTimerAttributes.ContentState
    let isStale: Bool

    var body: some View {
        let done = restIsUp(state, isStale)
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(done ? (state.doneTitle ?? "REST IS UP") : (state.title ?? "REST"))
                        .font(.caption.weight(.semibold))
                        .foregroundColor(done ? Color.green : Color.white.opacity(0.7))
                    Text(state.next.isEmpty ? "Next set" : state.next)
                        .font(.headline)
                        .foregroundColor(.white)
                        .lineLimit(1)
                }
                Spacer(minLength: 12)
                RestCountdown(state: state, isStale: isStale)
                    .font(.system(size: 34, weight: .bold, design: .rounded))
                    .foregroundColor(.white)
                    .frame(maxWidth: 110, alignment: .trailing)
            }
            if !done {
                ProgressView(timerInterval: restRange(state), countsDown: true, label: { EmptyView() }, currentValueLabel: { EmptyView() })
                    .tint(.red)
            }
        }
        .padding(16)
    }
}
