// TalkPilotAudio: echo-cancelled microphone capture and speaker playback for talk-pilot.
//
// stdin  framed commands: [type: UInt8][length: UInt32 little-endian][payload]
//        "A" plays the payload (raw PCM16, 24 kHz, mono), "F" drops queued playback, "Q" quits,
//        "S" updates the menu bar item from a JSON payload (muted, speaking, reading, canResume, voice).
// stdout raw PCM16, 24 kHz, mono microphone audio. With echo cancellation on, the audio this
//        helper plays is removed from the microphone signal.
// stderr one JSON object per line: ready, speech_start, speech_stop, barge_in,
//        playback_start, playback_idle, error, restart_needed, and menu ({"action": ...}) for clicks
//        on the menu bar item.
// --no-mic plays audio only and never opens the microphone.
// --status-item shows a menu bar item while the helper runs: mute, stop speaking, continue
//        reading, change voice, end conversation.

import AppKit
import AVFoundation
import Foundation

signal(SIGPIPE, SIG_IGN)

struct Options {
    var microphone = true
    var echoCancellation = true
    var bargeIn = true
    var bargeInDb: Float = -38
    var statusItem = false
}

func parseOptions() -> Options {
    var options = Options()
    var args = CommandLine.arguments.dropFirst().makeIterator()
    while let arg = args.next() {
        switch arg {
        case "--no-aec": options.echoCancellation = false
        case "--no-mic":
            options.microphone = false
            options.echoCancellation = false
        case "--no-barge-in": options.bargeIn = false
        case "--status-item": options.statusItem = true
        case "--barge-in-db":
            if let value = args.next(), let db = Float(value) { options.bargeInDb = db }
        default: break
        }
    }
    return options
}

let stderrLock = NSLock()
func emit(_ fields: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: fields) else { return }
    stderrLock.lock()
    defer { stderrLock.unlock() }
    FileHandle.standardError.write(data)
    FileHandle.standardError.write("\n".data(using: .utf8)!)
}

func fail(_ message: String, code: Int32) -> Never {
    emit(["event": "error", "message": message])
    exit(code)
}

func writeAll(_ fd: Int32, _ pointer: UnsafeRawPointer, _ count: Int) -> Bool {
    var offset = 0
    while offset < count {
        let written = write(fd, pointer + offset, count - offset)
        if written <= 0 { return false }
        offset += written
    }
    return true
}

struct VoiceActivity {
    let thresholdDb: Float
    var above = 0
    var below = 0
    var speaking = false

    enum Change { case started(Float), stopped }

    mutating func step(db: Float) -> Change? {
        if db > thresholdDb {
            above += 1
            below = 0
        } else {
            below += 1
            above = max(0, above - 1)
        }
        if !speaking && above >= 4 {
            speaking = true
            return .started(db)
        }
        if speaking && below >= 25 {
            speaking = false
            above = 0
            return .stopped
        }
        return nil
    }
}

final class Playback {
    let player = AVAudioPlayerNode()
    let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 24000, channels: 1, interleaved: false)!
    let queue = DispatchQueue(label: "talk-pilot.playback")
    private var pending = 0
    private var generation = 0

    var isPlaying: Bool { queue.sync { pending > 0 } }

    func enqueue(_ payload: Data) {
        let frames = payload.count / 2
        guard frames > 0, let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)) else { return }
        buffer.frameLength = AVAudioFrameCount(frames)
        let destination = buffer.floatChannelData![0]
        payload.withUnsafeBytes { raw in
            for index in 0..<frames {
                let sample = Int16(littleEndian: raw.loadUnaligned(fromByteOffset: index * 2, as: Int16.self))
                destination[index] = Float(sample) / 32768
            }
        }
        queue.async {
            let scheduledGeneration = self.generation
            if self.pending == 0 { emit(["event": "playback_start"]) }
            self.pending += 1
            // .dataPlayedBack fires after the audio is heard; the default fires when the data is consumed.
            self.player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { _ in
                self.queue.async {
                    guard scheduledGeneration == self.generation, self.pending > 0 else { return }
                    self.pending -= 1
                    if self.pending == 0 { emit(["event": "playback_idle"]) }
                }
            }
            if !self.player.isPlaying { self.player.play() }
        }
    }

    func flush() {
        queue.async {
            let wasPlaying = self.pending > 0
            self.generation += 1
            self.pending = 0
            self.player.stop()
            self.player.play()
            if wasPlaying { emit(["event": "playback_idle", "flushed": true]) }
        }
    }
}


// Set from the menu state: while muted, talking doesn't cut playback.
var micMuted = false

/**
 * The template icon: a scope screen with two mirrored traces crossing on the center line, like the
 * brand mark. The traces scroll while GPT-Live speaks (`phase` advances), and a slash crosses the
 * icon while the microphone is muted.
 */
