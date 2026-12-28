# pi-pdf-reader — AI 工作须知

读源码能知道的不写；只写「不读就会做错」的部分。用法见 `README.md`。

## 硬约束

- **工具名固定 `read_pdf`，不得改成 `read`**：改名会覆盖内置 `read`，让 `pi-auto-titles` 等同名包装失效。新能力只增工具，不做同名替换。
- **`title` 参数必须是可选字符串、执行时忽略**：客户端把 `title` 当元数据展示；必填或加 `maxLength` 会让不带它的调用（codemode 等）校验失败。description 必须保留 `client metadata` 标记，`pi-auto-titles` 按这条启发式识别这个参数是调用标签。
- **默认模式是 `image`**：整页渲染，不附文本层；`text` 只出文本；`auto` 才用扫描判定。
- **扫描页判定在 `src/classify.ts` 一处**：`auto` 模式下不要在其他地方再造一份「无文本 = 扫描」的判断。
- **页面范围只在 `src/range.ts` 解析**：`pages` 的语法和越界处理唯一事实源，别在调用点另写。
- **图片只在模型 `input` 含 `image` 时渲染**：否则 `image` 退回文本层、`auto` 退回文字提示，避免无效输出。
- **尺寸上限**：单页最长边走 `PI_PDF_READER_MAX_EDGE`（缺省 1600）；DeepSeek 模型另受 1300×1300 总像素预算约束（`src/render.ts` 的 `DEEPSEEK_IMAGE_PIXELS`），不要在别处复制模型判定。
- **张数上限走 env**：`PI_PDF_READER_MAX_IMAGES`，缺省 8。

## 命令

```bash
npm test        # node --test（Node 24 直跑 .ts）
npm run typecheck
```

本机 npm 默认 `omit=dev`，装依赖需 `npm install --include=dev`。
