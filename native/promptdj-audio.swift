// PromptDj native macOS system audio capture & real-time FFT analyzer.
// Pure Apple frameworks only: Foundation, CoreAudio, AudioToolbox, Accelerate, ScreenCaptureKit, CoreMedia.
//
// Privacy guarantee:
//   Audio samples exist strictly in a small in-memory ring buffer (~1.3s), are converted
//   into 48 FFT magnitude bands + summary energy scalars at 60 Hz, and are immediately
//   overwritten. Raw PCM audio is never written to disk or transmitted over any network.

import Accelerate
import AudioToolbox
import CoreAudio
import CoreMedia
import Darwin
import Foundation
import os
#if canImport(ScreenCaptureKit)
import ScreenCaptureKit
#endif

// MARK: - CLI Options

struct Options {
    var socketPath: String?
    var source: String = "auto" // auto | coreaudio | screencapturekit | demo
    var parentPid: pid_t = 0
    var fps: Double = 60.0
    var bands: Int = 48
    var durationSec: Double = 0 // 0 = run until exit signal/EOF
    var selfTest: Bool = false

    static func parse(_ args: [String]) -> Options {
        var opts = Options()
        var i = 1
        while i < args.count {
            let arg = args[i]
            switch arg {
            case "--socket":
                if i + 1 < args.count { opts.socketPath = args[i + 1]; i += 1 }
            case "--source":
                if i + 1 < args.count { opts.source = args[i + 1].lowercased(); i += 1 }
            case "--parent-pid":
                if i + 1 < args.count, let pid = Int32(args[i + 1]) { opts.parentPid = pid; i += 1 }
            case "--fps":
                if i + 1 < args.count, let f = Double(args[i + 1]), f >= 10, f <= 120 { opts.fps = f; i += 1 }
            case "--bands":
                if i + 1 < args.count, let b = Int(args[i + 1]), b >= 16, b <= 96 { opts.bands = b; i += 1 }
            case "--duration":
                if i + 1 < args.count, let d = Double(args[i + 1]), d >= 0 { opts.durationSec = d; i += 1 }
            case "--self-test":
                opts.selfTest = true
            case "--help", "-h":
                fputs("""
                PromptDjAudio — macOS system audio FFT streamer (zero audio stored)
                Usage:
                  PromptDjAudio [--socket <unix-sock>] [--source auto|coreaudio|screencapturekit|demo]
                                [--parent-pid <pid>] [--fps 60] [--bands 48] [--duration 0]
                                [--self-test] [--version]
                """, stdout)
                exit(0)
            case "--version", "-v":
                fputs("PromptDjAudio 2.0.0\n", stdout)
                exit(0)
            default:
                break
            }
            i += 1
        }
        return opts
    }
}

// MARK: - Output Transport (Private Unix Domain Socket or stdout)

final class FrameWriter: @unchecked Sendable {
    private var fd: Int32 = STDOUT_FILENO
    private let isSocket: Bool
    private let lock = NSLock()
    private(set) var disconnected = false

    init(socketPath: String?) throws {
        if let path = socketPath, !path.isEmpty {
            let sock = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
            guard sock >= 0 else {
                throw NSError(domain: "PromptDjAudio", code: 1, userInfo: [NSLocalizedDescriptionKey: "Failed to create Unix socket: \(errno)"])
            }
            var addr = sockaddr_un()
            addr.sun_family = sa_family_t(AF_UNIX)
            let pathBytes = Array(path.utf8)
            let maxLen = MemoryLayout.size(ofValue: addr.sun_path)
            guard pathBytes.count < maxLen else {
                Darwin.close(sock)
                throw NSError(domain: "PromptDjAudio", code: 2, userInfo: [NSLocalizedDescriptionKey: "Unix socket path exceeds \(maxLen - 1) bytes"])
            }
            withUnsafeMutableBytes(of: &addr.sun_path) { raw in
                raw.copyBytes(from: pathBytes)
                raw[pathBytes.count] = 0
            }
            let addrLen = socklen_t(MemoryLayout<sa_family_t>.size + pathBytes.count + 1)
            let rc = withUnsafePointer(to: &addr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    Darwin.connect(sock, $0, addrLen)
                }
            }
            guard rc == 0 else {
                let err = errno
                Darwin.close(sock)
                throw NSError(domain: "PromptDjAudio", code: 3, userInfo: [NSLocalizedDescriptionKey: "Failed to connect to socket \(path): errno \(err)"])
            }
            self.fd = sock
            self.isSocket = true
        } else {
            self.fd = STDOUT_FILENO
            self.isSocket = false
        }
    }

    func sendLine(_ line: String) {
        lock.lock()
        defer { lock.unlock() }
        guard !disconnected else { return }
        var bytes = Array((line + "\n").utf8)
        let total = bytes.count
        var written = 0
        while written < total {
            let n = bytes.withUnsafeMutableBytes { buf -> Int in
                guard let base = buf.baseAddress else { return -1 }
                return Darwin.write(fd, base.advanced(by: written), total - written)
            }
            if n <= 0 {
                if errno == EINTR { continue }
                disconnected = true
                return
            }
            written += n
        }
    }

    func sendStatus(state: String, backend: String, sampleRate: Double = 0, hint: String? = nil, error: String? = nil) {
        var dict: [String: Any] = [
            "type": "status",
            "state": state,
            "backend": backend,
        ]
        if sampleRate > 0 { dict["sampleRate"] = Int(sampleRate.rounded()) }
        if let hint = hint { dict["hint"] = hint }
        if let error = error { dict["error"] = error }
        if let data = try? JSONSerialization.data(withJSONObject: dict),
           let str = String(data: data, encoding: .utf8) {
            sendLine(str)
        }
    }

    func sendFrame(t: Int64, rms: Float, peak: Float, beat: Float, bass: Float, mid: Float, treble: Float, centroid: Float, bands: [Float]) {
        func q(_ v: Float) -> Int {
            let clamped = min(1.0, max(0.0, v.isFinite ? v : 0.0))
            return Int((clamped * 1000.0).rounded())
        }
        var s = "{\"type\":\"frame\",\"t\":\(t),\"r\":\(q(rms)),\"p\":\(q(peak)),\"b\":\(q(beat)),\"l\":\(q(bass)),\"m\":\(q(mid)),\"h\":\(q(treble)),\"c\":\(q(centroid)),\"s\":["
        s.reserveCapacity(128 + bands.count * 5)
        for i in 0..<bands.count {
            if i > 0 { s.append(",") }
            s.append(String(q(bands[i])))
        }
        s.append("]}")
        sendLine(s)
    }

    func close() {
        lock.lock()
        defer { lock.unlock() }
        if isSocket && fd >= 0 {
            Darwin.close(fd)
            fd = -1
        }
        disconnected = true
    }
}

