import Vision
import Foundation
import ImageIO
struct Line: Codable {
 let text:String
 let box: [Double]
 let confidence: Float
}
let dest = URL(fileURLWithPath:CommandLine.arguments[1])
let lang = CommandLine.arguments[2]
let files = CommandLine.arguments.dropFirst(3)
for path in files {
 let u = URL(fileURLWithPath: path)
 do {
   let out=dest.appendingPathComponent(u.deletingPathExtension().lastPathComponent+".json")
   let req = VNRecognizeTextRequest()
   req.recognitionLevel = .accurate
   switch lang {
   case "zh": req.recognitionLanguages = ["zh-Hans","en-US"]
   case "zh-Hant": req.recognitionLanguages = ["zh-Hant","en-US"]
   case "en": req.recognitionLanguages = ["en-US"]
   default: req.recognitionLanguages = ["ja-JP","en-US"]
   }
   req.usesLanguageCorrection=true
   let handler=VNImageRequestHandler(url:u,options:[:])
   try handler.perform([req])
   var lines=[Line]()
   for ob in req.results ?? [] {
     if let cand = ob.topCandidates(1).first {
       let b=ob.boundingBox
       let r=Line(text:cand.string, box:[max(0,b.minX),max(0,1-b.maxY),min(1,b.maxX),min(1,1-b.minY)], confidence:cand.confidence)
       lines.append(r)
     }
   }
   try JSONEncoder().encode(lines).write(to:out,options:.atomic)
   print(u.lastPathComponent, lines.count)
   fflush(stdout)
 } catch {print(u.lastPathComponent,"OCR failed");exit(2)}
}
