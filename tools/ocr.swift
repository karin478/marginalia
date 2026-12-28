import Foundation
import Vision
import ImageIO

/// Normalized in the unrotated, top-left page coordinate system.
struct Line: Encodable {
    let text: String
    let box: [Double]
}

func recognize(_ data: Data) -> Data? {
    guard let src = CGImageSourceCreateWithData(data as CFData, nil),
          let image = CGImageSourceCreateImageAtIndex(src, 0, nil),
          image.width * image.height <= 20_000_000 else { return nil }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]
    request.automaticallyDetectsLanguage = true
    do {
        try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
        let lines = (request.results ?? []).compactMap { observation -> Line? in
            guard let candidate = observation.topCandidates(1).first else { return nil }
            let text = candidate.string.trimmingCharacters(in: .whitespacesAndNewlines)
            let r = observation.boundingBox.intersection(CGRect(x: 0, y: 0, width: 1, height: 1))
            guard !text.isEmpty && !r.isNull && !r.isEmpty else { return nil }
            return Line(text: text, box: [r.minX, 1 - r.maxY, r.maxX, 1 - r.minY])
        }
        return try JSONEncoder().encode(lines)
    } catch {
        return nil
    }
}

let input = FileHandle.standardInput
let output = FileHandle.standardOutput
func take(_ length: Int) -> Data? {
    var data = Data()
    while data.count < length {
        let chunk = input.readData(ofLength: length - data.count)
        if chunk.isEmpty { return nil }
        data.append(chunk)
    }
    return data
}

// Keep Vision warm during a reading session. One bounded, length-prefixed
// PNG/JPEG enters and one line of JSON leaves. No book path or image on disk.
if CommandLine.arguments.dropFirst().first == "--pipe" {
    while let header = take(4) {
        let length = header.reduce(0) { ($0 << 8) + Int($1) }
        guard length > 0 && length <= 40_000_000 else { exit(2) }
        let ok = autoreleasepool { () -> Bool in
            guard let data = take(length) else { return false }
            var response = recognize(data) ?? Data("null".utf8)
            response.append(10)
            output.write(response)
            return true
        }
        if !ok { break }
    }
} else {
    guard let result = recognize(input.readDataToEndOfFile()) else { exit(2) }
    output.write(result)
}
