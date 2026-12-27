import Foundation
import AVFoundation

// PCM-only output. The JS WebRTC path still owns echo control, ducking,
// cancellation, and the internal recorder. No system speaker is used here.
private let narrationLock = NSLock()
private var narrationJob: NarrationJob?
private var narrationWriter: NarrationWriter?
private let maxPCMBytes = 8 * 1024 * 1024
private final class NarrationJob {
    let id: UInt32
    var pcm = Data()
    var rate: UInt32 = 0
    var totalFrames = 0
    var done = false
    var failed = false
    init(_ id: UInt32) { self.id = id }
}
private final class NarrationWriter: NSObject, AVSpeechSynthesizerDelegate {
    let synthesizer = AVSpeechSynthesizer()
    override init() { super.init(); synthesizer.delegate = self }
    func start(_ job: NarrationJob, _ text: String, _ rate: Float, _ voice: AVSpeechSynthesisVoice) {
        synthesizer.stopSpeaking(at: .immediate)
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = voice
        utterance.rate = min(AVSpeechUtteranceMaximumSpeechRate,
            max(AVSpeechUtteranceMinimumSpeechRate, AVSpeechUtteranceDefaultSpeechRate * rate))
        synthesizer.write(utterance) { buffer in
            narrationLock.lock(); defer { narrationLock.unlock() }
            guard narrationJob === job, !job.done, !job.failed else { return }
            guard let pcm = buffer as? AVAudioPCMBuffer else { job.failed = true; return }
            if pcm.frameLength == 0 { job.done = true; return }
            let frequency = pcm.format.sampleRate
            guard frequency.isFinite, [16000.0, 22050.0, 24000.0, 44100.0, 48000.0].contains(frequency) else {
                job.failed = true; return
            }
            let sampleRate = UInt32(frequency)
            guard job.rate == 0 || job.rate == sampleRate,
                  pcm.format.channelCount > 0, pcm.format.channelCount <= 2,
                  job.totalFrames + Int(pcm.frameLength) <= Int(sampleRate) * 120,
                  job.pcm.count + Int(pcm.frameLength) * 4 <= maxPCMBytes else {
                job.failed = true; return
            }
            job.rate = sampleRate
            job.totalFrames += Int(pcm.frameLength)
            let channels = Int(pcm.format.channelCount)
            var normalized = [UInt32](repeating: 0, count: Int(pcm.frameLength))
            for i in 0..<Int(pcm.frameLength) {
                var sample: Float = 0
                if let floats = pcm.floatChannelData {
                    for channel in 0..<channels {
                        sample += pcm.format.isInterleaved ? floats[0][i * channels + channel] : floats[channel][i]
                    }
                } else if let ints = pcm.int16ChannelData {
                    for channel in 0..<channels {
                        let value = pcm.format.isInterleaved ? ints[0][i * channels + channel] : ints[channel][i]
                        sample += Float(value) / 32768
                    }
                } else { job.failed = true; return }
                sample /= Float(channels)
                guard sample.isFinite else { job.failed = true; return }
                normalized[i] = min(1, max(-1, sample)).bitPattern.littleEndian
            }
            normalized.withUnsafeBytes { job.pcm.append(contentsOf: $0) }
        }
    }
}
// Enumerate the SAME API used to render PCM. `say -v ?` may omit voices here.
// The bounded copy-out ABI is optional for JS clients using an older dylib.
@_cdecl("anydive_tts_voices")
public func narrationVoices(_ out: UnsafeMutablePointer<UInt8>, _ capacity: Int32) -> Int32 {
    let voices = AVSpeechSynthesisVoice.speechVoices()
    guard voices.count <= 1024 else { return -1 }
    let catalog: [[String: Any]] = voices.map { voice in
        ["identifier": voice.identifier, "name": voice.name,
         "locale": voice.language.replacingOccurrences(of: "_", with: "-"),
         "quality": voice.quality.rawValue]
    }
    guard let data = try? JSONSerialization.data(withJSONObject: catalog),
          data.count <= 512 * 1024, data.count <= Int(capacity) else { return -1 }
    data.copyBytes(to: out, count: data.count)
    return Int32(data.count)
}
private func requestedVoice(_ identifier: String, _ name: String, _ locale: String) -> AVSpeechSynthesisVoice? {
    if !identifier.isEmpty {
        // Resolve by ID, not the first name match (Siri/quality names can repeat).
        guard identifier.utf8.count <= 512,
              let voice = AVSpeechSynthesisVoice(identifier: identifier),
              voice.identifier == identifier,
              voice.language.replacingOccurrences(of: "_", with: "-") == locale else { return nil }
        return voice
    }
    let enhanced = name.hasSuffix(" (Enhanced)")
    let premium = name.hasSuffix(" (Premium)")
    let base = name.replacingOccurrences(of: " (Enhanced)", with: "")
        .replacingOccurrences(of: " (Premium)", with: "")
    // Never silently switch the user's selected voice or language. If say and
    // AVFoundation catalogs differ, JS falls back to the original CLI voice.
    return AVSpeechSynthesisVoice.speechVoices().first {
        $0.name == base && $0.language.replacingOccurrences(of: "_", with: "-") == locale &&
        $0.quality.rawValue == (premium ? 3 : enhanced ? 2 : 1)
    }
}
@_cdecl("anydive_tts_begin")
public func narrationBegin(_ id: UInt32, _ json: UnsafePointer<CChar>) -> Bool {
    let raw = String(cString: json)
    guard id > 0, raw.utf8.count <= 65536,
          let data = raw.data(using: .utf8),
          let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let text = body["text"] as? String, !text.isEmpty, text.count <= 3000,
          let name = body["voice"] as? String, let locale = body["locale"] as? String,
          let speed = body["rate"] as? Double, speed.isFinite, speed >= 0.75, speed <= 2,
          let voice = requestedVoice(body["identifier"] as? String ?? "", name, locale) else { return false }
    let job = NarrationJob(id)
    narrationLock.lock(); narrationJob = job; narrationLock.unlock()
    DispatchQueue.main.async {
        narrationLock.lock(); let current = narrationJob === job; narrationLock.unlock()
        guard current else { return }
        if narrationWriter == nil { narrationWriter = NarrationWriter() }
        narrationWriter?.start(job, text, Float(speed), voice)
    }
    return true
}
@_cdecl("anydive_tts_read")
public func narrationRead(_ id: UInt32, _ out: UnsafeMutablePointer<UInt8>, _ capacity: Int32) -> Int32 {
    narrationLock.lock(); defer { narrationLock.unlock() }
    guard let job = narrationJob, job.id == id else { return -1 }
    if job.failed { return -1 }
    if !job.done { return 0 }
    guard !job.pcm.isEmpty, job.pcm.count + 8 <= Int(capacity) else { return -1 }
    var header = [job.rate.littleEndian, UInt32(job.pcm.count / 4).littleEndian]
    header.withUnsafeMutableBytes { bytes in out.update(from: bytes.baseAddress!.assumingMemoryBound(to: UInt8.self), count: 8) }
    job.pcm.copyBytes(to: out.advanced(by: 8), count: job.pcm.count)
    let count = job.pcm.count + 8
    narrationJob = nil
    return Int32(count)
}
// Versioned, pull-based PCM protocol. Keep anydive_tts_read for older clients.
// 0 = not ready; -1 = failed; -2 = drained/end; positive = 8-byte header + PCM.
// Draining promptly avoids waiting for the utterance's final synthesis buffer.
@_cdecl("anydive_tts_read_chunk")
public func narrationReadChunk(_ id: UInt32, _ out: UnsafeMutablePointer<UInt8>, _ capacity: Int32) -> Int32 {
    narrationLock.lock(); defer { narrationLock.unlock() }
    guard let job = narrationJob, job.id == id, !job.failed, capacity >= 12 else { return -1 }
    if job.pcm.isEmpty {
        if !job.done { return 0 }
        narrationJob = nil
        return job.totalFrames > 0 ? -2 : -1
    }
    let count = min(job.pcm.count, (Int(capacity) - 8) / 4 * 4)
    var header = [job.rate.littleEndian, UInt32(count / 4).littleEndian]
    header.withUnsafeMutableBytes { bytes in out.update(from: bytes.baseAddress!.assumingMemoryBound(to: UInt8.self), count: 8) }
    job.pcm.copyBytes(to: out.advanced(by: 8), count: count)
    job.pcm.removeFirst(count)
    return Int32(count + 8)
}
@_cdecl("anydive_tts_cancel")
public func narrationCancel(_ id: UInt32) {
    narrationLock.lock()
    let matched = narrationJob?.id == id
    if matched { narrationJob = nil }
    narrationLock.unlock()
    if matched {
        DispatchQueue.main.async {
            // A cancellation must never stop a newer utterance.
            narrationLock.lock(); let idle = narrationJob == nil; narrationLock.unlock()
            if idle { narrationWriter?.synthesizer.stopSpeaking(at: .immediate) }
        }
    }
}
@_cdecl("anydive_tts_close")
public func narrationClose() {
    narrationLock.lock(); narrationJob = nil; narrationLock.unlock()
    DispatchQueue.main.async {
        narrationLock.lock(); let idle = narrationJob == nil; narrationLock.unlock()
        if idle {
            narrationWriter?.synthesizer.stopSpeaking(at: .immediate)
            narrationWriter = nil
        }
    }
}
