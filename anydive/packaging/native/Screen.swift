import Foundation
import ScreenCaptureKit
import CoreImage
import CoreMedia
import CoreAudio

private let lock = NSLock()
private var current: Capture?
private let context = CIContext(options: [.cacheIntermediates: false])
private let audioRate = 24000.0
private let audioFramesPerMs = audioRate / 1000.0
private func locked<T>(_ f: () -> T) -> T {
    lock.lock()
    defer { lock.unlock() }
    return f()
}
private func now() -> Double { CMClockGetTime(CMClockGetHostTimeClock()).seconds * 1000 }

private final class Capture: NSObject, SCStreamOutput, SCStreamDelegate {
    let id: CGDirectDisplayID
    let queue = DispatchQueue(label: "app.anydive.frames")
    let audioQueue = DispatchQueue(label: "app.anydive.audio")
    var stream: SCStream?
    var frames: [(Double,CVPixelBuffer)] = []
    var audio: [Int16] = []
    var audioBase: Double = 0
    var audioCallbacks = 0
    var audioSamples = 0
    var failed = false
    init(_ display: UInt32) { id = display }
    func start() async {
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
            guard let display = content.displays.first(where: { $0.displayID == id }),
                  locked({ current === self }) else { return }
            let own = content.applications.filter { $0.processID == getpid() }
            let filter = SCContentFilter(display: display, excludingApplications: own, exceptingWindows: [])
            let cfg = SCStreamConfiguration()
            let mode = CGDisplayCopyDisplayMode(id)
            cfg.width = mode?.pixelWidth ?? display.width
            cfg.height = mode?.pixelHeight ?? display.height
            cfg.showsCursor = true
            cfg.capturesAudio = true
            cfg.excludesCurrentProcessAudio = true
            cfg.sampleRate = 48000
            cfg.channelCount = 2
            cfg.minimumFrameInterval = CMTime(value: 1, timescale: 15)
            cfg.pixelFormat = kCVPixelFormatType_32BGRA
            cfg.queueDepth = 5
            let source = SCStream(filter: filter, configuration: cfg, delegate: self)
            try source.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
            try source.addStreamOutput(self, type: .audio, sampleHandlerQueue: audioQueue)
            try await source.startCapture()
            if !locked({ () -> Bool in
                guard current === self else { return false }
                stream = source
                return true
            }) { try? await source.stopCapture() }
        } catch { locked { failed = true } }
    }
    func stream(_ stream: SCStream, didStopWithError error: Error) {
        locked { failed = true }
    }
    private func captureAudio(_ sample: CMSampleBuffer) {
        locked { audioCallbacks += 1 }
        guard sample.isValid, let format = CMSampleBufferGetFormatDescription(sample),
              let info = CMAudioFormatDescriptionGetStreamBasicDescription(format) else { return }
        let asbd = info.pointee
        let count = CMSampleBufferGetNumSamples(sample)
        guard count > 0 else { return }
        let channels = max(1, Int(asbd.mChannelsPerFrame))
        let bits = Int(asbd.mBitsPerChannel)
        let float = (asbd.mFormatFlags & kAudioFormatFlagIsFloat) != 0
        let planar = (asbd.mFormatFlags & kAudioFormatFlagIsNonInterleaved) != 0
        guard bits == 16 || bits == 32 else { return }
        let listSize = MemoryLayout<AudioBufferList>.size + max(0, channels - 1) * MemoryLayout<AudioBuffer>.size
        let raw = UnsafeMutableRawPointer.allocate(byteCount: listSize, alignment: MemoryLayout<AudioBufferList>.alignment)
        defer { raw.deallocate() }
        let list = raw.bindMemory(to: AudioBufferList.self, capacity: 1)
        var block: CMBlockBuffer?
        let status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sample,
            bufferListSizeNeededOut: nil,
            bufferListOut: list,
            bufferListSize: listSize,
            blockBufferAllocator: nil,
            blockBufferMemoryAllocator: nil,
            flags: kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment,
            blockBufferOut: &block)
        guard status == noErr else { return }
        let buffers = UnsafeMutableAudioBufferListPointer(list)
        guard buffers.count > 0 else { return }
        func value(_ pointer: UnsafeRawPointer, _ index: Int) -> Float {
            if float && bits == 32 { return pointer.assumingMemoryBound(to: Float32.self)[index] }
            if !float && bits == 16 { return Float(pointer.assumingMemoryBound(to: Int16.self)[index]) / 32768.0 }
            if !float && bits == 32 { return Float(pointer.assumingMemoryBound(to: Int32.self)[index]) / 2147483648.0 }
            return 0
        }
        var mono = [Float](repeating: 0, count: count)
        if planar || buffers.count > 1 {
            for channel in 0..<min(channels, buffers.count) {
                guard let data = buffers[channel].mData else { continue }
                let pointer = UnsafeRawPointer(data)
                let available = Int(buffers[channel].mDataByteSize) / max(1, bits / 8)
                for i in 0..<min(count, available) {
                    mono[i] += value(pointer, i) / Float(channels)
                }
            }
        } else {
            guard let data = buffers[0].mData else { return }
            let pointer = UnsafeRawPointer(data)
            let available = Int(buffers[0].mDataByteSize) / max(1, (bits / 8) * channels)
            for i in 0..<min(count, available) {
                var sum: Float = 0
                for channel in 0..<channels { sum += value(pointer, i * channels + channel) }
                mono[i] = sum / Float(channels)
            }
        }
        let rate = asbd.mSampleRate > 0 ? asbd.mSampleRate : 48000.0
        let ratio = rate / audioRate
        let output = Int(Double(count) / ratio)
        guard output > 0 else { return }
        var pcm = [Int16](repeating: 0, count: output)
        for i in 0..<output {
            let position = Double(i) * ratio
            let index = Int(position)
            let fraction = Float(position - Double(index))
            let first = mono[min(index, count - 1)]
            let second = mono[min(index + 1, count - 1)]
            let mixed = max(-1, min(1, first + (second - first) * fraction))
            pcm[i] = Int16(mixed * 32767)
        }
        let host = now()
        let stamp = sample.presentationTimeStamp.seconds * 1000
        let pts = stamp.isFinite && abs(stamp - host) < 60000 ? stamp : host
        locked {
            guard current === self else { return }
            let expected = audioBase + Double(audio.count) / audioFramesPerMs
            if audio.isEmpty || abs(expected - pts) > 80 {
                audio = pcm
                audioBase = pts
            } else {
                audio.append(contentsOf: pcm)
            }
            audioSamples += output
            if audio.count > 24000 * 10 {
                let drop = audio.count - 24000 * 5
                audio.removeFirst(drop)
                audioBase += Double(drop) / audioFramesPerMs
            }
        }
    }
    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        if type == .audio {
            captureAudio(sample)
            return
        }
        guard type == .screen, sample.isValid, let buffer = sample.imageBuffer,
              let meta = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo:Any]],
              let status = meta.first?[.status] as? Int, status == SCFrameStatus.complete.rawValue else { return }
        let pts = sample.presentationTimeStamp.seconds * 1000
        locked {
            guard current === self else { return }
            frames.append((pts,buffer))
            if frames.count > 2 { frames.removeFirst() }
        }
    }
}

