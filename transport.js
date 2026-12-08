(() => {
  "use strict";

  const layerIds = ["highway", "rail"];
  const maxRequests = 6;
  const maxCachedTiles = 96;
  const defaultGridOrigin = [0, 0];

  function decodeTile(buffer) {
    const bytes = new DataView(buffer);
    if (bytes.byteLength < 40 || bytes.getUint32(0) !== 0x434e5452 ||
        bytes.getUint16(4, true) !== 1 || bytes.getUint16(6, true) !== 0) {
      throw new Error("交通图层文件格式不正确。");
    }
    const originX = bytes.getFloat64(8, true);
    const originY = bytes.getFloat64(16, true);
    const scale = bytes.getFloat64(24, true);
    if (![originX, originY, scale].every(Number.isFinite) || scale <= 0) {
      throw new Error("交通图层坐标无效。");
    }
    const mainCount = bytes.getUint32(32, true);
    const linkCount = bytes.getUint32(36, true);
    if (mainCount + linkCount > (bytes.byteLength - 40) / 10) {
      throw new Error("交通图层文件不完整。");
    }
    let offset = 40;

    function paths(count) {
      if (!count) return null;
      const path = new Path2D();
      for (let line = 0; line < count; line += 1) {
        if (offset + 2 > bytes.byteLength) throw new Error("交通图层文件不完整。");
        const points = bytes.getUint16(offset, true);
        offset += 2;
        if (points < 2 || offset + points * 4 > bytes.byteLength) {
          throw new Error("交通图层线段不完整。");
        }
        for (let index = 0; index < points; index += 1) {
          const x = originX + bytes.getUint16(offset, true) * scale;
          const y = originY + bytes.getUint16(offset + 2, true) * scale;
          if (index === 0) path.moveTo(x, y);
          else path.lineTo(x, y);
          offset += 4;
        }
      }
      return path;
    }

    const main = paths(mainCount);
    const links = paths(linkCount);
    if (offset !== bytes.byteLength) throw new Error("交通图层文件长度不正确。");
    return { main, links };
  }

  function parseManifest(manifest) {
    const projection = manifest?.projection;
    const { coarse, fine } = manifest?.thresholds || {};
    if (manifest?.version !== 1 || projection?.type !== "albers-cn-unit" ||
        projection?.parallels?.join(",") !== "25,47" || projection?.origin?.join(",") !== "105,35" ||
        projection.yAxis !== "south-positive" ||
        !Number.isFinite(coarse) || !Number.isFinite(fine) || coarse <= 0 || fine <= coarse) {
      throw new Error("交通图层清单与当前地图不兼容。");
    }
    for (const name of layerIds) {
      const layer = manifest.layers?.[name];
      if (typeof layer?.overview?.file !== "string") {
        throw new Error("交通图层清单缺少概览。");
      }
      for (const level of ["z1", "z2"]) {
        const grid = layer[level];
        if (grid?.tileSize !== (level === "z1" ? 0.16 : 0.04) ||
            grid.origin?.join(",") !== defaultGridOrigin.join(",") ||
            typeof grid.pattern !== "string" || !grid.pattern.includes("{x}_{y}") ||
            !Array.isArray(grid.tiles)) {
          throw new Error("交通图层清单缺少有效的分块信息。");
        }
        grid.tiles = new Set(grid.tiles);
      }
    }
    return manifest;
  }

  function overview(layer, name) {
    return { name, file: layer.overview.file, level: "overview", bounds: null };
  }

  function tileAt(layer, name, level, x, y) {
    const grid = layer[level];
    if (!grid.tiles.has(x + "_" + y)) return null;
    const s = grid.tileSize;
    return {
      name,
      file: grid.pattern.replace("{x}", String(x)).replace("{y}", String(y)),
      level, x, y,
      bounds: [x * s, y * s, (x + 1) * s, (y + 1) * s],
    };
  }

  class ChinaFootprintTransport {
    constructor() {
      this.base = new URL("./data/transport/", document.baseURI);
      this.manifest = null;
      this.manifestRequest = null;
      this.tiles = new Map();
      this.requests = new Map();
    }

    async fetchFile(file, options = {}) {
      const url = new URL(file, this.base);
      if (url.origin !== this.base.origin || !url.pathname.startsWith(this.base.pathname)) {
        throw new Error("交通图层文件路径无效。");
      }
      const response = await fetch(url, { signal: AbortSignal.timeout(12000), ...options });
      if (!response.ok) {
        const error = new Error("交通图层数据暂不可用。");
        error.status = response.status;
        throw error;
      }
      return response;
    }

    loadManifest() {
      if (this.base.protocol === "file:") {
        return Promise.reject(new Error("请通过本地网页服务打开地图以加载交通图层。"));
      }
      if (!this.manifestRequest) {
        this.manifestRequest = this.fetchFile("manifest.json", { cache: "no-cache" })
          .then((response) => response.json())
          .then((manifest) => {
            this.manifest = parseManifest(manifest);
            return this.manifest;
          })
          .catch((error) => {
            this.manifestRequest = null;
            throw error;
          });
      }
      return this.manifestRequest;
    }

    visible(view, layers) {
      if (!this.manifest) return [];
      const { coarse, fine } = this.manifest.thresholds;
      const level = view.zoom >= fine ? "z2" : view.zoom >= coarse ? "z1" : "overview";
      const visible = [];
      for (const name of layerIds) {
        if (!layers.includes(name)) continue;
        const layer = this.manifest.layers[name];
        if (level === "overview") {
          visible.push(overview(layer, name));
          continue;
        }
        const s = layer[level].tileSize;
        const [left, top, right, bottom] = view.bounds.map((value) => Math.floor(value / s));
        for (let y = top; y <= bottom; y += 1) {
          for (let x = left; x <= right; x += 1) {
            const item = tileAt(layer, name, level, x, y);
            if (item) visible.push(item);
          }
        }
      }
      const [left, top, right, bottom] = view.bounds;
      const centerX = (left + right) / 2;
      const centerY = (top + bottom) / 2;
      const distance = ({ bounds }) => bounds
        ? Math.hypot((bounds[0] + bounds[2]) / 2 - centerX, (bounds[1] + bounds[3]) / 2 - centerY)
        : 0;
      return visible.sort((a, b) => distance(a) - distance(b));
    }

    cache(item, paths) {
      this.tiles.set(item.file, { ...paths, pinned: item.level === "overview" });
      if (this.tiles.size > maxCachedTiles) {
        for (const [file, tile] of this.tiles) {
          if (tile.pinned) continue;
          this.tiles.delete(file);
          break;
        }
      }
    }

    cached(file) {
      const tile = this.tiles.get(file);
      if (tile) {
        this.tiles.delete(file);
        this.tiles.set(file, tile);
      }
      return tile;
    }

    async readTile(file) {
      const response = await this.fetchFile(file);
      let buffer = await response.arrayBuffer();
      const prefix = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 2));
      // A host can also serve the same payload with Content-Encoding: gzip.
      if (prefix[0] === 0x1f && prefix[1] === 0x8b) {
        const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream("gzip"));
        buffer = await new Response(stream).arrayBuffer();
      }
      return decodeTile(buffer);
    }

    async loadTile(item, signal) {
      while (true) {
        signal?.throwIfAborted();
        if (this.cached(item.file)) return;
        const pending = this.requests.get(item.file);
        if (pending) return pending;
        if (this.requests.size < maxRequests) break;
        await Promise.race(Array.from(this.requests.values(), (request) => request.catch(() => {})));
      }
      const request = this.readTile(item.file)
        .then((paths) => this.cache(item, paths))
        .finally(() => this.requests.delete(item.file));
      this.requests.set(item.file, request);
      return request;
    }

    cachedPaths(item) {
      const exact = this.cached(item.file);
      if (exact) return exact;
      if (item.level === "overview") return null;
      const layer = this.manifest.layers[item.name];
      if (item.level === "z2") {
        const parent = tileAt(layer, item.name, "z1", Math.floor(item.x / 4), Math.floor(item.y / 4));
        const paths = parent && this.cached(parent.file);
        if (paths) return { ...paths, clip: item.bounds };
      }
      const paths = this.cached(layer.overview.file);
      return paths && { ...paths, clip: item.bounds };
    }

    drawItems(view, layers) {
      return this.visible(view, layers).flatMap((item) => {
        const paths = this.cachedPaths(item);
        return paths?.main || paths?.links ? [{ ...item, ...paths }] : [];
      });
    }

    async load(view, layers, { signal, onUpdate } = {}) {
      if (!layers.length) return { items: [], failed: 0 };
      const manifestRequest = this.loadManifest();
      await manifestRequest;
      signal?.throwIfAborted();
      const wanted = this.visible(view, layers);
      const results = await Promise.allSettled(wanted.map(async (item) => {
        await this.loadTile(item, signal);
        if (!signal?.aborted) onUpdate?.();
      }));
      signal?.throwIfAborted();
      const failures = results.filter((result) => result.status === "rejected");
      if (this.manifestRequest === manifestRequest &&
          failures.some(({ reason }) => reason?.status === 404)) {
        // A Pages deployment can retire the version named by a cached manifest.
        this.manifestRequest = null;
      }
      return { items: this.drawItems(view, layers), failed: failures.length };
    }
  }

  window.ChinaFootprintTransport = ChinaFootprintTransport;
})();
