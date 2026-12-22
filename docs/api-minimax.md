# MiniMax 接口与提示词

所有请求都由客户端直发国内站 `https://api.minimaxi.com`（可在设置里切换到国际站 `https://api.minimax.io`）。请求头固定为：

```
Authorization: Bearer <用户在设置里填写的 API Key>
Content-Type: application/json
```

实测 CORS 预检返回 `access-control-allow-origin: *`，WebView 与桌面浏览器均可直接调用。代码实现见 `src/lib/minimax.js`。

## 1. 识字：`POST /v1/chat/completions`

```json
{
  "model": "MiniMax-M3",
  "messages": [
    { "role": "system", "content": "<OCR_SYSTEM_PROMPT>" },
    {
      "role": "user",
      "content": [
        { "type": "image_url", "image_url": { "url": "data:image/jpeg;base64,<拉正后的 JPEG>", "detail": "high" } },
        { "type": "text", "text": "请转写这一页的全部文字。" }
      ]
    }
  ],
  "max_tokens": 8192,
  "temperature": 0.1,
  "stream": false,
  "thinking": { "type": "disabled" }
}
```

- 图片是前端在裁剪屏用单应变换拉正后的 JPEG（base64 data URL），质量 0.9，输出最长边 ≤ 2000 px、长边下限 900 px。
- 成功响应：`choices[0].message.content`（字符串或内容块数组，两种形式都兼容，见 `extractContent`）。
- 业务错误：HTTP 200 但 `base_resp.status_code ≠ 0`，例如 `2049 invalid api key`、`1002 rate limit`。
- 实测延迟：带整页图片的请求约 3.1–7.6 秒。
- 输出清洗（`cleanOcrText`）：去掉残留的 `<think>…</think>` 块、去掉包住整段的 Markdown 代码围栏、统一换行、压缩多余空行。

### OCR 系统提示词（`src/lib/prompts.js`）

```text
你是一个精准的中文 OCR 引擎。请逐字转写图片中的印刷文字，要求：
1. 只输出图片中的文字，不要解释、总结、翻译，也不要添加任何前后缀。
2. 按正常阅读顺序（从上到下、从左到右）输出。
3. 按原书的自然段输出：同一个自然段内的排版换行请合并成一段，不要保留逐行换行；自然段之间空一行；标题、副标题单独成行。
4. 保留原文的标点和数字，不要改写、不要补充、不要纠正原文。
5. 看不清的字用〔?〕代替，不要猜测。
6. 如果图片中没有可读文字，只输出：〔无文字〕
```

后处理：

| 输出内容 | 处理 |
| --- | --- |
| `〔无文字〕` 或“无文字”等变体（`isNoText`） | 视为空页：不合成语音、不保存历史，提示重拍或调整裁剪 |
| 含 `〔?〕` | 展示时保留；朗读前由 `prepareTtsText` 删除，避免读出“方括号问号” |
| 空字符串 | 与无文字同样处理 |

### 检测连接

复用同一个接口，发一条纯文本消息，`max_tokens:24`、`temperature:0`、`thinking:{type:"disabled"}`：

```json
{ "role": "user", "content": "请只回复：连接正常" }
```

设置页点“检测连接”会真实发一次请求；成功显示“连接正常（MiniMax-M3）”，失败按错误码展示原因（Key 无效、区域不对、网络不可用等）。

## 2. 语音合成：`POST /v1/t2a_v2`

```json
{
  "model": "speech-2.8-turbo",
  "text": "<每片不超过 1200 字的朗读文本>",
  "stream": false,
  "voice_setting": { "voice_id": "Chinese (Mandarin)_News_Anchor", "speed": 1.0, "vol": 1.0, "pitch": 0 },
  "audio_setting": { "sample_rate": 32000, "bitrate": 64000, "format": "mp3", "channel": 1 },
  "output_format": "hex"
}
```