// MARK: - Real-time Safe Mono Ring Buffer (Non-blocking os_unfair_lock_trylock)

final class AudioRingBuffer: @unchecked Sendable {
    private let capacity: Int
    private let mask: Int
    private let storage: UnsafeMutablePointer<Float>
    private let lockPtr: UnsafeMutablePointer<os_unfair_lock>
    private var writeIndex: Int = 0
    private var readIndex: Int = 0
    private var totalWritten: Int64 = 0
    private var latestSampleRate: Double = 48000.0

    init(powerOfTwoCapacity: Int = 65536) {
        self.capacity = powerOfTwoCapacity
        self.mask = powerOfTwoCapacity - 1
        self.storage = UnsafeMutablePointer<Float>.allocate(capacity: powerOfTwoCapacity)
        self.storage.initialize(repeating: 0, count: powerOfTwoCapacity)
        self.lockPtr = UnsafeMutablePointer<os_unfair_lock>.allocate(capacity: 1)
        self.lockPtr.initialize(to: os_unfair_lock())
    }

    deinit {
        storage.deinitialize(count: capacity)
        storage.deallocate()
        lockPtr.deinitialize(count: 1)
        lockPtr.deallocate()
    }

    /// Real-time thread safe write: never blocks, never allocates.
    func pushFromRealtime(samples: UnsafePointer<Float>, count: Int, sampleRate: Double) {
        guard count > 0 else { return }
        guard os_unfair_lock_trylock(lockPtr) else { return }
        if sampleRate > 8000 && sampleRate < 384000 {
            latestSampleRate = sampleRate
        }
        var wi = writeIndex
        let n = min(count, capacity)
        let startOffset = count - n
        for i in 0..<n {
            let s = samples[startOffset + i]
            storage[wi & mask] = s.isFinite ? s : 0.0
            wi &+= 1
        }
        writeIndex = wi
        if (writeIndex &- readIndex) > capacity {
            readIndex = writeIndex &- capacity
        }
        totalWritten &+= Int64(n)
        os_unfair_lock_unlock(lockPtr)
    }

    /// Real-time thread safe interleaved stereo/multi-channel mono-mixdown push.
    func pushInterleavedFromRealtime(data: UnsafePointer<Float>, frames: Int, channels: Int, sampleRate: Double) {
        guard frames > 0, channels > 0 else { return }
        guard os_unfair_lock_trylock(lockPtr) else { return }
        if sampleRate > 8000 && sampleRate < 384000 {
            latestSampleRate = sampleRate
        }
        let invCh = 1.0 / Float(channels)
        var wi = writeIndex
        let n = min(frames, capacity)
        let startFrame = frames - n
        for f in 0..<n {
            let base = (startFrame + f) * channels
            var sum: Float = 0.0
            for c in 0..<channels {
                let s = data[base + c]
                sum += s.isFinite ? s : 0.0
            }
            storage[wi & mask] = sum * invCh
            wi &+= 1
        }
        writeIndex = wi
        if (writeIndex &- readIndex) > capacity {
            readIndex = writeIndex &- capacity
        }
        totalWritten &+= Int64(n)
        os_unfair_lock_unlock(lockPtr)
    }

    /// Real-time thread safe non-interleaved dual/multi-channel mono-mixdown push.
    func pushPlanarFromRealtime(left: UnsafePointer<Float>, right: UnsafePointer<Float>?, frames: Int, sampleRate: Double) {
        guard frames > 0 else { return }
        guard os_unfair_lock_trylock(lockPtr) else { return }
        if sampleRate > 8000 && sampleRate < 384000 {
            latestSampleRate = sampleRate
        }
        var wi = writeIndex
        let n = min(frames, capacity)
        let start = frames - n
        if let r = right {
            for f in 0..<n {
                let ls = left[start + f]
                let rs = r[start + f]
                let v = 0.5 * ((ls.isFinite ? ls : 0.0) + (rs.isFinite ? rs : 0.0))
                storage[wi & mask] = v
                wi &+= 1
            }
        } else {
            for f in 0..<n {
                let ls = left[start + f]
                storage[wi & mask] = ls.isFinite ? ls : 0.0
                wi &+= 1
            }
        }
        writeIndex = wi
        if (writeIndex &- readIndex) > capacity {
            readIndex = writeIndex &- capacity
        }
        totalWritten &+= Int64(n)
        os_unfair_lock_unlock(lockPtr)
    }

    /// Drains all newly written samples into `window` (sliding FIFO), returning sampleRate & newSampleCount.
    func drain(into window: inout [Float]) -> (sampleRate: Double, newSamples: Int, totalWritten: Int64) {
        os_unfair_lock_lock(lockPtr)
        let avail = writeIndex &- readIndex
        let sr = latestSampleRate
        let tw = totalWritten
        if avail <= 0 {
            os_unfair_lock_unlock(lockPtr)
            return (sr, 0, tw)
        }
        let take = min(avail, capacity)
        let riStart = writeIndex &- take
        let wLen = window.count
        if take >= wLen {
            let copyStart = writeIndex &- wLen
            for i in 0..<wLen {
                window[i] = storage[(copyStart &+ i) & mask]
            }
        } else {
            let keep = wLen - take
            window.withUnsafeMutableBufferPointer { buf in
                guard let base = buf.baseAddress else { return }
                base.update(from: base.advanced(by: take), count: keep)
                for i in 0..<take {
                    base[keep + i] = storage[(riStart &+ i) & mask]
                }
            }
        }
        readIndex = writeIndex
        os_unfair_lock_unlock(lockPtr)
        return (sr, take, tw)
    }
}

// MARK: - Accelerate vDSP FFT Spectrum Analyzer

