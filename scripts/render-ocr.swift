import PDFKit
import AppKit
let bytes = FileHandle.standardInput.readDataToEndOfFile()
guard let doc = PDFDocument(data:bytes), !doc.isLocked, let index = Int(CommandLine.arguments[1]),
      let page = doc.page(at:index)?.pageRef else { exit(2) }
let rect = page.getBoxRect(.mediaBox)
guard rect.width > 0 && rect.height > 0 else { exit(3) }
let scale = min(2, 2600/max(rect.width,rect.height))
let w = Int(rect.width*scale), h = Int(rect.height*scale)
guard w > 0 && h > 0, let ctx = CGContext(data:nil,width:w,height:h,bitsPerComponent:8,bytesPerRow:w,space:CGColorSpaceCreateDeviceGray(),bitmapInfo:0) else { exit(4) }
ctx.setFillColor(gray:1,alpha:1)
ctx.fill(CGRect(x:0,y:0,width:w,height:h))
ctx.scaleBy(x:scale,y:scale)
ctx.concatenate(page.getDrawingTransform(.mediaBox,rect:CGRect(x:0,y:0,width:rect.width,height:rect.height),rotate:0,preserveAspectRatio:true))
ctx.drawPDFPage(page)
guard let pixels = ctx.data else { exit(5) }
let out = FileHandle.standardOutput
out.write(Data("P5\n\(w) \(h)\n255\n".utf8))
out.write(Data(bytes:pixels,count:w*h))
