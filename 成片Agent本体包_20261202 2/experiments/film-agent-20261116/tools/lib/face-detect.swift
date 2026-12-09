// 参考图人脸检测（v3.2，style_ref.py 调用）：用 macOS 自带的 Vision 找人脸。
// 参数是图片路径（可多张），每张输出一行 JSON：{"file":…, "faces":[{"x","y","w","h","conf"}]}，坐标 0–1、左上角为原点。
// 为什么用它：OpenCV 自带的检测器要么放宽了在毛孔、气泡、波点上误判（打出方块），要么收紧了漏掉戴眼镜、低头、被手挡住的真人脸；
// Vision 在四个案例 415 张截图上只框真人脸和少数表情包脸，纹理一处没误判。
import Foundation
import Vision
import ImageIO

for path in CommandLine.arguments.dropFirst() {
  var faces: [[String: Double]] = []
  var err: String? = nil
  if let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil), let img = CGImageSourceCreateImageAtIndex(src, 0, nil) {
    let req = VNDetectFaceRectanglesRequest()
    do {
      try VNImageRequestHandler(cgImage: img, options: [:]).perform([req])
      for f in req.results ?? [] {
        let b = f.boundingBox
        faces.append(["x": Double(b.minX), "y": Double(1 - b.maxY), "w": Double(b.width), "h": Double(b.height), "conf": Double(f.confidence)])
      }
    } catch { err = "\(error)" }
  } else { err = "读不了图" }
  var out: [String: Any] = ["file": path, "faces": faces]
  if let e = err { out["error"] = e }
  print(String(data: try! JSONSerialization.data(withJSONObject: out, options: []), encoding: .utf8)!)
}
