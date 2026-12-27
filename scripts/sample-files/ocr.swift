// Prints the text macOS reads in an image. verify.py runs it to check that the
// OCR test files can be read at all.
import AppKit
import Vision

for path in CommandLine.arguments.dropFirst() {
  guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil) else { exit(1) }
  for page in 0..<CGImageSourceGetCount(source) {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false
    try VNImageRequestHandler(cgImage: CGImageSourceCreateImageAtIndex(source, page, nil)!).perform([request])
    for line in request.results ?? [] { print(line.topCandidates(1)[0].string) }
  }
}