final class SpectrumAnalyzer {
    let fftSize: Int = 2048
    private let log2n: vDSP_Length = 11 // 2^11 = 2048
    private let halfSize: Int = 1024
    private let bandCount: Int
    private let fftSetup: FFTSetup
    private var hannWindow: [Float]
    private var windowed: [Float]
    private var realp: [Float]
    private var imagp: [Float]
    private var magnitudes: [Float]
    private var prevLogMag: [Float]
    private var fluxHistory: [Float] = []
    private var smoothedBands: [Float]
    private var smoothedBass: Float = 0
    private var smoothedMid: Float = 0
    private var smoothedTreble: Float = 0
    private var smoothedBeat: Float = 0
    private var windowSamples: [Float]

    init(bandCount: Int = 48) {
        self.bandCount = bandCount
        guard let setup = vDSP_create_fftsetup(log2n, FFTRadix(kFFTRadix2)) else {
            fatalError("Failed to create vDSP FFT setup")
        }
        self.fftSetup = setup
        self.hannWindow = [Float](repeating: 0, count: fftSize)
        vDSP_hann_window(&self.hannWindow, vDSP_Length(fftSize), Int32(vDSP_HANN_NORM))
        self.windowed = [Float](repeating: 0, count: fftSize)
        self.realp = [Float](repeating: 0, count: halfSize)
        self.imagp = [Float](repeating: 0, count: halfSize)
        self.magnitudes = [Float](repeating: 0, count: halfSize)
        self.prevLogMag = [Float](repeating: 0, count: bandCount)
        self.smoothedBands = [Float](repeating: 0, count: bandCount)
        self.windowSamples = [Float](repeating: 0, count: fftSize)
    }

    deinit {
        vDSP_destroy_fftsetup(fftSetup)
    }

    struct AnalysisFrame {
        var rms: Float
        var peak: Float
        var beat: Float
        var bass: Float
        var mid: Float
        var treble: Float
        var centroid: Float
        var bands: [Float]
    }

    func analyze(ringBuffer: AudioRingBuffer) -> (frame: AnalysisFrame, sampleRate: Double, activeSamples: Bool) {
        let (sr, newSamples, _) = ringBuffer.drain(into: &windowSamples)
        return (analyzeWindow(windowSamples, sampleRate: sr), sr, newSamples > 0)
    }

    func analyzeWindow(_ samples: [Float], sampleRate: Double) -> AnalysisFrame {
        // RMS & Peak on recent hop (last 1024 samples for snappy response)
        let recentStart = max(0, samples.count - 1024)
        var rms: Float = 0
        var peak: Float = 0
        samples.withUnsafeBufferPointer { buf in
            guard let base = buf.baseAddress else { return }
            let recentPtr = base.advanced(by: recentStart)
            let count = vDSP_Length(samples.count - recentStart)
            vDSP_rmsqv(recentPtr, 1, &rms, count)
            vDSP_maxmgv(recentPtr, 1, &peak, count)
            vDSP_vmul(base, 1, hannWindow, 1, &windowed, 1, vDSP_Length(fftSize))
        }

        // Real-to-complex FFT
        realp.withUnsafeMutableBufferPointer { rBuf in
            imagp.withUnsafeMutableBufferPointer { iBuf in
                var split = DSPSplitComplex(realp: rBuf.baseAddress!, imagp: iBuf.baseAddress!)
                windowed.withUnsafeBufferPointer { wBuf in
                    wBuf.baseAddress!.withMemoryRebound(to: DSPComplex.self, capacity: halfSize) { cPtr in
                        vDSP_ctoz(cPtr, 2, &split, 1, vDSP_Length(halfSize))
                    }
                }
                vDSP_fft_zrip(fftSetup, &split, 1, log2n, FFTDirection(FFT_FORWARD))
                vDSP_zvabs(&split, 1, &magnitudes, 1, vDSP_Length(halfSize))
            }
        }

        // Normalize FFT magnitudes
        var scale = 2.0 / Float(fftSize)
        vDSP_vsmul(magnitudes, 1, &scale, &magnitudes, 1, vDSP_Length(halfSize))

        // Map bins onto 48 log-spaced perceptual bands (30 Hz -> 16 kHz)
        let minFreq: Double = 32.0
        let maxFreq: Double = min(16000.0, sampleRate * 0.48)
        let freqRatio = maxFreq / minFreq
        let binHz = sampleRate / Double(fftSize)

        var rawBands = [Float](repeating: 0, count: bandCount)
        var weightedFreqSum: Float = 0
        var magSum: Float = 0
        var positiveFlux: Float = 0

        for b in 0..<bandCount {
            let t0 = Double(b) / Double(bandCount)
            let t1 = Double(b + 1) / Double(bandCount)
            let f0 = minFreq * pow(freqRatio, t0)
            let f1 = minFreq * pow(freqRatio, t1)
            let fc = sqrt(f0 * f1)

            let loBin = max(1, min(halfSize - 1, Int(floor(f0 / binHz))))
            let hiBin = max(loBin, min(halfSize - 1, Int(ceil(f1 / binHz))))

            var bandEnergy: Float = 0
            if hiBin == loBin {
                // Smooth linear interpolation for narrow low-frequency bins
                let exact = min(Double(halfSize - 2), max(1.0, fc / binHz))
                let idx = Int(exact)
                let frac = Float(exact - Double(idx))
                bandEnergy = magnitudes[idx] * (1.0 - frac) + magnitudes[idx + 1] * frac
            } else {
                var sumSq: Float = 0
                var cnt: Float = 0
                for k in loBin...hiBin {
                    let m = magnitudes[k]
                    sumSq += m * m
                    cnt += 1
                }
                bandEnergy = sqrt(sumSq / max(1, cnt))
            }

            // Gentle pink-tilt boost (+~2.6 dB/octave above 250 Hz) so cymbals/vocals sparkle
            let tilt = Float(pow(max(fc, 120.0) / 250.0, 0.36))
            let db = 20.0 * log10(max(bandEnergy * tilt, 1e-6))
            // Map [-60 dB, -6 dB] -> [0, 1]
            let norm = min(1.0, max(0.0, (db + 60.0) / 54.0))
            // Slightly punchy curve
            let shaped = powf(norm, 1.18)
            rawBands[b] = shaped

            // Track spectral flux (heavier in low-mid kick/snare range)
            let diff = shaped - prevLogMag[b]
            if diff > 0 {
                let beatWeight: Float = (fc < 220.0) ? 1.8 : ((fc < 2000.0) ? 1.1 : 0.65)
                positiveFlux += diff * beatWeight
            }
            prevLogMag[b] = shaped

            weightedFreqSum += shaped * Float(t0 + t1) * 0.5
            magSum += shaped

            // Asymmetric smoothing (snappy attack, silky decay)
            let prev = smoothedBands[b]
            let alpha: Float = shaped > prev ? 0.62 : 0.24
            smoothedBands[b] = prev + (shaped - prev) * alpha
        }

        // Band group energies
        let bassEnd = max(1, bandCount / 5)         // ~32-120 Hz
        let midEnd = max(bassEnd + 1, bandCount * 7 / 10)
        var bass: Float = 0
        var mid: Float = 0
        var treble: Float = 0
        for i in 0..<bassEnd { bass += smoothedBands[i] }
        bass /= Float(bassEnd)
        for i in bassEnd..<midEnd { mid += smoothedBands[i] }
        mid /= Float(max(1, midEnd - bassEnd))
        for i in midEnd..<bandCount { treble += smoothedBands[i] }
        treble /= Float(max(1, bandCount - midEnd))

        smoothedBass += (bass - smoothedBass) * (bass > smoothedBass ? 0.68 : 0.28)
        smoothedMid += (mid - smoothedMid) * (mid > smoothedMid ? 0.55 : 0.24)
        smoothedTreble += (treble - smoothedTreble) * (treble > smoothedTreble ? 0.65 : 0.28)

        // Adaptive beat onset detector
        let normFlux = positiveFlux / Float(bandCount)
        fluxHistory.append(normFlux)
        if fluxHistory.count > 42 { fluxHistory.removeFirst() }
        var avgFlux: Float = 0
        for v in fluxHistory { avgFlux += v }
        avgFlux /= Float(max(1, fluxHistory.count))
        let threshold = max(0.032, avgFlux * 1.48)
        let rawBeat: Float = normFlux > threshold ? min(1.0, (normFlux - threshold) / max(0.04, threshold * 0.9)) : 0.0
        smoothedBeat = max(rawBeat, smoothedBeat * 0.78)

        let centroid: Float = magSum > 0.001 ? min(1.0, max(0.0, weightedFreqSum / magSum)) : 0.25
        let rmsNorm = min(1.0, max(0.0, (20.0 * log10(max(rms, 1e-5)) + 56.0) / 48.0))
        let peakNorm = min(1.0, max(0.0, (20.0 * log10(max(peak, 1e-5)) + 48.0) / 46.0))

        return AnalysisFrame(
            rms: rmsNorm,
            peak: peakNorm,
            beat: smoothedBeat,
            bass: smoothedBass,
            mid: smoothedMid,
            treble: smoothedTreble,
            centroid: centroid,
            bands: smoothedBands
        )
    }
}

