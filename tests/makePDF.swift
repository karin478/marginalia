import AppKit
import PDFKit
let dir = CommandLine.arguments[1]
let doc = PDFDocument()
let rect = NSRect(x: 0, y: 0, width: 520, height: 720)
let image = NSImage(size:rect.size)
image.lockFocus()
NSColor.white.setFill()
rect.fill()
("Lighthouse at dawn" as NSString).draw(at:NSPoint(x:46,y:535),withAttributes:[.font:NSFont.systemFont(ofSize:33),.foregroundColor:NSColor.black])
("港口的灯塔" as NSString).draw(at:NSPoint(x:46,y:456),withAttributes:[.font:NSFont.systemFont(ofSize:34),.foregroundColor:NSColor.black])
image.unlockFocus()
let data = NSMutableData()
let consumer = CGDataConsumer(data:data)!
var media = rect
let ctx = CGContext(consumer:consumer,mediaBox:&media,nil)!
ctx.beginPDFPage(nil)
let text = NSAttributedString(string:"Northern Harbor",attributes:[.font:NSFont.systemFont(ofSize:34),.foregroundColor:NSColor.black])
ctx.textPosition = CGPoint(x:42,y:560)
CTLineDraw(CTLineCreateWithAttributedString(text),ctx)
ctx.endPDFPage()
ctx.closePDF()
let original = PDFDocument(data:data as Data)!
doc.insert(original.page(at:0)!,at:0)
doc.insert(PDFPage(image:image)!,at:1)
if CommandLine.arguments.last == "folio" {
    let data = NSMutableData()
    let paper = CGContext(consumer:CGDataConsumer(data:data)!,mediaBox:&media,nil)!
    paper.beginPDFPage(nil)
    paper.draw(image.cgImage(forProposedRect:nil,context:nil,hints:nil)!, in:rect)
    let folio = NSAttributedString(string:"3", attributes:[.font:NSFont.systemFont(ofSize:18)])
    paper.textPosition = CGPoint(x:250,y:30)
    CTLineDraw(CTLineCreateWithAttributedString(folio),paper)
    paper.endPDFPage()
    paper.closePDF()
    doc.insert(PDFDocument(data:data as Data)!.page(at:0)!,at:2)
}
if CommandLine.arguments.last == "blank" {
    let blank = PDFPage()
    blank.setBounds(rect, for: .mediaBox)
    doc.insert(blank,at:2)
}
_ = doc.write(to:URL(fileURLWithPath:dir).appendingPathComponent("Harbor.pdf"))
