// A small, tile-independent route overview. The coastline is illustrative.
// The lines themselves follow the supplied stop-to-stop road geometry.
export function drawNetwork(canvas, segments, stops, trip, origin, pings = []) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  const ratio = Math.min(2, devicePixelRatio);
  canvas.width = w * ratio;
  canvas.height = h * ratio;
  const ctx = canvas.getContext("2d");
  ctx.scale(ratio, ratio);
  const pts = trip?.shapeCoords || trip?.orderedStops.map(s => [s.lat, s.lng]);
  const full = canvas.id === "network";
  const mobile = w <= 759;
  const left = trip && full && !mobile ? 418 : 0;
  const bottom = trip && full && mobile ? h * .49 : 0;
  let lat = 43.884, lng = 8.026, scale = Math.min(w/.045, h/.026);
  if (pts?.length) {
    const ys = pts.map(p => p[0]), xs = pts.map(p => p[1]);
    lat = (Math.min(...ys) + Math.max(...ys))/2;
    lng = (Math.min(...xs) + Math.max(...xs))/2;
    scale = Math.min((w-left-60)/(.72*(Math.max(...xs)-Math.min(...xs))+.002),
      Math.max(50,h-bottom-100)/(Math.max(...ys)-Math.min(...ys)+.002));
  }
  const project = ([a,b]) => [(w+left)/2+(b-lng)*scale*.72,(h-bottom)/2+(lat-a)*scale+(full?28:0)];
  function path(points, color, size) {
    ctx.beginPath();
    for (const p of points) ctx.lineTo(...project(p));
    if (size) {
      ctx.lineWidth = size;
      ctx.strokeStyle = color;
      ctx.lineJoin = ctx.lineCap = "round";
      ctx.stroke();
    } else {
      ctx.fillStyle = color;
      ctx.fill();
    }
  }
  function dot(point, color, r) {
    ctx.beginPath();
    ctx.arc(...project(point),r,0,Math.PI*2);
    ctx.fillStyle = color;
    ctx.fill();
  }
  ctx.fillStyle = "#ecead9";
  ctx.fillRect(0,0,w,h);
  path([[43,7],[43.78,7.51],[43.78,7.66],[43.81,7.77],[43.81,7.85],[43.85,7.96],
    [43.865,8],[43.873,8.012],[43.869,8.018],[43.875,8.023],[43.88,8.026],[43.883,8.033],
    [43.886,8.039],[43.882,8.055],[43.906,8.085],[43.92,8.12],[43.94,8.15],[43.96,8.22],[43,9]],"#99d7eb");
  path([[43.94,8.009],[43.904,8.03],[43.893,8.034],[43.883,8.034]],"#99d7eb",5);
  const routes = Object.values(segments).filter(p => {
    const [x,y] = project(p[0]);
    return x > -60 && x < w+60 && y > -60 && y < h+60;
  });
  for (const points of routes) path(points,"#fffdf4",7);
  for (const points of routes) path(points,trip?"#b6beba":"#3175ad",trip?1.5:2.4);
  if (!trip) {
    for (const stop of stops) {
      const point = [stop.lat,stop.lng];
      const [x,y] = project(point);
      if (x<0 || y<0 || x>w || y>h) continue;
      dot(point,"#183c62",3);dot(point,"white",1.6);
    }
    ctx.font = "bold 13px DM, sans-serif";
    ctx.lineWidth = 4;
    ctx.strokeStyle = "#fffdf4";
    ctx.fillStyle = "#18243b";
    for (const [name,a,b] of [["Oneglia",43.893,8.04],["Porto Maurizio",43.881,8.001],["Castelvecchio",43.897,8.025]]) {
      const [x,y] = project([a,b]);
      if(y<16 || x+ctx.measureText(name).width>w) continue;
      ctx.strokeText(name,x,y);
      ctx.fillText(name,x,y);
    }
    if (origin) {
      const p=[origin.lat,origin.lng];
      dot(p,"#14243b",10);dot(p,"#ff542b",8);dot(p,"white",3);
    }
  } else {
    path(pts,"#14243b",6);path(pts,"#ff592c",3.5);
    for(const s of trip.orderedStops) {
      dot([s.lat,s.lng],"#14243b",4);dot([s.lat,s.lng],"white",2.5);
    }
    dot(pts[0],"#006ccc",6);dot(pts.at(-1),"#ff542b",6);
  }
  for(const p of pings) dot([p.lat,p.lng],"#bd3217",7);
}