@_cdecl("anydive_start")
public func start(_ display: UInt32) {
    stop()
    let next = Capture(display)
    locked { current = next }
    Task { await next.start() }
}
@_cdecl("anydive_stop")
public func stop() {
    let previous = locked { () -> SCStream? in
        defer { current = nil }
        return current?.stream
    }
    if let stream = previous { Task { try? await stream.stopCapture() } }
}
@_cdecl("anydive_time")
public func clockTime() -> Double { now() }

// Diagnostics for the ScreenCaptureKit audio path: how often the delegate was
// called, how many samples arrived, and whether the stream failed. Lets the
// app tell "nothing is playing" apart from "audio capture is broken".
@_cdecl("anydive_audio_calls")
public func audioCalls() -> Int32 {
    locked { () -> Int32 in Int32(clamping: current?.audioCallbacks ?? 0) }
}
@_cdecl("anydive_audio_frames")
public func audioFrames() -> Int32 {
    locked { () -> Int32 in Int32(clamping: current?.audioSamples ?? 0) }
}
@_cdecl("anydive_audio_failed")
public func audioFailed() -> Int32 {
    locked { () -> Int32 in current == nil ? -1 : (current!.failed ? 1 : 0) }
}

@_cdecl("anydive_read")
public func readFrame(_ id: UInt32, _ after: Double, _ x: Int32, _ y: Int32, _ w: Int32, _ h: Int32,
                      _ out: UnsafeMutableRawPointer, _ capacity: Int32) -> Int32 {
    readImage(id, after, x, y, w, h, out, capacity, false)
}

