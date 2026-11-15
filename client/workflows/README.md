# H3 试穿工作流

`fitting.h3@1.json` 描述发给 ComfyUI `POST /prompt` 的节点图。节点 1–8 的编号对应试跑工作流。构建时将 `inputs` 中形如 `$字段` 的值替换成 JobSpec 中的原始字符串或数字，`$prefix` 替换成 `garment-studio/<任务 ID>/<作业 ID>_c<从 1 开始的候选号>`。连线用 `[上游节点编号, 输出索引]` 表示。

构建器按 Picture 顺序从节点 21 起添加 LoadImage，将上传返回的输入路径写入其 `image`，并在节点 4 添加对应的 `images.image_n` 连线。模板通过 JSON import 随主进程打包。