// MARK: - Core Audio System Tap Capture (macOS 14.2+)

@available(macOS 14.2, *)
final class CoreAudioTapCapture: @unchecked Sendable {
    private let ringBuffer: AudioRingBuffer
    private let writer: FrameWriter
    private var tapID: AudioObjectID = AudioObjectID(kAudioObjectUnknown)
    private var aggregateID: AudioObjectID = AudioObjectID(kAudioObjectUnknown)
    private var ioProcID: AudioDeviceIOProcID?
    private var currentSampleRate: Double = 48000.0
    private var currentChannels: UInt32 = 2
    private var isInterleaved: Bool = true
    private var isFloat: Bool = true
    private var ioCallbackCount: Int64 = 0
    private var isRunning = false
    private let controlQueue = DispatchQueue(label: "io.github.endorsival.promptdj.coreaudio")
    private var defaultDeviceListenerBlock: AudioObjectPropertyListenerBlock?
    private var sampleRateListenerBlock: AudioObjectPropertyListenerBlock?
    private var monitoredOutputDeviceID: AudioObjectID = AudioObjectID(kAudioObjectUnknown)
    private var rebuildPending = false

    init(ringBuffer: AudioRingBuffer, writer: FrameWriter) {
        self.ringBuffer = ringBuffer
        self.writer = writer
    }

    var receivedCallbacks: Int64 {
        return ioCallbackCount
    }

    var sampleRate: Double {
        return currentSampleRate
    }

    func start() throws {
        try setupTapAndAggregate()
        installDefaultDeviceListener()
        isRunning = true
    }

    func stop() {
        isRunning = false
        removeDefaultDeviceListener()
        removeSampleRateListener()
        teardownTapAndAggregate()
    }

    func rebuild(silent: Bool = false) {
        scheduleRebuild(delay: 0.05, silent: silent)
    }

