# 中国足迹地图

在中国地图上标记到访过的地区，记录、备份并导出分享自己的足迹。

## 功能

- **点选 / 画笔标注**：支持逐一打分或按住拖拽涂色（选「未达」可擦除），支持撤销（`Ctrl / ⌘ + Z`）。
- **统计与检索**：按 476 个地区汇总总分（满分 2,380）与覆盖率，支持按分区、名称或行政区代码检索。
- **GPS 足迹导入**：本地解析 `.gpx` / `.csv` / `.tsv` 坐标并自动匹配地区。
- **本地存储与备份**：自动保存至浏览器 `localStorage`，支持 JSON 备份导入与导出（合并或覆盖）。
- **分享图导出**：可自定义标题，导出全图或当前视野的 PNG 图片。
- **铁路 / 高速公路**：分别开启图层，随缩放和视野加载线路。

## 等级

- **居住（5 分）**：居住 6 个月及以上
- **短居（4 分）**：居住未满 6 个月
- **游玩（3 分）**：曾在当地游览或度假
- **到达（2 分）**：出差 / 换乘 / 休息，未游玩
- **路过（1 分）**：仅经过
- **未达（0 分）**：尚无到访记录

## 说明

- **统计**：共 476 个可标注地区（333 个地级行政区、30 个省直辖县级单位、86 个直辖市区县、27 个港澳台分区）。
- **隐私**：足迹评分、GPS 文件和备份均在浏览器本地处理。交通图层从同源静态文件加载。


## 数据工具（`tools/build-atlas.py`）

校验并打包前端静态数据，同时按所属省份合并地区边界生成严密对齐的省级边界。

```bash
# 从 DataV 省级 GeoJSON（仅读取名称与中心坐标）+ 本地地区 GeoJSON 构建
curl -fsSL https://geo.datav.aliyun.com/areas_v3/bound/100000_full.json \
  | python3 tools/build-atlas.py - --regions ./path/to/regions.geojson

# 或基于现有 data/atlas-data.js 原地重新合并省级边界
python3 tools/build-atlas.py --from-atlas data/atlas-data.js
```

可通过 `--output` 指定输出路径（默认 `data/atlas-data.js`），完整参数见 `python3 tools/build-atlas.py --help`。

## 铁路和高速公路图层

地图上方的「铁路」和「高速公路」可以分别开启。全国视图加载相应图层的简化概览。放大到约 2.5 倍和 8 倍时，分别读取视野内约 1,000 公里和 250 公里的 Albers 网格。匝道随最细一级加载。全图及当前视野的 PNG 会使用开启的图层，并注明 OSM 来源。

在构建机下载对应日期的 [中国（含港澳）](https://download.geofabrik.de/asia/china/index.html) 和 [台湾](https://download.geofabrik.de/asia/taiwan/index.html) PBF，再运行以下命令。

```bash
python3 -m venv /tmp/cn-footprint-transport-venv
/tmp/cn-footprint-transport-venv/bin/python -m pip install -r tools/requirements-transport.txt
/tmp/cn-footprint-transport-venv/bin/python tools/build-transport.py \
  --china /path/to/china-latest.osm.pbf \
  --taiwan /path/to/taiwan-latest.osm.pbf
python3 -m http.server --bind 127.0.0.1 8000
```

打开 [本地预览](http://127.0.0.1:8000/) 即可查看图层。默认生成到 `data/transport/`。清单记录快照和坐标设置。中国区域默认转为 GCJ-02，台湾默认使用 WGS84。可通过 `--china-crs` 和 `--taiwan-crs` 覆盖，再用同一套 Albers 参数构建。现有底图的边界简化和源数据精度会限制局部叠合精度。

部署到 GitHub Pages 时，在仓库的 Pages 设置中将来源选为 GitHub Actions，然后手动运行「发布足迹地图」。工作流在构建机下载 PBF，只上传网页和处理过的交通图层。

铁路和高速公路数据来自 OpenStreetMap 贡献者，派生线路文件按 [ODbL](https://www.openstreetmap.org/copyright) 提供。

## 项目结构

```text
.
├── index.html            # 页面结构、图标定义与交互对话框
├── styles.css            # 响应式布局与明暗主题样式
├── map.js                # Albers 投影、Canvas 地图渲染与缩放/点选/画笔交互
├── io.js                 # JSON 备份校验、GPX/CSV/TSV 轨迹解析与分享图生成
├── transport.js          # 交通图层的分块加载与解码
├── app.js                # 应用状态、统计汇总、地区检索、撤销栈与本地存储
├── data/
│   └── atlas-data.js     # 前端加载的地图矢量数据（由 build-atlas.py 生成）
└── tools/
    ├── build-atlas.py    # GeoJSON 校验与 atlas-data.js 打包工具
    └── build-transport.py # OSM 线路筛选、坐标转换和分级打包
```

## 参考与致谢

- 参考来源1：[china-ex（中国制霸生成器）](https://github.com/itorr/china-ex)
- 参考来源2：[制县传说](https://zhung.com.tw/japanex/)
- 地图数据：[阿里云 DataV.GeoAtlas](https://datav.aliyun.com/portal/school/atlas/area_selector)
- 使用 Noto Serif SC 与 Noto Sans SC。 [Noto CJK](https://github.com/notofonts/noto-cjk) · [SIL Open Font License](fonts/)

## AI声明

- 本项目使用了大量AI生成的代码，可能有未经验证的行为。
