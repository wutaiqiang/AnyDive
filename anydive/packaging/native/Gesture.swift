import Foundation
import Vision
import ImageIO
import CoreGraphics

// Local hand-pose detection through the macOS Vision framework. JavaScript
// passes one camera frame and receives only compact gesture labels and
// coordinates; no frame or video stream leaves this process.

private func distance(_ a: CGPoint, _ b: CGPoint) -> Double {
    return hypot(Double(a.x - b.x), Double(a.y - b.y))
}

private func alignment(_ base: CGPoint, _ first: CGPoint, _ second: CGPoint) -> Double {
    let ax = Double(first.x - base.x), ay = Double(first.y - base.y)
    let bx = Double(second.x - base.x), by = Double(second.y - base.y)
    let an = hypot(ax, ay), bn = hypot(bx, by)
    guard an > 0.0001, bn > 0.0001 else { return 1 }
    return (ax * bx + ay * by) / (an * bn)
}

private func extended(_ base: CGPoint, _ joint: CGPoint, _ tip: CGPoint, scale: Double) -> Bool {
    let reach = distance(joint, tip) / scale
    let straight = alignment(joint, base, tip)
    return reach > 0.42 && straight < -0.22
}

private func point(_ points: [VNHumanHandPoseObservation.JointName: VNRecognizedPoint],
                   _ name: VNHumanHandPoseObservation.JointName) -> VNRecognizedPoint? {
    guard let value = points[name], value.confidence >= 0.2 else { return nil }
    return value
}

private func rounded(_ value: Double) -> Double {
    return (value * 1000).rounded() / 1000
}

private func analyzeHand(_ points: [VNHumanHandPoseObservation.JointName: VNRecognizedPoint]) -> [String: Any]? {
    guard let wrist = point(points, .wrist),
          let middleMCP = point(points, .middleMCP),
          let thumbCMC = point(points, .thumbCMC),
          let thumbMP = point(points, .thumbMP),
          let thumbIP = point(points, .thumbIP),
          let thumbTip = point(points, .thumbTip),
          let indexMCP = point(points, .indexMCP),
          let indexPIP = point(points, .indexPIP),
          let indexTip = point(points, .indexTip),
          let middlePIP = point(points, .middlePIP),
          let middleTip = point(points, .middleTip),
          let ringMCP = point(points, .ringMCP),
          let ringPIP = point(points, .ringPIP),
          let ringTip = point(points, .ringTip),
          let littleMCP = point(points, .littleMCP),
          let littlePIP = point(points, .littlePIP),
          let littleTip = point(points, .littleTip) else {
        return nil
    }
    let scale = max(distance(wrist.location, middleMCP.location), 0.04)
    var fingers: [String: Bool] = [:]
    fingers["index"] = extended(indexMCP.location, indexPIP.location, indexTip.location, scale: scale)
    fingers["middle"] = extended(middleMCP.location, middlePIP.location, middleTip.location, scale: scale)
    fingers["ring"] = extended(ringMCP.location, ringPIP.location, ringTip.location, scale: scale)
    fingers["little"] = extended(littleMCP.location, littlePIP.location, littleTip.location, scale: scale)
    let count = fingers.values.filter { $0 }.count
    let thumbSpread = distance(thumbTip.location, indexMCP.location) / scale
    let thumbStraight = min(
        alignment(thumbMP.location, thumbCMC.location, thumbIP.location),
        alignment(thumbIP.location, thumbMP.location, thumbTip.location)
    ) < -0.12
    let thumb = thumbSpread > 0.42 && thumbStraight
    let pinch = distance(thumbTip.location, indexTip.location) / scale
    var gesture = "fist"
    if count == 3 && pinch < 0.62 &&
       fingers["middle"] == true && fingers["ring"] == true && fingers["little"] == true {
        gesture = "ok"
    } else if count == 0 && thumb {
        let dy = (Double(thumbTip.location.y) - Double(wrist.location.y)) / scale
        if dy > 0.75 {
            gesture = "thumbUp"
        } else if dy < -0.35 {
            gesture = "thumbDown"
        } else {
            gesture = "fist"
        }
    } else if count == 1 && fingers["index"] == true {
        // Mirror x so left/right matches the selfie preview the user sees.
        let dx = (Double(indexMCP.location.x) - Double(indexTip.location.x)) / scale
        let dy = (Double(indexTip.location.y) - Double(indexMCP.location.y)) / scale
        if abs(dx) > 0.55 && abs(dx) > abs(dy) * 1.25 {
            gesture = dx > 0 ? "pointRight" : "pointLeft"
        } else {
            gesture = "one"
        }
    } else if count == 2 {
        gesture = "two"
    } else if count == 3 {
        gesture = "three"
    } else if count == 4 {
        gesture = thumb ? "five" : "four"
    } else if count == 0 {
        gesture = "fist"
    }
    var confidence = 0.0
    var samples = 0.0
    for (_, value) in points {
        if value.confidence > 0 {
            confidence += Double(value.confidence)
            samples += 1
        }
    }
    let average = samples > 0 ? confidence / samples : 0
    return [
        "gesture": gesture,
        "fingers": count + (thumb ? 1 : 0),
        "confidence": rounded(average),
        "x": rounded(1.0 - Double(wrist.location.x)),
        "y": rounded(Double(wrist.location.y)),
        "extended": fingers.filter { $0.value }.keys.sorted(),
        "thumb": thumb ? "extended" : "folded",
    ]
}

@_cdecl("anydive_gesture_info")
public func gestureInfo(_ out: UnsafeMutablePointer<UInt8>, _ capacity: Int32) -> Int32 {
    let payload: [String: Any] = [
        "available": true,
        "maxHands": 2,
        "framework": "Vision",
    ]
    guard let data = try? JSONSerialization.data(withJSONObject: payload),
          data.count <= Int(capacity) else { return -1 }
    data.copyBytes(to: out, count: data.count)
    return Int32(data.count)
}

@_cdecl("anydive_gesture_detect")
public func gestureDetect(_ bytes: UnsafePointer<UInt8>,
                          _ length: Int32,
                          _ out: UnsafeMutablePointer<UInt8>,
                          _ capacity: Int32) -> Int32 {
    guard length > 0, length <= 8 * 1024 * 1024 else { return -1 }
    let data = Data(bytes: bytes, count: Int(length))
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
        return -2
    }
    let request = VNDetectHumanHandPoseRequest()
    request.maximumHandCount = 2
    let handler = VNImageRequestHandler(cgImage: image, options: [:])
    do {
        try handler.perform([request])
    } catch {
        return -3
    }
    var hands: [[String: Any]] = []
    for observation in request.results ?? [] {
        guard let points = try? observation.recognizedPoints(.all),
              let hand = analyzeHand(points) else { continue }
        hands.append(hand)
    }
    hands.sort {
        ($0["confidence"] as? Double ?? 0) > ($1["confidence"] as? Double ?? 0)
    }
    let payload: [String: Any] = [
        "hands": hands,
        "width": image.width,
        "height": image.height,
    ]
    guard let encoded = try? JSONSerialization.data(withJSONObject: payload),
          encoded.count <= Int(capacity) else {
        return -4
    }
    encoded.copyBytes(to: out, count: encoded.count)
    return Int32(encoded.count)
}