    private func defaultOutputDeviceID() throws -> AudioObjectID {
        var deviceID = AudioObjectID(kAudioObjectUnknown)
        var size = UInt32(MemoryLayout<AudioObjectID>.size)
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDefaultOutputDevice,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        let status = AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &deviceID)
        guard status == noErr, deviceID != kAudioObjectUnknown else {
            throw NSError(domain: "PromptDjAudio", code: 10, userInfo: [NSLocalizedDescriptionKey: "No default output device (OSStatus \(status))"])
        }
        return deviceID
    }

    private func deviceUID(of deviceID: AudioObjectID) throws -> String {
        var uid: Unmanaged<CFString>?
        var size = UInt32(MemoryLayout<CFString?>.size)
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyDeviceUID,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        let status = AudioObjectGetPropertyData(deviceID, &address, 0, nil, &size, &uid)
        guard status == noErr, let cfStr = uid?.takeRetainedValue() else {
            throw NSError(domain: "PromptDjAudio", code: 11, userInfo: [NSLocalizedDescriptionKey: "Cannot read output device UID (OSStatus \(status))"])
        }
        return cfStr as String
    }

    private func setupTapAndAggregate() throws {
        let outputID = try defaultOutputDeviceID()
        let outputUID = try deviceUID(of: outputID)

        let tapDesc = CATapDescription(stereoGlobalTapButExcludeProcesses: [])
        let tapUUID = UUID()
        tapDesc.uuid = tapUUID
        tapDesc.name = "PromptDj System Audio Tap"
        tapDesc.isPrivate = true
        tapDesc.isExclusive = true
        tapDesc.muteBehavior = .unmuted

        var newTapID = AudioObjectID(kAudioObjectUnknown)
        var status = AudioHardwareCreateProcessTap(tapDesc, &newTapID)
        guard status == noErr else {
            throw NSError(domain: "PromptDjAudio", code: 12, userInfo: [NSLocalizedDescriptionKey: "AudioHardwareCreateProcessTap failed (OSStatus \(status))"])
        }
        tapID = newTapID

        // Read tap format (fallback cleanly to 48kHz stereo float)
        var asbd = AudioStreamBasicDescription()
        var asbdSize = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        var fmtAddr = AudioObjectPropertyAddress(
            mSelector: kAudioTapPropertyFormat,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        if AudioObjectGetPropertyData(tapID, &fmtAddr, 0, nil, &asbdSize, &asbd) == noErr {
            if asbd.mSampleRate > 8000 { currentSampleRate = asbd.mSampleRate }
            if asbd.mChannelsPerFrame > 0 { currentChannels = asbd.mChannelsPerFrame }
            isInterleaved = (asbd.mFormatFlags & kAudioFormatFlagIsNonInterleaved) == 0
            isFloat = (asbd.mFormatFlags & kAudioFormatFlagIsFloat) != 0
        }

        // Build private aggregate device synced to the active output device clock
        let aggDesc: [String: Any] = [
            kAudioAggregateDeviceNameKey: "PromptDj Tap Aggregate",
            kAudioAggregateDeviceUIDKey: UUID().uuidString,
            kAudioAggregateDeviceMainSubDeviceKey: outputUID,
            kAudioAggregateDeviceIsPrivateKey: true,
            kAudioAggregateDeviceIsStackedKey: false,
            kAudioAggregateDeviceTapAutoStartKey: true,
            kAudioAggregateDeviceSubDeviceListKey: [[kAudioSubDeviceUIDKey: outputUID]],
            kAudioAggregateDeviceTapListKey: [
                [
                    kAudioSubTapDriftCompensationKey: true,
                    kAudioSubTapUIDKey: tapUUID.uuidString,
                ]
            ],
        ]

        var newAggID = AudioObjectID(kAudioObjectUnknown)
        status = AudioHardwareCreateAggregateDevice(aggDesc as CFDictionary, &newAggID)
        guard status == noErr else {
            teardownTapAndAggregate()
            throw NSError(domain: "PromptDjAudio", code: 13, userInfo: [NSLocalizedDescriptionKey: "AudioHardwareCreateAggregateDevice failed (OSStatus \(status))"])
        }
        aggregateID = newAggID

        // Use real-time safe C IOProc callback (no ARC retains inside callback)
        var newProcID: AudioDeviceIOProcID?
        let selfPtr = Unmanaged.passUnretained(self).toOpaque()
        status = AudioDeviceCreateIOProcID(
            aggregateID,
            { (_, _, inInputData, _, _, _, inClientData) -> OSStatus in
                guard let ptr = inClientData else { return noErr }
                let me = Unmanaged<CoreAudioTapCapture>.fromOpaque(ptr).takeUnretainedValue()
                me.handleIO(inInputData)
                return noErr
            },
            selfPtr,
            &newProcID
        )
        guard status == noErr, let procID = newProcID else {
            teardownTapAndAggregate()
            throw NSError(domain: "PromptDjAudio", code: 14, userInfo: [NSLocalizedDescriptionKey: "AudioDeviceCreateIOProcID failed (OSStatus \(status))"])
        }
        ioProcID = procID

        status = AudioDeviceStart(aggregateID, procID)
        guard status == noErr else {
            teardownTapAndAggregate()
            throw NSError(domain: "PromptDjAudio", code: 15, userInfo: [NSLocalizedDescriptionKey: "AudioDeviceStart failed (OSStatus \(status))"])
        }
        installSampleRateListener(for: outputID)
    }

    private func teardownTapAndAggregate() {
        removeSampleRateListener()
        if let procID = ioProcID, aggregateID != kAudioObjectUnknown {
            AudioDeviceStop(aggregateID, procID)
            AudioDeviceDestroyIOProcID(aggregateID, procID)
        }
        ioProcID = nil
        if aggregateID != kAudioObjectUnknown {
            AudioHardwareDestroyAggregateDevice(aggregateID)
            aggregateID = AudioObjectID(kAudioObjectUnknown)
        }
        if tapID != kAudioObjectUnknown {
            AudioHardwareDestroyProcessTap(tapID)
            tapID = AudioObjectID(kAudioObjectUnknown)
        }
    }

    private func handleIO(_ bufferListPtr: UnsafePointer<AudioBufferList>) {
        ioCallbackCount &+= 1
        let list = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: bufferListPtr))
        guard list.count > 0, isFloat else { return }

        if isInterleaved || list.count == 1 {
            let buf = list[0]
            guard let mData = buf.mData, buf.mDataByteSize > 0 else { return }
            let channels = max(1, Int(buf.mNumberChannels))
            let totalFloats = Int(buf.mDataByteSize) / MemoryLayout<Float>.size
            let frames = totalFloats / channels
            let fPtr = mData.assumingMemoryBound(to: Float.self)
            ringBuffer.pushInterleavedFromRealtime(data: fPtr, frames: frames, channels: channels, sampleRate: currentSampleRate)
        } else {
            let leftBuf = list[0]
            guard let lData = leftBuf.mData, leftBuf.mDataByteSize > 0 else { return }
            let frames = Int(leftBuf.mDataByteSize) / MemoryLayout<Float>.size
            let lPtr = lData.assumingMemoryBound(to: Float.self)
            let rPtr = list.count > 1 ? list[1].mData?.assumingMemoryBound(to: Float.self) : nil
            ringBuffer.pushPlanarFromRealtime(left: lPtr, right: rPtr, frames: frames, sampleRate: currentSampleRate)
        }
    }

    private func scheduleRebuild(delay: Double = 0.35, silent: Bool = false) {
        controlQueue.async { [weak self] in
            guard let self = self, self.isRunning, !self.rebuildPending else { return }
            self.rebuildPending = true
            self.controlQueue.asyncAfter(deadline: .now() + delay) { [weak self] in
                guard let self = self, self.isRunning else { return }
                self.rebuildPending = false
                if !silent {
                    self.writer.sendStatus(state: "reconnecting", backend: "coreaudio")
                }
                self.teardownTapAndAggregate()
                do {
                    try self.setupTapAndAggregate()
                    if !silent {
                        self.writer.sendStatus(state: "listening", backend: "coreaudio", sampleRate: self.currentSampleRate)
                    }
                } catch {
                    if !silent {
                        self.writer.sendStatus(state: "error", backend: "coreaudio", error: error.localizedDescription)
                    }
                }
            }
        }
    }

    private func installDefaultDeviceListener() {
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDefaultOutputDevice,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        let block: AudioObjectPropertyListenerBlock = { [weak self] _, _ in
            self?.scheduleRebuild(delay: 0.35, silent: false)
        }
        defaultDeviceListenerBlock = block
        AudioObjectAddPropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &address, controlQueue, block)
    }

    private func removeDefaultDeviceListener() {
        if let block = defaultDeviceListenerBlock {
            var address = AudioObjectPropertyAddress(
                mSelector: kAudioHardwarePropertyDefaultOutputDevice,
                mScope: kAudioObjectPropertyScopeGlobal,
                mElement: kAudioObjectPropertyElementMain
            )
            AudioObjectRemovePropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &address, controlQueue, block)
            defaultDeviceListenerBlock = nil
        }
    }

    private func installSampleRateListener(for deviceID: AudioObjectID) {
        removeSampleRateListener()
        guard deviceID != kAudioObjectUnknown else { return }
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyNominalSampleRate,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        let block: AudioObjectPropertyListenerBlock = { [weak self] _, _ in
            self?.scheduleRebuild(delay: 0.35, silent: false)
        }
        let status = AudioObjectAddPropertyListenerBlock(deviceID, &address, controlQueue, block)
        if status == noErr {
            monitoredOutputDeviceID = deviceID
            sampleRateListenerBlock = block
        }
    }

    private func removeSampleRateListener() {
        guard let block = sampleRateListenerBlock, monitoredOutputDeviceID != kAudioObjectUnknown else { return }
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyNominalSampleRate,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        AudioObjectRemovePropertyListenerBlock(monitoredOutputDeviceID, &address, controlQueue, block)
        sampleRateListenerBlock = nil
        monitoredOutputDeviceID = AudioObjectID(kAudioObjectUnknown)
    }
}

