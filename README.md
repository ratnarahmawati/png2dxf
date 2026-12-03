# png2dxf

将浅色背景上的 PNG 线稿提取为中心线，输出可编辑的 ASCII DXF R12；可选生成回绘预览。转换在本地执行，不发送图纸或图片。

Trace high-contrast PNG line art into editable R12 DXF geometry. The optional preview renders the vector result back to a PNG.

## 使用 / Usage

需要 Node.js 22 或以上。在仓库目录运行：

```bash
npm ci
node png2dxf.js input.png output.dxf preview.png
npm test
```

第三个参数是可选的。输出路径必须各不相同且尚不存在。测试用图由测试脚本现场生成，无需真实工程文件。

## 适用范围 / Limits

- 输入为不超过 32 MiB、400 万像素的 PNG 线稿；不针对照片或含复杂背景的扫描件。
- 通过细化和路径追踪生成折线或近似圆弧。蓝色笔画可进入独立图层，不做文字识别，也不恢复尺寸和公差。
- 1 像素对应 1 DXF 坐标单位，**不等于 1 毫米**。已知真实尺寸时，请在 CAD 中校准比例并核对预览，不能把转换结果直接当作测量或生产图纸。
- 复现问题请使用合成图，不要提交客户图纸或包含内部信息的预览。

[MIT License](LICENSE)
