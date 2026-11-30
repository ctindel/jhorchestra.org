// jho-gofundme-campaign: decodes the QR code(s) in a PNG with macOS Vision, so the public link on a rendered graphic can be
// checked against the campaign file before anything is published. Prints each payload on its own line.
//   swift .claude/skills/jho-gofundme-campaign/decode-qr.swift <png>
// Exit 0 when at least one QR payload was read, 1 when none was read, 2 for a usage or file error.
import Foundation
import ImageIO
import Vision

guard CommandLine.arguments.count == 2 else {
    FileHandle.standardError.write("usage: decode-qr.swift <png>\n".data(using: .utf8)!)
    exit(2)
}
let url = URL(fileURLWithPath: CommandLine.arguments[1]) as CFURL
guard let source = CGImageSourceCreateWithURL(url, nil), let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
    FileHandle.standardError.write("cannot read the image\n".data(using: .utf8)!)
    exit(2)
}
let request = VNDetectBarcodesRequest()
request.symbologies = [.qr]
try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
let payloads = (request.results ?? []).compactMap { $0.payloadStringValue }
for p in payloads { print(p) }
exit(payloads.isEmpty ? 1 : 0)