func statusIcon(phase: CGFloat, muted: Bool) -> NSImage {
    let image = NSImage(size: NSSize(width: 18, height: 18), flipped: false) { _ in
        guard let context = NSGraphicsContext.current?.cgContext else { return false }
        NSColor.black.set()
        let screen = NSBezierPath(roundedRect: NSRect(x: 1.5, y: 3, width: 15, height: 12), xRadius: 3.2, yRadius: 3.2)
        screen.lineWidth = 1.3
        screen.stroke()
        let traces = NSBezierPath()
        let left: CGFloat = 3.6, width: CGFloat = 10.8, mid: CGFloat = 9, swing: CGFloat = 3.4, samples = 40
        for sign: CGFloat in [1, -1] {
            for step in 0...samples {
                let t = CGFloat(step) / CGFloat(samples)
                let point = NSPoint(x: left + width * t, y: mid + sign * swing * sin(3 * .pi * t - phase))
                if step == 0 { traces.move(to: point) } else { traces.line(to: point) }
            }
        }
        traces.lineWidth = 1.2
        traces.lineCapStyle = .round
        traces.lineJoinStyle = .round
        traces.stroke()
        if muted {
            let slash = NSBezierPath()
            slash.move(to: NSPoint(x: 2, y: 16.5))
            slash.line(to: NSPoint(x: 16, y: 1.5))
            slash.lineCapStyle = .round
            context.setBlendMode(.destinationOut)
            slash.lineWidth = 4
            slash.stroke()
            context.setBlendMode(.normal)
            slash.lineWidth = 1.5
            slash.stroke()
        }
        return true
    }
    image.isTemplate = true
    return image
}

