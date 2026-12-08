(() => {
  "use strict";

  const appId = "cn-footprint";
  const maxImportMegabytes = 100;
  const maxImportBytes = maxImportMegabytes * 1024 * 1024;
  const pointsPerBatch = 1000;
  const longitudes = new Set(["lon", "lng", "longitude", "经度"]);
  const latitudes = new Set(["lat", "latitude", "纬度"]);
  const numberPattern = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

  function withoutBom(text) {
    return text.replace(/^\uFEFF/, "");
  }

  function buildBackup(title, ratings) {
    return {
      version: 1,
      app: appId,
      title,
      ratings: Object.fromEntries(ratings),
    };
  }

  function isRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function parseBackup(text, validIds) {
    let backup;
    try {
      backup = JSON.parse(withoutBom(text));
    } catch {
      throw new Error("无法读取备份，文件内容需要是有效的 JSON。");
    }

    if (!isRecord(backup) || backup.app !== appId || backup.version !== 1 ||
        typeof backup.title !== "string" || !isRecord(backup.ratings)) {
      throw new Error("此文件不是受支持的中国足迹备份。");
    }

    const ratings = new Map();
    let skipped = 0;
    for (const [id, score] of Object.entries(backup.ratings)) {
      if (!Number.isInteger(score) || score < 0 || score > 5) {
        throw new Error("备份中有无效评分，足迹评分须为 0 到 5 的整数。");
      }
      if (validIds.has(id)) {
        ratings.set(id, score);
      } else {
        skipped++;
      }
    }
    return { title: backup.title, ratings, skipped };
  }

  function coordinate(value, limit) {
    const raw = value?.trim();
    if (!raw || !numberPattern.test(raw)) return null;
    const number = Number(raw);
    return Math.abs(number) <= limit ? number : null;
  }

  function* gpxPoints(text) {
    const xml = new DOMParser().parseFromString(text, "application/xml");
    if (xml.getElementsByTagNameNS("*", "parsererror").length ||
        xml.documentElement?.localName !== "gpx") {
      throw new Error("无法读取 GPX 文件，请检查文件格式。");
    }

    const trackPointNames = new Set(["trkpt", "rtept", "wpt"]);
    const elements = xml.documentElement.getElementsByTagName("*");
    for (const element of elements) {
      if (trackPointNames.has(element.localName)) {
        yield [element.getAttribute("lon"), element.getAttribute("lat")];
      }
    }
  }

  function* delimitedRows(text, delimiter) {
    let row = [];
    let field = "";
    let quoted = false;
    let closedQuote = false;

    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (quoted) {
        if (char === '"' && text[i + 1] === '"') {
          field += '"';
          i++;
        } else if (char === '"') {
          quoted = false;
          closedQuote = true;
        } else {
          field += char;
        }
      } else if (char === delimiter || char === "\r" || char === "\n") {
        row.push(field);
        field = "";
        closedQuote = false;
        if (char !== delimiter) {
          if (char === "\r" && text[i + 1] === "\n") i++;
          yield row;
          row = [];
        }
      } else if (closedQuote) {
        if (char !== " " && char !== "\t") {
          throw new Error("表格中带引号字段的结尾无效。");
        }
      } else if (char === '"' && !field.trim()) {
        quoted = true;
        field = "";
      } else {
        field += char;
      }
    }

    if (quoted) throw new Error("表格中有未闭合的引号。");
    if (row.length || field.length || closedQuote) yield [...row, field];
  }

  function tableDelimiter(text, extension) {
    const firstLine = text.trimStart().split(/\r\n|[\r\n]/, 1)[0];
    let quoted = false;
    let tabs = 0;
    let commas = 0;

    for (const char of firstLine) {
      if (char === '"') quoted = !quoted;
      if (!quoted && char === "\t") tabs++;
      if (!quoted && char === ",") commas++;
    }
    if (tabs && !commas) return "\t";
    if (commas && !tabs) return ",";
    return extension === "tsv" ? "\t" : ",";
  }

  function* tablePoints(text, extension) {
    const rows = delimitedRows(text, tableDelimiter(text, extension));
    let header = rows.next();
    while (!header.done && header.value.every((field) => !field.trim())) {
      header = rows.next();
    }

    const columns = (header.value ?? []).map((field) => field.trim().toLowerCase());
    const lonIndex = columns.findIndex((name) => longitudes.has(name));
    const latIndex = columns.findIndex((name) => latitudes.has(name));
    if (lonIndex < 0 || latIndex < 0) {
      throw new Error("表格首行须包含经度和纬度列，例如 lon 和 lat。");
    }

    for (const row of rows) yield [row[lonIndex], row[latIndex]];
  }

  async function readTracks(files, pick, onProgress) {
    const sources = Array.from(files);
    if (sources.reduce((bytes, file) => bytes + file.size, 0) > maxImportBytes) {
      const oversizedFile = sources.find((file) => file.size > maxImportBytes);
      if (oversizedFile) {
        throw new Error(`“${oversizedFile.name}”超过 ${maxImportMegabytes} MB，请拆分文件后导入。`);
      }
      throw new Error(`所选轨迹文件合计超过 ${maxImportMegabytes} MB，请分批导入。`);
    }

    const ids = new Set();
    let points = 0;
    let matched = 0;
    let scanned = 0;
    for (const [index, file] of sources.entries()) {
      const extension = file.name.split(".").pop().toLowerCase();
      if (!["gpx", "csv", "tsv"].includes(extension)) {
        throw new Error(`“${file.name}”格式不受支持，请选择 GPX、CSV 或 TSV 文件。`);
      }

      onProgress?.(`正在读取第 ${index + 1}/${sources.length} 个文件…`);
      try {
        const text = withoutBom(await file.text());
        const records = extension === "gpx" ? gpxPoints(text) : tablePoints(text, extension);

        for (const [rawLon, rawLat] of records) {
          const lon = coordinate(rawLon, 180);
          const lat = coordinate(rawLat, 90);
          if (lon !== null && lat !== null) {
            points++;
            const id = pick(lon, lat);
            if (id != null) {
              ids.add(id);
              matched++;
            }
          }

          scanned++;
          if (scanned % pointsPerBatch === 0) {
            onProgress?.(`已处理 ${scanned.toLocaleString("zh-CN")} 行或轨迹点，匹配 ${ids.size} 个地区…`);
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
        }
      } catch (error) {
        throw new Error(`“${file.name}” · ${error.message}`);
      }
    }

    return { ids, points, matched };
  }

  function drawShareLegend(ctx, { mapLeft, mapTop, mapWidth, mapHeight, inset, theme, levels, counts }) {
    const centered = !inset && mapWidth / mapHeight < 0.85;
    const columns = centered ? 3 : 2;
    const rowHeight = 44;
    const columnWidth = 190;
    const paddingX = 20;
    const paddingY = 16;
    const width = columns * columnWidth + paddingX * 2;
    const height = Math.ceil(levels.length / columns) * rowHeight + paddingY * 2;
    const gap = Math.min(24, mapHeight / 10);
    const availableWidth = (inset?.left ?? mapWidth) - gap * 2;
    const bottomGap = inset ? Math.max(gap, mapHeight - inset.top - inset.height) : gap;
    const scale = Math.min(1, availableWidth / width, (mapHeight - gap - bottomGap) / height);
    const left = mapLeft + (centered ? (mapWidth - width * scale) / 2 : gap);
    const top = mapTop + mapHeight - bottomGap - height * scale;
    const { fontFamily = "serif", ink, muted } = theme;

    ctx.save();
    ctx.translate(left, top);
    ctx.scale(scale, scale);
    ctx.fillStyle = theme.surface;
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = theme.lineStrong;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(0, 0, width, height);
    ctx.textBaseline = "middle";

    for (const [index, level] of levels.entries()) {
      const x = paddingX + (index % columns) * columnWidth;
      const y = paddingY + Math.floor(index / columns) * rowHeight;
      ctx.fillStyle = level.color ?? theme.land;
      ctx.beginPath();
      ctx.arc(x + 8, y + 10, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = ink;
      ctx.font = `600 22px ${fontFamily}`;
      ctx.fillText(level.label, x + 28, y + 10, columnWidth - 32);
      ctx.fillStyle = muted;
      ctx.font = `500 18px ${fontFamily}`;
      ctx.fillText(`${level.value} 分 · ${counts[level.value] ?? 0} 个地区`, x + 28, y + 32, columnWidth - 32);
    }
    ctx.restore();
  }

  function renderShareCard({
    map, theme, title, scope, levels, counts, score, total, marked, viewWidth, viewHeight, transportItems = [],
  }) {
    const width = 1600;
    const margin = 60;
    const mapWidth = width - margin * 2;
    const currentAspect = viewWidth / viewHeight;
    const aspect = scope === "current" && Number.isFinite(currentAspect) && currentAspect > 0
      ? currentAspect
      : 1.4;
    const mapHeight = Math.round(mapWidth / aspect);
    const mapTop = 190;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = mapTop + mapHeight + margin;

    const ctx = canvas.getContext("2d");
    const { fontFamily = "serif", ink, muted } = theme;
    ctx.fillStyle = theme.paper;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.textBaseline = "top";
    ctx.fillStyle = ink;
    ctx.font = `700 64px ${fontFamily}`;
    ctx.fillText(title || "中国足迹", margin, 42, mapWidth);

    const totalScore = `总分 ${score.toLocaleString("zh-CN")}`;
    ctx.font = `600 30px ${fontFamily}`;
    ctx.fillText(totalScore, margin, 130);
    const markedLeft = margin + ctx.measureText(totalScore).width + 48;
    ctx.fillStyle = muted;
    ctx.font = `500 30px ${fontFamily}`;
    ctx.fillText(`已标注 ${marked} / ${total}`, markedLeft, 130, width - margin - markedLeft);

    const mapCanvas = document.createElement("canvas");
    mapCanvas.width = mapWidth;
    mapCanvas.height = mapHeight;
    const inset = map.render(mapCanvas, { scope, transportItems });
    ctx.drawImage(mapCanvas, margin, mapTop);
    ctx.strokeStyle = theme.lineStrong;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(margin, mapTop, mapWidth, mapHeight);
    drawShareLegend(ctx, { mapLeft: margin, mapTop, mapWidth, mapHeight, inset, theme, levels, counts });
    const credits = ["Map data from DataV.GeoAtlas (2021.5)"];
    if (transportItems.length) {
      credits.push("Transport data © OpenStreetMap contributors (ODbL 1.0)");
    }
    ctx.fillStyle = muted;
    ctx.font = `500 22px ${fontFamily}`;
    ctx.textBaseline = "top";
    ctx.fillText(credits.join(" . "), margin, mapTop + mapHeight + 21, mapWidth);

    return canvas;
  }

  window.ChinaFootprintIO = { buildBackup, parseBackup, readTracks, renderShareCard };
})();
