// ios-screen: mirror a USB-connected iPhone's screen as low-latency H.264 (macOS only).
// Uses the same system path as QuickTime's "New Movie Recording → iPhone".
//
// Build (needs only the Command Line Tools, not Xcode):
//   swiftc -O native/ios-screen.swift -o bin/ios-screen
//
// Usage:
//   ios-screen --list
//   ios-screen --udid <UDID> [--name <device name>] [--max 1280] [--bitrate 6000000] [--fps 60]
//
// Output on stdout, one record per encoded frame:
//   u32 BE  length of what follows (1 + 8 + payload)
//   u8      flags (bit 0 = keyframe)
//   u64 BE  presentation time in microseconds
//   bytes   H.264 Annex-B (SPS/PPS included on keyframes)
// Input on stdin: a line "k" asks for a keyframe right away (for new viewers).

import AVFoundation
import CoreMediaIO
import Foundation
import VideoToolbox

// ---------- args ----------
var argUdid = ""
var argName = ""
var maxSide = 1280
var bitrate = 6_000_000
var fps = 60
var listOnly = false
do {
    var it = CommandLine.arguments.dropFirst().makeIterator()
    while let a = it.next() {
        switch a {
        case "--udid": argUdid = it.next() ?? ""
        case "--name": argName = it.next() ?? ""
        case "--max": maxSide = Int(it.next() ?? "") ?? maxSide
        case "--bitrate": bitrate = Int(it.next() ?? "") ?? bitrate
        case "--fps": fps = Int(it.next() ?? "") ?? fps
        case "--list": listOnly = true
        default: break
        }
    }
}

func elog(_ s: String) { FileHandle.standardError.write((s + "\n").data(using: .utf8)!) }
func fail(_ s: String, _ code: Int32 = 1) -> Never { elog("ios-screen: " + s); exit(code) }

// ---------- make iOS devices visible to AVFoundation ----------
var prop = CMIOObjectPropertyAddress(
    mSelector: CMIOObjectPropertySelector(kCMIOHardwarePropertyAllowScreenCaptureDevices),
    mScope: CMIOObjectPropertyScope(kCMIOObjectPropertyScopeGlobal),
    mElement: CMIOObjectPropertyElement(kCMIOObjectPropertyElementMain))
var allow: UInt32 = 1
CMIOObjectSetPropertyData(CMIOObjectID(kCMIOObjectSystemObject), &prop, 0, nil, UInt32(MemoryLayout<UInt32>.size), &allow)

func screenDevices() -> [AVCaptureDevice] {
    let types: [AVCaptureDevice.DeviceType]
    if #available(macOS 14.0, *) { types = [.external] } else { types = [.externalUnknown] }
    return AVCaptureDevice.DiscoverySession(deviceTypes: types, mediaType: .muxed, position: .unspecified).devices
}

let norm = { (s: String) in s.replacingOccurrences(of: "-", with: "").lowercased() }

func findDevice() -> AVCaptureDevice? {
    let all = screenDevices()
    if listOnly { return nil }
    let want = norm(argUdid)
    if !want.isEmpty, let d = all.first(where: { norm($0.uniqueID) == want || norm($0.uniqueID).contains(want) || want.contains(norm($0.uniqueID)) }) { return d }
    if !argName.isEmpty, let d = all.first(where: { $0.localizedName == argName }) { return d }
    if all.count == 1 && argUdid.isEmpty { return all[0] }
    return nil
}

// Devices show up a moment after the property is set; spin the run loop while waiting.
var found: AVCaptureDevice?
let deadline = Date().addingTimeInterval(listOnly ? 3 : 15)
while Date() < deadline {
    found = findDevice()
    if found != nil { break }
    RunLoop.main.run(until: Date().addingTimeInterval(0.25))
}

if listOnly {
    let items = screenDevices().map { ["uniqueID": $0.uniqueID, "name": $0.localizedName] }
    let data = try! JSONSerialization.data(withJSONObject: items, options: [])
    print(String(data: data, encoding: .utf8)!)
    exit(0)
}

guard let device = found else {
    let seen = screenDevices().map { "\($0.localizedName) [\($0.uniqueID)]" }.joined(separator: ", ")
    fail("device \(argUdid) not found as a screen source. Seen: \(seen.isEmpty ? "none" : seen). " +
         "Unlock the phone, and allow camera access for Terminal in System Settings → Privacy & Security → Camera.", 2)
}

// ---------- output ----------
let outQueue = DispatchQueue(label: "out")
let outHandle = FileHandle.standardOutput