// MARK: - ScreenCaptureKit Fallback (macOS 13.0–14.1 or --source screencapturekit)

#if canImport(ScreenCaptureKit)
@available(macOS 13.0, *)
final class ScreenCaptureAudioCapture: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private let ringBuffer: AudioRingBuffer
    private let writer: FrameWriter
    private var stream: SCStream?
    private let sampleQueue = DispatchQueue(label: "io.github.endorsival.promptdj.sck", qos: .userInteractive)
    private(set) var callbackCount: Int64 = 0
    private(set) var sampleRate: Double = 48000.0

    init(ringBuffer: AudioRingBuffer, writer: FrameWriter) {
        self.ringBuffer = ringBuffer
        self.writer = writer
    }

    func start() async throws {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
        guard let display = content.displays.first else {
            throw NSError(domain: "PromptDjAudio", code: 20, userInfo: [NSLocalizedDescriptionKey: "No display available for ScreenCaptureKit audio stream"])
        }
        let filter = SCContentFilter(display: display, excludingWindows: [])
        let config = SCStreamConfiguration()
        config.capturesAudio = true
        config.excludesCurrentProcessAudio = true
        config.sampleRate = 48000
        config.channelCount = 2
        // Minimal video frame configuration (audio-only consumer)
        config.width = 2
        config.height = 2
        config.minimumFrameInterval = CMTime(value: 1, timescale: 1)

        let scStream = SCStream(filter: filter, configuration: config, delegate: self)
        try scStream.addStreamOutput(self, type: .audio, sampleHandlerQueue: sampleQueue)
        try await scStream.startCapture()
        self.stream = scStream
    }

    func stop() {
        let current = stream
        stream = nil
        current?.stopCapture { _ in }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        writer.sendStatus(state: "error", backend: "screencapturekit", error: error.localizedDescription)
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .audio else { return }
        callbackCount &+= 1
        guard let fmtDesc = CMSampleBufferGetFormatDescription(sampleBuffer),
              let asbdPtr = CMAudioFormatDescriptionGetStreamBasicDescription(fmtDesc) else { return }
        let asbd = asbdPtr.pointee
        if asbd.mSampleRate > 8000 { sampleRate = asbd.mSampleRate }
        let isFloat = (asbd.mFormatFlags & kAudioFormatFlagIsFloat) != 0
        guard isFloat else { return }
        let isNonInterleaved = (asbd.mFormatFlags & kAudioFormatFlagIsNonInterleaved) != 0

        let frameCount = CMSampleBufferGetNumSamples(sampleBuffer)
        guard frameCount > 0 else { return }

        var blockBuffer: CMBlockBuffer?
        let neededSize = MemoryLayout<AudioBufferList>.size + MemoryLayout<AudioBuffer>.size * max(0, Int(asbd.mChannelsPerFrame) - 1)
        let rawList = UnsafeMutableRawPointer.allocate(byteCount: neededSize, alignment: MemoryLayout<AudioBufferList>.alignment)
        defer { rawList.deallocate() }
        let listPtr = rawList.assumingMemoryBound(to: AudioBufferList.self)

        let status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sampleBuffer,
            bufferListSizeNeededOut: nil,
            bufferListOut: listPtr,
            bufferListSize: neededSize,
            blockBufferAllocator: nil,
            blockBufferMemoryAllocator: nil,
            flags: kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment,
            blockBufferOut: &blockBuffer
        )
        guard status == noErr else { return }
        let buffers = UnsafeMutableAudioBufferListPointer(listPtr)
        guard buffers.count > 0 else { return }

        if isNonInterleaved && buffers.count >= 2 {
            if let lData = buffers[0].mData, let rData = buffers[1].mData {
                ringBuffer.pushPlanarFromRealtime(
                    left: lData.assumingMemoryBound(to: Float.self),
                    right: rData.assumingMemoryBound(to: Float.self),
                    frames: frameCount,
                    sampleRate: sampleRate
                )
            }
        } else if let mData = buffers[0].mData {
            let channels = max(1, Int(buffers[0].mNumberChannels))
            ringBuffer.pushInterleavedFromRealtime(
                data: mData.assumingMemoryBound(to: Float.self),
                frames: frameCount,
                channels: channels,
                sampleRate: sampleRate
            )
        }
    }
}
#endif

// MARK: - Built-in Demo Synth Groove (for --source demo / CI smoke tests)

