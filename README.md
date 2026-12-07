# 中国足迹

在中国地图上标记到访过的地区，记录、备份并导出分享自己的足迹。

## 功能

- **点选 / 画笔标注**：支持逐一打分或按住拖拽涂色（选「未达」可擦除），支持撤销（`Ctrl / ⌘ + Z`）。
- **统计与检索**：按 476 个地区汇总总分（满分 2,380）与覆盖率，支持按分区、名称或行政区代码检索。
- **GPS 足迹导入**：本地解析 `.gpx` / `.csv` / `.tsv` 坐标并自动匹配地区。
- **本地存储与备份**：自动保存至浏览器 `localStorage`，支持 JSON 备份导入与导出（合并或覆盖）。
- **分享图导出**：可自定义标题，导出全图或当前视野的 PNG 图片。

## 等级

- **居住（5 分）**：居住 6 个月及以上
- **短居（4 分）**：居住未满 6 个月
- **游玩（3 分）**：曾在当地游览或度假
- **到达（2 分）**：出差 / 换乘 / 休息，未游玩
- **路过（1 分）**：仅经过
- **未达（0 分）**：尚无到访记录

## 说明

- **统计**：共 476 个可标注地区（333 个地级行政区、30 个省直辖县级单位、86 个直辖市区县、27 个港澳台分区）。
- **隐私**：所有数据处理均在浏览器本地完成，不上传服务器。

## 使用

纯静态网页，直接用浏览器打开 `index.html` 即可使用（或运行 `python3 -m http.server` 本地访问）。

- 快捷操作：数字键 `0`～`5` 打分或切换画笔，`Ctrl / ⌘ + Z` 撤销，画笔模式下右键/中键拖拽平移地图。

## 数据工具（`tools/build-atlas.py`）

仅依赖 Python 3 标准库，用于校验并打包前端静态数据 `data/atlas-data.js`，同时按所属省份合并地区边界生成严密对齐的省级边界。

```bash
# 从 DataV 省级 GeoJSON（仅读取名称与中心坐标）+ 本地地区 GeoJSON 构建
curl -fsSL https://geo.datav.aliyun.com/areas_v3/bound/100000_full.json \
  | python3 tools/build-atlas.py - --regions ./path/to/regions.geojson

# 或基于现有 data/atlas-data.js 原地重新合并省级边界
python3 tools/build-atlas.py --from-atlas data/atlas-data.js
```

可通过 `--output` 指定输出路径（默认 `data/atlas-data.js`），完整参数见 `python3 tools/build-atlas.py --help`。

## 项目结构

```text
.
├── index.html            # 页面结构、图标定义与交互对话框
├── styles.css            # 响应式布局与明暗主题样式
├── map.js                # Albers 投影、Canvas 地图渲染与缩放/点选/画笔交互
├── io.js                 # JSON 备份校验、GPX/CSV/TSV 轨迹解析与分享图生成
├── app.js                # 应用状态、统计汇总、地区检索、撤销栈与本地存储
├── data/
│   └── atlas-data.js     # 前端加载的地图矢量数据（由 build-atlas.py 生成）
└── tools/
    └── build-atlas.py    # GeoJSON 校验与 atlas-data.js 打包工具
```

## 参考与致谢

- 参考来源：[china-ex（中国制霸生成器）](https://github.com/itorr/china-ex)
- 参考来源：[制县传说](https://zhung.com.tw/japanex/)
- 地图数据：[阿里云 DataV.GeoAtlas](https://datav.aliyun.com/portal/school/atlas/area_selector)

## AI声明

- 本项目使用了大量AI生成的代码，可能有未经验证的行为。
