const IMPERIA_CENTER = [43.886, 8.033];
const OSM_TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";

export class MapController {
  constructor(containerId) {
    this.containerId = containerId;
    this.mode = "home";
    this.map = null;
    this.canvasRenderer = null;
    this.stopsLayer = null;
    this.routeLayer = null;
    this.pingsLayer = null;
    this.userMarker = null;
    this.userLatLng = null;
    this.allStops = [];
    this.lastRouteBounds = null;
    this.animFrame = null;
    this.animTimer = null;
    this.stopsDebounce = null;
    this.darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
  }

  init() {
    if (this.map) return;

    this.canvasRenderer = L.canvas({ padding: 0.4 });

    this.map = L.map(this.containerId, {
      preferCanvas: true,
      renderer: this.canvasRenderer,
      zoomControl: false,
      attributionControl: false,
      scrollWheelZoom: true,
      doubleClickZoom: true,
      dragging: true,
      touchZoom: true,
      fadeAnimation: true,
      zoomAnimation: true,
      markerZoomAnimation: true
    }).setView(IMPERIA_CENTER, 14);

    L.tileLayer(OSM_TILES, {
      maxZoom: 19,
      updateWhenIdle: true,
      updateWhenZooming: false,
      keepBuffer: 2
    }).addTo(this.map);

    this.stopsLayer = L.layerGroup().addTo(this.map);
    this.routeLayer = L.layerGroup().addTo(this.map);
    this.pingsLayer = L.layerGroup().addTo(this.map);

    this.map.on("moveend zoomend", () => {
      clearTimeout(this.stopsDebounce);
      this.stopsDebounce = setTimeout(() => this.drawVisibleStops(), 160);
    });
  }

  invalidateSize() {
    if (this.map) this.map.invalidateSize({ animate: false });
  }

  setMode(newMode) {
    if (!this.map) return;
    const prevMode = this.mode;
    this.mode = newMode;

    if (newMode === "home") {
      this.stopsLayer.clearLayers();
    } else {
      setTimeout(() => this.drawVisibleStops(), 260);
    }

    if (prevMode === newMode) return;

    // Synchronize camera glide with the 480ms Home sheet drag
    if (this.lastRouteBounds) {
      this.fitSmartBounds(this.lastRouteBounds, true, 0.48);
    } else if (this.userLatLng) {
      this.centerOnLatLng(this.userLatLng[0], this.userLatLng[1], 0.48);
    } else {
      const shiftY = Math.round((window.innerHeight || 800) * 0.24);
      this.map.panBy([0, newMode === "full" ? -shiftY : shiftY], {
        animate: true,
        duration: 0.48,
        easeLinearity: 0.22
      });
    }
  }

  centerOnLatLng(lat, lng, duration = 0.42) {
    if (!this.map) return;
    const zoom = Math.max(this.map.getZoom(), 15);
    if (this.mode === "home") {
      const target = this.map.project([lat, lng], zoom);
      const shifted = this.map.unproject(
        target.add([0, Math.round((window.innerHeight || 800) * 0.26)]),
        zoom
      );
      this.map.setView(shifted, zoom, { animate: true, duration, easeLinearity: 0.22 });
    } else {
      this.map.setView([lat, lng], zoom, { animate: true, duration, easeLinearity: 0.22 });
    }
  }

  fitSmartBounds(bounds, animate = true, duration = 0.44) {
    if (!this.map || !bounds) return;
    const vh = window.innerHeight || 800;
    const isHome = this.mode === "home";
    this.map.fitBounds(bounds, {
      paddingTopLeft: isHome ? [24, 64] : [40, 114],
      paddingBottomRight: isHome ? [24, Math.round(vh * 0.58)] : [40, 232],
      animate,
      duration,
      easeLinearity: 0.22
    });
  }

  setUserLocation(lat, lng, center = false) {
    if (!this.map) return;
    this.userLatLng = [lat, lng];
    if (this.userMarker) {
      this.userMarker.setLatLng([lat, lng]);
    } else {
      this.userMarker = L.circleMarker([lat, lng], {
        renderer: this.canvasRenderer,
        radius: 6,
        color: "#ffffff",
        weight: 2.5,
        fillColor: "#007aff",
        fillOpacity: 1
      }).addTo(this.map);
    }

    if (center) {
      this.centerOnLatLng(lat, lng, 0.42);
    }
  }

  renderBaseStops(stops) {
    this.allStops = stops || [];
    if (!this.map || this.mode !== "full") return;
    this.drawVisibleStops();
  }

  drawVisibleStops() {
    if (!this.map || this.mode !== "full") return;
    this.stopsLayer.clearLayers();
    if (this.map.getZoom() < 14) return;

    const bounds = this.map.getBounds();
    const isDark = this.darkQuery.matches;
    let drawn = 0;

    for (const stop of this.allStops) {
      if (!bounds.contains([stop.lat, stop.lng])) continue;
      const isCommunity = Boolean(stop.community);
      L.circleMarker([stop.lat, stop.lng], {
        renderer: this.canvasRenderer,
        radius: isCommunity ? 4.5 : 3.2,
        color: isCommunity ? "#007aff" : isDark ? "#aaaaaa" : "#86868b",
        weight: 1.2,
        fillColor: isDark ? "#1d1d1f" : "#ffffff",
        fillOpacity: 0.92
      })
        .bindPopup(
          `<strong>${stop.name}</strong>${isCommunity ? " <em>(Verified)</em>" : ""}<br>Buses: ${stop.lines.join(", ")}`
        )
        .addTo(this.stopsLayer);

      drawn += 1;
      if (drawn >= 90) break;
    }
  }

