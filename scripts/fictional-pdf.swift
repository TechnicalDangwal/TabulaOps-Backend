import AppKit
import CoreText
let dir = URL(fileURLWithPath:CommandLine.arguments[1])
var box = CGRect(x:0,y:0,width:612,height:792)
func paint(_ ctx: CGContext, _ lines: [String]? = nil) {
    ctx.setFillColor(gray:1,alpha:1)
    ctx.fill(box)
    for (i,text) in (lines ?? ["Fictional Motor Schedule","Policy No: 000741","Net Premium: 12000","CGST: 1080","SGST: 1080","Total Payable: 14160"]).enumerated() {
        ctx.textPosition = CGPoint(x:50,y:700-45*i)
        let line = NSAttributedString(string:text,attributes:[.font:NSFont(name:"Helvetica",size:22)!, .foregroundColor:NSColor.black])
        CTLineDraw(CTLineCreateWithAttributedString(line),ctx)
    }
}
let bitmap = CGContext(data:nil,width:1224,height:1584,bitsPerComponent:8,bytesPerRow:0,space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.noneSkipLast.rawValue)!
bitmap.scaleBy(x:2,y:2)
paint(bitmap)
for (name,pages) in ["digital":[false],"scan":[true],"mixed":[false,true]] {
    let pdf = CGContext(dir.appendingPathComponent(name+".pdf") as CFURL, mediaBox:&box,nil)!
    for scan in pages {
        pdf.beginPDFPage(nil)
        if scan { pdf.draw(bitmap.makeImage()!, in:box) } else { paint(pdf) }
        pdf.endPDFPage()
    }
    pdf.closePDF()
}

for (name,lines) in [
  ("person",["Insured Name: RINA DEMO","Policy Number: 008352","Net Premium: 15000","IGST: 2700","Total Payable: 17700"]),
  ("alternate",["Name: MAYA TEST","Policy No: 009873","Net Premium: 5000","IGST: 900","Gross Premium: 5900"]),
  ("wrong",["Policy No: 000741","Net Premium: 12000","CGST: 1080","SGST: 1080","Total Payable: 1416"]),
  ("reordered",["IGST: 1800","Name: NEHA DEMO","Total Payable: 11800","Policy No: 004926","Net Premium: 10000"]),
  ("unknown",["Fictional Document","Branch Office: 123456","Service Desk: 2012"])
] {
    paint(bitmap,lines)
    let pdf = CGContext(dir.appendingPathComponent(name+".pdf") as CFURL, mediaBox:&box,nil)!
    pdf.beginPDFPage(nil)
    pdf.draw(bitmap.makeImage()!, in:box)
    pdf.endPDFPage()
    pdf.closePDF()
}
