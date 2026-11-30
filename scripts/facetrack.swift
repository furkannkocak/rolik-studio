// Face tracking with Apple's Vision framework.
// usage: facetrack <dir-of-jpgs>   → prints a JSON array, one entry per frame (sorted by name):
//   {"x","y","w","h"} = centre and size of the largest face, normalised, origin top-left; or null.
import Foundation
import Vision
import ImageIO

let dir = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "."
let files = ((try? FileManager.default.contentsOfDirectory(atPath: dir)) ?? [])
  .filter { $0.lowercased().hasSuffix(".jpg") }
  .sorted()
var out: [String] = []
for f in files {
  let url = URL(fileURLWithPath: dir).appendingPathComponent(f)
  guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
        let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { out.append("null"); continue }
  let req = VNDetectFaceRectanglesRequest()
  let handler = VNImageRequestHandler(cgImage: img, options: [:])
  do { try handler.perform([req]) } catch { out.append("null"); continue }
  let faces = req.results ?? []
  if let b = faces.max(by: { $0.boundingBox.width * $0.boundingBox.height < $1.boundingBox.width * $1.boundingBox.height }) {
    let bb = b.boundingBox
    out.append(String(format: "{\"x\":%.4f,\"y\":%.4f,\"w\":%.4f,\"h\":%.4f}", bb.midX, 1 - bb.midY, bb.width, bb.height))
  } else {
    out.append("null")
  }
}
print("[" + out.joined(separator: ",") + "]")
