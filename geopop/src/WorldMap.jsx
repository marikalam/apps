import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { geoCircle, geoDistance, geoGraticule10, geoNaturalEarth1, geoPath } from 'd3-geo';

const W = 400;
const MAX_ZOOM = 20;

// The average longitude of some places (so the map can turn to face them;
// works across the Pacific, where longitudes jump from 180 to -180).
function centerLng(points) {
  let x = 0;
  let y = 0;
  for (const [lng] of points) {
    x += Math.cos((lng * Math.PI) / 180);
    y += Math.sin((lng * Math.PI) / 180);
  }
  return (Math.atan2(y, x) * 180) / Math.PI;
}

// How far a country reaches from its middle, in degrees.
function reachDeg(main, center) {
  if (main.type === 'Point') return 0;
  let far = 0;
  for (const poly of main.coordinates) {
    const ring = poly[0];
    const step = Math.max(1, Math.floor(ring.length / 60));
    for (let i = 0; i < ring.length; i += step) far = Math.max(far, geoDistance(center, ring[i]));
  }
  return (far * 180) / Math.PI;
}

// A map of the world, drawn in SVG with d3-geo.
//   view: { focus: id } zooms in on one country with some of the land
//         around it; { fit: [ids] } fits those countries; { world: lng }
//         shows the whole world turned to face that longitude.
//   colorOf(id) -> a CSS class for each country's fill.
//   onTap(id) when a country is tapped.
//   pannable: drag to move, pinch / wheel / buttons to zoom (Explore and
//         the find-it maps).
//   ring: a country id to circle (a hint).
function WorldMap({ world, view, height = 260, colorOf, onTap, homeId, pannable = false, dots = [], ring = null }) {
  const H = height;
  const projection = useMemo(() => {
    const p = geoNaturalEarth1().precision(0.3);
    let fitObject;
    if (view.focus) {
      const info = world.info[view.focus];
      const c = info.centroid;
      const r = Math.min(40, Math.max(7, reachDeg(info.main, c) * 1.9));
      p.rotate([-c[0], 0]);
      fitObject = { type: 'GeometryCollection', geometries: [info.main, geoCircle().center(c).radius(r)()] };
    } else if (view.fit) {
      const mains = view.fit.map((id) => world.info[id]).filter(Boolean);
      p.rotate([-centerLng(mains.map((m) => m.centroid)), 0]);
      fitObject = { type: 'GeometryCollection', geometries: mains.map((m) => m.main) };
    } else {
      p.rotate([-(view.world || 0), 0]);
      fitObject = { type: 'Sphere' };
    }
    p.fitExtent(
      [
        [12, 12],
        [W - 12, H - 12],
      ],
      fitObject,
    );
    // A very small country alone would zoom in too far: keep some world
    // around it.
    p.clipExtent([
      [-50, -50],
      [W + 50, H + 50],
    ]);
    return p;
  }, [world, view.focus, view.fit, view.world, H]);

  const path = useMemo(() => geoPath(projection), [projection]);

  const shapes = useMemo(
    () =>
      world.features.map((f, i) => ({
        key: i,
        id: f.properties.id,
        d: path(f) || '',
      })),
    [world, path],
  );

  // Tiny countries get a dot, so they can be seen and tapped.
  const tiny = useMemo(() => {
    const out = [];
    for (const [id, info] of Object.entries(world.info)) {
      if (info.main.type !== 'Point') {
        const [[x0, y0], [x1, y1]] = path.bounds(info.main);
        if ((x1 - x0) * (y1 - y0) > 30) continue;
      }
      const xy = projection(info.centroid);
      if (xy && xy[0] > -10 && xy[0] < W + 10 && xy[1] > -10 && xy[1] < H + 10) out.push({ id, xy });
    }
    return out;
  }, [world, path, projection, H]);

  const sphere = useMemo(() => path({ type: 'Sphere' }), [path]);
  const graticule = useMemo(() => path(geoGraticule10()), [path]);
  // A circle around the hint country, a bit bigger than it so it doesn't
  // give the exact spot away.
  const ringShape = useMemo(() => {
    if (!ring || !world.info[ring]) return null;
    const xy = projection(world.info[ring].centroid);
    if (!xy) return null;
    let r = 0;
    if (world.info[ring].main.type !== 'Point') {
      const [[x0, y0], [x1, y1]] = path.bounds(world.info[ring].main);
      r = Math.hypot(x1 - x0, y1 - y0) / 2;
    }
    return { x: xy[0], y: xy[1], r: Math.min(Math.max(r * 1.6, 22), 90) };
  }, [ring, world, projection, path]);
  const homeXY = homeId && world.info[homeId] ? projection(world.info[homeId].centroid) : null;

  // Panning and zooming (Explore only): an SVG transform on top of the
  // projection, so dragging and pinching don't redraw the shapes. Explore
  // opens zoomed in so the land fills the whole (tall) map; pinch or −
  // back out to see the whole world at once.
  const svgRef = useRef(null);
  const sphereBox = useMemo(() => path.bounds({ type: 'Sphere' }), [path]);
  const startZoom = useMemo(() => {
    const [[x0, y0], [x1, y1]] = sphereBox;
    const k = pannable && !view.focus && !view.fit ? Math.max(1, Math.min(MAX_ZOOM, (H - 24) / (y1 - y0))) : 1;
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    return { k, x: W / 2 - cx * k, y: H / 2 - cy * k };
  }, [sphereBox, pannable, H, view.focus, view.fit]);
  const [zoom, setZoomRaw] = useState(startZoom);
  const zoomRef = useRef(zoom);
  // Keep at least part of the world on screen, and center it when it's
  // smaller than the map.
  const setZoom = (z) => {
    const [[x0, y0], [x1, y1]] = sphereBox;
    const k = Math.min(MAX_ZOOM, Math.max(1, z.k));
    const fit = (t, a, b, size) => {
      const lo = size - k * b;
      const hi = -k * a;
      return lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, t));
    };
    const next = { k, x: fit(z.x, x0, x1, W), y: fit(z.y, y0, y1, H) };
    zoomRef.current = next;
    setZoomRaw(next);
  };
  const pointers = useRef(new Map());
  const gesture = useRef(null);
  const moved = useRef(false);
  const toSvg = (e) => {
    const r = svgRef.current.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H];
  };
  function tapAt(e, id) {
    if (moved.current) return;
    if (id && onTap) onTap(id, e);
  }
  // Zoom by f, keeping the point (px, py) of the map where it is.
  function zoomAround(f, px = W / 2, py = H / 2) {
    const z = zoomRef.current;
    const k = Math.min(MAX_ZOOM, Math.max(1, z.k * f));
    setZoom({ k, x: px - ((px - z.x) / z.k) * k, y: py - ((py - z.y) / z.k) * k });
  }
  // Start a drag (one finger) or a pinch (two) from the fingers down now.
  function startGesture() {
    const pts = [...pointers.current.values()];
    const z = zoomRef.current;
    if (pts.length >= 2) {
      const [a, b] = pts;
      const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      gesture.current = { pinch: true, dist: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, mid, z };
    } else if (pts.length === 1) {
      gesture.current = { pinch: false, start: pts[0], z };
    } else {
      gesture.current = null;
    }
  }
  function endPointer(e) {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.delete(e.pointerId);
    startGesture();
    // Let the click that follows a drag or pinch see that it moved.
    if (pointers.current.size === 0) setTimeout(() => (moved.current = false), 0);
  }
  const panHandlers = pannable
    ? {
        onPointerDown: (e) => {
          if (pointers.current.size === 0) moved.current = false;
          pointers.current.set(e.pointerId, toSvg(e));
          startGesture();
        },
        onPointerMove: (e) => {
          if (!pointers.current.has(e.pointerId) || !gesture.current) return;
          pointers.current.set(e.pointerId, toSvg(e));
          const g = gesture.current;
          const pts = [...pointers.current.values()];
          if (g.pinch && pts.length >= 2) {
            const [a, b] = pts;
            const dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
            const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
            const k = Math.min(MAX_ZOOM, Math.max(1, (g.z.k * dist) / g.dist));
            // The spot of the map under the fingers stays under them.
            const px = (g.mid[0] - g.z.x) / g.z.k;
            const py = (g.mid[1] - g.z.y) / g.z.k;
            moved.current = true;
            setZoom({ k, x: mid[0] - px * k, y: mid[1] - py * k });
          } else if (!g.pinch) {
            const [x, y] = pts[0];
            const dx = x - g.start[0];
            const dy = y - g.start[1];
            if (Math.abs(dx) + Math.abs(dy) > 6) moved.current = true;
            if (moved.current) setZoom({ ...g.z, x: g.z.x + dx, y: g.z.y + dy });
          }
        },
        onPointerUp: endPointer,
        onPointerCancel: endPointer,
        onPointerLeave: endPointer,
      }
    : {};
  // Mouse wheel and trackpad pinch zoom around the pointer (they need a
  // non-passive listener so the page doesn't scroll instead). Safari's own
  // pinch gesture is stopped so it doesn't zoom the whole page.
  useEffect(() => {
    const el = svgRef.current;
    if (!pannable || !el) return undefined;
    const onWheel = (e) => {
      e.preventDefault();
      const [px, py] = toSvg(e);
      zoomAround(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), px, py);
    };
    const stop = (e) => e.preventDefault();
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('gesturestart', stop);
    el.addEventListener('gesturechange', stop);
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('gesturestart', stop);
      el.removeEventListener('gesturechange', stop);
    };
  });
  const k = pannable ? zoom.k : 1;

  return (
    <div className={`world-map${pannable ? ' world-map-pan' : ''}`}>
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="world-map-svg" {...panHandlers}>
        <rect width={W} height={H} className="map-ocean" />
        <g transform={pannable ? `translate(${zoom.x} ${zoom.y}) scale(${zoom.k})` : undefined}>
          <path d={sphere} className="map-sphere" />
          <path d={graticule} className="map-graticule" vectorEffect="non-scaling-stroke" />
          {shapes.map((s) => (
            <path
              key={s.key}
              d={s.d}
              className={`map-land ${s.id ? colorOf?.(s.id) || '' : 'map-other'}`}
              vectorEffect="non-scaling-stroke"
              onClick={(e) => tapAt(e, s.id)}
            />
          ))}
          {tiny.map((t) => {
            const cls = colorOf?.(t.id) || '';
            if (!dots.includes(t.id) && !/map-(target|right|wrong|level|home)/.test(cls) && !pannable) return null;
            return (
              <circle
                key={t.id}
                cx={t.xy[0]}
                cy={t.xy[1]}
                r={(cls.includes('map-target') || cls.includes('map-right') || cls.includes('map-wrong') ? 6 : 4.5) / k}
                className={`map-dot ${cls}`}
                strokeWidth={1.5 / k}
                onClick={(e) => tapAt(e, t.id)}
              />
            );
          })}
          {ringShape && (
            <circle cx={ringShape.x} cy={ringShape.y} r={ringShape.r} className="map-ring" vectorEffect="non-scaling-stroke" />
          )}
          {homeXY && (
            <text x={homeXY[0]} y={homeXY[1]} className="map-home" fontSize={16 / k} textAnchor="middle" dominantBaseline="central">
              ★
            </text>
          )}
        </g>
      </svg>
      {pannable && (
        <div className="map-zoom">
          <button onClick={() => zoomAround(1.6)} aria-label="Zoom in">
            +
          </button>
          <button onClick={() => zoomAround(1 / 1.6)} aria-label="Zoom out">
            −
          </button>
          <button onClick={() => setZoom({ k: 1, x: 0, y: 0 })} aria-label="Whole world">
            ⟲
          </button>
        </div>
      )}
    </div>
  );
}

export default memo(WorldMap);
