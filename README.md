# 中国足迹

在中国地图上标记到访过的地区，记录、备份并导出分享自己的足迹。

纯前端静态实现，无需后端与构建步骤；地图细化至 476 个地级及细分行政区，支持离线打开，也可直接部署到 GitHub Pages。

## 创意来源

本项目的核心玩法与分级打分创意来自 [@itorr](https://github.com/itorr) 的开源项目 **[china-ex（中国制霸生成器）](https://github.com/itorr/china-ex)**（其创意源头参考自 [制县传说](https://zhung.com.tw/japanex/)）。

在「为去过的地区分级打分、统计总分并生成图片分享」的基础上，本项目将填色粒度从 34 个省级行政区进一步细化至地级市、省直辖县级单位、直辖市区县及港澳分区，并补充了缩放浏览、画笔涂色、GPS 轨迹自动匹配和 JSON 备份等功能。

## 功能

- **点选与画笔双模式标注**：支持点击地图或右侧列表逐一打分，也支持选定画笔等级后按住拖拽连续涂色（选中「没去过」即可擦除）。
- **实时统计与地区检索**：自动汇总总分（满分 2,380 分）、已标注地区数、足迹覆盖率与各等级计数；支持按七大地理分区浏览，或按省、市、区县名称及行政区代码搜索，支持筛选「全部 / 已标注 / 未标注」。
- **可缩放矢量地图**：基于 Canvas 与 Albers 等积圆锥投影绘制，内置南海诸岛附图与经纬网；支持滚轮缩放、双指缩放、拖拽平移、按省聚焦，以及放大后自动显示地级/区县名称。
- **GPS 足迹导入**：支持在浏览器本地解析 `.gpx`（`trkpt` / `rtept` / `wpt`）及包含经纬度列的 `.csv` / `.tsv` 文件，按坐标点自动匹配并标注对应地区（单文件上限 16 MB，单次合计上限 64 MB；已有更高评分时保留较高分）。
- **本地存储与 JSON 备份**：标注记录与地图标题自动保存至浏览器 `localStorage`，再次打开即可继续更新；支持导出/导入 JSON 备份（「合并并保留较高分」或「覆盖现有记录」）。
- **导出分享图片**：支持自定义地图标题，选择导出「全图」或「当前视野」，生成带总分、已标注计数与图例的 PNG 分享图。
- **其他体验细节**：支持多步撤销（最多 80 步，`Ctrl / ⌘ + Z`）以及跟随系统或手动切换的明暗主题。

## 关于等级

默认提供 6 档评分（0～5 分）：

| 等级 | 分值 | 说明 |
| --- | --- | --- |
| 居住 | 5 分 | 居住 6 个月及以上 |
| 短居 | 4 分 | 居住未满 6 个月 |
| 游玩 | 3 分 | 曾在当地游览或度假 |
| 到达 | 2 分 | 出差 / 换乘 / 休息，未游玩 |
| 路过 | 1 分 | 仅经过 |
| 没去过 | 0 分 | 尚无到访记录 |

## 说明

- **统计口径**：全图共 **476 个可标注地区**，涵盖中国 34 个省级行政区，包括 333 个地级行政区、30 个省直辖县级单位、86 个直辖市区县、26 个港澳地图分区，以及台湾省整体计 1 个（代码 `710000`）。
- **边界与附图**：地图中的粗实线为省级边界，细实线为可标注地区边界，经纬网由页面绘制；南海诸岛与九段线要素（`100000_JD`）以右下角附图呈现，且附图内同样支持点击与涂色。
- **隐私与离线**：所有足迹记录、GPS 轨迹解析、备份读写和图片生成均在本地浏览器完成，不向任何服务器上传数据。

## 使用与运行

项目为纯静态网页，克隆或下载仓库后直接用浏览器打开 `index.html` 即可使用；也可启动任意本地静态服务访问：

```bash
python3 -m http.server 8000
```

然后访问 `http://localhost:8000`。

### 操作提示

- **快捷打分**：打开地区评分弹窗时，按键盘数字键 `0`～`5` 可直接评分；在画笔模式下按 `0`～`5` 可切换当前画笔等级。
- **撤销与关闭**：按 `Ctrl + Z` / `⌘ + Z` 撤销上一步标注操作；按 `Esc` 关闭评分弹窗或下拉菜单。
- **画笔模式平移**：处于画笔模式时，可用鼠标右键或中键拖拽平移地图。
- **浏览器建议**：移动端建议使用系统自带浏览器打开，避免应用内浏览器限制本地存储或 PNG 图片下载。

## 数据工具（`tools/`）

仓库中的 `tools/build-atlas.py` 是用于生成运行时地图数据 `data/atlas-data.js` 的离线打包脚本（仅依赖 Python 3 标准库，无需安装额外包）。

### 功能说明

1. **合并两套 GeoJSON**：将全国省级边界 GeoJSON（34 个省级行政区）与本地地区级 GeoJSON 合并打包，同时提取南海诸岛要素（`adcode == "100000_JD"`）。
2. **补充元数据**：自动为各省级行政区匹配七大地理分区（华北、东北、华东、华中、华南、西南、西北）与省级简称，并通过 `acroutes` / `parent.adcode` 建立每个地区与所属省级行政区的映射。
3. **完整性校验**：自动校验所有要素的 `adcode`、`name`、`centroid`/`center` 与 `Polygon`/`MultiPolygon` 几何坐标；强制检查 34 个省级行政区完整、可标注地区数量严格为 476 个、每个省级行政区均有下辖地区、台湾省对应唯一地区 `710000`，以及南海要素存在且唯一。
4. **输出免跨域静态数据**：将结果按行政区代码排序并序列化为紧凑 JSON，包裹为传统脚本 `window.CN_ATLAS = ...;` 写入 `data/atlas-data.js`，使网页即使通过 `file://` 直接离线打开也不会触发浏览器 CORS 限制。

### 命令用法

```bash
python3 tools/build-atlas.py [-h] [--regions REGIONS] [--output OUTPUT] provinces
```

**参数说明：**

| 参数 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `provinces` | 是 | — | DataV 省级 GeoJSON 文件路径；传入 `-` 表示从标准输入（`stdin`）读取 |
| `--regions` | 否 | `<仓库根目录>/中华人民共和国.geojson` | 本地地区级 GeoJSON 文件路径 |
| `--output` | 否 | `data/atlas-data.js` | 输出的 JavaScript 数据文件路径（不可与任一输入路径重合） |

**使用示例：**

1. 直接从 DataV 拉取全国省级 GeoJSON 并通过管道传入，配合本地地区 GeoJSON 重新生成 `data/atlas-data.js`：

```bash
curl -fsSL https://geo.datav.aliyun.com/areas_v3/bound/100000_full.json \
  | python3 tools/build-atlas.py - --regions ./path/to/regions.geojson
```

2. 使用本地已下载的省级与地区级 GeoJSON 文件，并指定输出路径：

```bash
python3 tools/build-atlas.py ./100000_full.json \
  --regions ./path/to/regions.geojson \
  --output ./data/atlas-data.js
```

3. 查看脚本帮助：

```bash
python3 tools/build-atlas.py --help
```

> 输入的两份文件须为 DataV.GeoAtlas 风格的 GeoJSON `FeatureCollection`（每个要素的 `properties` 包含 `adcode`、`name` 及 `centroid` 或 `center`，地区级要素包含 `acroutes` 或 `parent.adcode`，且地区级数据中包含 `adcode` 为 `100000_JD` 的南海要素）。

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

- 创意来源：[itorr/china-ex（中国制霸生成器）](https://github.com/itorr/china-ex)
- 地图数据：[阿里云 DataV.GeoAtlas](https://datav.aliyun.com/portal/school/atlas/area_selector)
