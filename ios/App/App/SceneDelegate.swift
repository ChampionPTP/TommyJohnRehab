import UIKit
import Capacitor
import AVFoundation
import ActivityKit

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = ChampionBridgeViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}

/// The app's web view, plus the app's own plugins (ones that are not npm packages).
class ChampionBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(TimerSoundPlugin())
        bridge?.registerPluginInstance(RestActivityPlugin())
    }
}

/// Timer sounds played by the app itself rather than by the web page.
///
/// Anthony, Dec 3, 2026: "I used the timer this morning with headphones in and
/// couldn't hear the timer. I shouldn't have to do anything different, the
/// timer should automatically have sound."
///
/// A web page can only mix with the athlete's music in a mode that goes quiet
/// with the ringer on silent, and its other mode pauses the music. Played from
/// here, the sound is heard on silent, over music and in headphones, and the
/// music keeps playing. With `duck` the music is lowered while the sound plays
/// and comes back when it ends.
///
/// The page sends the notes (js/components/timer-sound.js), so each sound is
/// defined once: `play({ notes: [{ f, at, len, vol }], duck })`, `stop()`.
@objc(TimerSoundPlugin)
public class TimerSoundPlugin: CAPPlugin, CAPBridgedPlugin, AVAudioPlayerDelegate {
    public let identifier = "TimerSoundPlugin"
    public let jsName = "TimerSound"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "play", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "schedule", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise)
    ]

    private var players: [AVAudioPlayer] = []

    /// One sound of a run set for later (`schedule`). Main thread only.
    private final class Cue {
        let run: String
        let due: Date
        let notes: [[String: Any]]
        let duck: Bool
        var player: AVAudioPlayer?
        /// When `player` starts, on the audio device's clock.
        var startsAt: TimeInterval = 0
        init(run: String, due: Date, notes: [[String: Any]], duck: Bool) {
            self.run = run
            self.due = due
            self.notes = notes
            self.duck = duck
        }
    }
    /// Sounds set for later that have not finished yet.
    private var cues: [Cue] = []
    /// True while the athlete's music is lowered for a chime.
    private var ducked = false

    /// A sound is handed to the audio device this long before its moment.
    static let lookAhead: TimeInterval = 30
    static let feedEvery: TimeInterval = 10
    /// A sound that has not started this long after its moment is played by hand.
    static let rescueAfter: TimeInterval = 0.25
    /// A sound this late is dropped: a beep long after its moment says the wrong thing.
    static let tooLate: TimeInterval = 3
    /// The music is lowered this long before a chime that asks for it.
    static let lowerBefore: TimeInterval = 0.4

    /// Read loosely: a sound that fails to parse must not fail silently.
    static func notesFrom(_ items: [Any]?) -> [[String: Any]] {
        return (items ?? []).compactMap { item in
            if let object = item as? JSObject { return object }
            if let dictionary = item as? NSDictionary { return dictionary as? [String: Any] }
            return nil
        }
    }

    @objc func play(_ call: CAPPluginCall) {
        let notes = TimerSoundPlugin.notesFrom(call.getArray("notes"))
        let duck = call.getBool("duck") ?? false
        if notes.isEmpty {
            call.reject("notes is required")
            return
        }
        DispatchQueue.main.async {
            do {
                try self.playNow(notes, duck: duck)
                call.resolve()
            } catch {
                call.reject("Could not play the timer sound: \(error.localizedDescription)")
            }
        }
    }

    /// Plays one sound now. Main thread only.
    private func playNow(_ notes: [[String: Any]], duck: Bool) throws {
        let data = TimerSoundPlugin.render(notes)
        let session = AVAudioSession.sharedInstance()
        let options: AVAudioSession.CategoryOptions = duck ? [.mixWithOthers, .duckOthers] : [.mixWithOthers]
        try session.setCategory(.playback, mode: .default, options: options)
        try session.setActive(true)
        if duck { ducked = true }
        let player = try AVAudioPlayer(data: data, fileTypeHint: AVFileType.wav.rawValue)
        player.delegate = self
        players.append(player)
        player.play()
    }

    /// Sounds set for later, played by the app even when another app is in
    /// front or the phone is locked (Anthony, Dec 5 2026: "all im asking for is
    /// the chime to be played when the timer is done ... if im in another app,
    /// answering a text for example, having the audio cue may bring me back to
    /// the workout immediately").
    ///
    /// `schedule({ id, cues: [{ at, notes, duck }] })`: `at` is seconds from
    /// now. Scheduling the same id again replaces it; `cancel({ id })` drops
    /// what has not played yet. The app stays awake only until the last cue
    /// has played (BackgroundClock).
    ///
    /// On time (Dec 8 2026). Anthony, Dec 7, build 178: the 3, 2, 1 came as
    /// "one beep at about 2s, then the finish chime"; Dec 8, a tester on bike
    /// intervals: "the beep keep coming 5s later every interval", no music on.
    /// Each sound used to be started by a timer on the app's main thread, and
    /// after every beep the audio was switched off and on again (`unduck`),
    /// right when the next beep was due. Now each sound is handed to the audio
    /// device ahead of time with its exact start time (`play(atTime:)`), so a
    /// busy or paused main thread cannot make it late, and the audio is only
    /// switched when music was actually lowered. The timers that remain do not
    /// set the timing: they top up the next sounds (`feed`), lower the music
    /// for a chime, and play by hand any sound that did not start (`rescue`).
    @objc func schedule(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? UUID().uuidString
        let items: [[String: Any]] = TimerSoundPlugin.notesFrom(call.getArray("cues"))
        DispatchQueue.main.async {
            let key = "sound:" + id
            BackgroundClock.shared.cancel(key)
            self.drop(run: id)
            let now = Date()
            var count = 0
            for item in items {
                let notes = TimerSoundPlugin.notesFrom(item["notes"] as? [Any])
                if notes.isEmpty { continue }
                let at = TimerSoundPlugin.number(item["at"]) ?? 0
                let duck = (item["duck"] as? Bool) ?? false
                let cue = Cue(run: id, due: now.addingTimeInterval(max(0, at)), notes: notes, duck: duck)
                self.cues.append(cue)
                if duck {
                    BackgroundClock.shared.schedule(key, at: cue.due.addingTimeInterval(-TimerSoundPlugin.lowerBefore)) { [weak self] in
                        self?.lowerMusic()
                    }
                }
                BackgroundClock.shared.schedule(key, at: cue.due.addingTimeInterval(TimerSoundPlugin.rescueAfter)) { [weak self, weak cue] in
                    self?.rescue(cue)
                }
                count += 1
            }
            self.feed()
            call.resolve(["scheduled": count])
        }
    }

    /// Hands every sound due in the next `lookAhead` seconds to the audio
    /// device, each with its start time on the device's own clock. Runs again
    /// every `feedEvery` seconds while sounds further off are waiting; being a
    /// few seconds late here changes nothing, the sounds are already placed.
    private func feed() {
        BackgroundClock.shared.cancel("sound-feed")
        let now = Date()
        var waiting = false
        for cue in cues where cue.player == nil {
            let wait = cue.due.timeIntervalSince(now)
            if wait > TimerSoundPlugin.lookAhead { waiting = true; continue }
            if wait < -TimerSoundPlugin.tooLate { continue }   // dropped by its rescue
            guard let player = try? AVAudioPlayer(data: TimerSoundPlugin.render(cue.notes), fileTypeHint: AVFileType.wav.rawValue) else { continue }
            player.delegate = self
            player.prepareToPlay()
            let startsAt = player.deviceCurrentTime + max(0, wait)
            let started = wait > 0.02 ? player.play(atTime: startsAt) : player.play()
            if started {
                cue.player = player
                cue.startsAt = startsAt
            }
        }
        if waiting {
            BackgroundClock.shared.schedule("sound-feed", at: now.addingTimeInterval(TimerSoundPlugin.feedEvery)) { [weak self] in
                self?.feed()
            }
        }
    }

    /// True once the cue's sound is actually coming out.
    private func isSounding(_ cue: Cue) -> Bool {
        guard let player = cue.player else { return false }
        return player.isPlaying && player.deviceCurrentTime >= cue.startsAt
    }

    /// Runs a moment after a sound's time. If the sound did not start (a phone
    /// call took the audio, the device clock stood still), it is played by
    /// hand, so a sound is never simply missing. Does nothing for a sound that
    /// played, or was cancelled.
    private func rescue(_ cue: Cue?) {
        guard let cue = cue, let index = cues.firstIndex(where: { $0 === cue }) else { return }
        if isSounding(cue) { return }
        cue.player?.delegate = nil
        cue.player?.stop()
        cues.remove(at: index)
        let late = Date().timeIntervalSince(cue.due)
        if late > TimerSoundPlugin.tooLate {
            NSLog("[TimerSound] dropped a sound that was %.1fs late", late)
            return
        }
        NSLog("[TimerSound] a sound had not started %.2fs after its time; played by hand", late)
        try? playNow(cue.notes, duck: cue.duck)
    }

    /// Lowers the athlete's music just before a chime that asks for it.
    private func lowerMusic() {
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .default, options: [.mixWithOthers, .duckOthers])
        try? session.setActive(true)
        ducked = true
    }

    /// Drops a run's sounds, placed or not.
    private func drop(run: String) {
        for cue in cues where cue.run == run {
            cue.player?.delegate = nil
            cue.player?.stop()
        }
        cues.removeAll { $0.run == run }
    }

    /// Sounds that were placed but have not started are placed again (the
    /// audio was just switched off and on, which drops them).
    private func rearm() {
        for cue in cues where cue.player != nil && !isSounding(cue) {
            cue.player?.delegate = nil
            cue.player?.stop()
            cue.player = nil
        }
        feed()
    }

    @objc func cancel(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        DispatchQueue.main.async {
            BackgroundClock.shared.cancel("sound:" + id)
            self.drop(run: id)
            call.resolve()
        }
    }

    /// Cuts short whatever is sounding. Sounds still to come stay (`cancel`).
    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.players.forEach { $0.stop() }
            self.players.removeAll()
            let sounding = self.cues.filter { self.isSounding($0) }
            sounding.forEach { $0.player?.delegate = nil; $0.player?.stop() }
            self.cues.removeAll { cue in sounding.contains { $0 === cue } }
            self.release()
            call.resolve()
        }
    }

    public func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        DispatchQueue.main.async {
            self.players.removeAll { $0 === player }
            self.cues.removeAll { $0.player === player }
            if self.players.isEmpty && !self.cues.contains(where: { self.isSounding($0) }) { self.release() }
        }
    }

    /// Hand the audio back, so music that was lowered comes back up. While a
    /// timer is still counting the app keeps its audio (BackgroundClock), so it
    /// only lets go of the lowering, and only if the music was lowered: a beep
    /// that did not lower it leaves the audio alone, so the next beep is not
    /// held up (Dec 8 2026).
    private func release() {
        if ducked {
            ducked = false
            if BackgroundClock.shared.isRunning {
                BackgroundClock.shared.unduck()
                rearm()
                return
            }
        }
        if BackgroundClock.shared.isRunning { return }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    static func number(_ value: Any?) -> Double? {
        return (value as? NSNumber)?.doubleValue
    }

    /// The notes as a mono 16-bit WAV: sine tones with a quick attack and a fade.
    static func render(_ notes: [[String: Any]]) -> Data {
        let rate = 44100.0
        var parsed: [(f: Double, at: Double, len: Double, vol: Double)] = []
        var end = 0.0
        for note in notes {
            guard let f = number(note["f"]), let len = number(note["len"]), f > 0, len > 0 else { continue }
            let at = max(0.0, number(note["at"]) ?? 0.0)
            let vol = min(1.0, max(0.0, number(note["vol"]) ?? 0.5))
            parsed.append((f: f, at: at, len: len, vol: vol))
            end = max(end, at + len)
        }
        let count = max(1, Int(min(end + 0.05, 30.0) * rate))
        var samples = [Float](repeating: 0, count: count)
        let attack = max(1, Int(0.012 * rate))
        for note in parsed {
            let start = Int(note.at * rate)
            let length = Int(note.len * rate)
            if length <= 0 { continue }
            for i in 0..<length {
                let index = start + i
                if index >= count { break }
                let t = Double(i) / rate
                let envelope = i < attack
                    ? Double(i) / Double(attack)
                    : exp(-5.0 * Double(i - attack) / Double(max(1, length - attack)))
                samples[index] += Float(sin(2.0 * Double.pi * note.f * t) * envelope * note.vol)
            }
        }

        let byteCount = count * 2
        var data = Data(capacity: 44 + byteCount)
        func append32(_ value: UInt32) {
            var little = value.littleEndian
            withUnsafeBytes(of: &little) { data.append(contentsOf: $0) }
        }
        func append16(_ value: UInt16) {
            var little = value.littleEndian
            withUnsafeBytes(of: &little) { data.append(contentsOf: $0) }
        }
        data.append(contentsOf: Array("RIFF".utf8))
        append32(UInt32(36 + byteCount))
        data.append(contentsOf: Array("WAVE".utf8))
        data.append(contentsOf: Array("fmt ".utf8))
        append32(16)            // size of this block
        append16(1)             // PCM
        append16(1)             // mono
        append32(44100)         // sample rate
        append32(88200)         // bytes per second
        append16(2)             // bytes per sample
        append16(16)            // bits per sample
        data.append(contentsOf: Array("data".utf8))
        append32(UInt32(byteCount))
        for sample in samples {
            let clipped = max(-1.0, min(1.0, sample))
            append16(UInt16(bitPattern: Int16(clipped * 32767.0)))
        }
        return data
    }
}

