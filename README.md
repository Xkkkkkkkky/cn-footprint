# 中国足迹地图

在中国地图上标记到访过的地区，记录、备份并导出分享自己的足迹。

## 功能

- **点选 / 画笔标注**：逐一打分或拖拽涂色（选「未达」可擦除），支持 `Ctrl / ⌘ + Z` 撤销。
- **统计与检索**：按 476 个地区汇总总分（满分 2,380）与覆盖率，可按分区、名称或代码检索。
- **GPS 足迹导入**：本地解析 `.gpx` / `.csv` / `.tsv` 坐标并自动匹配地区。
- **本地存储与备份**：自动保存在浏览器 `localStorage`，支持导入导出 JSON 备份（合并或覆盖）。
- **分享图导出**：可自定义标题，导出全图或当前视野 PNG（含已开启的交通图层并注明 OSM 来源）。
- **铁路 / 高速公路图层**：可分别开启，按缩放与视野分级加载（全国概览、约 2.5 倍加载 1,000 km 网格、约 8 倍加载 250 km 网格及匝道）。

## 等级

- **居住（5 分）**：居住 6 个月及以上
- **短居（4 分）**：居住未满 6 个月
- **游玩（3 分）**：曾在当地游览或度假
- **到达（2 分）**：出差 / 换乘 / 休息，未游玩
- **路过（1 分）**：仅经过
- **未达（0 分）**：尚无到访记录

## 说明

- **统计口径**：共 476 个可标注地区（333 个地级行政区、30 个省直辖县级单位、86 个直辖市区县、27 个港澳台分区）。
- **本地隐私**：足迹评分、GPS 文件与备份均在浏览器本地处理；交通图层仅从同源静态文件加载。

## 数据构建与部署

### 行政区底图（`tools/build-atlas.py`）

校验地区 GeoJSON、按省份合并对齐的省级边界，并打包为 `data/atlas-data.js`（可用 `--output` 修改路径，详见 `--help`）：

```bash
# 从 DataV 省级 GeoJSON（仅读取名称与中心点）+ 本地地区 GeoJSON 构建
curl -fsSL https://geo.datav.aliyun.com/areas_v3/bound/100000_full.json \
  | python3 tools/build-atlas.py - --regions ./path/to/regions.geojson

# 或基于现有 data/atlas-data.js 原地重算省级边界
python3 tools/build-atlas.py --from-atlas data/atlas-data.js
```

### 铁路与高速公路图层（`tools/build-transport.py`）

本地构建时，先下载同日期的 [中国大陆（含港澳）](https://download.geofabrik.de/asia/china/index.html) 与 [台湾地区](https://download.geofabrik.de/asia/taiwan/index.html) PBF 文件，再安装依赖、打包并启动本地预览：

```bash
python3 -m venv /tmp/cn-footprint-transport-venv
/tmp/cn-footprint-transport-venv/bin/python -m pip install -r tools/requirements-transport.txt
/tmp/cn-footprint-transport-venv/bin/python tools/build-transport.py \
  --china /path/to/china-latest.osm.pbf \
  --taiwan /path/to/taiwan-latest.osm.pbf
python3 -m http.server --bind 127.0.0.1 8000
```

启动后打开 [http://127.0.0.1:8000/](http://127.0.0.1:8000/) 即可查看。图层默认输出至 `data/transport/`，沿用底图 Albers 投影并在清单中记录快照与坐标参数：大陆区域默认转为 GCJ-02、台湾区域保持 WGS84。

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
- 交通数据：OpenStreetMap [ODbL](https://www.openstreetmap.org/copyright) 提供
- 字体：Noto Serif SC 与 Noto Sans SC（[Noto CJK](https://github.com/notofonts/noto-cjk) · [SIL Open Font License](fonts/)）

## AI声明

- 本项目使用了大量AI生成的代码，可能有未经验证的行为。