final class StatusMenu: NSObject {
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    let header = NSMenuItem(title: "talk-pilot", action: nil, keyEquivalent: "")
    let mute = NSMenuItem(title: "Mute microphone", action: #selector(muteClicked), keyEquivalent: "")
    let stopSpeaking = NSMenuItem(title: "Stop speaking", action: #selector(stopSpeakingClicked), keyEquivalent: "")
    let resume = NSMenuItem(title: "Continue reading", action: #selector(resumeClicked), keyEquivalent: "")
    let voice = NSMenuItem(title: "Change voice…", action: #selector(voiceClicked), keyEquivalent: "")
    let end = NSMenuItem(title: "End conversation", action: #selector(endClicked), keyEquivalent: "")
    var speaking = false
    var reading = false
    var phase: CGFloat = 0
    var animation: Timer?
    var canResume = false
    var voiceName = ""

    override init() {
        super.init()
        let menu = NSMenu()
        menu.autoenablesItems = false
        header.isEnabled = false
        for entry in [header, NSMenuItem.separator(), mute, stopSpeaking, resume, voice, NSMenuItem.separator(), end] {
            entry.target = self
            menu.addItem(entry)
        }
        item.menu = menu
        item.button?.toolTip = "talk-pilot"
        update()
    }

    func apply(_ state: [String: Any]) {
        micMuted = state["muted"] as? Bool ?? micMuted
        speaking = state["speaking"] as? Bool ?? speaking
        reading = state["reading"] as? Bool ?? reading
        canResume = state["canResume"] as? Bool ?? canResume
        voiceName = state["voice"] as? String ?? voiceName
        update()
    }

    func update() {
        let status = micMuted ? "microphone muted" : speaking ? "speaking" : "listening"
        header.title = "talk-pilot · \(status)"
        animate(speaking)
        item.button?.setAccessibilityLabel("talk-pilot, \(status)")
        mute.title = micMuted ? "Unmute microphone" : "Mute microphone"
        stopSpeaking.isEnabled = speaking || reading
        resume.isEnabled = canResume
        voice.title = voiceName.isEmpty ? "Change voice…" : "Change voice (\(voiceName))…"
    }

    func animate(_ on: Bool) {
        if on, animation == nil {
            let timer = Timer(timeInterval: 1.0 / 12, repeats: true) { [weak self] _ in
                guard let self else { return }
                self.phase += 0.5
                self.redraw()
            }
            // The common modes keep it moving while the menu is open.
            RunLoop.main.add(timer, forMode: .common)
            animation = timer
        } else if !on {
            animation?.invalidate()
            animation = nil
            phase = 0
        }
        redraw()
    }

    func redraw() {
        item.button?.image = statusIcon(phase: phase, muted: micMuted)
    }

    @objc func muteClicked() { emit(["event": "menu", "action": micMuted ? "unmute" : "mute"]) }
    @objc func stopSpeakingClicked() { emit(["event": "menu", "action": "stop-speaking"]) }
    @objc func resumeClicked() { emit(["event": "menu", "action": "continue"]) }
    @objc func voiceClicked() { emit(["event": "menu", "action": "voice"]) }
    @objc func endClicked() { emit(["event": "menu", "action": "end"]) }
}

let options = parseOptions()
var statusMenu: StatusMenu?
if options.statusItem {
    NSApplication.shared.setActivationPolicy(.accessory)
    statusMenu = StatusMenu()
}
let engine = AVAudioEngine()
// Touching inputNode opens the microphone, so playback-only mode never does.
let input: AVAudioInputNode? = options.microphone ? engine.inputNode : nil

if options.echoCancellation, let input {
    do {
        try input.setVoiceProcessingEnabled(true)
    } catch {
        fail("Could not turn on echo cancellation: \(error.localizedDescription)", code: 2)
    }
    if #available(macOS 14.0, *) {
        input.voiceProcessingOtherAudioDuckingConfiguration =
            AVAudioVoiceProcessingOtherAudioDuckingConfiguration(enableAdvancedDucking: false, duckingLevel: .min)
    }
}

let playback = Playback()
engine.attach(playback.player)
engine.connect(playback.player, to: engine.mainMixerNode, format: playback.format)
if options.echoCancellation {
    // The voice-processing output unit fails to initialize (-10875) with the default
    // stereo connection; a mono connection at the hardware rate works.
    let hardwareRate = engine.outputNode.outputFormat(forBus: 0).sampleRate
    let mono = AVAudioFormat(standardFormatWithSampleRate: hardwareRate > 0 ? hardwareRate : 48000, channels: 1)!
    engine.connect(engine.mainMixerNode, to: engine.outputNode, format: mono)
}

var readyFields: [String: Any] = [
    "event": "ready",
    "microphone": options.microphone,
    "echoCancellation": options.echoCancellation,
]
if let input {
    let inputFormat = input.outputFormat(forBus: 0)
    guard inputFormat.sampleRate > 0, inputFormat.channelCount > 0 else {
        fail("No microphone input. Allow microphone access for your terminal app in System Settings > Privacy & Security > Microphone.", code: 3)
    }
    let micFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24000, channels: 1, interleaved: true)!
    guard let converter = AVAudioConverter(from: inputFormat, to: micFormat) else {
        fail("Can't convert microphone audio from \(inputFormat).", code: 3)
    }
    // Voice processing puts the cleaned voice on the first channel.
    converter.channelMap = [0]

    var activity = VoiceActivity(thresholdDb: options.bargeInDb)
    input.installTap(onBus: 0, bufferSize: 1024, format: inputFormat) { buffer, _ in
        let ratio = micFormat.sampleRate / inputFormat.sampleRate
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio + 64)
        guard let converted = AVAudioPCMBuffer(pcmFormat: micFormat, frameCapacity: capacity) else { return }
        var supplied = false
        var conversionError: NSError?
        let status = converter.convert(to: converted, error: &conversionError) { _, inputStatus in
            if supplied {
                inputStatus.pointee = .noDataNow
                return nil
            }
            supplied = true
            inputStatus.pointee = .haveData
            return buffer
        }
        guard status != .error, converted.frameLength > 0, let samples = converted.int16ChannelData?[0] else { return }
        let count = Int(converted.frameLength)
        if !writeAll(STDOUT_FILENO, samples, count * 2) { exit(0) }

        var sum: Float = 0
        for index in 0..<count {
            let value = Float(samples[index]) / 32768
            sum += value * value
        }
        let db = 10 * log10(max(sum / Float(count), 1e-10))
        switch activity.step(db: db) {
        case .started(let level):
            emit(["event": "speech_start", "db": Double(level)])
            if options.bargeIn && !micMuted && playback.isPlaying {
                playback.flush()
                emit(["event": "barge_in"])
            }
        case .stopped:
            emit(["event": "speech_stop"])
        case nil:
            break
        }
    }
    readyFields["inputRate"] = inputFormat.sampleRate
    readyFields["inputChannels"] = Int(inputFormat.channelCount)
}

NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { _ in
    emit(["event": "restart_needed", "reason": "audio device changed"])
    exit(5)
}

engine.prepare()
do {
    try engine.start()
} catch {
    fail("Could not start audio: \(error.localizedDescription)", code: 4)
}
playback.player.play()
emit(readyFields)

func readExactly(_ count: Int) -> Data? {
    var data = Data()
    while data.count < count {
        let chunk = FileHandle.standardInput.readData(ofLength: count - data.count)
        if chunk.isEmpty { return nil }
        data.append(chunk)
    }
    return data
}

Thread {
    while true {
        guard let header = readExactly(5) else { break }
        let type = header[header.startIndex]
        let length = header.withUnsafeBytes { raw in
            UInt32(littleEndian: raw.loadUnaligned(fromByteOffset: 1, as: UInt32.self))
        }
        let payload = length > 0 ? readExactly(Int(length)) : Data()
        guard let payload else { break }
        switch type {
        case UInt8(ascii: "A"): playback.enqueue(payload)
        case UInt8(ascii: "F"): playback.flush()
        case UInt8(ascii: "Q"): exit(0)
        case UInt8(ascii: "S"):
            if let state = (try? JSONSerialization.jsonObject(with: payload)) as? [String: Any] {
                DispatchQueue.main.async { statusMenu?.apply(state) }
            }
        default: break
        }
    }
    engine.stop()
    exit(0)
}.start()

if options.statusItem {
    NSApplication.shared.run()
} else {
    RunLoop.main.run()
}