func writeFrame(key: Bool, ptsMicros: UInt64, payload: Data) {
    var rec = Data(capacity: payload.count + 13)
    var len = UInt32(1 + 8 + payload.count).bigEndian
    rec.append(Data(bytes: &len, count: 4))
    rec.append(UInt8(key ? 1 : 0))
    var ts = ptsMicros.bigEndian
    rec.append(Data(bytes: &ts, count: 8))
    rec.append(payload)
    outQueue.async { outHandle.write(rec) }
}

let startCode: [UInt8] = [0, 0, 0, 1]

func annexB(_ sbuf: CMSampleBuffer) -> (Data, Bool)? {
    guard let block = CMSampleBufferGetDataBuffer(sbuf) else { return nil }
    var key = true
    if let atts = CMSampleBufferGetSampleAttachmentsArray(sbuf, createIfNecessary: false) as? [[CFString: Any]],
       let notSync = atts.first?[kCMSampleAttachmentKey_NotSync] as? Bool {
        key = !notSync
    }
    var out = Data()
    if key, let fd = CMSampleBufferGetFormatDescription(sbuf) {
        var count = 0
        CMVideoFormatDescriptionGetH264ParameterSetAtIndex(fd, parameterSetIndex: 0, parameterSetPointerOut: nil,
            parameterSetSizeOut: nil, parameterSetCountOut: &count, nalUnitHeaderLengthOut: nil)
        for i in 0..<count {
            var p: UnsafePointer<UInt8>?
            var size = 0
            if CMVideoFormatDescriptionGetH264ParameterSetAtIndex(fd, parameterSetIndex: i, parameterSetPointerOut: &p,
                parameterSetSizeOut: &size, parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil) == noErr, let p = p {
                out.append(contentsOf: startCode)
                out.append(p, count: size)
            }
        }
    }
    let total = CMBlockBufferGetDataLength(block)
    var bytes = [UInt8](repeating: 0, count: total)
    guard CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: total, destination: &bytes) == kCMBlockBufferNoErr else { return nil }
    var i = 0
    while i + 4 <= total {
        let n = Int(bytes[i]) << 24 | Int(bytes[i + 1]) << 16 | Int(bytes[i + 2]) << 8 | Int(bytes[i + 3])
        i += 4
        if n <= 0 || i + n > total { break }
        out.append(contentsOf: startCode)
        out.append(contentsOf: bytes[i..<(i + n)])
        i += n
    }
    return (out, key)
}

// ---------- encoder ----------
final class Encoder {
    private let q = DispatchQueue(label: "enc")
    private var session: VTCompressionSession?
    private var transfer: VTPixelTransferSession?
    private var pool: CVPixelBufferPool?
    private var encW = 0, encH = 0
    private var lastSource: CVPixelBuffer?
    private var lastPts = CMTime.invalid
    private var forceKey = true
    private let minInterval = 1.0 / Double(max(1, fps))

    func requestKeyframe() {
        q.async {
            self.forceKey = true
            // Screen may be static (no new frames): re-encode the last one so viewers see something now.
            if let pb = self.lastSource {
                let now = CMClockGetTime(CMClockGetHostTimeClock())
                self.encodeLocked(pb, pts: now, remember: false)
            }
        }
    }

    func encode(_ pb: CVPixelBuffer, pts: CMTime) {
        q.async {
            if self.lastPts.isValid && !self.forceKey && (pts - self.lastPts).seconds < self.minInterval * 0.8 { return }
            self.encodeLocked(pb, pts: pts, remember: true)
        }
    }

    private func targetSize(_ w: Int, _ h: Int) -> (Int, Int) {
        let long = max(w, h)
        if long <= maxSide { return (w & ~1, h & ~1) }
        let s = Double(maxSide) / Double(long)
        return (Int(Double(w) * s) & ~1, Int(Double(h) * s) & ~1)
    }