/// Runs timer work at a set time, also while another app is in front or the
/// phone is locked (Dec 5 2026).
///
/// iPhone pauses an app soon after it leaves the screen. An app that is
/// playing sound is kept running (UIBackgroundModes: audio in Info.plist), so
/// while any timer job is waiting the clock plays a silent sound, mixed with
/// the athlete's music. When the last job has run it stops, and the app is
/// paused as usual. Nothing runs when no timer is counting.
///
/// Main thread only.
final class BackgroundClock {
    static let shared = BackgroundClock()

    private var jobs: [String: [UUID: DispatchWorkItem]] = [:]
    private var keepAlive: AVAudioPlayer?

    var isRunning: Bool { keepAlive != nil }

    /// Runs `block` at `date` (now, if it is already past). Jobs share a key so
    /// they can be cancelled together.
    func schedule(_ key: String, at date: Date, _ block: @escaping () -> Void) {
        let id = UUID()
        let item = DispatchWorkItem { [weak self] in
            block()
            self?.jobs[key]?[id] = nil
            if self?.jobs[key]?.isEmpty == true { self?.jobs[key] = nil }
            self?.stopWhenIdle()
        }
        jobs[key, default: [:]][id] = item
        DispatchQueue.main.asyncAfter(wallDeadline: .now() + max(0, date.timeIntervalSinceNow), execute: item)
        startKeepAlive()
    }

