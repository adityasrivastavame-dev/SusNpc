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
    if (this._rideNavActive) {
      if (arguments[2]) this.focusRideNavigation();
      return;
    }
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
    this.clearRideNavigation();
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

  // ==================== LIVE RIDE NAVIGATION (MAP) ====================
  _ensureRideNavLayer() {
    if (!this.map) return null;
    if (!this.rideNavLayer) {
      this.rideNavLayer = L.layerGroup().addTo(this.map);
    }
    return this.rideNavLayer;
  }

  _setStaticUserMarkerVisible(visible) {
    if (!this.map) return;
    const candidates = [this.userMarker, this.userDot, this.userLocationMarker, this.userLayer];
    for (const layer of candidates) {
      if (!layer) continue;
      if (typeof layer.setStyle === "function") {
        layer.setStyle({ opacity: visible ? 1 : 0, fillOpacity: visible ? 1 : 0 });
      } else if (typeof layer.setOpacity === "function") {
        layer.setOpacity(visible ? 1 : 0);
      } else if (typeof layer.eachLayer === "function") {
        layer.eachLayer((child) => {
          if (typeof child.setStyle === "function") {
            child.setStyle({ opacity: visible ? 1 : 0, fillOpacity: visible ? 1 : 0 });
          } else if (typeof child.setOpacity === "function") {
            child.setOpacity(visible ? 1 : 0);
          }
        });
      }
    }
  }

  _bearingDeg(lat1, lng1, lat2, lng2) {
    const r = Math.PI / 180;
    const p1 = lat1 * r;
    const p2 = lat2 * r;
    const dl = (lng2 - lng1) * r;
    const y = Math.sin(dl) * Math.cos(p2);
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  }

  _unwrapNavAngle(prevAngle, targetAngle) {
    if (prevAngle === null || prevAngle === undefined || !Number.isFinite(prevAngle)) {
      return targetAngle;
    }
    const diff = ((((targetAngle - prevAngle) % 360) + 540) % 360) - 180;
    return prevAngle + diff;
  }

  _distM(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const r = Math.PI / 180;
    const dLat = (lat2 - lat1) * r;
    const dLng = (lng2 - lng1) * r;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  _projectOntoPath(lat, lng, coords, lastSegIdx) {
    const n = coords.length;
    const cosLat = Math.cos((lat * Math.PI) / 180);

    const projectSeg = (i) => {
      const a = coords[i];
      const b = coords[i + 1];
      const ax = (a[1] - lng) * cosLat;
      const ay = a[0] - lat;
      const bx = (b[1] - lng) * cosLat;
      const by = b[0] - lat;
      const dx = bx - ax;
      const dy = by - ay;
      const lenSq = dx * dx + dy * dy;
      let t = lenSq > 1e-14 ? -(ax * dx + ay * dy) / lenSq : 0;
      t = Math.max(0, Math.min(1, t));
      const snapLat = a[0] + t * (b[0] - a[0]);
      const snapLng = a[1] + t * (b[1] - a[1]);
      const px = ax + t * dx;
      const py = ay + t * dy;
      const distM = Math.hypot(px, py) * 111320;
      return { segIdx: i, t, snapLat, snapLng, distM };
    };

    const hasPrev = Number.isInteger(lastSegIdx) && lastSegIdx >= 0 && lastSegIdx < n - 1;
    const winStart = hasPrev ? Math.max(0, lastSegIdx - 2) : 0;
    const winEnd = hasPrev ? Math.min(n - 2, lastSegIdx + 65) : n - 2;

    let best = null;
    let bestScore = Infinity;
    for (let i = winStart; i <= winEnd; i++) {
      const res = projectSeg(i);
      const backPenalty = hasPrev && i < lastSegIdx ? 28 : 0;
      const score = res.distM + backPenalty;
      if (score < bestScore) {
        bestScore = score;
        best = res;
      }
    }

    // Global recovery only if rider jumped far ahead (e.g. exiting a tunnel)
    if (hasPrev && (!best || best.distM > 140)) {
      let globalBest = null;
      for (let i = 0; i <= n - 2; i++) {
        const res = projectSeg(i);
        if (!globalBest || res.distM < globalBest.distM) globalBest = res;
      }
      if (globalBest && (!best || globalBest.distM + 40 < best.distM)) {
        best = globalBest;
      }
    }

    return best || { segIdx: 0, t: 0, snapLat: coords[0][0], snapLng: coords[0][1], distM: 0 };
  }

  _escapeNavText(str) {
    return String(str || "").replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[ch]));
  }

  updateRideNavigation(opts = {}) {
    if (!this.map) return;
    const {
      lat,
      lng,
      heading = null,
      speed = null,
      busShortName = "",
      shapeCoords = null,
      orderedStops = [],
      dangerStopIds = new Set(),
      currentStopIdx = 0,
      followGps = true,
      zoomIn = false
    } = opts;

    if (typeof lat !== "number" || typeof lng !== "number") return;
    const navLayer = this._ensureRideNavLayer();
    if (!navLayer) return;

    const coords =
      Array.isArray(shapeCoords) && shapeCoords.length >= 2
        ? shapeCoords
        : orderedStops.map((s) => [s.lat, s.lng]);
    if (coords.length < 2) return;

    const isDark = this.darkQuery?.matches;
    const routeColor = isDark ? "#0a84ff" : "#007aff";

    // Entering live navigation mode: remove full static blue line and hide static blue dot
    if (!this._rideNavActive) {
      this._rideNavActive = true;
      this.stopAnimation?.();
      this.routeLayer?.clearLayers();
      this._setStaticUserMarkerVisible(false);
      this._navSegIdx = null;
      this._navLastAngle = null;
      this._navPrevRawPos = null;
      this._navStopsSig = "";
    }

    // 1. Project GPS onto the road polyline monotonically so the blue line shortens as you advance
    const proj = this._projectOntoPath(lat, lng, coords, this._navSegIdx);
    const isSnapped = proj.distM <= 85;
    if (proj.distM <= 160 || this._navSegIdx === null) {
      this._navSegIdx = proj.segIdx;
    }

    const arrowLat = isSnapped ? proj.snapLat : lat;
    const arrowLng = isSnapped ? proj.snapLng : lng;

    // 2. Remaining blue route strictly ahead of the arrow (traveled portion disappears behind you)
    const remaining = [[proj.snapLat, proj.snapLng]];
    for (let i = proj.segIdx + 1; i < coords.length; i++) {
      remaining.push(coords[i]);
    }
    if (remaining.length < 2) {
      remaining.push(coords[coords.length - 1]);
    }

    if (!this._navRemainingLine) {
      this._navRemainingLine = L.polyline(remaining, {
        renderer: this.canvasRenderer,
        color: routeColor,
        weight: 5,
        opacity: 0.96,
        lineCap: "round",
        lineJoin: "round",
        smoothFactor: 0.35
      }).addTo(navLayer);
    } else {
      this._navRemainingLine.setLatLngs(remaining);
      this._navRemainingLine.setStyle({ color: routeColor });
    }

    // 3. Draw only upcoming stops (passed stops clear cleanly behind you)
    const dangerSig = Array.from(dangerStopIds || []).sort().join(",");
    const stopsSig = `${currentStopIdx}|${orderedStops.length}|${dangerSig}|${isDark ? 1 : 0}`;
    if (stopsSig !== this._navStopsSig) {
      this._navStopsSig = stopsSig;
      if (!this._navStopsLayer) {
        this._navStopsLayer = L.layerGroup().addTo(navLayer);
      } else {
        this._navStopsLayer.clearLayers();
      }
      orderedStops.forEach((stop, idx) => {
        if (idx < currentStopIdx) return;
        const isDanger = dangerStopIds?.has(stop.id);
        const isDest = idx === orderedStops.length - 1;
        L.circleMarker([stop.lat, stop.lng], {
          renderer: this.canvasRenderer,
          radius: isDanger ? 7 : isDest ? 6.5 : 3.5,
          color: isDanger ? "#c62828" : routeColor,
          weight: 2,
          fillColor: isDanger ? "#c62828" : "#ffffff",
          fillOpacity: 1
        })
          .bindPopup(`<strong>${this._escapeNavText(stop.name)}</strong>${isDanger ? "<br>Active alert reported here" : ""}`)
          .addTo(this._navStopsLayer);
      });
    }

    // 4. Compute smooth directional heading (road lookahead ~28m when on-route; GPS/motion bearing if off-route)
    let targetBearing = null;
    if (isSnapped && remaining.length >= 2) {
      let acc = 0;
      let lookPt = remaining[remaining.length - 1];
      for (let i = 1; i < remaining.length; i++) {
        acc += this._distM(remaining[i - 1][0], remaining[i - 1][1], remaining[i][0], remaining[i][1]);
        if (acc >= 28) {
          lookPt = remaining[i];
          break;
        }
      }
      if (this._distM(remaining[0][0], remaining[0][1], lookPt[0], lookPt[1]) >= 2) {
        targetBearing = this._bearingDeg(remaining[0][0], remaining[0][1], lookPt[0], lookPt[1]);
      }
    }
    if (targetBearing === null && typeof heading === "number" && Number.isFinite(heading) && (speed === null || speed > 1.0)) {
      targetBearing = heading;
    }
    if (targetBearing === null && this._navPrevRawPos) {
      const moved = this._distM(this._navPrevRawPos.lat, this._navPrevRawPos.lng, lat, lng);
      if (moved >= 5) {
        targetBearing = this._bearingDeg(this._navPrevRawPos.lat, this._navPrevRawPos.lng, lat, lng);
      }
    }
    if (targetBearing === null) {
      targetBearing = this._navLastAngle !== null ? this._navLastAngle : 0;
    }
    this._navPrevRawPos = { lat, lng };
    const smoothAngle = this._unwrapNavAngle(this._navLastAngle, targetBearing);
    this._navLastAngle = smoothAngle;

    // 5. Create or smoothly update the Google-Maps-style navigation arrow + Bus badge
    const busLabel = busShortName ? `Bus ${busShortName}` : "Live";
    if (!this._navArrowMarker) {
      const html = `
        <div class="ride-nav-wrap">
          <div class="ride-nav-bus-pill">${this._escapeNavText(busLabel)}</div>
          <div class="ride-nav-pulse"></div>
          <div class="ride-nav-puck">
            <div class="ride-nav-arrow-rotator" style="transform: rotate(${smoothAngle.toFixed(1)}deg);">
              <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                <path d="M12 2.2L4.8 20.2L12 16.2L19.2 20.2L12 2.2Z" fill="${routeColor}" />
              </svg>
            </div>
          </div>
        </div>
      `;
      const icon = L.divIcon({
        className: "ride-nav-icon",
        html,
        iconSize: [44, 44],
        iconAnchor: [22, 22]
      });
      this._navArrowMarker = L.marker([arrowLat, arrowLng], {
        icon,
        interactive: false,
        zIndexOffset: 1000
      }).addTo(navLayer);
    } else {
      this._navArrowMarker.setLatLng([arrowLat, arrowLng]);
      const el = this._navArrowMarker.getElement();
      if (el) {
        const rot = el.querySelector(".ride-nav-arrow-rotator");
        if (rot) rot.style.transform = `rotate(${smoothAngle.toFixed(1)}deg)`;
        const pill = el.querySelector(".ride-nav-bus-pill");
        if (pill && pill.textContent !== busLabel) pill.textContent = busLabel;
      }
    }

    // 6. Follow camera smoothly along the route
    if (followGps) {
      if (zoomIn) {
        const targetZoom = Math.max(this.map.getZoom(), 16.5);
        this.map.setView([arrowLat, arrowLng], targetZoom, { animate: true, duration: 0.55 });
      } else {
        this.map.panTo([arrowLat, arrowLng], { animate: true, duration: 0.45 });
      }
    }
  }

  focusRideNavigation() {
    if (!this.map || !this._navArrowMarker) return;
    const pos = this._navArrowMarker.getLatLng();
    const targetZoom = Math.max(this.map.getZoom(), 16.5);
    this.map.setView(pos, targetZoom, { animate: true, duration: 0.45 });
  }

  clearRideNavigation() {
    this._rideNavActive = false;
    this._navRemainingLine = null;
    this._navStopsLayer = null;
    this._navArrowMarker = null;
    this._navSegIdx = null;
    this._navLastAngle = null;
    this._navPrevRawPos = null;
    this._navStopsSig = "";
    if (this.rideNavLayer) {
      this.rideNavLayer.clearLayers();
    }
    this._setStaticUserMarkerVisible(true);
  }
  // ==================== END LIVE RIDE NAVIGATION (MAP) ====================

}