    private func setup(_ w: Int, _ h: Int) -> Bool {
        if let s = session { VTCompressionSessionInvalidate(s) }
        session = nil
        var s: VTCompressionSession?
        let lowLatency = [kVTVideoEncoderSpecification_EnableLowLatencyRateControl as String: true] as CFDictionary
        var st = VTCompressionSessionCreate(allocator: nil, width: Int32(w), height: Int32(h), codecType: kCMVideoCodecType_H264,
            encoderSpecification: lowLatency, imageBufferAttributes: nil, compressedDataAllocator: nil,
            outputCallback: nil, refcon: nil, compressionSessionOut: &s)
        if st != noErr {
            st = VTCompressionSessionCreate(allocator: nil, width: Int32(w), height: Int32(h), codecType: kCMVideoCodecType_H264,
                encoderSpecification: nil, imageBufferAttributes: nil, compressedDataAllocator: nil,
                outputCallback: nil, refcon: nil, compressionSessionOut: &s)
        }
        guard st == noErr, let sess = s else { elog("ios-screen: encoder create failed \(st)"); return false }
        let profile: CFString
        if #available(macOS 12.0, *) { profile = kVTProfileLevel_H264_ConstrainedBaseline_AutoLevel } else { profile = kVTProfileLevel_H264_Baseline_AutoLevel }
        VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue)
        VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_ProfileLevel, value: profile)
        VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse)
        VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_MaxKeyFrameInterval, value: NSNumber(value: fps * 4))
        VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, value: NSNumber(value: 4))
        VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_AverageBitRate, value: NSNumber(value: bitrate))
        VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_ExpectedFrameRate, value: NSNumber(value: fps))
        VTCompressionSessionPrepareToEncodeFrames(sess)
        session = sess
        encW = w; encH = h
        forceKey = true

        pool = nil
        let attrs: [String: Any] = [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
            kCVPixelBufferWidthKey as String: w, kCVPixelBufferHeightKey as String: h,
            kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any](),
        ]
        CVPixelBufferPoolCreate(nil, nil, attrs as CFDictionary, &pool)
        if transfer == nil { VTPixelTransferSessionCreate(allocator: nil, pixelTransferSessionOut: &transfer) }
        elog("ios-screen: encoding \(w)x\(h) @ up to \(fps) fps, \(bitrate / 1000) kbps")
        return true
    }

    private func encodeLocked(_ src: CVPixelBuffer, pts: CMTime, remember: Bool) {
        if remember { lastSource = src }
        let (w, h) = targetSize(CVPixelBufferGetWidth(src), CVPixelBufferGetHeight(src))
        if session == nil || w != encW || h != encH { guard setup(w, h) else { return } }
        guard let sess = session else { return }

        var input = src
        if CVPixelBufferGetWidth(src) != w || CVPixelBufferGetHeight(src) != h {
            var dst: CVPixelBuffer?
            guard let pool = pool, let transfer = transfer,
                  CVPixelBufferPoolCreatePixelBuffer(nil, pool, &dst) == kCVReturnSuccess, let d = dst,
                  VTPixelTransferSessionTransferImage(transfer, from: src, to: d) == noErr else { return }
            input = d
        }
        var props: CFDictionary?
        if forceKey { props = [kVTEncodeFrameOptionKey_ForceKeyFrame as String: true] as CFDictionary; forceKey = false }
        lastPts = pts
        VTCompressionSessionEncodeFrame(sess, imageBuffer: input, presentationTimeStamp: pts, duration: .invalid,
                                        frameProperties: props, infoFlagsOut: nil) { status, _, sbuf in
            guard status == noErr, let sbuf = sbuf, let frame = annexB(sbuf) else { return }
            let t = CMSampleBufferGetPresentationTimeStamp(sbuf)
            let micros = t.isValid ? UInt64(max(0, t.seconds * 1_000_000)) : 0
            writeFrame(key: frame.1, ptsMicros: micros, payload: frame.0)
        }
    }
}

let encoder = Encoder()

// ---------- capture ----------
final class Sink: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard let pb = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        encoder.encode(pb, pts: CMSampleBufferGetPresentationTimeStamp(sampleBuffer))
    }
}

let captureSession = AVCaptureSession()
let sink = Sink()
do {
    let input = try AVCaptureDeviceInput(device: device)
    guard captureSession.canAddInput(input) else { fail("cannot add device input") }
    captureSession.addInput(input)
} catch {
    fail("cannot open \(device.localizedName): \(error.localizedDescription)")
}
let videoOut = AVCaptureVideoDataOutput()
videoOut.alwaysDiscardsLateVideoFrames = true
videoOut.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange]
videoOut.setSampleBufferDelegate(sink, queue: DispatchQueue(label: "capture"))
guard captureSession.canAddOutput(videoOut) else { fail("cannot add video output") }
captureSession.addOutput(videoOut)

NotificationCenter.default.addObserver(forName: NSNotification.Name("AVCaptureDeviceWasDisconnectedNotification"), object: device, queue: nil) { _ in
    elog("ios-screen: device disconnected")
    exit(3)
}
NotificationCenter.default.addObserver(forName: NSNotification.Name("AVCaptureSessionRuntimeErrorNotification"), object: captureSession, queue: nil) { n in
    elog("ios-screen: capture error: \(String(describing: n.userInfo))")
    exit(4)
}

// stdin: "k" = send a keyframe now; EOF = parent went away
Thread.detachNewThread {
    while let line = readLine() {
        if line.trimmingCharacters(in: .whitespaces) == "k" { encoder.requestKeyframe() }
    }
    exit(0)
}

captureSession.startRunning()
elog("ios-screen: capturing \(device.localizedName) [\(device.uniqueID)]")
RunLoop.main.run()