    func cancel(_ key: String) {
        jobs[key]?.values.forEach { $0.cancel() }
        jobs[key] = nil
        stopWhenIdle()
    }

    /// Music lowered for a chime comes back up, without letting the app sleep.
    func unduck() {
        let session = AVAudioSession.sharedInstance()
        keepAlive?.pause()
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
        try? session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
        try? session.setActive(true)
        keepAlive?.play()
    }

    private func startKeepAlive() {
        guard keepAlive == nil else { return }
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
            try session.setActive(true)
            let player = try AVAudioPlayer(data: BackgroundClock.silence(), fileTypeHint: AVFileType.wav.rawValue)
            player.numberOfLoops = -1
            player.volume = 0
            player.play()
            keepAlive = player
        } catch {
            keepAlive = nil
        }
    }

    /// A few seconds after the last job, so its sound can finish.
    private func stopWhenIdle() {
        guard jobs.isEmpty, keepAlive != nil else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in
            guard let self = self, self.jobs.isEmpty, let player = self.keepAlive else { return }
            player.stop()
            self.keepAlive = nil
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    /// One second of silence as a WAV file.
    private static func silence() -> Data {
        let rate = 8000
        var data = Data()
        func append32(_ value: UInt32) { var v = value.littleEndian; data.append(Data(bytes: &v, count: 4)) }
        func append16(_ value: UInt16) { var v = value.littleEndian; data.append(Data(bytes: &v, count: 2)) }
        let bytes = rate * 2
        data.append(contentsOf: Array("RIFF".utf8)); append32(UInt32(36 + bytes))
        data.append(contentsOf: Array("WAVE".utf8))
        data.append(contentsOf: Array("fmt ".utf8)); append32(16); append16(1); append16(1)
        append32(UInt32(rate)); append32(UInt32(rate * 2)); append16(2); append16(16)
        data.append(contentsOf: Array("data".utf8)); append32(UInt32(bytes))
        data.append(Data(count: bytes))
        return data
    }
}

