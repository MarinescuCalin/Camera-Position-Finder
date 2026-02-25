import React, { useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { motion, useReducedMotion } from "framer-motion";
import { Blueprint, CameraModel, CameraPlacement, CoverageResult, Point, Obstacle } from "./types";
import { computeManualCoverage, optimizePlacement } from "./lib/optimizer";
import { cameraCatalog } from "./data/cameraCatalog";
import { detectWallsFromBlueprint } from "./lib/wallDetector";

const uid = () => Math.random().toString(36).slice(2, 8);

const clampPoint = (pt: Point, blueprint: Blueprint): Point => ({
  x: Math.max(0, Math.min(blueprint.width, pt.x)),
  y: Math.max(0, Math.min(blueprint.height, pt.y))
});

const nearestPointOnSegment = (p: Point, a: Point, b: Point): Point => {
  const apx = p.x - a.x;
  const apy = p.y - a.y;
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const ab2 = abx * abx + aby * aby || 1;
  const t = Math.max(0, Math.min(1, (apx * abx + apy * aby) / ab2));
  return { x: a.x + abx * t, y: a.y + aby * t };
};

const snapToNearestWall = (p: Point, blueprint: Blueprint): Point => {
  let best: { pt: Point; dist: number } | null = null;
  const checkSeg = (a: Point, b: Point) => {
    const np = nearestPointOnSegment(p, a, b);
    const d = Math.hypot(np.x - p.x, np.y - p.y);
    if (!best || d < best.dist) best = { pt: np, dist: d };
  };

  blueprint.obstacles.forEach((obs) => {
    const poly = obs.polygon;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      checkSeg(a, b);
    }
  });

  // Outer boundary
  checkSeg({ x: 0, y: 0 }, { x: blueprint.width, y: 0 });
  checkSeg({ x: blueprint.width, y: 0 }, { x: blueprint.width, y: blueprint.height });
  checkSeg({ x: blueprint.width, y: blueprint.height }, { x: 0, y: blueprint.height });
  checkSeg({ x: 0, y: blueprint.height }, { x: 0, y: 0 });

  if (best !== null) {
    return clampPoint(best.pt, blueprint);
  }
  return clampPoint(p, blueprint);
};

const loadBlueprintFromFile = (file: File): Promise<Blueprint> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const dataUrl = reader.result as string;
      const img = new Image();
      img.onload = () => {
        const width = img.naturalWidth || img.width || 1280;
        const height = img.naturalHeight || img.height || 720;
        resolve({
          id: `bp-${uid()}`,
          name: file.name.replace(/\.[^.]+$/, ""),
          image: dataUrl,
          width,
          height,
          cellSize: Math.max(24, Math.min(width, height) / 42),
          obstacles: [],
          context: "interior"
        });
      };
      img.onerror = () =>
        resolve({
          id: `bp-${uid()}`,
          name: file.name.replace(/\.[^.]+$/, ""),
          image: dataUrl,
          width: 1280,
          height: 720,
          cellSize: 32,
          obstacles: [],
          context: "interior"
        });
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });

const arcPath = (cx: number, cy: number, radius: number, start: number, end: number) => {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const startRad = toRad(start);
  const endRad = toRad(end);
  const x1 = cx + radius * Math.cos(startRad);
  const y1 = cy + radius * Math.sin(startRad);
  const x2 = cx + radius * Math.cos(endRad);
  const y2 = cy + radius * Math.sin(endRad);
  const largeArc = end - start > 180 ? 1 : 0;
  return `M ${cx} ${cy} L ${x1} ${y1} A ${radius} ${radius} 0 ${largeArc} 1 ${x2} ${y2} Z`;
};

// Calculate FOV polygon clipped by obstacles (respects walls)
const calculateClippedFOV = (
  camera: CameraPlacement,
  model: CameraModel,
  obstacles: Obstacle[]
): string => {
  const { position, rotation } = camera;
  const halfFov = model.fov / 2;
  const startAngle = rotation - halfFov;
  const endAngle = rotation + halfFov;

  // Ray-cast at multiple angles to find wall intersections
  const angleStep = Math.min(5, model.fov / 20); // 5° steps or fov/20
  const points: Point[] = [position];  // Start from camera position

  for (let angle = startAngle; angle <= endAngle; angle += angleStep) {
    const rad = (angle * Math.PI) / 180;
    const dx = Math.cos(rad);
    const dy = Math.sin(rad);

    // Raycast to find first wall intersection
    let minDist = model.range;

    obstacles.forEach(obs => {
      const poly = obs.polygon;
      for (let i = 0; i < poly.length; i++) {
        const p1 = poly[i];
        const p2 = poly[(i + 1) % poly.length];

        // Check intersection with wall segment
        const endPoint = {
          x: position.x + dx * model.range,
          y: position.y + dy * model.range
        };

        // Line-segment intersection math
        const x1 = position.x, y1 = position.y;
        const x2 = endPoint.x, y2 = endPoint.y;
        const x3 = p1.x, y3 = p1.y;
        const x4 = p2.x, y4 = p2.y;

        const denom = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
        if (Math.abs(denom) < 1e-10) continue;

        const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / denom;
        const u = -((x1 - x2) * (y1 - y3) - (y1 - y2) * (x1 - x3)) / denom;

        if (t > 0 && t < 1 && u >= 0 && u <= 1) {
          const dist = t * model.range;
          minDist = Math.min(minDist, dist);
        }
      }
    });

    // Add point at minDist in this direction
    points.push({
      x: position.x + dx * minDist,
      y: position.y + dy * minDist
    });
  }

  // Close the path
  points.push(position);

  // Convert to SVG path
  if (points.length === 0) return "";
  let path = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length; i++) {
    path += ` L ${points[i].x} ${points[i].y}`;
  }
  path += " Z";

  return path;
};

