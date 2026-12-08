(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const atlas = window.CN_ATLAS;
  const io = window.ChinaFootprintIO;
  const number = new Intl.NumberFormat("zh-CN");
  const percentage = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
  const defaultTitle = "我的中国足迹";
  const storageKey = "cn-footprint-v1";
  const themeStorageKey = "cn-footprint-theme";
  const groups = ["华北", "东北", "华东", "华中", "华南", "西南", "西北"];
  const descending = [5, 4, 3, 2, 1, 0];
  const levels = [
    { value: 0, label: "未达", description: "尚无到访记录" },
    { value: 1, label: "路过", color: "#88AEFF", description: "仅经过" },
    { value: 2, label: "到达", color: "#A8FFBE", description: "出差/换乘/休息，未游玩" },
    { value: 3, label: "游玩", color: "#FFE57E", description: "曾在当地游览或度假" },
    { value: 4, label: "短居", color: "#FFB57E", description: "居住未满 6 个月" },
    { value: 5, label: "居住", color: "#FF7E7E", description: "居住 6 个月及以上" },
  ];

  if (!atlas?.regions?.length || !atlas.provinces?.length || !window.ChinaFootprintMap || !io) {
    $("map-loading").textContent = "地图资源未载入。";
    return;
  }

  const canvas = $("map");
  const stage = $("map-stage");
  const bottomOverlay = $("map-bottom");
  const picker = $("region-picker");
  const tooltip = $("tooltip");
  const placesList = $("places-list");
  const listContext = $("list-context");
  const searchInput = $("search");
  const dataMenu = $("data-menu");
  const transport = window.ChinaFootprintTransport ? new window.ChinaFootprintTransport() : null;
  const transportLayers = new Set();
  const transportButtons = [...document.querySelectorAll("[data-transport-layer]")];
  const transportSource = $("transport-source");
  const transportStatus = $("transport-status");
  let transportTimer;
  let transportRequest;
  const regions = new Map(atlas.regions.map((region) => [region.id, region]));
  const provinces = new Map(atlas.provinces.map((province) => [province.id, { ...province, regions: [] }]));
  for (const region of regions.values()) provinces.get(region.province).regions.push(region);
  const validIds = new Set(regions.keys());
  const ratings = new Map();
  const history = [];

  let title = defaultTitle;
  let mode = "select";
  let brush = 3;
  let brushGesture = null;
  let tab = "places";
  let provinceId = null;
  let filter = "all";
  let selected = null;
  let pickerReturn = null;
  let renderFrame = null;
  let toastTimer = null;
  let storageAvailable = true;
  let latestStats;

  const narrowLayout = window.matchMedia("(max-width: 830px)");
  const compactPicker = window.matchMedia("(max-width: 560px)");
  const colorScheme = window.matchMedia("(prefers-color-scheme: dark)");
  const root = document.documentElement;
  const themeToggle = $("theme-toggle");
  const themeColor = $("theme-color");
  let themePreference = loadThemePreference();
  let theme = applyTheme(effectiveTheme());

  const map = new window.ChinaFootprintMap(canvas, atlas, {
    theme,
    bottomOverlay,
    colors: levels.map((level) => level.color),
    ratings,
    onActivate: (id, point) => openPicker(id, point),
    onPaint: (id) => {
      if ((ratings.get(id) || 0) === brush) return;
      if (!brushGesture?.recorded) {
        recordChange();
        if (brushGesture) brushGesture.recorded = true;
      }
      writeRating(id, brush);
      scheduleRender();
    },
    onHover: showTooltip,
    transportItems: (view) => transport?.drawItems(view, [...transportLayers]) ?? [],
    onViewChange: () => {
      tooltip.hidden = true;
      if (selected !== null) closePicker();
      if (transportLayers.size) queueTransport();
      if (exportDialog.open && exportScope.value === "current") queueExport();
    },
  });

  // Each family is a single variable font, so one load covers all its Canvas weights.
  const exportFontsReady = Promise.all([
    loadCanvasFont(theme.fontFamily),
    loadCanvasFont(theme.mapFontFamily).then((loaded) => {
      if (loaded) map.redraw();
    }),
  ]);

  function loadCanvasFont(fontFamily) {
    return document.fonts.load(`600 16px ${fontFamily}`, "南海诸岛").then(
      (faces) => faces.length > 0,
      () => false,
    );
  }

  function setTransportStatus(message) {
    transportStatus.textContent = message;
    transportStatus.hidden = !message;
  }

  function displayTransportSelection() {
    for (const button of transportButtons) {
      button.setAttribute("aria-pressed", String(transportLayers.has(button.dataset.transportLayer)));
    }
    if (!transportLayers.size) transportSource.hidden = true;
  }

  async function loadVisibleTransport(layers, controller) {
    const { signal } = controller;
    try {
      if (!transport) throw new Error("交通图层组件未载入。");
      const result = await transport.load(map.transportView(), layers, {
        signal,
        onUpdate: () => {
          transportSource.hidden = false;
          map.redraw();
        },
      });
      if (signal.aborted) return;
      map.redraw();
      setTransportStatus(result.failed ? "部分交通线路暂不可用，移动地图或重新打开图层可重试。" : "");
    } catch (error) {
      if (signal.aborted) return;
      transportLayers.clear();
      displayTransportSelection();
      map.redraw();
      setTransportStatus(error.message || "交通图层暂不可用，重新打开可重试。");
    }
  }

  function queueTransport(delay = 100) {
    window.clearTimeout(transportTimer);
    transportRequest?.abort();
    if (!transportLayers.size) {
      setTransportStatus("");
      return;
    }
    if (delay === 0) setTransportStatus("正在加载交通图层…");
    const controller = new AbortController();
    const layers = [...transportLayers];
    transportRequest = controller;
    transportTimer = window.setTimeout(() => loadVisibleTransport(layers, controller), delay);
  }

  for (const button of transportButtons) {
    button.addEventListener("click", () => {
      const layer = button.dataset.transportLayer;
      if (transportLayers.has(layer)) transportLayers.delete(layer);
      else transportLayers.add(layer);
      displayTransportSelection();
      map.redraw();
      queueTransport(0);
    });
  }

  function loadThemePreference() {
    try {
      const value = localStorage.getItem(themeStorageKey);
      return value === "light" || value === "dark" ? value : null;
    } catch {
      return null;
    }
  }

  function effectiveTheme() {
    return themePreference ?? (colorScheme.matches ? "dark" : "light");
  }

  function applyTheme(value) {
    root.dataset.theme = value;
    const dark = value === "dark";
    themeToggle.setAttribute("aria-pressed", String(dark));
    themeToggle.title = dark ? "切换到浅色模式" : "切换到暗色模式";
    const appearance = readTheme();
    themeColor.content = appearance.paper;
    return appearance;
  }

  function readTheme() {
    const styles = getComputedStyle(root);
    const color = (name) => styles.getPropertyValue("--" + name).trim();
    return {
      fontFamily: styles.fontFamily,
      mapFontFamily: styles.getPropertyValue("--font-map").trim(),
      paper: color("paper"),
      surface: color("surface"),
      ink: color("ink"),
      muted: color("muted"),
      line: color("line"),
      lineStrong: color("line-strong"),
      water: color("map-water"),
      land: color("map-land"),
      grid: color("map-grid"),
      region: color("map-region"),
      boundary: color("map-boundary"),
      label: color("map-label"),
      halo: color("map-halo"),
      rail: color("map-rail"),
      highway: color("map-highway"),
      transportCasing: color("map-transport-casing"),
    };
  }

  function element(tag, className, label) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (label !== undefined) node.textContent = label;
    return node;
  }

  function icon(symbol) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    const use = document.createElementNS(ns, "use");
    svg.setAttribute("class", "icon");
    svg.setAttribute("aria-hidden", "true");
    use.setAttribute("href", "#i-" + symbol);
    svg.append(use);
    return svg;
  }

  function button(className, label) {
    const node = element("button", className, label);
    node.type = "button";
    return node;
  }

  function swatch(level) {
    const node = element("span", "swatch");
    if (level.color) node.style.setProperty("--swatch", level.color);
    node.setAttribute("aria-hidden", "true");
    return node;
  }

  function announce(message) {
    const toast = $("toast");
    window.clearTimeout(toastTimer);
    toast.textContent = message;
    toast.hidden = false;
    toastTimer = window.setTimeout(() => { toast.hidden = true; }, 2700);
  }

  function normalizedTitle(value) {
    return value.trim().slice(0, 48) || defaultTitle;
  }

  function load() {
    let saved;
    try {
      saved = localStorage.getItem(storageKey);
    } catch {
      storageAvailable = false;
      return;
    }
    if (!saved) return;
    try {
      const backup = io.parseBackup(saved, validIds);
      title = normalizedTitle(backup.title);
      for (const [id, value] of backup.ratings) writeRating(id, value);
    } catch {
      announce("无法读取上次保存的足迹。可以从 JSON 备份恢复。");
    }
  }

  function save() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(io.buildBackup(title, ratings)));
      storageAvailable = true;
    } catch {
      storageAvailable = false;
    }
    renderSaveStatus();
  }

  function renderSaveStatus() {
    const status = $("save-status");
    status.toggleAttribute("data-error", !storageAvailable);
    status.lastElementChild.textContent = storageAvailable ? "数据本地储存" : "自动保存不可用";
  }

  function writeRating(id, value) {
    if (value === 0) ratings.delete(id);
    else ratings.set(id, value);
  }

  function recordChange() {
    const entry = { ratings: new Map(ratings) };
    history.push(entry);
    if (history.length > 80) history.shift();
    return entry;
  }

  function updateRatings(incoming, { replace = false, newTitle } = {}) {
    const next = replace ? new Map() : new Map(ratings);
    for (const [id, value] of incoming) {
      const finalValue = replace ? value : Math.max(next.get(id) || 0, value);
      if (finalValue) next.set(id, finalValue);
    }
    const nextTitle = newTitle === undefined ? title : normalizedTitle(newTitle);
    if (nextTitle === title && next.size === ratings.size &&
        [...next].every(([id, value]) => ratings.get(id) === value)) return false;

    const entry = recordChange();
    if (nextTitle !== title) {
      entry.previousTitle = title;
      entry.appliedTitle = nextTitle;
      title = nextTitle;
    }
    ratings.clear();
    for (const [id, value] of next) ratings.set(id, value);
    return true;
  }

  function undo() {
    const entry = history.pop();
    if (!entry) return;
    closePicker();
    if (title === entry.appliedTitle) title = entry.previousTitle;
    ratings.clear();
    for (const [id, value] of entry.ratings) ratings.set(id, value);
    applyChanges();
    announce("已撤销上次标注操作");
  }

  function scheduleRender() {
    if (renderFrame !== null) return;
    renderFrame = requestAnimationFrame(() => {
      renderFrame = null;
      applyChanges();
    });
  }

  function applyChanges() {
    save();
    renderTitle();
    renderStats();
    renderPlaces();
    map.redraw();
  }

  function renderTitle() {
    const heading = $("map-title");
    heading.textContent = title;
    heading.title = title;
    document.title = title === defaultTitle ? "中国足迹" : title + " · 中国足迹";
  }

  const legendItems = new Map();
  const pickerItems = new Map();
  for (const value of descending) {
    const level = levels[value];
    const chip = button("legend-option");
    const count = element("strong", "legend-count", "0");
    chip.append(
      swatch(level),
      element("span", "legend-name", level.label),
      element("span", "legend-score", value + " 分"),
      count,
      element("span", "legend-description", level.description)
    );
    chip.dataset.brush = value;
    $("legend").append(chip);
    legendItems.set(value, { chip, count });

    const option = button("picker-option");
    option.dataset.level = value;
    option.title = level.description;
    option.append(swatch(level), element("span", "", level.label), element("kbd", "", value));
    $("picker-levels").append(option);
    pickerItems.set(value, option);

    if (value) {
      const option = element("option", "", level.label + " · " + value + " 分");
      option.value = value;
      $("track-level").append(option);
    }
  }
  $("track-level").value = "1";

  function stats() {
    const counts = [regions.size - ratings.size, 0, 0, 0, 0, 0];
    const provincesMarked = new Map();
    let score = 0;
    for (const [id, value] of ratings) {
      counts[value] += 1;
      score += value;
      const pid = regions.get(id).province;
      provincesMarked.set(pid, (provincesMarked.get(pid) || 0) + 1);
    }
    return { counts, score, total: regions.size, marked: ratings.size, provincesMarked };
  }

  function renderStats() {
    latestStats = stats();
    const { counts, score, total, marked } = latestStats;
    $("score").textContent = number.format(score);
    $("max-score").textContent = "/ " + number.format(total * 5);
    $("visited").textContent = number.format(marked);
    $("region-total-value").textContent = number.format(total);
    $("marked-count").textContent = number.format(marked);
    $("coverage").max = total;
    $("coverage").value = marked;
    $("percent").textContent = percentage.format(marked / total);
    $("undo").disabled = history.length === 0;
    dataMenu.querySelector('[data-dialog="clear-dialog"]').disabled = marked === 0;
    for (const { value, label, description } of levels) {
      const { chip, count } = legendItems.get(value);
      count.textContent = number.format(counts[value]);
      chip.setAttribute("aria-label",
        label + " " + value + " 分，" + count.textContent + " 个地区。" + description + "。设为画笔");
    }
  }

  function placeRow(record, isProvince, details = "") {
    const row = button("place-row");
    row.dataset[isProvince ? "province" : "region"] = record.id;
    if (!isProvince && selected === record.id) row.classList.add("is-active");
    const content = element("span", "place-content");
    content.append(element("span", "place-name", record.name));
    if (details) content.append(element("span", "place-detail", details));
    const meta = element("span", "place-meta");
    if (isProvince) {
      meta.append(element("span", "", (latestStats.provincesMarked.get(record.id) || 0) + " / " + record.regions.length), icon("chevron"));
    } else {
      const value = ratings.get(record.id) || 0;
      meta.append(swatch(levels[value]), element("span", "", value ? value + " 分" : levels[value].label));
    }
    row.append(content, meta);
    return row;
  }

  function renderPlaces(resetScroll = false) {
    const active = document.activeElement;
    const previousRegion = active?.dataset.region;
    const previousProvince = active?.dataset.province;
    const previousFilter = active?.dataset.filter;

    for (const item of document.querySelectorAll("[data-tab]")) {
      item.setAttribute("aria-pressed", String(item.dataset.tab === tab));
    }

    const query = searchInput.value.trim().normalize("NFKC").toLowerCase();
    const terms = query ? query.split(/\s+/u) : [];
    const matches = (...fields) => terms.every((term) => fields.join(" ").toLowerCase().includes(term));
    const province = provinces.get(provinceId);
    const inProvince = tab === "places" && !query && province;
    const fragment = document.createDocumentFragment();
    listContext.replaceChildren();
    listContext.hidden = !query && !inProvince;

    if (tab === "marked") {
      const results = [...ratings.keys()].map((id) => regions.get(id)).filter((region) => {
        const parent = provinces.get(region.province);
        return matches(region.name, region.id, parent.name, parent.short);
      }).sort((a, b) => ratings.get(b.id) - ratings.get(a.id) || a.id.localeCompare(b.id));
      if (query) setSearchCount(results.length);
      for (const region of results) {
        const parent = provinces.get(region.province);
        fragment.append(placeRow(region, false, region.id === parent.id ? "" : parent.name));
      }
      if (!results.length) fragment.append(element("p", "empty-places", query ? "没有符合条件的已标注地区。" : "选一个地区打分，已标注的足迹会显示在这里。"));
    } else if (query) {
      const matchingProvinces = [...provinces.values()].filter((item) => matches(item.name, item.short, item.id));
      const matchingRegions = [...regions.values()].filter((region) => {
        const parent = provinces.get(region.province);
        return matches(region.name, region.id, parent.name, parent.short);
      });
      setSearchCount(matchingProvinces.length + matchingRegions.length);
      if (matchingProvinces.length) fragment.append(element("p", "list-group", "省级地区"));
      for (const item of matchingProvinces) fragment.append(placeRow(item, true));
      if (matchingRegions.length) fragment.append(element("p", "list-group", "可标注地区"));
      for (const region of matchingRegions) {
        const parent = provinces.get(region.province);
        fragment.append(placeRow(region, false, region.id === parent.id ? "" : parent.name + " · " + region.id));
      }
      if (!matchingProvinces.length && !matchingRegions.length) fragment.append(element("p", "empty-places", "没有找到地区。试试更短的名称或行政区代码。"));
    } else if (inProvince) {
      const header = element("div", "context-title");
      const back = button("button icon-button");
      back.dataset.back = "";
      back.setAttribute("aria-label", "返回省级列表");
      back.append(icon("back"));
      header.append(back, element("strong", "", province.name), element("span", "list-count", province.regions.length + " 个地区"));
      const filters = element("div", "filter-options");
      filters.setAttribute("role", "group");
      filters.setAttribute("aria-label", "筛选标注");
      for (const [key, label] of [["all", "全部"], ["marked", "已标注"], ["unmarked", "未标注"]]) {
        const chip = button("", label);
        chip.dataset.filter = key;
        chip.setAttribute("aria-pressed", String(filter === key));
        filters.append(chip);
      }
      listContext.append(header, filters);
      const available = province.regions.filter(({ id }) => filter === "all" || ratings.has(id) === (filter === "marked"));
      for (const region of available) fragment.append(placeRow(region, false));
      if (!available.length) fragment.append(element("p", "empty-places", filter === "marked" ? "该地区还没有标注。" : "该地区的足迹已全部标注。"));
    } else {
      for (const group of groups) {
        fragment.append(element("p", "list-group", group));
        for (const item of provinces.values()) if (item.group === group) fragment.append(placeRow(item, true));
      }
    }

    placesList.replaceChildren(fragment);
    if (resetScroll) placesList.scrollTop = 0;
    if (previousRegion) placesList.querySelector('[data-region="' + previousRegion + '"]')?.focus({ preventScroll: true });
    else if (previousProvince) placesList.querySelector('[data-province="' + previousProvince + '"]')?.focus({ preventScroll: true });
    else if (previousFilter) listContext.querySelector('[data-filter="' + previousFilter + '"]')?.focus({ preventScroll: true });
  }

  function setSearchCount(count) {
    listContext.append(element("p", "context-title", "找到 " + number.format(count) + " 条结果"));
  }

  function setLocation(name) {
    $("map-location").hidden = !name;
    $("map-location").textContent = name;
  }

  function goToProvince(id) {
    const province = provinces.get(id);
    closePicker();
    selectTab("places");
    provinceId = id;
    filter = "all";
    searchInput.value = "";
    setLocation(province.name);
    map.focusProvince(id);
    renderPlaces(true);
    listContext.querySelector("[data-back]")?.focus({ preventScroll: true });
  }

  function selectTab(next) {
    tab = next;
    if (tab === "places") filter = "all";
  }

  function goHome() {
    closePicker();
    setLocation("");
    provinceId = null;
    searchInput.value = "";
    selectTab("places");
    map.reset();
    renderPlaces(true);
  }

  function showTooltip(id, point) {
    if (!id || selected || mode === "brush") {
      tooltip.hidden = true;
      return;
    }
    const level = ratings.get(id) || 0;
    tooltip.hidden = false;
    tooltip.textContent = regions.get(id).name + " · " + levels[level].label;
    tooltip.style.left = Math.max(6, Math.min(point.x + 11, stage.clientWidth - tooltip.offsetWidth - 6)) + "px";
    tooltip.style.top = Math.max(6, Math.min(point.y + 11, stage.clientHeight - tooltip.offsetHeight - 6)) + "px";
  }

  function openPicker(id, point, fromList = false) {
    const region = regions.get(id);
    const province = provinces.get(region.province);
    const value = ratings.get(id) || 0;
    pickerReturn = fromList ? id : null;
    selected = id;
    tooltip.hidden = true;
    $("picker-title").textContent = region.name;
    $("picker-path").textContent = region.id === province.id ? region.id : province.name + " · " + region.id;
    $("focus-province").textContent = "浏览" + province.short + "的地区";
    for (const [level, item] of pickerItems) item.setAttribute("aria-pressed", String(value === level));
    picker.hidden = false;
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    const x = point?.x ?? w / 2;
    const y = point?.y ?? h / 2;
    const width = picker.offsetWidth;
    const height = picker.offsetHeight;
    const usableHeight = narrowLayout.matches
      ? bottomOverlay.getBoundingClientRect().top - stage.getBoundingClientRect().top
      : h;
    const aligned = x + 14 + width < w - 10 ? x + 14 : x - 14 - width;
    const maxTop = usableHeight - height - 10;
    const left = compactPicker.matches ? 10 : Math.max(10, Math.min(w - width - 10, aligned));
    const top = Math.max(10, compactPicker.matches ? maxTop : Math.min(maxTop, y - 35));
    picker.style.left = left + "px";
    picker.style.top = top + "px";
    map.setSelection(id);
    pickerItems.get(value).focus({ preventScroll: true });
    if (fromList && narrowLayout.matches) picker.scrollIntoView({ block: "nearest" });
  }

  function closePicker(restoreFocus = false) {
    const from = pickerReturn;
    picker.hidden = true;
    pickerReturn = null;
    if (selected !== null) {
      selected = null;
      map.setSelection(null);
    }
    if (restoreFocus && from) placesList.querySelector('[data-region="' + from + '"]')?.focus({ preventScroll: true });
  }

  function chooseLevel(value) {
    if (!selected) return;
    const id = selected;
    if ((ratings.get(id) || 0) !== value) {
      recordChange();
      writeRating(id, value);
      applyChanges();
      announce(regions.get(id).name + " · " + levels[value].label);
    }
    closePicker(true);
  }

  function setMode(next) {
    mode = next;
    closePicker();
    map.setMode(next);
    $("mode-hint").textContent = mode === "select"
      ? "点击地图或从地区列表选一处打分。"
      : `选好画笔后，点击或拖过地图上的地区。选「${levels[0].label}」可擦除。`;
    for (const item of document.querySelectorAll("[data-mode]")) {
      item.setAttribute("aria-pressed", String(item.dataset.mode === mode));
    }
    for (const [value, { chip }] of legendItems) {
      chip.setAttribute("aria-pressed", String(mode === "brush" && brush === value));
    }
  }

  canvas.addEventListener("pointerdown", (event) => {
    if (mode === "brush" && event.isPrimary && event.button === 0) brushGesture = { recorded: false };
  }, true);
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    canvas.addEventListener(type, (event) => {
      if (event.isPrimary) brushGesture = null;
    });
  }

  $("zoom-in").addEventListener("click", () => map.zoom(1.36));
  $("zoom-out").addEventListener("click", () => map.zoom(1 / 1.36));
  $("zoom-reset").addEventListener("click", goHome);
  $("map-home").addEventListener("click", goHome);
  $("close-picker").addEventListener("click", () => closePicker(true));
  $("focus-province").addEventListener("click", () => { if (selected) goToProvince(regions.get(selected).province); });
  $("picker-levels").addEventListener("click", (event) => {
    const target = event.target.closest("[data-level]");
    if (target) chooseLevel(Number(target.dataset.level));
  });
  $("legend").addEventListener("click", (event) => {
    const target = event.target.closest("[data-brush]");
    if (!target) return;
    brush = Number(target.dataset.brush);
    setMode("brush");
  });
  for (const item of document.querySelectorAll("[data-mode]")) {
    item.addEventListener("click", () => setMode(item.dataset.mode));
  }
  for (const item of document.querySelectorAll("[data-tab]")) {
    item.addEventListener("click", () => {
      selectTab(item.dataset.tab);
      renderPlaces(true);
    });
  }
  searchInput.addEventListener("input", () => renderPlaces(true));
  listContext.addEventListener("click", (event) => {
    const target = event.target.closest("button");
    if (!target) return;
    if (target.hasAttribute("data-back")) {
      goHome();
      searchInput.focus({ preventScroll: true });
    } else if (target.dataset.filter) {
      filter = target.dataset.filter;
      renderPlaces(true);
    }
  });
  placesList.addEventListener("click", (event) => {
    const target = event.target.closest(".place-row");
    if (!target) return;
    if (target.dataset.province) goToProvince(target.dataset.province);
    else {
      const region = regions.get(target.dataset.region);
      closePicker();
      setLocation(region.name);
      map.focusRegion(region.id);
      openPicker(region.id, null, true);
    }
  });

  document.addEventListener("pointerdown", (event) => {
    if (dataMenu.open && !dataMenu.contains(event.target)) dataMenu.open = false;
    if (selected && !picker.contains(event.target)) closePicker();
  });
  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing || document.querySelector("dialog[open]")) return;
    if (event.key === "Escape") {
      if (selected) closePicker(true);
      if (dataMenu.open) dataMenu.open = false;
      return;
    }
    if (event.target.closest?.("input, textarea, select, [contenteditable]")) return;
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === "z" && history.length) {
      event.preventDefault();
      undo();
    } else if (!event.metaKey && !event.ctrlKey && !event.altKey && /^[0-5]$/.test(event.key)) {
      const value = Number(event.key);
      if (selected) chooseLevel(value);
      else if (mode === "brush") {
        brush = value;
        setMode(mode);
      }
    }
  });
  $("undo").addEventListener("click", undo);
  window.addEventListener("pagehide", () => {
    if (renderFrame !== null) save();
  });

  for (const dialog of document.querySelectorAll("dialog")) {
    dialog.addEventListener("click", (event) => {
      if (event.target.closest("[data-close]")) dialog.close();
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right ||
          event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
    });
  }

  for (const trigger of document.querySelectorAll("[data-dialog]")) {
    trigger.addEventListener("click", () => {
      const dialog = $(trigger.dataset.dialog);
      if (dialog.id === "clear-dialog") $("clear-message").textContent = "清空 " + ratings.size + " 个地区的标注？本次操作可以撤销。";
      if (dialog.id === "backup-dialog") resetBackupDialog();
      if (dialog.id === "track-dialog") resetTrackDialog();
      dataMenu.open = false;
      dialog.showModal();
    });
  }

  $("edit-title").addEventListener("click", () => {
    $("title-input").value = title;
    $("title-dialog").showModal();
    $("title-input").select();
  });
  $("title-form").addEventListener("submit", (event) => {
    event.preventDefault();
    title = normalizedTitle($("title-input").value);
    save();
    renderTitle();
    $("title-dialog").close();
  });

  $("apply-clear").addEventListener("click", () => {
    if (updateRatings([], { replace: true })) applyChanges();
    $("clear-dialog").close();
    announce("已清空足迹标注");
  });

  function download(blob, extension) {
    const url = URL.createObjectURL(blob);
    const anchor = element("a");
    anchor.href = url;
    const filename = (extension === "png" ? normalizedTitle($("export-name").value) : title)
      .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "_");
    anchor.download = filename + "." + extension;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  $("download-backup").addEventListener("click", () => {
    dataMenu.open = false;
    const backup = io.buildBackup(title, ratings);
    download(new Blob([JSON.stringify(backup, null, 2) + "\n"], { type: "application/json" }), "json");
    announce("已导出 JSON 备份");
  });

  function formMessage(id, message, isError = false) {
    const target = $(id);
    target.hidden = !message;
    target.textContent = message;
    target.toggleAttribute("data-error", isError);
  }

  let backupRevision = 0;
  let pendingBackup = null;
  const backupFile = $("backup-file");
  backupFile.addEventListener("change", async () => {
    const revision = ++backupRevision;
    const [file] = backupFile.files;
    pendingBackup = null;
    $("apply-backup").disabled = true;
    formMessage("backup-message", "");
    if (!file) return;
    try {
      if (file.size > 2 * 1024 * 1024) throw new Error("备份文件超过 2 MB。请选择中国足迹导出的备份。");
      const parsed = io.parseBackup(await file.text(), validIds);
      if (revision !== backupRevision) return;
      if (!parsed.ratings.size && parsed.skipped) throw new Error("备份中的地区均未匹配到当前地图。");
      pendingBackup = parsed;
      const marked = [...parsed.ratings.values()].filter(Boolean).length;
      const extra = parsed.skipped ? "，已跳过 " + parsed.skipped + " 个未知地区" : "";
      formMessage("backup-message", "已读取备份，包含 " + marked + " 个已标注地区" + extra + "。");
      $("apply-backup").disabled = false;
    } catch (error) {
      if (revision === backupRevision) formMessage("backup-message", error.message, true);
    }
  });
  function resetBackupDialog() {
    backupRevision += 1;
    pendingBackup = null;
    backupFile.value = "";
    $("apply-backup").disabled = true;
    formMessage("backup-message", "");
  }
  $("backup-dialog").addEventListener("close", (event) => {
    if (!event.currentTarget.open) resetBackupDialog();
  });
  $("apply-backup").addEventListener("click", () => {
    if (!pendingBackup) return;
    const replace = document.querySelector('[name="backup-mode"]:checked').value === "replace";
    const changed = updateRatings(pendingBackup.ratings, { replace, newTitle: replace ? pendingBackup.title : undefined });
    if (changed) applyChanges();
    $("backup-dialog").close();
    announce(changed ? "足迹备份已导入" : "已读取备份，足迹记录无需更新");
  });

  let trackRevision = 0;
  let pendingTracks = null;
  const trackFiles = $("track-files");
  trackFiles.addEventListener("change", async () => {
    const revision = ++trackRevision;
    pendingTracks = null;
    $("apply-tracks").disabled = true;
    $("track-matches").hidden = true;
    formMessage("track-message", "");
    if (!trackFiles.files.length) return;
    try {
      const result = await io.readTracks(trackFiles.files, (lon, lat) => map.pickCoordinates(lon, lat), (text) => {
        if (revision === trackRevision) formMessage("track-message", text);
      });
      if (revision !== trackRevision) return;
      if (!result.points) throw new Error("文件中没有读到有效的经纬度坐标。");
      if (!result.ids.size) throw new Error("这些坐标没有匹配到地图上的地区。");
      pendingTracks = result;
      const labels = [...result.ids].slice(0, 12).map((id) => regions.get(id).name);
      formMessage("track-message", "在 " + number.format(result.points) + " 个坐标点中，有 " + number.format(result.matched) + " 个匹配到 " + result.ids.size + " 个地区。");
      const matches = $("track-matches");
      matches.textContent = labels.join("、") + (result.ids.size > 12 ? "等" : "");
      matches.hidden = false;
      $("apply-tracks").disabled = false;
    } catch (error) {
      if (revision === trackRevision) formMessage("track-message", error.message, true);
    }
  });
  function resetTrackDialog() {
    trackRevision += 1;
    pendingTracks = null;
    trackFiles.value = "";
    $("apply-tracks").disabled = true;
    $("track-matches").hidden = true;
    formMessage("track-message", "");
  }
  $("track-dialog").addEventListener("close", (event) => {
    if (!event.currentTarget.open) resetTrackDialog();
  });
  $("apply-tracks").addEventListener("click", () => {
    if (!pendingTracks) return;
    const value = Number($("track-level").value);
    const incoming = [...pendingTracks.ids].map((id) => [id, value]);
    const changed = updateRatings(incoming);
    if (changed) applyChanges();
    $("track-dialog").close();
    announce(changed ? "GPS 足迹已导入" : "这些地区已有同等或更高的评分");
  });

  const exportDialog = $("export-dialog");
  const exportPreview = $("export-preview");
  const exportScope = $("export-scope");
  let exportBlob = null;
  let exportUrl = null;
  let exportRevision = 0;
  let exportTimer = null;
  let exportTransportRequest;

  function clearExport() {
    exportBlob = null;
    if (exportUrl) URL.revokeObjectURL(exportUrl);
    exportUrl = null;
    exportPreview.removeAttribute("src");
    exportPreview.hidden = true;
    $("download-image").disabled = true;
  }

  async function waitForExportTransport(scope) {
    const view = map.transportView(scope);
    const layers = [...transportLayers];
    const controller = new AbortController();
    const { signal } = controller;
    exportTransportRequest = controller;
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    const cancelled = new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    try {
      return await Promise.race([transport.load(view, layers, { signal }), cancelled]);
    } catch {
      return { items: transport.drawItems(view, layers), failed: 1 };
    } finally {
      window.clearTimeout(timeout);
      if (exportTransportRequest === controller) exportTransportRequest = null;
    }
  }

  async function waitForExportFonts() {
    let timer;
    const timeout = new Promise((resolve) => {
      timer = window.setTimeout(resolve, 3000);
    });
    try {
      await Promise.race([exportFontsReady, timeout]);
    } finally {
      window.clearTimeout(timer);
    }
  }

  async function generateImage(revision) {
    if (!exportDialog.open || revision !== exportRevision) return;
    const scope = exportScope.value;
    const { width, height } = canvas.getBoundingClientRect();
    try {
      const [traffic] = await Promise.all([
        transport && transportLayers.size ? waitForExportTransport(scope) : { items: [], failed: 0 },
        waitForExportFonts(),
      ]);
      if (!exportDialog.open || revision !== exportRevision) return;
      const card = io.renderShareCard({
        map, theme, scope, title: normalizedTitle($("export-name").value),
        levels: descending.map((value) => levels[value]), ...stats(), viewWidth: width, viewHeight: height,
        transportItems: traffic.items,
      });
      const blob = await new Promise((resolve) => card.toBlob(resolve, "image/png"));
      if (revision !== exportRevision) return;
      if (!blob) throw new Error("无法生成 PNG");
      clearExport();
      exportBlob = blob;
      exportUrl = URL.createObjectURL(blob);
      exportPreview.src = exportUrl;
      exportPreview.hidden = false;
      $("download-image").disabled = false;
      const notice = traffic.items.length ? "部分交通线路暂不可用，图片已按当前可用数据生成。" : "交通图层暂不可用，已生成足迹底图。";
      formMessage("export-message", traffic.failed ? notice : "");
    } catch {
      if (revision === exportRevision) formMessage("export-message", "图片生成失败，请关闭预览后重试。", true);
    }
  }

  function queueExport() {
    const revision = ++exportRevision;
    exportTransportRequest?.abort();
    window.clearTimeout(exportTimer);
    $("download-image").disabled = true;
    formMessage("export-message", "正在生成预览…");
    exportTimer = window.setTimeout(() => generateImage(revision), 110);
  }

  function refreshTheme() {
    const value = effectiveTheme();
    if (root.dataset.theme === value) return;
    theme = applyTheme(value);
    map.setTheme(theme);
    if (exportDialog.open) queueExport();
  }

  themeToggle.addEventListener("click", () => {
    themePreference = effectiveTheme() === "dark" ? "light" : "dark";
    try {
      localStorage.setItem(themeStorageKey, themePreference);
    } catch {
      // The manual choice still applies until the page closes.
    }
    refreshTheme();
  });
  colorScheme.addEventListener("change", refreshTheme);

  $("open-export").addEventListener("click", () => {
    clearExport();
    $("export-name").value = title;
    exportScope.value = "full";
    exportDialog.showModal();
    queueExport();
  });
  $("export-name").addEventListener("input", queueExport);
  exportScope.addEventListener("change", queueExport);
  $("download-image").addEventListener("click", () => {
    if (exportBlob) download(exportBlob, "png");
  });
  exportDialog.addEventListener("close", () => {
    if (exportDialog.open) return;
    exportRevision += 1;
    exportTransportRequest?.abort();
    window.clearTimeout(exportTimer);
    clearExport();
  });

  load();
  renderSaveStatus();
  renderTitle();
  renderStats();
  renderPlaces();
  setMode("select");
  $("map-loading").hidden = true;
})();