func generateDemoFrame(elapsed: Double, bandCount: Int) -> SpectrumAnalyzer.AnalysisFrame {
    let bpm = 118.0
    let beatPhase = (elapsed * bpm / 60.0).truncatingRemainder(dividingBy: 1.0)
    let barBeat = Int(floor(elapsed * bpm / 60.0)) % 4
    let kick = Float(pow(max(0.0, 1.0 - beatPhase * 3.8), 2.4))
    let snarePhase = (beatPhase + 0.5).truncatingRemainder(dividingBy: 1.0)
    let snare: Float = (barBeat == 1 || barBeat == 3) ? Float(pow(max(0.0, 1.0 - snarePhase * 6.0), 3.0)) * 0.72 : 0.0
    let hatPhase = (elapsed * bpm / 15.0).truncatingRemainder(dividingBy: 1.0)
    let hat = Float(pow(max(0.0, 1.0 - hatPhase * 5.0), 2.5)) * 0.42

    var bands = [Float](repeating: 0, count: bandCount)
    var sum: Float = 0
    var wSum: Float = 0
    for i in 0..<bandCount {
        let u = Float(i) / Float(max(1, bandCount - 1))
        let sub = expf(-u * 6.5) * (0.28 + kick * 0.72)
        let bass = expf(-powf((u - 0.16) / 0.12, 2)) * (0.25 + 0.45 * abs(sinf(Float(elapsed * 2.1 + Double(barBeat) * 0.7))))
        let chord = expf(-powf((u - 0.44 - 0.08 * sinf(Float(elapsed * 0.7))) / 0.18, 2)) * (0.22 + 0.34 * (0.5 + 0.5 * sinf(Float(elapsed * 3.4 + Double(i) * 0.35))) + snare * 0.32)
        let shimmer = expf(-powf((u - 0.78) / 0.16, 2)) * (0.14 + hat * 0.65 + 0.18 * (0.5 + 0.5 * sinf(Float(elapsed * 6.2 + Double(i) * 0.9))))
        let val = min(1.0, max(0.0, sub + bass + chord + shimmer))
        bands[i] = val
        sum += val
        wSum += val * u
    }
    let bassAvg = bands.prefix(max(1, bandCount / 5)).reduce(0, +) / Float(max(1, bandCount / 5))
    let midStart = max(1, bandCount / 5)
    let midEnd = max(midStart + 1, bandCount * 7 / 10)
    let midAvg = bands[midStart..<midEnd].reduce(0, +) / Float(max(1, midEnd - midStart))
    let highAvg = bands[midEnd..<bandCount].reduce(0, +) / Float(max(1, bandCount - midEnd))
    let rms = min(1.0, sum / Float(bandCount) * 1.65)
    let peak = min(1.0, max(rms, kick * 0.95))
    let centroid = sum > 0.01 ? wSum / sum : 0.3
    return SpectrumAnalyzer.AnalysisFrame(
        rms: rms,
        peak: peak,
        beat: max(kick * 0.92, snare * 0.6),
        bass: bassAvg,
        mid: midAvg,
        treble: highAvg,
        centroid: centroid,
        bands: bands
    )
}

// MARK: - Built-in vDSP FFT Self-Test (--self-test)

func runSelfTest(bandCount: Int) -> Int32 {
    let sr: Double = 48000.0
    let fftSize = 2048
    let targetHz: Double = 440.0
    var samples = [Float](repeating: 0, count: fftSize)
    for i in 0..<fftSize {
        samples[i] = Float(sin(2.0 * Double.pi * targetHz * Double(i) / sr)) * 0.85
    }
    let testAnalyzer = SpectrumAnalyzer(bandCount: bandCount)
    var frame = testAnalyzer.analyzeWindow(samples, sampleRate: sr)
    for _ in 0..<12 {
        frame = testAnalyzer.analyzeWindow(samples, sampleRate: sr)
    }

    let minFreq: Double = 32.0
    let maxFreq: Double = min(16000.0, sr * 0.48)
    let freqRatio = maxFreq / minFreq

    var allFiniteInRange = (frame.bands.count == bandCount)
    var peakBand = 0
    var peakVal: Float = -1.0
    for i in 0..<frame.bands.count {
        let v = frame.bands[i]
        if !v.isFinite || v < 0.0 || v > 1.0 {
            allFiniteInRange = false
        }
        if v > peakVal {
            peakVal = v
            peakBand = i
        }
    }

    let f0 = minFreq * pow(freqRatio, Double(peakBand) / Double(bandCount))
    let f1 = minFreq * pow(freqRatio, Double(peakBand + 1) / Double(bandCount))
    let peakHz = sqrt(f0 * f1)
    let ok = allFiniteInRange && frame.rms > 0.35 && peakHz >= 320.0 && peakHz <= 620.0
    let roundedRms = (Double(frame.rms) * 1000.0).rounded() / 1000.0
    let roundedPeakHz = (peakHz * 10.0).rounded() / 10.0
    let json = "{\"ok\":\(ok ? "true" : "false"),\"peakBand\":\(peakBand),\"peakHz\":\(roundedPeakHz),\"rms\":\(roundedRms),\"bands\":\(frame.bands.count)}"
    fputs(json + "\n", stdout)
    return ok ? 0 : 1
}

// MARK: - Main Entrypoint

signal(SIGPIPE, SIG_IGN)
let options = Options.parse(CommandLine.arguments)
if options.selfTest {
    exit(runSelfTest(bandCount: options.bands))
}
let writer: FrameWriter
do {
    writer = try FrameWriter(socketPath: options.socketPath)
} catch {
    fputs("PromptDjAudio error: \(error.localizedDescription)\n", stderr)
    exit(1)
}

let shouldRun = ManagedFlag()
final class ManagedFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var stopRequested = false
    func requestStop() { lock.lock(); stopRequested = true; lock.unlock() }
    var isStopped: Bool { lock.lock(); defer { lock.unlock() }; return stopRequested }
}

let sigintSource = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
let sigtermSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
signal(SIGINT, SIG_IGN)
signal(SIGTERM, SIG_IGN)
sigintSource.setEventHandler { shouldRun.requestStop() }
sigtermSource.setEventHandler { shouldRun.requestStop() }
sigintSource.resume()
sigtermSource.resume()

let startTime = Date()
let ringBuffer = AudioRingBuffer(powerOfTwoCapacity: 65536)
let analyzer = SpectrumAnalyzer(bandCount: options.bands)

var activeBackend = "demo"
var coreAudioTap: AnyObject? = nil
var sckCapture: AnyObject? = nil

