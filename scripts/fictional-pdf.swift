import AppKit
import CoreText
let dir = URL(fileURLWithPath:CommandLine.arguments[1])
var box = CGRect(x:0,y:0,width:612,height:792)
func paint(_ ctx: CGContext) {
    ctx.setFillColor(gray:1,alpha:1)
    ctx.fill(box)
    for (i,text) in ["Fictional Motor Schedule","Policy No: 000741","Net Premium: 12000","CGST: 1080","SGST: 1080","Total Payable: 14160"].enumerated() {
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