// [timestamp:f64, encodeMs:f64, overviewLength:u32, overview JPEG, detail JPEG]
// Both encodes retain the same CVPixelBuffer, even during a window transition.
@_cdecl("anydive_pair")
public func readPair(_ id: UInt32, _ after: Double, _ x: Int32, _ y: Int32, _ w: Int32, _ h: Int32,
                    _ out: UnsafeMutableRawPointer, _ capacity: Int32) -> Int32 {
    readImage(id, after, x, y, w, h, out, capacity, true)
}

private func readImage(_ id: UInt32, _ after: Double, _ x: Int32, _ y: Int32, _ w: Int32, _ h: Int32,
                      _ out: UnsafeMutableRawPointer, _ capacity: Int32, _ both: Bool) -> Int32 {
    return autoreleasepool {
        let deadline = now() + 180
        while now() < deadline {
            guard let pair = locked({ () -> (Double,CVPixelBuffer?)? in
                guard let c = current, c.id == id, !c.failed else { return nil }
                if let (ts,buf) = c.frames.last, ts > after && ts <= now()+5 { return (ts,buf) }
                return (0,nil)
            }) else { return -1 }
            if let buf = pair.1 {
                let encodeStart=now()
                var image = CIImage(cvPixelBuffer: buf)
                let width = image.extent.width, height = image.extent.height
                let scale = min(1.0,1440/max(width,height))
                let overview = image.transformed(by: CGAffineTransform(scaleX:scale,y:scale))
                if w > 0 && h > 0 {
                    image = image.cropped(to: CGRect(x:width*CGFloat(x)/1000, y:height*CGFloat(1000-y-h)/1000,
                        width:width*CGFloat(w)/1000,height:height*CGFloat(h)/1000).integral)
                } else {
                    image = overview
                }
                guard let data = context.jpegRepresentation(of:image,colorSpace:CGColorSpaceCreateDeviceRGB(),
                  options:[kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: w>0 ? 0.93 : 0.78]),
                  data.count + 16 <= Int(capacity) else { return -2 }
                if both {
                    guard let full = context.jpegRepresentation(of:overview,colorSpace:CGColorSpaceCreateDeviceRGB(),
                          options:[kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.78]),
                          20 + full.count + data.count <= Int(capacity) else { return -2 }
                    out.storeBytes(of:pair.0,as:Double.self)
                    out.storeBytes(of:now()-encodeStart,toByteOffset:8,as:Double.self)
                    out.storeBytes(of:UInt32(full.count),toByteOffset:16,as:UInt32.self)
                    full.copyBytes(to:out.advanced(by:20).assumingMemoryBound(to:UInt8.self),count:full.count)
                    data.copyBytes(to:out.advanced(by:20+full.count).assumingMemoryBound(to:UInt8.self),count:data.count)
                    return Int32(full.count+data.count)
                }
                out.storeBytes(of:pair.0,as:Double.self)
                out.storeBytes(of:now()-encodeStart,toByteOffset:8,as:Double.self)
                data.copyBytes(to:out.advanced(by:16).assumingMemoryBound(to:UInt8.self),count:data.count)
                return Int32(data.count)
            }
            Thread.sleep(forTimeInterval:0.005)
        }
        return 0
    }
}

// Returns 24 kHz mono Int16 audio captured by ScreenCaptureKit: the sound the
// computer is playing, without this app's own narration. The first eight bytes
// of `out` hold the timestamp of the first sample in milliseconds on the same
// clock as `anydive_time`; PCM follows at offset 16.
@_cdecl("anydive_audio_read")
public func readAudio(_ id: UInt32, _ after: Double, _ out: UnsafeMutableRawPointer, _ capacity: Int32) -> Int32 {
    let deadline = now() + 80
    while true {
        let written: Int32 = autoreleasepool {
            locked { () -> Int32 in
                guard let c = current, c.id == id, !c.failed else { return -1 }
                guard !c.audio.isEmpty else { return 0 }
                var offset = Int(((after - c.audioBase) * audioFramesPerMs).rounded(.up))
                if offset < 0 { offset = 0 }
                if offset >= c.audio.count { return 0 }
                let room = (Int(capacity) - 16) / 2
                if room <= 0 { return -2 }
                let count = min(c.audio.count - offset, room)
                let start = c.audioBase + Double(offset) / audioFramesPerMs
                out.storeBytes(of: start, as: Double.self)
                let target = out.advanced(by: 16).assumingMemoryBound(to: Int16.self)
                c.audio.withUnsafeBufferPointer { buffer in
                    for i in 0..<count { target[i] = buffer[offset + i] }
                }
                return Int32(count * 2)
            }
        }
        if written != 0 { return written }
        if now() >= deadline { return 0 }
        Thread.sleep(forTimeInterval: 0.01)
    }
}