type StageProps = {
  blueprint: Blueprint;
  placements: CameraPlacement[];
  models: CameraModel[];
  readOnly?: boolean;
  selectedId?: string | null;
  onPlace?: (point: Point) => void;
  onDrag?: (id: string, point: Point) => void;
  onSelect?: (id: string | null) => void;
  obstacles?: Obstacle[];
  wallDrawMode?: boolean;
  onWallPoint?: (point: Point) => void;
  wallDraft?: Point[];
  scale?: number;
};

const BlueprintStage: React.FC<StageProps> = ({
  blueprint,
  placements,
  models,
  readOnly,
  selectedId,
  onPlace,
  onDrag,
  onSelect,
  obstacles = [],
  wallDrawMode,
  onWallPoint,
  wallDraft = [],
  scale = 1
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<string | null>(null);

  const toBlueprintPoint = (clientX: number, clientY: number): Point | null => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const x = ((clientX - rect.left) / rect.width) * blueprint.width;
    const y = ((clientY - rect.top) / rect.height) * blueprint.height;
    return { x: Math.max(0, Math.min(blueprint.width, x)), y: Math.max(0, Math.min(blueprint.height, y)) };
  };

  useEffect(() => {
    if (!dragging) return;

    const handleMove = (event: PointerEvent) => {
      const point = toBlueprintPoint(event.clientX, event.clientY);
      if (point && onDrag) {
        onDrag(dragging, point);
      }
    };

    const handleUp = () => setDragging(null);

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
    };
  }, [dragging, onDrag, blueprint]);

  const handleStageClick = (event: React.MouseEvent) => {
    if (readOnly || dragging) return;
    const point = toBlueprintPoint(event.clientX, event.clientY);
    if (!point) return;
    if (wallDrawMode && onWallPoint) {
      onWallPoint(point);
      return;
    }
    if (point && onPlace) onPlace(point);
  };

  const handleCameraPointer = (event: React.PointerEvent, id: string) => {
    if (readOnly) return;
    event.stopPropagation();
    setDragging(id);
    onSelect?.(id);
  };

  const getModel = (id: string) => models.find((m) => m.id === id);

  const [viewport, setViewport] = useState<{ w: number; h: number }>({
    w: typeof window !== "undefined" ? window.innerWidth : 1200,
    h: typeof window !== "undefined" ? window.innerHeight : 800
  });

  useEffect(() => {
    const handler = () => setViewport({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", handler);
    return () => window.removeEventListener("resize", handler);
  }, []);

  const baseWidth = Math.min(900, viewport.w * 0.9);
  const stageWidth = baseWidth * (scale || 1);
  const stageHeight = (stageWidth * blueprint.height) / blueprint.width;

  return (
    <div
      ref={containerRef}
      className="canvas-shell"
      style={{
        aspectRatio: `${blueprint.width}/${blueprint.height}`,
        width: stageWidth,
        height: stageHeight
      }}
      onClick={handleStageClick}
    >
      {blueprint.image ? (
        <img
          src={blueprint.image}
          alt={blueprint.name}
          style={{ width: "100%", height: "100%", objectFit: "fill", display: "block" }}
        />
      ) : (
        <div className="canvas-empty">Incarca blueprintul pentru a incepe.</div>
      )}
      <div className="canvas-hud">
        <div className="hud-pill">{blueprint.name}</div>
        <div className="hud-pill">
          {Math.round(blueprint.width)} x {Math.round(blueprint.height)} px · {blueprint.context ?? "interior"}
        </div>
        <div className="hud-pill">Pereti: {obstacles.length}</div>
      </div>
      <svg className="overlay" viewBox={`0 0 ${blueprint.width} ${blueprint.height}`}>
        <defs>
          <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur in="SourceGraphic" stdDeviation="4" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          <filter id="soft-shadow" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur in="SourceAlpha" stdDeviation="3" />
            <feOffset dx="0" dy="2" result="offsetblur" />
            <feComponentTransfer>
              <feFuncA type="linear" slope="0.3" />
            </feComponentTransfer>
            <feMerge>
              <feMergeNode />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Uncovered area - subtle red tint */}
        <rect width={blueprint.width} height={blueprint.height} fill="rgba(222, 53, 11, 0.08)" />

        {/* Walls/Obstacles - more visible */}
        {obstacles.map((obs) => (
          <polygon
            key={obs.id}
            points={obs.polygon.map((p) => `${p.x},${p.y}`).join(" ")}
            fill="rgba(255, 152, 0, 0.12)"
            stroke="rgba(255, 152, 0, 0.6)"
            strokeWidth={3}
          />
        ))}

        {/* Wall drawing mode draft */}
        {wallDrawMode && wallDraft.length > 0 && (
          <polyline
            points={wallDraft.map((p) => `${p.x},${p.y}`).join(" ")}
            fill="none"
            stroke="#ff8b00"
            strokeWidth={3}
            strokeDasharray="8 4"
          />
        )}

        {/* Camera FOV - CLIPPED BY WALLS */}
        {placements.map((camera, idx) => {
          const model = getModel(camera.modelId);
          if (!model) return null;

          // Use clipped FOV that respects obstacles!
          const path = calculateClippedFOV(camera, model, obstacles);

          const isSelected = selectedId === camera.id;

          return (
            <g key={camera.id}>
              {/* FOV Area - Solid semi-transparent with gradient */}
              <path
                d={path}
                fill={model.color || "#00875a"}
                fillOpacity={isSelected ? 0.28 : 0.22}
                stroke={model.color || "#00875a"}
                strokeWidth={isSelected ? 3 : 2}
                strokeOpacity={isSelected ? 0.7 : 0.5}
              />

              {/* FOV Area Border - Prominent outline */}
              <path
                d={path}
                fill="none"
                stroke={model.color || "#00875a"}
                strokeWidth={isSelected ? 4 : 2.5}
                strokeOpacity={0.8}
                strokeDasharray={isSelected ? "0" : "8 4"}
              />

              {/* Camera Icon - Larger and more visible */}
              <g filter="url(#soft-shadow)">
                {/* Camera body */}
                <circle
                  cx={camera.position.x}
                  cy={camera.position.y}
                  r={14}
                  fill="white"
                  stroke={model.color || "#00875a"}
                  strokeWidth={3}
                />

                {/* Inner circle */}
                <circle
                  cx={camera.position.x}
                  cy={camera.position.y}
                  r={8}
                  fill={model.color || "#00875a"}
                  fillOpacity={0.3}
                />

                {/* Camera lens icon */}
                <path
                  d={`M ${camera.position.x - 10} ${camera.position.y - 6} l 20 6 l -20 6 z`}
                  fill={model.color || "#00875a"}
                  stroke="white"
                  strokeWidth={1.5}
                />

                {/* Direction indicator - arrow */}
                <line
                  x1={camera.position.x}
                  y1={camera.position.y}
                  x2={camera.position.x + 24 * Math.cos((camera.rotation * Math.PI) / 180)}
                  y2={camera.position.y + 24 * Math.sin((camera.rotation * Math.PI) / 180)}
                  stroke={model.color || "#00875a"}
                  strokeWidth={3}
                  strokeLinecap="round"
                  strokeOpacity={0.9}
                />

                {/* Interactive hit area */}
                <circle
                  cx={camera.position.x}
                  cy={camera.position.y}
                  r={16}
                  fill="transparent"
                  stroke="transparent"
                  strokeWidth={isSelected ? 3 : 0}
                  onPointerDown={(e) => handleCameraPointer(e, camera.id)}
                  style={{ cursor: readOnly ? "default" : "grab", pointerEvents: readOnly ? "none" : "auto" }}
                />
              </g>

              {/* Camera label - number badge */}
              <g transform={`translate(${camera.position.x + 18}, ${camera.position.y - 18})`}>
                <circle r={12} fill={model.color || "#00875a"} filter="url(#soft-shadow)" />
                <text
                  x={0}
                  y={0}
                  fill="white"
                  fontSize={11}
                  fontWeight={700}
                  textAnchor="middle"
                  dominantBaseline="central"
                >
                  {idx + 1}
                </text>
              </g>

              {/* Position and rotation info - only when selected */}
              {isSelected && (
                <text
                  x={camera.position.x}
                  y={camera.position.y - 32}
                  fill="#1a1d29"
                  fontSize={12}
                  fontWeight={600}
                  textAnchor="middle"
                  style={{
                    paintOrder: "stroke",
                    stroke: "white",
                    strokeWidth: 3,
                    strokeLinejoin: "round"
                  }}
                >
                  {Math.round(camera.position.x)}, {Math.round(camera.position.y)} · {Math.round(camera.rotation)}°
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
};

const App: React.FC = () => {
  const [mode, setMode] = useState<"landing" | "auto" | "manual">("landing");
  const [catalogQuery, setCatalogQuery] = useState<string>("");
  const [wallDetecting, setWallDetecting] = useState<string | null>(null);
  const [wallThreshold, setWallThreshold] = useState<number>(0.55);
  const [wallMinSize, setWallMinSize] = useState<number>(12);
  const [viewScale, setViewScale] = useState<number>(0.85);
  const [aggressiveTextFilter, setAggressiveTextFilter] = useState<boolean>(true);
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const prefersReducedMotion = useReducedMotion();

  // Automatic mode state
  const [blueprints, setBlueprints] = useState<Blueprint[]>([]);
  const [selectedBlueprintId, setSelectedBlueprintId] = useState<string | null>(null);
  const [selectedModelId, setSelectedModelId] = useState<string>(cameraCatalog[0]?.id);
  const [targetCount, setTargetCount] = useState<string>("");
  const [autoStatus, setAutoStatus] = useState<string>("");
  const [autoResults, setAutoResults] = useState<Record<string, CoverageResult>>({});

  // Manual mode state
  const [manualBlueprint, setManualBlueprint] = useState<Blueprint | null>(null);
  const [manualPlacements, setManualPlacements] = useState<CameraPlacement[]>([]);
  const [manualModelId, setManualModelId] = useState<string>(cameraCatalog[0]?.id);
  const [selectedCameraId, setSelectedCameraId] = useState<string | null>(null);
  const [drawingWall, setDrawingWall] = useState<boolean>(false);
  const [wallDraft, setWallDraft] = useState<Point[]>([]);
  const [snapToWall, setSnapToWall] = useState<boolean>(true);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const stored = window.localStorage.getItem("theme");
    if (stored === "dark" || stored === "light") {
      setTheme(stored);
      return;
    }

    const media = window.matchMedia("(prefers-color-scheme: light)");
    if (media.matches) {
      setTheme("light");
    }

    const syncTheme = (event: MediaQueryListEvent) => {
      setTheme(event.matches ? "light" : "dark");
    };

    if (media.addEventListener) {
      media.addEventListener("change", syncTheme);
    } else {
      media.addListener(syncTheme);
    }

    return () => {
      if (media.removeEventListener) {
        media.removeEventListener("change", syncTheme);
      } else {
        media.removeListener(syncTheme);
      }
    };
  }, []);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-theme", theme);
    }
    if (typeof window !== "undefined") {
      window.localStorage.setItem("theme", theme);
    }
  }, [theme]);

  const cardVariants = useMemo(
    () => ({
      hidden: prefersReducedMotion ? { opacity: 1, y: 0 } : { opacity: 0, y: 12 },
      visible: prefersReducedMotion
        ? { opacity: 1, y: 0 }
        : { opacity: 1, y: 0, transition: { duration: 0.24, ease: "easeOut" } }
    }),
    [prefersReducedMotion]
  );

  const sectionVariants = useMemo(
    () => ({
      hidden: prefersReducedMotion ? { opacity: 1, y: 0 } : { opacity: 0, y: 18 },
      visible: prefersReducedMotion
        ? { opacity: 1, y: 0 }
        : { opacity: 1, y: 0, transition: { duration: 0.3, ease: "easeOut" } }
    }),
    [prefersReducedMotion]
  );

  const hoverLift = useMemo(() => (prefersReducedMotion ? {} : { scale: 1.01, y: -2 }), [prefersReducedMotion]);
  const tapPress = useMemo(() => (prefersReducedMotion ? {} : { scale: 0.985 }), [prefersReducedMotion]);

  const selectedBlueprint = useMemo(
    () => blueprints.find((bp) => bp.id === selectedBlueprintId) || blueprints[0],
    [blueprints, selectedBlueprintId]
  );

  const filteredModels = useMemo(() => {
    const query = catalogQuery.trim().toLowerCase();
    if (!query) return cameraCatalog;
    return cameraCatalog.filter((m) => {
      const haystack = `${m.name} ${m.vendor ?? ""} ${m.resolution}`.toLowerCase();
      return haystack.includes(query);
    });
  }, [catalogQuery]);

  const selectedModel = cameraCatalog.find((m) => m.id === selectedModelId) || cameraCatalog[0];
  const manualModel = cameraCatalog.find((m) => m.id === manualModelId) || cameraCatalog[0];

  const manualCoverage = useMemo(() => {
    if (!manualBlueprint) {
      return {
        percentCovered: 0,
        placements: manualPlacements,
        coveredCells: new Set<string>(),
        totalCells: 0,
        uncoveredCells: 0
      };
    }
    return computeManualCoverage(manualBlueprint, manualPlacements, cameraCatalog);
  }, [manualBlueprint, manualPlacements]);

  const handleBlueprintUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const loaded: Blueprint[] = [];
    for (const file of Array.from(files)) {
      const blueprint = await loadBlueprintFromFile(file);
      loaded.push(blueprint);
    }
    setBlueprints((prev) => {
      const next = [...prev, ...loaded];
      if (!selectedBlueprintId && next.length > 0) {
        setSelectedBlueprintId(next[0].id);
      }
      return next;
    });
  };

  const handleManualBlueprint = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const blueprint = await loadBlueprintFromFile(files[0]);
    setManualBlueprint(blueprint);
    setManualPlacements([]);
    setSelectedCameraId(null);
  };

  const runAutoPlacement = () => {
    if (!selectedBlueprint) {
      setAutoStatus("Adauga cel putin un blueprint pentru a rula optimizarea.");
      return;
    }
    const model = selectedModel;
    const desiredCount = targetCount.trim() ? parseInt(targetCount, 10) : undefined;
    setAutoStatus("Calculam pozitiile optime...");
    const result = optimizePlacement(selectedBlueprint, model, {
      desiredCount: desiredCount,
      maximizeOnly: !!desiredCount,
      minGainPercent: desiredCount ? 0 : 1.1
    });
    setAutoResults((prev) => ({ ...prev, [selectedBlueprint.id]: result }));
    setAutoStatus(
      `Rezultat: ${result.placements.length} camere, acoperire estimata ${result.percentCovered}%${result.reason ? ` · ${result.reason}` : ""
      }`
    );
  };

  const handleManualPlace = (point: Point) => {
    if (!manualBlueprint || drawingWall) return;
    const snapped = snapToWall && manualBlueprint.obstacles.length > 0 ? snapToNearestWall(point, manualBlueprint) : point;
    const id = `cam-${uid()}`;
    setManualPlacements((prev) => [
      ...prev,
      { id, modelId: manualModel.id, position: snapped, rotation: 0 }
    ]);
    setSelectedCameraId(id);
  };

  const handleManualDrag = (id: string, point: Point) => {
    if (!manualBlueprint) return;
    const next = snapToWall && manualBlueprint.obstacles.length > 0 ? snapToNearestWall(point, manualBlueprint) : point;
    setManualPlacements((prev) => prev.map((c) => (c.id === id ? { ...c, position: next } : c)));
  };

  const handleRotationChange = (value: number) => {
    if (!selectedCameraId) return;
    setManualPlacements((prev) =>
      prev.map((c) => (c.id === selectedCameraId ? { ...c, rotation: value } : c))
    );
  };

  const addWallPoint = (point: Point) => {
    if (!drawingWall) return;
    setWallDraft((prev) => [...prev, point]);
  };

  const finalizeWall = () => {
    if (!manualBlueprint || wallDraft.length < 3) {
      setDrawingWall(false);
      setWallDraft([]);
      return;
    }
    const wall = { id: `wall-${uid()}`, polygon: wallDraft };
    const updated = { ...manualBlueprint, obstacles: [...manualBlueprint.obstacles, wall] };
    syncBlueprintUpdate(updated);
    setDrawingWall(false);
    setWallDraft([]);
  };

  const cancelWall = () => {
    setDrawingWall(false);
    setWallDraft([]);
  };

  const clearWalls = () => {
    if (!manualBlueprint) return;
    const updated = { ...manualBlueprint, obstacles: [] };
    syncBlueprintUpdate(updated);
    setWallDraft([]);
    setDrawingWall(false);
  };

  const detectWalls = async (bp: Blueprint | null) => {
    if (!bp || !bp.image) return;
    setWallDetecting(bp.id);
    try {
      // NEW: detectWallsFromBlueprint now returns {obstacles, corners}
      const { obstacles: walls, corners } = await detectWallsFromBlueprint(bp, {
        sampleSize: 220,
        minComponentSize: wallMinSize,
        thresholdK: wallThreshold,
        aggressiveTextFilter
      });
      const updated = { ...bp, obstacles: walls, corners };  // Store corners in blueprint!
      syncBlueprintUpdate(updated);
      console.log(`✅ Detected ${walls.length} walls and ${corners.length} corners for blueprint ${bp.id}`);
    } catch (err) {
      console.error("Wall detection failed", err);
    } finally {
      setWallDetecting(null);
    }
  };

  const selectedCamera = manualPlacements.find((c) => c.id === selectedCameraId);

  const syncBlueprintUpdate = (updated: Blueprint) => {
    setManualBlueprint((prev) => (prev && prev.id === updated.id ? updated : prev));
    setBlueprints((prev) => prev.map((bp) => (bp.id === updated.id ? updated : bp)));
  };

  const updateBlueprintContext = (bp: Blueprint | null, ctx: "interior" | "exterior") => {
    if (!bp) return;
    const updated = { ...bp, context: ctx };
    syncBlueprintUpdate(updated);
  };

  const useBlueprintForManual = () => {
    if (!selectedBlueprint) return;
    setManualBlueprint(selectedBlueprint);
    setMode("manual");
    setManualPlacements([]);
    setSelectedCameraId(null);
  };

  const blueprintCards = (
    <div className="list">
      {blueprints.map((bp) => (
        <motion.div
          key={bp.id}
          className={clsx("surface card", { active: bp.id === selectedBlueprint?.id })}
          onClick={() => setSelectedBlueprintId(bp.id)}
          variants={cardVariants}
          initial="hidden"
          animate="visible"
          whileHover={hoverLift}
          whileTap={tapPress}
        >
          <div style={{ width: 52, height: 52, borderRadius: 12, background: "rgba(255,255,255,0.06)" }} />
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700 }}>{bp.name}</div>
            <div className="small">
              {Math.round(bp.width)} x {Math.round(bp.height)} px
            </div>
          </div>
          <div className="pill">Blueprint</div>
        </motion.div>
      ))}
      <motion.label
        className="surface card"
        style={{ cursor: "pointer" }}
        variants={cardVariants}
        initial="hidden"
        animate="visible"
        whileHover={hoverLift}
        whileTap={tapPress}
      >
        <div style={{ width: 52, height: 52, borderRadius: 12, background: "rgba(255,255,255,0.06)" }} />
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 700 }}>Adauga blueprint</div>
          <div className="small">PNG, JPG, sau PDF exportat ca imagine</div>
        </div>
        <input
          type="file"
          accept=".png,.jpg,.jpeg,.webp"
          multiple
          style={{ display: "none" }}
          onChange={(e) => handleBlueprintUpload(e.target.files)}
        />
      </motion.label>
    </div>
  );

  return (
    <div className="app-shell">
      <motion.div className="surface header" variants={sectionVariants} initial="hidden" animate="visible">
        <div className="title-block">
          <div className="badge-ambient">Optimal Surveillance</div>
          <div className="eyebrow">Glassmorphic UI · Premium dark mode</div>
          <h1 className="gradient-text">Asistent pentru proiectarea retelelor video</h1>
          <p>
            Mod automat pentru calcule rapide sau mod manual pentru finisare in timp real. Aplicatie desktop pentru macOS,
            Windows si Linux.
          </p>
        </div>
        <div className="actions">
          <div className="chip">
            <span
              style={{
                display: "inline-block",
                width: 8,
                height: 8,
                background: "#5bf0d0",
                borderRadius: "50%"
              }}
            />
            {window.optimalApp?.platform ?? "desktop"}
          </div>
          <motion.button className="btn ghost" whileHover={hoverLift} whileTap={tapPress} onClick={() => setMode("landing")}>
            Schimba modul
          </motion.button>
          <motion.button
            className="btn ghost"
            whileHover={hoverLift}
            whileTap={tapPress}
            onClick={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
          >
            Tema: {theme === "dark" ? "Dark" : "Light"}
          </motion.button>
        </div>
      </motion.div>

      {mode === "landing" && (
        <div className="grid columns-2">
          <motion.div
            className="surface hero"
            variants={sectionVariants}
            initial="hidden"
            animate="visible"
          >
            <h2 style={{ marginTop: 0 }}>Alege modul de lucru</h2>
            <p className="small">
              Incarca planuri, selecteaza camerele si lasa algoritmul sa optimizeze sau construieste manual pozitiile cu
              feedback live de acoperire.
            </p>
            <div className="grid columns-2">
              <motion.div className="surface card" onClick={() => setMode("auto")} whileHover={hoverLift} whileTap={tapPress}>
                <div className="pill">Mod automat</div>
                <h3 style={{ marginBottom: 6 }}>Calcule rapide</h3>
                <p className="small">Optimizeaza automat acoperirea pentru numarul de camere dat sau minim.</p>
              </motion.div>
              <motion.div className="surface card" onClick={() => setMode("manual")} whileHover={hoverLift} whileTap={tapPress}>
                <div className="pill">Mod manual</div>
                <h3 style={{ marginBottom: 6 }}>Control total</h3>
                <p className="small">Plaseaza camere pe blueprint, ajusteaza orientarea si vezi aria verde in timp real.</p>
              </motion.div>
            </div>
          </motion.div>

          <motion.div
            className="surface section"
            variants={sectionVariants}
            initial="hidden"
            animate="visible"
          >
            <h3 style={{ margin: 0 }}>Ghid rapid</h3>
            <div className="badges">
              <span className="pill-ghost">Incarcare multipla de cladiri</span>
              <span className="pill-ghost">Modele custom de camere</span>
              <span className="pill-ghost">Drag & drop live</span>
            </div>
            <p className="status">
              Pentru o acoperire precisa, incarca planurile la scara. Algoritmul foloseste grile pentru a
              maximiza numarul de celule acoperite de campul vizual al fiecarei camere.
            </p>
            <div className="actions">
              <motion.button className="btn primary" whileHover={hoverLift} whileTap={tapPress} onClick={() => setMode("auto")}>
                Incepe optimizarea
              </motion.button>
              <motion.button className="btn ghost" whileHover={hoverLift} whileTap={tapPress} onClick={() => setMode("manual")}>
                Construieste manual
              </motion.button>
            </div>
          </motion.div>
        </div>
      )}

      {mode === "auto" && (
        <>
          <div className="grid columns-2">
            <motion.div className="surface section" variants={sectionVariants} initial="hidden" animate="visible">
              <div className="stack">
                <h3 style={{ margin: 0 }}>Blueprinturi</h3>
                <span className="pill">multi-upload</span>
              </div>
              {blueprints.length === 0 ? (
                <motion.label
                  className="canvas-empty"
                  style={{ borderRadius: 16, cursor: "pointer" }}
                  whileHover={hoverLift}
                  whileTap={tapPress}
                >
                  <div>
                    <div style={{ fontWeight: 700, marginBottom: 6 }}>Incarca planuri de cladiri</div>
                    <div className="small">PNG, JPG, WEBP</div>
                  </div>
                  <input
                    type="file"
                    accept=".png,.jpg,.jpeg,.webp"
                    multiple
                    style={{ display: "none" }}
                    onChange={(e) => handleBlueprintUpload(e.target.files)}
                  />
                </motion.label>
              ) : (
                blueprintCards
              )}
              {selectedBlueprint && (
                <div className="stack" style={{ justifyContent: "space-between" }}>
                  <motion.button
                    className="btn ghost"
                    onClick={() => detectWalls(selectedBlueprint)}
                    disabled={wallDetecting === selectedBlueprint.id}
                    whileHover={hoverLift}
                    whileTap={tapPress}
                  >
                    {wallDetecting === selectedBlueprint.id ? "Detectam pereti..." : "Detecteaza pereti din blueprint"}
                  </motion.button>
                  <div className="chip">Pereti detectati: {selectedBlueprint.obstacles.length}</div>
                </div>
              )}
              {selectedBlueprint && (
                <div className="stack" style={{ alignItems: "center", flexWrap: "wrap" }}>
                  <label className="panel-title">Prag pereti</label>
                  <input
                    type="range"
                    min={0.35}
                    max={0.85}
                    step={0.02}
                    value={wallThreshold}
                    onChange={(e) => setWallThreshold(parseFloat(e.target.value))}
                    style={{ flex: 1 }}
                  />
                  <label className="panel-title">Marime minima</label>
                  <input
                    className="input input-inline"
                    type="number"
                    min={6}
                    max={80}
                    value={wallMinSize}
                    onChange={(e) => setWallMinSize(parseInt(e.target.value, 10) || 6)}
                  />
                  <label className="panel-title">Ignora text</label>
                  <input
                    type="checkbox"
                    checked={aggressiveTextFilter}
                    onChange={(e) => setAggressiveTextFilter(e.target.checked)}
                  />
                </div>
              )}
              <p className="small">
                Pentru multiple cladiri, ruleaza optimizarea pe fiecare blueprint. Programul foloseste un algoritm
                greedy de acoperire pe grila pentru pozitii propuse.
              </p>
            </motion.div>
            <motion.div className="surface section" variants={sectionVariants} initial="hidden" animate="visible">
              <h3 style={{ margin: 0 }}>Modele de camere</h3>
              <div className="stack" style={{ alignItems: "stretch" }}>
                <input
                  className="input"
                  placeholder="Cauta dupa producator, model, rezolutie"
                  value={catalogQuery}
                  onChange={(e) => setCatalogQuery(e.target.value)}
                />
                <div className="pill">{filteredModels.length} modele</div>
              </div>
              <div className="grid columns-2">
                {filteredModels.map((model) => (
                  <div
                    key={model.id}
                    className={clsx("surface card", { active: model.id === selectedModelId })}
                    onClick={() => setSelectedModelId(model.id)}
                  >
                    <div className="dot" style={{ background: model.color }} />
                    <div style={{ flex: 1 }}>
                      <div style={{ fontWeight: 600 }}>{model.name}</div>
                      <div className="small">
                        {model.vendor ? `${model.vendor} · ` : ""}
                        {model.fov}° FOV · {model.range} px raza · {model.resolution}
                      </div>
                    </div>
                    <div className="pill">{model.price ? `${model.price} EUR` : "incluse"}</div>
                  </div>
                ))}
              </div>
              <div className="stack">
                <div className="stack vertical" style={{ flex: 1 }}>
                  <label className="panel-title">Numar fix de camere (optional)</label>
                  <input
                    className="input input-inline"
                    placeholder="ex: 8"
                    value={targetCount}
                    onChange={(e) => setTargetCount(e.target.value.replace(/[^\d]/g, ""))}
                  />
                  <p className="small">Lasa liber pentru a calcula numarul minim necesar.</p>
                </div>
                <motion.button className="btn primary" whileHover={hoverLift} whileTap={tapPress} onClick={runAutoPlacement}>
                  Optimizeaza
                </motion.button>
              </div>
              {autoStatus && <div className="notice">{autoStatus}</div>}
            </motion.div>
          </div>

          {selectedBlueprint && (
            <div className="surface section">
              {(() => {
                const result = autoResults[selectedBlueprint.id];
                const placements = result?.placements || [];
                const totalCost = placements.reduce((acc, cam) => {
                  const model = cameraCatalog.find((m) => m.id === cam.modelId);
                  return acc + (model?.price ?? 0);
                }, 0);
                return (
                  <>
                    <div className="stack" style={{ justifyContent: "space-between", alignItems: "center" }}>
                      <div>
                        <h3 style={{ margin: 0 }}>{selectedBlueprint.name}</h3>
                        <p className="small">
                          Rezultate pentru modelul <strong>{selectedModel.name}</strong>
                        </p>
                        <div className="stack">
                          <label className="panel-title">Tip locatie</label>
                          <select
                            className="input input-inline"
                            value={selectedBlueprint.context ?? "interior"}
                            onChange={(e) =>
                              updateBlueprintContext(
                                selectedBlueprint,
                                e.target.value as "interior" | "exterior"
                              )
                            }
                          >
                            <option value="interior">Interior</option>
                            <option value="exterior">Exterior/curte</option>
                          </select>
                        </div>
                      </div>
                      <div className="actions">
                        <div className="chip">
                          Acoperire estimata: {result ? `${result.percentCovered}%` : "N/A"}
                        </div>
                        <div className="chip">
                          Cost estimat: {totalCost > 0 ? `${totalCost} EUR` : "N/A"}
                        </div>
                      </div>
                    </div>
                    <BlueprintStage
                      blueprint={selectedBlueprint}
                      placements={placements}
                      models={cameraCatalog}
                      readOnly
                      obstacles={selectedBlueprint.obstacles}
                      scale={viewScale}
                    />
                    <div className="legend">
                      {placements.map((placement, idx) => {
                        const model = cameraCatalog.find((m) => m.id === placement.modelId)!;
                        return (
                          <div key={placement.id} className="legend-item">
                            <div className="dot" style={{ background: model.color }} />
                            <div className="small">
                              Camera #{idx + 1} · {model.name} · {Math.round(placement.position.x)} ,{" "}
                              {Math.round(placement.position.y)} · {Math.round(placement.rotation)}°
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <div className="notice">
                      {result?.reason
                        ? result.reason
                        : result && result.uncoveredCells > 0
                          ? `Zone ramase neacoperite: ${result.uncoveredCells} celule din ${result.totalCells}. Adauga camere sau creste raza.`
                          : "Pozitionare optimizata pentru acoperire maxima in limita costului."}
                    </div>
                    <div className="actions" style={{ justifyContent: "space-between", alignItems: "center" }}>
                      <div className="stack">
                        <label className="panel-title">Zoom</label>
                        <input
                          type="range"
                          min={0.5}
                          max={1.4}
                          step={0.05}
                          value={viewScale}
                          onChange={(e) => {
                            setViewScale(parseFloat(e.target.value));
                          }}
                        />
                        <motion.button
                          className="btn ghost"
                          onClick={() => {
                            setViewScale(1);
                          }}
                          whileHover={hoverLift}
                          whileTap={tapPress}
                        >
                          Reset / Fit
                        </motion.button>
                      </div>
                      <motion.button className="btn ghost" whileHover={hoverLift} whileTap={tapPress} onClick={useBlueprintForManual}>
                        Deschide in mod manual
                      </motion.button>
                    </div>
                  </>
                );
              })()}
            </div>
          )}
        </>
      )}

      {mode === "manual" && (
        <div className="grid columns-2">
          <motion.div className="surface section" variants={sectionVariants} initial="hidden" animate="visible">
            <div className="stack" style={{ justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0 }}>Plasare manuala</h3>
              <div className="chip">
                Acoperire: {manualCoverage.percentCovered}% ({manualCoverage.uncoveredCells} celule libere)
              </div>
            </div>
            <p className="small">
              Apasa pe scena pentru a plasa camera selectata, trage pentru a o muta si modifica orientarea
              din slider.
            </p>
            <div className="stack" style={{ justifyContent: "space-between", alignItems: "center" }}>
              <div className="stack">
                <label className="panel-title">Tip locatie</label>
                <select
                  className="input input-inline"
                  value={manualBlueprint?.context ?? "interior"}
                  onChange={(e) =>
                    updateBlueprintContext(
                      manualBlueprint,
                      e.target.value as "interior" | "exterior"
                    )
                  }
                  disabled={!manualBlueprint}
                >
                  <option value="interior">Interior</option>
                  <option value="exterior">Exterior/curte</option>
                </select>
              </div>
              <div className="chip">
                Pereti: {manualBlueprint?.obstacles.length ?? 0}
              </div>
            </div>
            {manualBlueprint && manualBlueprint.image && (
              <motion.button
                className="btn ghost"
                onClick={() => detectWalls(manualBlueprint)}
                disabled={wallDetecting === manualBlueprint.id}
                whileHover={hoverLift}
                whileTap={tapPress}
              >
                {wallDetecting === manualBlueprint.id ? "Detectam pereti..." : "Detecteaza pereti din blueprint"}
              </motion.button>
            )}
            {manualBlueprint && (
              <div className="stack" style={{ alignItems: "center", flexWrap: "wrap" }}>
                <label className="panel-title">Prag pereti</label>
                <input
                  type="range"
                  min={0.35}
                  max={0.85}
                  step={0.02}
                  value={wallThreshold}
                  onChange={(e) => setWallThreshold(parseFloat(e.target.value))}
                  style={{ flex: 1 }}
                />
                <label className="panel-title">Marime minima</label>
                <input
                  className="input input-inline"
                  type="number"
                  min={6}
                  max={80}
                  value={wallMinSize}
                  onChange={(e) => setWallMinSize(parseInt(e.target.value, 10) || 6)}
                />
                <label className="panel-title">Ignora text</label>
                <input
                  type="checkbox"
                  checked={aggressiveTextFilter}
                  onChange={(e) => setAggressiveTextFilter(e.target.checked)}
                />
              </div>
            )}
            <div className="stack vertical" style={{ alignItems: "stretch" }}>
              <label className="panel-title">Selectie model</label>
              <select
                className="input"
                value={manualModelId}
                onChange={(e) => setManualModelId(e.target.value)}
              >
                {cameraCatalog.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.vendor ? `${model.vendor} · ` : ""}
                    {model.name} · {model.fov}° · {model.range}px
                  </option>
                ))}
              </select>
              <div className="toolbar">
                {cameraCatalog.slice(0, 6).map((model) => (
                  <motion.button
                    key={model.id}
                    className={clsx("btn", { primary: manualModelId === model.id })}
                    onClick={() => setManualModelId(model.id)}
                    whileHover={hoverLift}
                    whileTap={tapPress}
                  >
                    <span className="dot" style={{ background: model.color }} /> {model.name}
                  </motion.button>
                ))}
              </div>
            </div>
            <div className="stack vertical">
              <label className="panel-title">Orientare camera selectata</label>
              <input
                type="range"
                className="slider"
                min={0}
                max={359}
                value={selectedCamera?.rotation ?? 0}
                onChange={(e) => handleRotationChange(parseInt(e.target.value, 10))}
                disabled={!selectedCamera}
              />
              <div className="stack" style={{ alignItems: "center" }}>
                <label className="panel-title">Snap pe pereti</label>
                <input
                  type="checkbox"
                  checked={snapToWall}
                  onChange={(e) => setSnapToWall(e.target.checked)}
                  disabled={!manualBlueprint}
                />
              </div>
            </div>
            <div className="stack vertical">
              <label className="panel-title">Pereti / obstacole (blocare FOV)</label>
              <div className="toolbar">
                <motion.button
                  className={clsx("btn", { primary: drawingWall })}
                  onClick={() => {
                    setDrawingWall((v) => !v);
                    setWallDraft([]);
                  }}
                  disabled={!manualBlueprint}
                  whileHover={hoverLift}
                  whileTap={tapPress}
                >
                  {drawingWall ? "Opreste desenul" : "Deseneaza perete"}
                </motion.button>
                <motion.button className="btn ghost" onClick={finalizeWall} disabled={!drawingWall} whileHover={hoverLift} whileTap={tapPress}>
                  Inchide perete
                </motion.button>
                <motion.button
                  className="btn ghost"
                  onClick={cancelWall}
                  disabled={!drawingWall && wallDraft.length === 0}
                  whileHover={hoverLift}
                  whileTap={tapPress}
                >
                  Anuleaza
                </motion.button>
                <motion.button className="btn ghost" onClick={clearWalls} disabled={!manualBlueprint} whileHover={hoverLift} whileTap={tapPress}>
                  Sterge toti peretii
                </motion.button>
              </div>
              <p className="small">
                Cand desenul este activ, clic pe blueprint adauga puncte; inchide poligonul si peretele va bloca
                plasarea si vizibilitatea camerelor.
              </p>
            </div>
            <div className="stack" style={{ alignItems: "center" }}>
              <label className="panel-title">Zoom</label>
              <input
                type="range"
                min={0.5}
                max={1.4}
                step={0.05}
                value={viewScale}
                onChange={(e) => {
                  setViewScale(parseFloat(e.target.value));
                }}
              />
              <motion.button
                className="btn ghost"
                onClick={() => {
                  setViewScale(1);
                }}
                whileHover={hoverLift}
                whileTap={tapPress}
              >
                Reset / Fit
              </motion.button>
            </div>
            <motion.label className="btn ghost" style={{ width: "fit-content" }} whileHover={hoverLift} whileTap={tapPress}>
              Incarca blueprint
              <input
                type="file"
                accept=".png,.jpg,.jpeg,.webp"
                style={{ display: "none" }}
                onChange={(e) => handleManualBlueprint(e.target.files)}
              />
            </motion.label>
            {manualBlueprint ? (
              <BlueprintStage
                blueprint={manualBlueprint}
                placements={manualPlacements}
                models={cameraCatalog}
                onPlace={handleManualPlace}
                onDrag={handleManualDrag}
                onSelect={setSelectedCameraId}
                selectedId={selectedCameraId}
                obstacles={manualBlueprint.obstacles}
                wallDrawMode={drawingWall}
                onWallPoint={addWallPoint}
                wallDraft={wallDraft}
                scale={viewScale}
              />
            ) : (
              <div className="canvas-empty">Incarca un blueprint sau importa din modul automat.</div>
            )}
          </motion.div>

          <motion.div className="surface section" variants={sectionVariants} initial="hidden" animate="visible">
            <h3 style={{ margin: 0 }}>Detalii & lista camere</h3>
            <div className="legend">
              {manualPlacements.map((placement, idx) => {
                const model = cameraCatalog.find((m) => m.id === placement.modelId)!;
                return (
                  <div
                    key={placement.id}
                    className={clsx("legend-item surface", { active: placement.id === selectedCameraId })}
                    style={{ padding: 10, borderRadius: 12 }}
                    onClick={() => setSelectedCameraId(placement.id)}
                  >
                    <div className="dot" style={{ background: model.color }} />
                    <div>
                      <div style={{ fontWeight: 600 }}>Camera #{idx + 1} · {model.name}</div>
                      <div className="small">
                        Pos {Math.round(placement.position.x)} , {Math.round(placement.position.y)} ·
                        orientare {Math.round(placement.rotation)}°
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="notice">
              Verde = zona acoperita; rosu = zone fara camere. Adauga camere suplimentare sau schimba FOV pentru a
              acoperi colturile.
            </div>
            <p className="small">
              Blueprinturile si plasamentele pot fi salvate ulterior. Exportul va fi adaugat in urmatoarea versiune.
            </p>
          </motion.div>
        </div>
      )}
    </div>
  );
};

export default App;
