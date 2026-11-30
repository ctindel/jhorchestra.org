// jho-gofundme-campaign: decodes the QR code(s) in a PNG with macOS Vision, so the public link on a rendered graphic can be
// checked against the campaign file before anything is published. Prints each payload on its own line.
//   /usr/bin/swift .claude/skills/jho-gofundme-campaign/decode-qr.swift <absolute png>
// Exit codes (the contract with gate.mjs, DECODE_EXIT):
//   0  at least one QR payload was read (printed)
//   3  the image was read, and no QR code was found
//   1  Vision failed while reading the image (a reader error, not a missing code)
//   2  usage error, or the image cannot be opened
import Foundation
import ImageIO
import Vision

func fail(_ message: String, _ code: Int32) -> Never {
    FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
    exit(code)
}

guard CommandLine.arguments.count == 2 else {
    fail("usage: decode-qr.swift <png>", 2)
}
let url = URL(fileURLWithPath: CommandLine.arguments[1]) as CFURL
guard let source = CGImageSourceCreateWithURL(url, nil), let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
    fail("cannot read the image", 2)
}
let request = VNDetectBarcodesRequest()
request.symbologies = [.qr]
do {
    try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
} catch {
    fail("vision error: \(error.localizedDescription)", 1)
}
let payloads = (request.results ?? []).compactMap { $0.payloadStringValue }
if payloads.isEmpty {
    fail("no QR code found", 3)
}
for p in payloads { print(p) }
exit(0)
