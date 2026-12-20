// TalkPilotAudio: echo-cancelled microphone capture and speaker playback for talk-pilot.
//
// stdin  framed commands: [type: UInt8][length: UInt32 little-endian][payload]
//        "A" plays the payload (raw PCM16, 24 kHz, mono), "F" drops queued playback, "Q" quits.
// stdout raw PCM16, 24 kHz, mono microphone audio. With echo cancellation on, the audio this
//        helper plays is removed from the microphone signal.
// stderr one JSON object per line: ready, speech_start, speech_stop, barge_in,
//        playback_start, playback_idle, error, restart_needed.
// --no-mic plays audio only and never opens the microphone.

import AVFoundation
import Foundation

signal(SIGPIPE, SIG_IGN)

struct Options {
    var microphone = true
    var echoCancellation = true
    var bargeIn = true
    var bargeInDb: Float = -38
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

let options = parseOptions()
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
            if options.bargeIn && playback.isPlaying {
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
        default: break
        }
    }
    engine.stop()
    exit(0)
}.start()

RunLoop.main.run()