func checkCallbacks() -> Int64 {
    if #available(macOS 14.2, *), let tap = coreAudioTap as? CoreAudioTapCapture {
        return tap.receivedCallbacks
    }
    #if canImport(ScreenCaptureKit)
    if #available(macOS 13.0, *), let sck = sckCapture as? ScreenCaptureAudioCapture {
        return sck.callbackCount
    }
    #endif
    return 1
}

func startCapture() {
    if options.source == "demo" {
        activeBackend = "demo"
        writer.sendStatus(state: "listening", backend: "demo", sampleRate: 48000)
        return
    }

    if options.source == "auto" || options.source == "coreaudio" {
        if #available(macOS 14.2, *) {
            let tap = CoreAudioTapCapture(ringBuffer: ringBuffer, writer: writer)
            do {
                try tap.start()
                coreAudioTap = tap
                activeBackend = "coreaudio"
                writer.sendStatus(state: "requesting_permission", backend: "coreaudio", sampleRate: tap.sampleRate)
                return
            } catch {
                if options.source == "coreaudio" {
                    writer.sendStatus(state: "error", backend: "coreaudio", error: error.localizedDescription)
                    return
                }
            }
        }
    }

    #if canImport(ScreenCaptureKit)
    if #available(macOS 13.0, *), (options.source == "auto" || options.source == "screencapturekit") {
        let sck = ScreenCaptureAudioCapture(ringBuffer: ringBuffer, writer: writer)
        final class ErrorBox: @unchecked Sendable {
            var error: Error?
        }
        let box = ErrorBox()
        let sem = DispatchSemaphore(value: 0)
        Task.detached {
            do {
                try await sck.start()
            } catch {
                box.error = error
            }
            sem.signal()
        }
        _ = sem.wait(timeout: .now() + 8.0)
        if let err = box.error {
            writer.sendStatus(
                state: "permission_needed",
                backend: "screencapturekit",
                hint: "Enable PromptDj Audio in System Settings → Privacy & Security → Screen & System Audio Recording",
                error: err.localizedDescription
            )
            return
        }
        sckCapture = sck
        activeBackend = "screencapturekit"
        writer.sendStatus(state: "requesting_permission", backend: "screencapturekit", sampleRate: 48000)
        return
    }
    #endif

    writer.sendStatus(
        state: "error",
        backend: "none",
        hint: "macOS 14.2+ (Core Audio Tap) or macOS 13.0+ (ScreenCaptureKit) is required.",
        error: "No supported audio capture backend available"
    )
}

startCapture()

var announcedListening = (activeBackend == "demo")
var announcedPermNeeded = false
var lastPermRetryTime = Date.distantPast
var lastParentCheck = Date()
var lastActiveSampleTime = Date()
var lastSentSilentTime = Date.distantPast
let interval = 1.0 / options.fps

let timer = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "io.github.endorsival.promptdj.dsp", qos: .userInteractive))
timer.schedule(deadline: .now(), repeating: interval, leeway: .milliseconds(2))
timer.setEventHandler {
    let now = Date()
    let elapsed = now.timeIntervalSince(startTime)

    if shouldRun.isStopped || writer.disconnected || (options.durationSec > 0 && elapsed >= options.durationSec) {
        timer.cancel()
        if #available(macOS 14.2, *), let tap = coreAudioTap as? CoreAudioTapCapture {
            tap.stop()
        }
        #if canImport(ScreenCaptureKit)
        if #available(macOS 13.0, *), let sck = sckCapture as? ScreenCaptureAudioCapture {
            sck.stop()
        }
        #endif
        writer.close()
        CFRunLoopStop(CFRunLoopGetMain())
        return
    }

    // Parent process watchdog (clean exit if Antigravity MCP host vanishes)
    if options.parentPid > 0 && now.timeIntervalSince(lastParentCheck) >= 1.0 {
        lastParentCheck = now
        if Darwin.kill(options.parentPid, 0) != 0 && errno == ESRCH {
            shouldRun.requestStop()
            return
        }
    }

    let ms = Int64((elapsed * 1000.0).rounded())

    if activeBackend == "demo" {
        let frame = generateDemoFrame(elapsed: elapsed, bandCount: options.bands)
        writer.sendFrame(t: ms, rms: frame.rms, peak: frame.peak, beat: frame.beat, bass: frame.bass, mid: frame.mid, treble: frame.treble, centroid: frame.centroid, bands: frame.bands)
        return
    }

    let callbacks = checkCallbacks()
    if callbacks > 0 && !announcedListening {
        announcedListening = true
        announcedPermNeeded = false
        var sr = 48000.0
        if #available(macOS 14.2, *), let tap = coreAudioTap as? CoreAudioTapCapture { sr = tap.sampleRate }
        writer.sendStatus(state: "listening", backend: activeBackend, sampleRate: sr)
    } else if callbacks == 0 && !announcedPermNeeded && elapsed >= 3.0 {
        announcedPermNeeded = true
        lastPermRetryTime = now
        writer.sendStatus(
            state: "permission_needed",
            backend: activeBackend,
            hint: "Enable PromptDj Audio in System Settings → Privacy & Security → Screen & System Audio Recording. PromptDj will reconnect automatically."
        )
    } else if callbacks == 0 && announcedPermNeeded && activeBackend == "coreaudio" && now.timeIntervalSince(lastPermRetryTime) >= 5.0 {
        lastPermRetryTime = now
        if #available(macOS 14.2, *), let tap = coreAudioTap as? CoreAudioTapCapture {
            tap.rebuild(silent: true)
        }
    }

    let result = analyzer.analyze(ringBuffer: ringBuffer)
    let f = result.frame
    let isQuiet = f.rms < 0.008 && f.peak < 0.015 && f.beat < 0.02
    if !isQuiet {
        lastActiveSampleTime = now
    }
    // Throttle frame emission during sustained silence (2 Hz keepalive) to keep idle CPU ~0%
    if isQuiet && now.timeIntervalSince(lastActiveSampleTime) > 1.5 {
        if now.timeIntervalSince(lastSentSilentTime) < 0.5 { return }
        lastSentSilentTime = now
    }
    writer.sendFrame(
        t: ms,
        rms: f.rms,
        peak: f.peak,
        beat: f.beat,
        bass: f.bass,
        mid: f.mid,
        treble: f.treble,
        centroid: f.centroid,
        bands: f.bands
    )
}
timer.resume()

CFRunLoopRun()