- 成功响应：`data.audio` 为 MP3 文件的十六进制字符串（`hexToBytes` 解码为 `Uint8Array` 再包成 `Blob`）；`extra_info.audio_length`（毫秒）用作分段时长；`extra_info.usage_characters` 为计费字数。
- 业务错误：`base_resp.status_code ≠ 0`（例如 `1004` 参数错误、`1002` 限流、余额不足）。
- 长文本：`splitForTts` 切分为多片（默认 1200 字/片），逐片请求，任一片失败可整体重试（`retry-tts`）。
- 语速：TTS 合成请求里 `speed` 固定 1.0，播放时由 `<audio>.playbackRate` 控制（0.1×–5× 无级调速 + 9 个常用档位），这样历史里的语音不用因语速变化重新合成。

### 可用音色（均经真实接口逐个验证）

| voice_id | 界面名称 | 说明 |
| --- | --- | --- |
| `Chinese (Mandarin)_News_Anchor` | 博物馆讲解员（默认） | 官方描述：专业、播音腔的中年女性新闻主播，标准普通话；端庄沉稳、字正腔圆 |
| `female-chengshu` | 成熟女声 | 端庄知性，稳重大气 |
| `Chinese (Mandarin)_Wise_Women` | 阅历女声 | 从容抒情，娓娓道来 |
| `female-yujie` | 知性女声 | 沉稳自然 |
| `female-tianmei` | 甜美女声 | 清晰亲切 |
| `female-shaonv` | 清亮少女 | 年轻、轻快 |
| `male-qn-jingying` | 青年男声 | 干净沉稳 |
| `male-qn-badao` | 低沉男声 | 有磁性 |
| `Chinese (Mandarin)_Warm_Girl` | 温暖少女 | 柔和、有陪伴感 |
| `Chinese (Mandarin)_Gentleman` | 温润男声 | 温和舒缓 |

### 模型选项

| 用途 | 选项 | 备注 |
| --- | --- | --- |
| 识字 | `MiniMax-M3` | 唯一选项；关闭思考模式后输出干净、速度可接受 |
| 语音 | `speech-2.8-turbo`（默认）、`speech-2.8-hd` | turbo 快且便宜；hd 音质更细腻 |

**为什么不提供 MiniMax-M4 / M3.1-Flash**：实测这两个模型强制 adaptive thinking，传 `thinking:{type:"disabled"}` 会直接返回 400（requires adaptive thinking），输出里会混入思考内容且延迟变长。

## 3. 错误映射

| 触发 | 错误码 | 用户看到的提示 |
| --- | --- | --- |
| HTTP 401/403，或 `base_resp` 2049/1004，或文本含 invalid api key | `AUTH` | API Key 无效或没有权限。请到设置里检查 Key，并确认区域选择（国内站 / 国际站）正确。 |
| HTTP 429，或 `base_resp` 1002，或文本含 rate limit | `RATE_LIMIT` | 请求太频繁或额度受限，请稍等几秒再试。（可重试） |
| 文本含 insufficient / balance / quota / 余额 / 额度 / 欠费 | `QUOTA` | MiniMax 账户额度不足，请到 MiniMax 控制台查看余额或套餐。 |
| HTTP 5xx | `SERVER` | MiniMax 服务暂时不可用，请稍后重试。（可重试） |
| 其他 | `API` | MiniMax 返回错误：<截断到 160 字的服务端说明> |

服务端说明经过 `briefDetail` 截断，不会把长 HTML 或敏感内容带进界面或日志；任何错误消息都不包含 Key。

## 4. 请求失败与重试行为

- 识字失败：照片已写入历史（保留原文可重试状态），结果页显示错误卡片与“重试识字”“去设置”按钮；不合成语音。
- 语音失败：文字已保存；结果页显示“重试朗读”，重试时只重跑 TTS，不重复识字。
- 用户中途返回或重拍：`AbortController` 取消在途请求；取消不会被当成错误提示。
