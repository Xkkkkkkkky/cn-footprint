(() => {
  "use strict";

  const radians = Math.PI / 180;
  const firstParallel = 25 * radians;
  const secondParallel = 47 * radians;
  const cone = (Math.sin(firstParallel) + Math.sin(secondParallel)) / 2;
  const albersConstant = Math.cos(firstParallel) ** 2 + 2 * cone * Math.sin(firstParallel);
  const originRadius = Math.sqrt(albersConstant - 2 * cone * Math.sin(35 * radians)) / cone;
  const hitCellSize = 0.035;
  const hainan = "460000";
  const sansha = "460300";
  const southCutoff = 18;
  const attributionHeight = 22;

  function project(lon, lat) {
    const angle = cone * (lon - 105) * radians;
    const radius = Math.sqrt(albersConstant - 2 * cone * Math.sin(lat * radians)) / cone;
    return [radius * Math.sin(angle), radius * Math.cos(angle) - originRadius];
  }

  function toPolygons(geometry) {
    return geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  }

  function emptyBounds() {
    return [Infinity, Infinity, -Infinity, -Infinity];
  }

  function extend(bounds, other) {
    bounds[0] = Math.min(bounds[0], other[0]);
    bounds[1] = Math.min(bounds[1], other[1]);
    bounds[2] = Math.max(bounds[2], other[2]);
    bounds[3] = Math.max(bounds[3], other[3]);
  }

  function boundsIntersect(a, b) {
    return a[0] <= b[2] && a[1] <= b[3] && a[2] >= b[0] && a[3] >= b[1];
  }

  function polygonShape(rings) {
    const path = new Path2D();
    const bounds = emptyBounds();
    const projectedRings = [];
    let northernmost = -Infinity;
    let area = 0;

    for (const ring of rings) {
      if (ring.length < 3) continue;
      const points = new Float64Array(ring.length * 2);
      let ringArea = 0;
      for (let index = 0; index < ring.length; index += 1) {
        const [lon, lat] = ring[index];
        const [x, y] = project(lon, lat);
        points[index * 2] = x;
        points[index * 2 + 1] = y;
        extend(bounds, [x, y, x, y]);
        northernmost = Math.max(northernmost, lat);
        if (index === 0) {
          path.moveTo(x, y);
        } else {
          path.lineTo(x, y);
          ringArea += points[index * 2 - 2] * y - x * points[index * 2 - 1];
        }
      }
      ringArea += points.at(-2) * points[1] - points[0] * points.at(-1);
      area += (projectedRings.length ? -1 : 1) * Math.abs(ringArea);
      projectedRings.push(points);
      path.closePath();
    }
    return { path, bounds, projectedRings, northernmost, area };
  }

  function makeShape(record, cutSouth) {
    const pieces = toPolygons(record.geometry).map(polygonShape);
    const extent = emptyBounds();
    const mainExtent = emptyBounds();
    const path = new Path2D();
    const mainPath = new Path2D();

    for (const piece of pieces) {
      extend(extent, piece.bounds);
      path.addPath(piece.path);
      piece.main = !cutSouth || piece.northernmost >= southCutoff;
      if (piece.main) {
        extend(mainExtent, piece.bounds);
        mainPath.addPath(piece.path);
      }
    }

    return {
      ...record,
      pieces,
      extent,
      mainExtent,
      path,
      mainPath,
      labelPoint: record.center ? project(...record.center) : null,
    };
  }

  function gridPath(west, east, south, north, interval) {
    const path = new Path2D();
    function addLine(first, last, at) {
      const count = Math.ceil(last - first);
      for (let index = 0; index <= count; index += 1) {
        const point = at(first + (last - first) * index / count);
        if (index === 0) path.moveTo(...point);
        else path.lineTo(...point);
      }
    }

    for (let lon = Math.ceil(west / interval) * interval; lon <= east; lon += interval) {
      addLine(south, north, (lat) => project(lon, lat));
    }
    for (let lat = Math.ceil(south / interval) * interval; lat <= north; lat += interval) {
      addLine(west, east, (lon) => project(lon, lat));
    }
    return path;
  }

  function rectangleExtent(west, east, south, north) {
    const bounds = emptyBounds();
    for (let lon = west; lon <= east; lon += 1) {
      for (const lat of [south, north]) {
        const [x, y] = project(lon, lat);
        extend(bounds, [x, y, x, y]);
      }
    }
    return bounds;
  }

  function ringContains(points, x, y) {
    let inside = false;
    for (let index = 0, previous = points.length - 2; index < points.length; previous = index, index += 2) {
      const x0 = points[previous];
      const y0 = points[previous + 1];
      const x1 = points[index];
      const y1 = points[index + 1];
      if ((y0 > y) !== (y1 > y) && x < x0 + (x1 - x0) * (y - y0) / (y1 - y0)) {
        inside = !inside;
      }

      // Count a point on a shared edge as a hit regardless of ring winding.
      const epsilon = 1e-12;
      if (x >= Math.min(x0, x1) - epsilon && x <= Math.max(x0, x1) + epsilon &&
          y >= Math.min(y0, y1) - epsilon && y <= Math.max(y0, y1) + epsilon &&
          Math.abs((x - x0) * (y1 - y0) - (y - y0) * (x1 - x0)) <=
            epsilon * (Math.abs(x1 - x0) + Math.abs(y1 - y0))) {
        return 2;
      }
    }
    return Number(inside);
  }

  function polygonContains(piece, x, y) {
    const [left, top, right, bottom] = piece.bounds;
    if (x < left || x > right || y < top || y > bottom) return false;

    let inside = false;
    for (const ring of piece.projectedRings) {
      const hit = ringContains(ring, x, y);
      if (hit === 2) return true;
      if (hit === 1) inside = !inside;
    }
    return inside;
  }

  function fit(bounds, width, height, padding) {
    const [left, top, right, bottom] = bounds;
    const scale = Math.min(
      Math.max(1, width - 2 * padding) / Math.max(0.001, right - left),
      Math.max(1, height - 2 * padding) / Math.max(0.001, bottom - top),
    );
    return { x: (left + right) / 2, y: (top + bottom) / 2, scale };
  }

  function screenPoint(x, y, view, width, height) {
    return [(x - view.x) * view.scale + width / 2, (y - view.y) * view.scale + height / 2];
  }

  function mapPoint(x, y, view, width, height) {
    return [(x - width / 2) / view.scale + view.x, (y - height / 2) / view.scale + view.y];
  }

  function viewBounds(width, height, view) {
    return [
      ...mapPoint(-2, -2, view, width, height),
      ...mapPoint(width + 2, height + 2, view, width, height),
    ];
  }

  class ChinaFootprintMap {
    constructor(canvas, atlas, options) {
      this.canvas = canvas;
      this.context = canvas.getContext("2d");
      this.options = options;
      this.theme = options.theme;
      this.provinces = atlas.provinces.map((record) => makeShape(record, record.id === hainan));
      this.regions = atlas.regions.map((record) => makeShape(record, record.id === sansha));
      this.provinceById = new Map(this.provinces.map((shape) => [shape.id, shape]));
      this.regionById = new Map(this.regions.map((shape) => [shape.id, shape]));
      this.sea = atlas.sea ? makeShape({ geometry: atlas.sea }, false) : null;
      this.mainExtent = emptyBounds();
      for (const region of this.regions) extend(this.mainExtent, region.mainExtent);
      this.insetExtent = rectangleExtent(106, 123, 3, 23);
      this.mainGrid = gridPath(65, 142, 12, 57, 10);
      this.insetGrid = gridPath(104, 125, 1, 25, 5);
      this.cells = this.buildHitIndex();
      this.zoomLevel = 1;
      this.center = [(this.mainExtent[0] + this.mainExtent[2]) / 2, (this.mainExtent[1] + this.mainExtent[3]) / 2];
      this.mode = "select";
      this.selected = null;
      this.hovered = null;
      this.pointers = new Map();
      this.gesture = null;
      this.pinch = null;
      this.frame = null;
      this.mountedSize = null;
      this.overviewRoom = 0;
      this.bottomRoom = 0;
      this.layoutDirty = true;

      this.setMode(this.mode);
      this.bindEvents();
      this.resizeObserver = new ResizeObserver(() => {
        this.layoutDirty = true;
        this.redraw();
      });
      this.resizeObserver.observe(canvas);
      if (options.bottomOverlay) this.resizeObserver.observe(options.bottomOverlay);
      this.redraw();
    }

    buildHitIndex() {
      const cells = new Map();
      for (const region of this.regions) {
        for (const piece of region.pieces) {
          const [left, top, right, bottom] = piece.bounds.map((edge) => Math.floor(edge / hitCellSize));
          const entry = { id: region.id, piece };
          for (let x = left; x <= right; x += 1) {
            for (let y = top; y <= bottom; y += 1) {
              const key = x + "," + y;
              if (!cells.has(key)) cells.set(key, []);
              cells.get(key).push(entry);
            }
          }
        }
      }
      for (const entries of cells.values()) entries.sort((a, b) => a.piece.area - b.piece.area);
      return cells;
    }

    pickProjected(x, y, mainOnly) {
      const key = Math.floor(x / hitCellSize) + "," + Math.floor(y / hitCellSize);
      const entries = this.cells.get(key) || [];
      return entries.find(({ piece }) => (!mainOnly || piece.main) && polygonContains(piece, x, y))?.id ?? null;
    }

    pickCoordinates(lon, lat) {
      if (!Number.isFinite(lon) || !Number.isFinite(lat) ||
          lon < -180 || lon > 180 || lat < -90 || lat > 90) return null;
      return this.pickProjected(...project(lon, lat), false);
    }

    size() {
      const { width, height } = this.canvas.getBoundingClientRect();
      return { width: Math.max(1, width), height: Math.max(1, height) };
    }

    baseView(width, height) {
      return fit(this.mainExtent, width, height, Math.min(26, Math.max(10, width * 0.06)));
    }

    view(width, height) {
      // Keep the overview clear of the floating legend and the inset on narrow maps.
      const overview = Math.max(0, Math.min(1, (1.55 - this.zoomLevel) / 0.55));
      const inset = width < 510 || this.bottomRoom ? this.inset(width, height, this.zoomLevel, true) : null;
      let availableRoom = Math.max(this.overviewRoom, this.bottomRoom);
      if (this.bottomRoom && inset && overview > 0) {
        const scale = this.baseView(width, height - availableRoom).scale;
        const outlineHeight = (this.mainExtent[3] - this.mainExtent[1]) * scale;
        const outlineBottom = (height - availableRoom + outlineHeight) / 2;
        const overlap = Math.max(0, outlineBottom - inset.top + 8);
        availableRoom += Math.min(inset.height, overlap * 2);
      }
      const room = availableRoom * overview;
      const scale = this.baseView(width, height - room).scale * this.zoomLevel;
      const lift = Math.max(room / 2, inset ? (inset.height / 3) * overview : 0);
      return { x: this.center[0], y: this.center[1] + lift / scale, scale };
    }

    inset(width, height, zoomLevel, interactive = false) {
      if (width < 190 || height < 180 || zoomLevel > 2.3) return null;
      const margin = Math.max(8, Math.min(14, width * 0.026));
      const bottom = interactive ? this.bottomRoom || margin + attributionHeight : margin;
      const boxHeight = Math.min(177, Math.max(88, width * 0.23), height * 0.32);
      const boxWidth = boxHeight * 0.81;
      const titleHeight = boxHeight < 115 ? 17 : 22;
      return {
        left: width - boxWidth - margin,
        top: height - boxHeight - bottom,
        width: boxWidth,
        height: boxHeight,
        titleHeight,
        view: fit(this.insetExtent, boxWidth, boxHeight - titleHeight, 3),
      };
    }

    hitFrame() {
      const { width, height } = this.size();
      return {
        width, height,
        view: this.view(width, height),
        inset: this.inset(width, height, this.zoomLevel, true),
      };
    }

    pick(point, frame = this.hitFrame()) {
      const { width, height, view, inset } = frame;
      if (inset && point.x >= inset.left && point.x <= inset.left + inset.width &&
          point.y >= inset.top && point.y <= inset.top + inset.height) {
        const y = point.y - inset.top;
        if (y >= inset.height - inset.titleHeight) return null;
        return this.pickProjected(...mapPoint(point.x - inset.left, y, inset.view, inset.width, inset.height - inset.titleHeight), false);
      }
      return this.pickProjected(...mapPoint(point.x, point.y, view, width, height), true);
    }

    setTheme(theme) {
      this.theme = theme;
      this.redraw();
    }

    setMode(mode) {
      this.mode = mode;
      this.updateCursor();
    }

    setSelection(id) {
      if (this.selected === id) return;
      this.selected = id;
      this.redraw();
    }

    focusProvince(id) {
      const shape = this.provinceById.get(id);
      if (shape) this.focus(shape.mainExtent, 12);
    }

    focusRegion(id) {
      const shape = this.regionById.get(id);
      if (shape) this.focus(shape.mainExtent, 40);
    }

    focus(bounds, maxZoom) {
      if (!Number.isFinite(bounds[0])) return;
      const { width, height } = this.size();
      const padding = Math.min(width, height) * 0.2;
      const target = fit(bounds, width, height, padding);
      this.center = [target.x, target.y];
      this.zoomLevel = Math.max(1, Math.min(maxZoom, target.scale / this.baseView(width, height).scale));
      this.viewChanged();
    }

    reset() {
      const { width, height } = this.size();
      const base = this.baseView(width, height);
      this.center = [base.x, base.y];
      this.zoomLevel = 1;
      this.viewChanged();
    }

    zoom(factor, from, to = from) {
      if (!Number.isFinite(factor) || factor <= 0) return;
      const { width, height } = this.size();
      const source = from || { x: width / 2, y: height / 2 };
      const destination = to || source;
      const before = mapPoint(source.x, source.y, this.view(width, height), width, height);
      this.zoomLevel = Math.max(0.75, Math.min(64, this.zoomLevel * factor));
      const after = mapPoint(destination.x, destination.y, this.view(width, height), width, height);
      this.center[0] += before[0] - after[0];
      this.center[1] += before[1] - after[1];
      this.viewChanged();
    }

    pan(dx, dy) {
      const { width, height } = this.size();
      const { scale } = this.view(width, height);
      this.center[0] -= dx / scale;
      this.center[1] -= dy / scale;
      this.viewChanged();
    }

    viewChanged() {
      this.redraw();
      this.options.onViewChange?.();
    }

    measureLayout(height) {
      const style = getComputedStyle(this.canvas);
      this.overviewRoom = Number.parseFloat(style.getPropertyValue("--overview-room")) || 0;
      const stacked = style.getPropertyValue("--map-bottom-stacked").trim() === "1";
      const overlay = this.options.bottomOverlay;
      // Include the bottom edge and safe-area inset as well as the overlay itself.
      const bottomRoom = stacked && overlay ? Math.max(0, height - overlay.offsetTop) + 8 : 0;
      if (bottomRoom !== this.bottomRoom) {
        this.bottomRoom = bottomRoom;
        this.canvas.parentElement.style.setProperty("--map-bottom-room", `${bottomRoom}px`);
      }
      this.layoutDirty = false;
    }

    redraw() {
      if (this.frame !== null) return;
      this.frame = requestAnimationFrame(() => {
        this.frame = null;
        const { width, height } = this.size();
        const resized = this.mountedSize && (width !== this.mountedSize.width || height !== this.mountedSize.height);
        if (this.layoutDirty || resized) this.measureLayout(height);
        const deviceScale = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
        const pixelsWide = Math.round(width * deviceScale);
        const pixelsHigh = Math.round(height * deviceScale);
        if (this.canvas.width !== pixelsWide) this.canvas.width = pixelsWide;
        if (this.canvas.height !== pixelsHigh) this.canvas.height = pixelsHigh;
        this.draw(this.context, width, height, pixelsWide / width, pixelsHigh / height, this.view(width, height), this.zoomLevel, true);
        if (resized) {
          this.options.onViewChange?.();
        }
        this.mountedSize = { width, height };
      });
    }

    transportView(scope = "current") {
      if (scope === "full") return { bounds: this.mainExtent, zoom: 1 };
      const { width, height } = this.size();
      return { bounds: viewBounds(width, height, this.view(width, height)), zoom: this.zoomLevel };
    }

    render(targetCanvas, { scope = "full", transportItems = [] } = {}) {
      const context = targetCanvas.getContext("2d");
      const current = scope === "current";
      const viewport = current ? this.size() : { width: 850, height: 850 };
      const scale = current
        ? Math.min(targetCanvas.width / viewport.width, targetCanvas.height / viewport.height)
        : Math.min(targetCanvas.width, targetCanvas.height) / 850;
      if (scale <= 0) return null;

      const width = targetCanvas.width / scale;
      const height = targetCanvas.height / scale;
      const view = current
        ? this.view(viewport.width, viewport.height)
        : this.baseView(width, height);
      const inset = this.draw(context, width, height, scale, scale, view,
        current ? this.zoomLevel : 1, false, transportItems);
      return inset && {
        left: inset.left * scale,
        top: inset.top * scale,
        width: inset.width * scale,
        height: inset.height * scale,
      };
    }

    draw(context, width, height, scaleX, scaleY, view, zoomLevel, interactive, transportItems = []) {
      const visible = viewBounds(width, height, view);
      const lines = interactive
        ? this.options.transportItems?.({ bounds: visible, zoom: zoomLevel }) ?? []
        : transportItems;
      context.save();
      context.setTransform(scaleX, 0, 0, scaleY, 0, 0);
      context.fillStyle = this.theme.water;
      context.fillRect(0, 0, width, height);
      this.drawMap(context, width, height, view, false, interactive, visible, lines, zoomLevel);
      this.drawLabels(context, width, height, view, zoomLevel);
      const inset = this.inset(width, height, zoomLevel, interactive);
      if (inset) this.drawInset(context, inset, interactive, lines);
      context.restore();
      return inset;
    }

    drawMap(context, width, height, view, inset, interactive, visible, lines, zoomLevel) {
      const scale = view.scale;
      const pathKey = inset ? "path" : "mainPath";
      const boundsKey = inset ? "extent" : "mainExtent";
      const provinces = this.provinces.filter((shape) => boundsIntersect(visible, shape[boundsKey]));
      const regions = this.regions.filter((shape) => boundsIntersect(visible, shape[boundsKey]));

      context.save();
      context.translate(width / 2, height / 2);
      context.scale(scale, scale);
      context.translate(-view.x, -view.y);
      context.lineJoin = "round";
      context.lineCap = "round";
      context.strokeStyle = this.theme.grid;
      context.lineWidth = 0.76 / scale;
      context.setLineDash([0.5 / scale, 3 / scale]);
      context.stroke(inset ? this.insetGrid : this.mainGrid);
      context.setLineDash([]);

      context.fillStyle = this.theme.land;
      for (const province of provinces) context.fill(province[pathKey], "evenodd");
      for (const region of regions) {
        const rating = this.options.ratings.get(region.id);
        context.fillStyle = this.options.colors[rating] ?? this.theme.land;
        context.fill(region[pathKey], "evenodd");
      }

      if (lines.length) this.drawTransport(context, visible, scale, lines, zoomLevel);

      const boundaryScale = lines.length ? 1.25 : 1;
      context.strokeStyle = this.theme.region;
      context.lineWidth = (inset ? 0.45 : 0.76) * boundaryScale / scale;
      for (const region of regions) context.stroke(region[pathKey]);

      context.strokeStyle = this.theme.boundary;
      context.lineWidth = (inset ? 0.6 : 1.05) * boundaryScale / scale;
      for (const province of provinces) context.stroke(province[pathKey]);

      if (inset && this.sea) {
        context.fillStyle = this.theme.boundary;
        context.fill(this.sea.path, "evenodd");
      }

      if (interactive) {
        for (const [id, color, lineWidth] of [
          [this.hovered, this.theme.boundary, 1.7],
          [this.selected, this.theme.label, 2.4],
        ]) {
          const shape = this.regionById.get(id);
          if (!shape || !boundsIntersect(visible, shape[boundsKey])) continue;
          context.strokeStyle = this.theme.halo;
          context.lineWidth = (lineWidth + 1.6) / scale;
          context.stroke(shape[pathKey]);
          context.strokeStyle = color;
          context.lineWidth = lineWidth / scale;
          context.stroke(shape[pathKey]);
        }
      }

      context.restore();
    }

    drawTransport(context, visible, scale, items, zoomLevel) {
      context.save();
      context.globalAlpha *= 0.42;
      for (const name of ["highway", "rail"]) {
        const layer = items.filter((item) => item.name === name &&
          (!item.bounds || boundsIntersect(visible, item.bounds)));
        const width = name === "highway" ? 1.45 : 1.15;
        const color = name === "highway" ? this.theme.highway : this.theme.rail;
        const passes = zoomLevel >= 2.5 ? [true, false] : [false];
        for (const casing of passes) {
          context.strokeStyle = casing ? this.theme.transportCasing : color;
          for (const item of layer) {
            context.save();
            if (item.clip) {
              const [left, top, right, bottom] = item.clip;
              context.beginPath();
              context.rect(left, top, right - left, bottom - top);
              context.clip();
            }
            for (const [path, lineWidth] of [[item.links, 0.78], [item.main, width]]) {
              if (!path) continue;
              context.lineWidth = (lineWidth + (casing ? 1.1 : 0)) / scale;
              context.stroke(path);
            }
            context.restore();
          }
        }
      }
      context.restore();
    }

    drawLabels(context, width, height, view, zoomLevel) {
      const detailed = zoomLevel >= 2.5;
      const labels = detailed ? this.regions : this.provinces;
      const fontSize = detailed ? 11 : Math.max(10, Math.min(14, width / 53));
      const occupied = [];
      context.save();
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.font = `${detailed ? 500 : 600} ${fontSize}px ${this.theme.mapFontFamily}`;
      context.fillStyle = this.theme.label;
      context.strokeStyle = this.theme.halo;
      context.lineJoin = "round";
      context.lineWidth = 2.6;

      for (const shape of labels) {
        if (!shape.labelPoint || shape.id === sansha) continue;
        const [x, y] = screenPoint(...shape.labelPoint, view, width, height);
        if (x < 12 || y < 10 || x > width - 12 || y > height - 10) continue;
        const label = detailed ? shape.name : shape.short || shape.name;
        if (detailed) {
          const [left, top, right, bottom] = shape.mainExtent;
          if (Math.max(right - left, bottom - top) * view.scale < 20) continue;
        }
        const half = context.measureText(label).width / 2 + 3;
        const box = [x - half, y - fontSize * 0.7, x + half, y + fontSize * 0.7];
        if (occupied.some((other) => boundsIntersect(other, box))) continue;
        occupied.push(box);
        context.strokeText(label, x, y);
        context.fillText(label, x, y);
      }
      context.restore();
    }

    drawInset(context, box, interactive, lines) {
      const { left, top, width, height, titleHeight, view } = box;
      const mapHeight = height - titleHeight;
      context.save();
      context.translate(left, top);
      context.fillStyle = this.theme.water;
      context.fillRect(0, 0, width, height);

      context.save();
      context.beginPath();
      context.rect(0, 0, width, mapHeight);
      context.clip();
      this.drawMap(context, width, mapHeight, view, true, interactive,
        viewBounds(width, mapHeight, view), lines, 1);
      context.restore();

      context.lineWidth = 0.8;
      context.strokeStyle = this.theme.boundary;
      context.strokeRect(0, 0, width, height);
      context.beginPath();
      context.moveTo(0, mapHeight);
      context.lineTo(width, mapHeight);
      context.stroke();
      context.fillStyle = this.theme.label;
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.font = `600 ${titleHeight < 20 ? 10 : 12}px ${this.theme.mapFontFamily}`;
      context.fillText("南海诸岛", width / 2, height - titleHeight / 2);
      context.restore();
    }

    pointerPoint(event) {
      const rect = this.canvas.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    }

    bindEvents() {
      const canvas = this.canvas;
      canvas.addEventListener("pointerdown", (event) => this.pointerDown(event));
      canvas.addEventListener("pointermove", (event) => this.pointerMove(event));
      canvas.addEventListener("pointerup", (event) => this.pointerEnd(event, true));
      canvas.addEventListener("pointercancel", (event) => this.pointerEnd(event, false));
      canvas.addEventListener("lostpointercapture", (event) => this.pointerEnd(event, false));
      canvas.addEventListener("pointerleave", (event) => {
        if (!this.pointers.size) this.updateHover(null, this.pointerPoint(event));
      });
      canvas.addEventListener("contextmenu", (event) => event.preventDefault());
      canvas.addEventListener("wheel", (event) => {
        event.preventDefault();
        const { height } = this.size();
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1;
        const delta = Math.max(-250, Math.min(250, event.deltaY * unit));
        const point = this.pointerPoint(event);
        this.zoom(Math.exp(-delta * 0.0026), point);
        this.updateHover(this.pick(point), point);
      }, { passive: false });
    }

    updateCursor() {
      this.canvas.style.cursor = this.pinch || (this.gesture?.moved && this.gesture.action !== "brush")
        ? "grabbing"
        : this.mode === "brush" ? "crosshair" : this.hovered ? "pointer" : "grab";
    }

    updateHover(id, point) {
      if (id !== this.hovered) {
        this.hovered = id;
        this.redraw();
        this.updateCursor();
      }
      this.options.onHover?.(id, point);
    }

    pointerDown(event) {
      if (event.button < 0 || event.button > 2) return;
      const point = this.pointerPoint(event);
      this.canvas.setPointerCapture(event.pointerId);
      this.pointers.set(event.pointerId, point);

      if (this.pointers.size > 1) {
        this.gesture = null;
        this.pinch = this.pinchGeometry();
        this.updateHover(null, point);
        this.updateCursor();
        return;
      }

      const action = event.button !== 0 ? "pan" : this.mode;
      this.gesture = { id: event.pointerId, action, start: point, last: point, moved: false, painted: new Set() };
      if (action === "brush" && event.pointerType !== "touch") this.paint(point);
    }

    pinchGeometry() {
      const [a, b] = this.pointers.values();
      if (!b) return null;
      return {
        point: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      };
    }

    pointerMove(event) {
      const point = this.pointerPoint(event);
      if (this.pointers.has(event.pointerId)) this.pointers.set(event.pointerId, point);
      if (this.pinch) {
        const next = this.pinchGeometry();
        if (next) this.zoom(next.distance / this.pinch.distance, this.pinch.point, next.point);
        this.pinch = next;
        return;
      }

      const gesture = this.gesture;
      if (gesture?.id === event.pointerId) {
        const { start, last, action } = gesture;
        const dx = point.x - start.x;
        const dy = point.y - start.y;
        if (gesture.moved || Math.hypot(dx, dy) >= 4) {
          const previous = gesture.moved ? last : start;
          gesture.moved = true;
          if (action === "brush") this.paintBetween(previous, point);
          else {
            this.pan(point.x - previous.x, point.y - previous.y);
            this.updateHover(null, point);
          }
          gesture.last = point;
          this.updateCursor();
          return;
        }
      }

      if (event.pointerType !== "touch") this.updateHover(this.pick(point), point);
    }

    paint(point, frame) {
      const id = this.pick(point, frame);
      if (id && !this.gesture.painted.has(id)) {
        this.gesture.painted.add(id);
        this.options.onPaint?.(id);
      }
    }

    paintBetween(start, end) {
      const frame = this.hitFrame();
      const steps = Math.max(1, Math.ceil(Math.hypot(end.x - start.x, end.y - start.y) / 1.5));
      for (let step = 0; step <= steps; step += 1) {
        const fraction = step / steps;
        this.paint({
          x: start.x + (end.x - start.x) * fraction,
          y: start.y + (end.y - start.y) * fraction,
        }, frame);
      }
    }

    pointerEnd(event, activate) {
      if (!this.pointers.delete(event.pointerId)) return;
      if (this.pinch) this.pinch = this.pinchGeometry();
      const gesture = this.gesture;
      if (gesture?.id === event.pointerId) {
        const point = this.pointerPoint(event);
        if (activate && gesture.action === "brush") this.paintBetween(gesture.last, point);
        if (activate && gesture.action === "select" && !gesture.moved &&
            Math.hypot(point.x - gesture.start.x, point.y - gesture.start.y) < 4) {
          const id = this.pick(point);
          if (id) this.options.onActivate?.(id, point);
        }
        this.gesture = null;
        if (event.pointerType !== "touch" && activate) this.updateHover(this.pick(point), point);
      }
      this.updateCursor();
    }
  }

  window.ChinaFootprintMap = ChinaFootprintMap;
})();
