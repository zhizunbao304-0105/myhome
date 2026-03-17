# 去图片/视频水印 + 模糊图高清化

一个基于 Node.js + FFmpeg 的网站，支持：

- 图片去水印（框选水印区域）
- 视频去水印（框选固定水印区域）
- 模糊图片增强清晰度并放大（2x/3x）
- 异步任务队列（适合长视频处理，避免请求超时）

## 本地运行

```bash
npm install
npm start
```

打开：`http://127.0.0.1:8000`

## Docker 运行

```bash
docker build -t watermark-hd-tool .
docker run -p 8000:8000 watermark-hd-tool
```

## Render 长任务部署

仓库包含 `render.yaml`（Node Web Service），可在 Render 通过 Blueprint 部署。
环境变量中默认 `MAX_UPLOAD_MB=200`，可按需调大或调小。