// The rest timer on the lock screen and in the Dynamic Island (a Live Activity).
// The same type is declared in RestTimerWidget/RestTimerWidget.swift, which
// draws it. Keep the two in step: the app and the widget exchange it by name
// and by field.
@available(iOS 16.1, *)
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

/// Starts, moves and ends the lock screen rest timer.
///
/// `start({ endsAt, total, next })`: endsAt is when the rest ends (ms since
/// 1970), total its length in seconds, next the line under "Rest". Called
/// again for the same rest (+15s) or the next one, it updates the timer that
/// is already showing. `end()` takes it off the lock screen.
///
/// The system draws the countdown from the end time, so it keeps counting
/// with the app asleep, and it turns to "Rest is up" at that time. Needs iOS
/// 16.2; on anything older both calls do nothing.
@objc(RestActivityPlugin)
public class RestActivityPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "RestActivityPlugin"
    public let jsName = "RestActivity"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "end", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "schedule", returnType: CAPPluginReturnPromise)
    ]

    /// An interval timer on the lock screen and in the Dynamic Island (Mike,
    /// Dec 4 2026; Anthony, Dec 5: "it would be great if the timer for
    /// intervals could be in dynamic island and the lock screen").
    ///
    /// `schedule({ phases: [{ startsAt, endsAt, title, short, next }], doneTitle, doneShort, endAfter })`,
    /// times in ms since 1970. The first phase shows now (an activity can only
    /// be started while the app is on screen); each later one replaces it at
    /// its start time, also with the phone locked (BackgroundClock). After the
    /// last phase it shows doneTitle, and comes off `endAfter` seconds later.
    @objc func schedule(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else {
            call.resolve(["started": false, "reason": "needs iOS 16.2"])
            return
        }
        if !ActivityAuthorizationInfo().areActivitiesEnabled {
            call.resolve(["started": false, "reason": "Live Activities are switched off"])
            return
        }
        let doneTitle = call.getString("doneTitle", "DONE")
        let doneShort = call.getString("doneShort", "Done")
        let endAfter = call.getDouble("endAfter", 20)
        let phases: [RestTimerAttributes.ContentState] = TimerSoundPlugin.notesFrom(call.getArray("phases")).compactMap { p in
            guard let start = TimerSoundPlugin.number(p["startsAt"]), let end = TimerSoundPlugin.number(p["endsAt"]), end > start else { return nil }
            return RestTimerAttributes.ContentState(
                startedAt: Date(timeIntervalSince1970: start / 1000.0), endsAt: Date(timeIntervalSince1970: end / 1000.0),
                next: (p["next"] as? String) ?? "", title: p["title"] as? String, short: p["short"] as? String,
                doneTitle: doneTitle, doneShort: doneShort)
        }
        guard let last = phases.last else {
            call.reject("phases is required")
            return
        }
        DispatchQueue.main.async {
            BackgroundClock.shared.cancel("activity")
            let now = Date()
            let first = phases.first(where: { $0.endsAt > now }) ?? last
            Task {
                let content = ActivityContent(state: first, staleDate: first.endsAt)
                if let current = Activity<RestTimerAttributes>.activities.first {
                    await current.update(content)
                } else {
                    do {
                        _ = try Activity<RestTimerAttributes>.request(attributes: RestTimerAttributes(), content: content, pushType: nil)
                    } catch {
                        call.resolve(["started": false, "reason": error.localizedDescription])
                        return
                    }
                }
                call.resolve(["started": true])
            }
            for phase in phases where phase.startedAt > now {
                BackgroundClock.shared.schedule("activity", at: phase.startedAt) {
                    Task {
                        for activity in Activity<RestTimerAttributes>.activities {
                            await activity.update(ActivityContent(state: phase, staleDate: phase.endsAt))
                        }
                    }
                }
            }
            BackgroundClock.shared.schedule("activity", at: last.endsAt.addingTimeInterval(max(0, endAfter))) {
                Task {
                    for activity in Activity<RestTimerAttributes>.activities {
                        await activity.end(nil, dismissalPolicy: .immediate)
                    }
                }
            }
        }
    }

    @objc func start(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else {
            call.resolve(["started": false, "reason": "needs iOS 16.2"])
            return
        }
        let endsAtMs = call.getDouble("endsAt", 0)
        let total = call.getDouble("total", 0)
        let next = call.getString("next", "")
        if endsAtMs <= 0 {
            call.reject("endsAt is required")
            return
        }
        if !ActivityAuthorizationInfo().areActivitiesEnabled {
            call.resolve(["started": false, "reason": "Live Activities are switched off"])
            return
        }
        let endsAt = Date(timeIntervalSince1970: endsAtMs / 1000.0)
        let startedAt = total > 0 ? endsAt.addingTimeInterval(-total) : Date()
        let state = RestTimerAttributes.ContentState(startedAt: min(startedAt, endsAt), endsAt: endsAt, next: next)
        let content = ActivityContent(state: state, staleDate: endsAt)
        Task {
            if let current = Activity<RestTimerAttributes>.activities.first {
                await current.update(content)
                call.resolve(["started": true])
                return
            }
            do {
                _ = try Activity<RestTimerAttributes>.request(attributes: RestTimerAttributes(), content: content, pushType: nil)
                call.resolve(["started": true])
            } catch {
                call.resolve(["started": false, "reason": error.localizedDescription])
            }
        }
    }

    @objc func end(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else {
            call.resolve()
            return
        }
        DispatchQueue.main.async { BackgroundClock.shared.cancel("activity") }
        Task {
            for activity in Activity<RestTimerAttributes>.activities {
                await activity.end(nil, dismissalPolicy: .immediate)
            }
            call.resolve()
        }
    }
}

