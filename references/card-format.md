# card.json：贺卡的全部内容

网页只读项目文件夹里的 `card.json` 和它提到的文件。`new_card.py` 会建好它；网页里点“保存到贺卡”也会改写它（改之前把旧的存成 `card.backup.json`）。你一般不用手改，要改时保持下面的格式。

```json
{
  "title": "Merry Christmas",
  "to": "小林同学",
  "from": "阿杰",
  "message": "小林：\n圣诞快乐！今年辛苦啦。\n明年也要一起去看雪。",
  "date": "2026.12.25",
  "photos": [
    {"src": "photos/001.jpg", "caption": "第一次一起看雪"},
    {"src": "photos/002.jpg", "caption": ""}
  ],
  "cover": "cover.png",
  "mini": "mini/santa.jpg",
  "minis": ["mini/m20261127223113_00.jpg"],
  "music": "music/bgm.mp3",
  "theme": "classic"
}
```

| 字段 | 说明 | 没写时 |
|---|---|---|
| `title` | 祝福的大标题（星星炸出的火花写出来的第一行） | `Merry Christmas` |
| `to` | 送给谁：封面上的“To 某某”、网页标题、祝福副标题 | `亲爱的你` |
| `from` | 署名：祝福最后的“—— 某某” | 不显示署名 |
| `message` | 祝福语，`\n` 分行；太长会自动折行 | 一段示例祝福 |
| `date` | 日期，祝福最后一行 | 不显示 |
| `photos` | 挂在树上的照片，按顺序；`caption` 是看大图时的说明 | 12 张示例占位图 |
| `cover` | AI 照片拼贴图，挂在树上第一张（见 `cover-art.md`） | 没有 |
| `mini` | 贺卡自带的吉祥物：白底全身图，网页自动抠图（见 `mini-figure.md`） | 内置圣诞老人；写 `""` 就不要 |
| `minis` | 在网页里做好、保存下来的吉祥物（已经按虚线轮廓对齐的图） | 没有 |
| `music` | 背景音乐 | `music/bgm.mp3`；写 `""` 用网页合成的圣诞曲 |
| `theme` | 配色，目前只有 `classic` | `classic` |

路径都相对于项目文件夹，文件要真的在那里。照片建议 JPEG / PNG / WebP，长边 2000 以内就够清楚。
