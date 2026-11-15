# 提示词模板

内置模板由主进程构建时打包。fitting.ts 用同一套人物保留与视角约束组合出六类换装模板。output.ts 定义保持原背景、纯白影棚、浅灰影棚三个出片模板。

## 自定义模板

在工作台打开「换装模板」或「出片模板」，选择一套模板，点击「另存为自定义模板」。程序在当前数据目录的 templates 子目录原子写入一份独立的 UTF-8 JSON，文件名是 UUID 加 .json。可以修改副本中的英文文案，保存后重新打开列表或预览即可读取。保留文件名与 ID 的对应关系。正在被任务引用的模板需先切换到其他模板，再从界面删除。

两种 JSON 均包含以下字段。

| 字段 | 用途 |
| --- | --- |
| version | 数字 1 |
| id | 程序生成，格式为 custom/ 加文件名中的 UUID |
| kind | fitting（换装）或 output（出片） |
| name | 界面显示名 |

### 换装模板

- outfitTypes 是适用品类数组，取值为 top、pants、skirt、dress、top+pants、top+skirt。
- angles 对象必须提供 front、side、back 三段英文。每段必须包含 pictureRoles、baseClothing、g1、textOnly 占位符。双件模板还须包含 g2，侧面段还须包含 sideFacing。
- garmentDescription 为每件服装描述的格式，必须包含 label 和 description 两个占位符。服装描述保持用户输入的语言。
- 占位符用双花括号书写，例如 {{pictureRoles}}。

| 占位符 | 展开内容 |
| --- | --- |
| pictureRoles | 按实际 Picture 编号写出角色、服装归属、视角与镜像。特写和正面一致性成片各有用途限制 |
| baseClothing | 用户提供的底图穿着 |
| g1 / g2 | 服装品类、显示名与该服装实际主参考编号 |
| sideFacing | 已知朝向时为朝左或朝右的 90 度侧面，未知时要求沿用底图侧面 |
| textOnly | 当前角度标记为文字替代的服装结构，逐件说明 |
| label / description | 服装标签与用户描述 |

### 出片模板

- text 是完整的画面句，指定背景、光线与取景。
- defaultOutput 包含 width、height、candidates、seedMode、seed。宽高 0 表示跟随模特底图，候选数为 1–4，种子模式为 fixed 或 random。
- 「应用」更新画面句。点击「使用模板默认出片设置」会明确应用尺寸、候选数和种子参数。任务的当前参数也可在「出片设置」中单独修改。

自定义副本只保存模板本身。任务中的服装描述、通用补充和角度补充在预览时现场读取。
