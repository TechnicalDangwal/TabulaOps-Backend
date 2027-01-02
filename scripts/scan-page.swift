import PDFKit
import Vision

let data = FileHandle.standardInput.readDataToEndOfFile()
guard let pdf = PDFDocument(data: data), !pdf.isLocked,
      let index = Int(CommandLine.arguments[1]), let page = pdf.page(at: index) else { exit(2) }
let bounds = page.bounds(for: .mediaBox)
guard bounds.width > 0 && bounds.height > 0 else { exit(3) }
let scale = 2600 / max(bounds.width, bounds.height)
let image = page.thumbnail(of: NSSize(width: bounds.width * scale, height: bounds.height * scale), for: .mediaBox)
guard let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else { exit(4) }
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = false
do {
    try VNImageRequestHandler(cgImage: cg).perform([request])
    for result in request.results ?? [] {
        if let line = result.topCandidates(1).first { print(line.string) }
    }
} catch { exit(5) }