  renderRoute(orderedStops, dangerStopIds = new Set(), options = {}) {
    if (!this.map) return;
    this.stopAnimation();
    this.routeLayer.clearLayers();
    if (!orderedStops || orderedStops.length < 2) {
      this.lastRouteBounds = null;
      return;
    }

    const { animate = true, walkFrom = null, shapeCoords = null } = options;
    const isDark = this.darkQuery.matches;
    const stopLatLngs = orderedStops.map((s) => [s.lat, s.lng]);
    const latLngs = Array.isArray(shapeCoords) && shapeCoords.length >= 2 ? shapeCoords : stopLatLngs;
    const routeColor = isDark ? "#0a84ff" : "#007aff";

    const allBoundsPts = [...latLngs, ...stopLatLngs];
    if (walkFrom && typeof walkFrom.lat === "number") {
      allBoundsPts.push([walkFrom.lat, walkFrom.lng]);
      L.polyline([[walkFrom.lat, walkFrom.lng], stopLatLngs[0]], {
        renderer: this.canvasRenderer,
        color: isDark ? "#aaaaaa" : "#6e6e73",
        weight: 3,
        opacity: 0.75,
        dashArray: "5 7"
      }).addTo(this.routeLayer);
    }

    L.polyline(latLngs, {
      renderer: this.canvasRenderer,
      color: routeColor,
      weight: 3,
      opacity: 0.2,
      smoothFactor: 0.35
    }).addTo(this.routeLayer);

    const activeLine = L.polyline(animate ? [latLngs[0]] : latLngs, {
      renderer: this.canvasRenderer,
      color: routeColor,
      weight: 4.5,
      opacity: 0.95,
      lineCap: "round",
      lineJoin: "round",
      smoothFactor: 0.35
    }).addTo(this.routeLayer);

    const stepStride = orderedStops.length > 25 ? 2 : 1;
    orderedStops.forEach((stop, idx) => {
      const isDanger = dangerStopIds.has(stop.id);
      const isEndpoint = idx === 0 || idx === orderedStops.length - 1;
      if (!isDanger && !isEndpoint && idx % stepStride !== 0) return;

      L.circleMarker([stop.lat, stop.lng], {
        renderer: this.canvasRenderer,
        radius: isDanger ? 7 : isEndpoint ? 6 : 3.5,
        color: isDanger ? "#c62828" : routeColor,
        weight: 2,
        fillColor: isDanger
          ? "#c62828"
          : isEndpoint
            ? "#ffffff"
            : (isDark ? "#1d1d1f" : "#ffffff"),
        fillOpacity: 1
      })
        .bindPopup(`<strong>${stop.name}</strong>${isDanger ? "<br>Active alert reported here" : ""}`)
        .addTo(this.routeLayer);
    });

    this.lastRouteBounds = L.latLngBounds(allBoundsPts);
    this.fitSmartBounds(this.lastRouteBounds, true, 0.44);

    if (!animate) return;

    this.animTimer = setTimeout(() => {
      const totalSegments = latLngs.length - 1;
      const durationMs = 480;
      const startTime = performance.now();

      const tick = (now) => {
        const progress = Math.min(1, (now - startTime) / durationMs);
        const eased = 1 - (1 - progress) ** 3;
        const exactPos = eased * totalSegments;
        const wholeIdx = Math.floor(exactPos);
        const frac = exactPos - wholeIdx;

        const pts = latLngs.slice(0, wholeIdx + 1);
        if (wholeIdx < totalSegments) {
          const [lat1, lng1] = latLngs[wholeIdx];
          const [lat2, lng2] = latLngs[wholeIdx + 1];
          pts.push([lat1 + (lat2 - lat1) * frac, lng1 + (lng2 - lng1) * frac]);
        }

        activeLine.setLatLngs(pts);
        if (progress < 1) {
          this.animFrame = requestAnimationFrame(tick);
        }
      };

      this.animFrame = requestAnimationFrame(tick);
    }, 240);
  }

  stopAnimation() {
    if (this.animFrame) cancelAnimationFrame(this.animFrame);
    if (this.animTimer) clearTimeout(this.animTimer);
    this.animFrame = null;
    this.animTimer = null;
  }

  clearRoute() {
    this.stopAnimation();
    this.lastRouteBounds = null;
    if (this.routeLayer) this.routeLayer.clearLayers();
  }

  renderPings(activePings) {
    if (!this.map) return;
    this.pingsLayer.clearLayers();

    activePings.forEach((ping) => {
      const minsAgo = Math.max(1, Math.round((Date.now() - ping.createdAt) / 60000));
      const expiresAt = ping.expiresAt || (ping.createdAt + 30 * 60 * 1000);
      const minsLeft = Math.max(1, Math.ceil((expiresAt - Date.now()) / 60000));
      const label = ping.confirmedCount > 1
        ? `Confirmed (${ping.confirmedCount} riders)`
        : "1 report";

      L.circle([ping.lat, ping.lng], {
        renderer: this.canvasRenderer,
        radius: 180,
        color: "#c62828",
        weight: 1.5,
        fillColor: "#c62828",
        fillOpacity: 0.2
      }).addTo(this.pingsLayer);

      L.circleMarker([ping.lat, ping.lng], {
        renderer: this.canvasRenderer,
        radius: 6,
        color: "#ffffff",
        weight: 2,
        fillColor: "#c62828",
        fillOpacity: 1
      })
        .bindPopup(
          `<strong>${ping.busLabel || ping.busLine}</strong><br>${ping.stopName}<br>${label} · ${minsAgo}m ago · expires in ${minsLeft}m`
        )
        .addTo(this.pingsLayer);
    });
  }
}
