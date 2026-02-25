import { Blueprint, CameraModel, CameraPlacement, Point, CoverageResult, Obstacle } from "../types";

const pointKey = (p: Point) => `${Math.round(p.x)}:${Math.round(p.y)}`;

const insidePolygon = (pt: Point, polygon: Point[]) => {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x,
      yi = polygon[i].y;
    const xj = polygon[j].x,
      yj = polygon[j].y;
    const intersect = yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
};

type GridCell = { x: number; y: number; walkable: boolean };

const buildGrid = (blueprint: Blueprint): GridCell[] => {
  const cells: GridCell[] = [];
  const cols = Math.ceil(blueprint.width / blueprint.cellSize);
  const rows = Math.ceil(blueprint.height / blueprint.cellSize);

  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      cells.push({
        x: x * blueprint.cellSize + blueprint.cellSize / 2,
        y: y * blueprint.cellSize + blueprint.cellSize / 2,
        walkable: true
      });
    }
  }

  // Simple obstacle masking: remove cells that fall inside obstacle polygons.
  if (blueprint.obstacles.length === 0) return cells;

  return cells.map((cell) => ({
    ...cell,
    walkable: !blueprint.obstacles.some((obs) => insidePolygon(cell, obs.polygon))
  }));
};

const segmentIntersects = (a: Point, b: Point, c: Point, d: Point) => {
  const det = (p: Point, q: Point, r: Point) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = det(a, b, c);
  const d2 = det(a, b, d);
  const d3 = det(c, d, a);
  const d4 = det(c, d, b);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
};

const lineBlockedByObstacles = (start: Point, end: Point, obstacles: Obstacle[]) => {
  if (obstacles.length === 0) return false;
  return obstacles.some((obs) => {
    // Windows block camera placement but NOT FOV vision
    if (obs.obstacleType === "window") return false;

    // Walls block both placement and vision
    const poly = obs.polygon;
    if (poly.length < 2) return false;
    for (let i = 0; i < poly.length; i++) {
      const p1 = poly[i];
      const p2 = poly[(i + 1) % poly.length];
      if (segmentIntersects(start, end, p1, p2)) return true;
    }
    return false;
  });
};

const computeCoverageForCamera = (
  grid: GridCell[],
  placement: CameraPlacement,
  model: CameraModel,
  obstacles: Obstacle[] = []
): Set<string> => {
  const coverage = new Set<string>();
  const halfFov = model.fov / 2;
  const cos = Math.cos;
  const sin = Math.sin;
  const degToRad = (deg: number) => (deg * Math.PI) / 180;
  const facing = degToRad(placement.rotation);

  // DEBUG: Log obstacles to verify they're being passed
  if (obstacles.length === 0) {
    console.warn("⚠️ computeCoverageForCamera called with 0 obstacles - FOV will pass through walls!");
  }

  grid.forEach((cell) => {
    if (!cell.walkable) return;
    const dx = cell.x - placement.position.x;
    const dy = cell.y - placement.position.y;
    const distance = Math.hypot(dx, dy);
    if (distance > model.range) return;
    const angleToCell = Math.atan2(dy, dx);

    let delta = angleToCell - facing;
    while (delta > Math.PI) delta -= 2 * Math.PI;
    while (delta < -Math.PI) delta += 2 * Math.PI;

    const inFov = Math.abs((delta * 180) / Math.PI) <= halfFov + 1e-3 || model.fov >= 359;
    if (inFov && !lineBlockedByObstacles(placement.position, { x: cell.x, y: cell.y }, obstacles)) {
      coverage.add(pointKey({ x: cell.x, y: cell.y }));
    }
  });

  return coverage;
};

// Detect building boundary from obstacles (outer contour)
const detectBuildingBoundary = (blueprint: Blueprint): { minX: number; maxX: number; minY: number; maxY: number } | null => {
  if (blueprint.obstacles.length === 0) {
    // No walls detected, use blueprint bounds with margin
    const margin = blueprint.cellSize * 2;
    return {
      minX: margin,
      maxX: blueprint.width - margin,
      minY: margin,
      maxY: blueprint.height - margin
    };
  }

  // Find bounding box of all walls
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;

  blueprint.obstacles.forEach(obs => {
    obs.polygon.forEach(point => {
      minX = Math.min(minX, point.x);
      maxX = Math.max(maxX, point.x);
      minY = Math.min(minY, point.y);
      maxY = Math.max(maxY, point.y);
    });
  });

  // Add small margin (walls have thickness)
  const margin = blueprint.cellSize;
  return {
    minX: minX + margin,
    maxX: maxX - margin,
    minY: minY + margin,
    maxY: maxY - margin
  };
};

// Check if point is inside building boundary
const isInsideBuilding = (point: Point, boundary: ReturnType<typeof detectBuildingBoundary>): boolean => {
  if (!boundary) return true;
  return (
    point.x >= boundary.minX &&
    point.x <= boundary.maxX &&
    point.y >= boundary.minY &&
    point.y <= boundary.maxY
  );
};

// Detect corners from wall intersections
const detectCorners = (obstacles: Obstacle[], blueprint: Blueprint): Point[] => {
  console.log(`🔍 Corner Detection: Processing ${obstacles.length} obstacles`);

  const corners: Point[] = [];
  const vertexMap = new Map<string, { point: Point; count: number }>();

  // Collect all vertices with a small tolerance for floating point
  const tolerance = 2;
  obstacles.forEach((obs, obsIdx) => {
    console.log(`  Obstacle ${obsIdx}: ${obs.polygon.length} vertices`);
    obs.polygon.forEach((point, ptIdx) => {
      // Round to tolerance to group nearby vertices
      const roundedX = Math.round(point.x / tolerance) * tolerance;
      const roundedY = Math.round(point.y / tolerance) * tolerance;
      const key = `${roundedX},${roundedY}`;

      if (!vertexMap.has(key)) {
        vertexMap.set(key, { point: { x: roundedX, y: roundedY }, count: 0 });
      }
      vertexMap.get(key)!.count++;
    });
  });

  console.log(`  Total unique vertex locations: ${vertexMap.size}`);

  // Find corners (vertices where 2+ wall segments meet)
  vertexMap.forEach((data, key) => {
    if (data.count >= 2) {
      // This is a corner - multiple walls meet here
      corners.push(data.point);
      console.log(`  ✓ Corner at (${data.point.x}, ${data.point.y}) - ${data.count} vertices`);
    }
  });

  console.log(`  Found ${corners.length} raw corners before filtering`);

  // Filter out corners too close to each other
  const filtered: Point[] = [];
  const minDist = blueprint.cellSize * 1.5;

  corners.forEach(corner => {
    const tooClose = filtered.some(existing =>
      Math.hypot(corner.x - existing.x, corner.y - existing.y) < minDist
    );
    if (!tooClose) {
      filtered.push(corner);
    } else {
      console.log(`  ✗ Filtered out corner at (${corner.x}, ${corner.y}) - too close to existing`);
    }
  });

  console.log(`✅ Detected ${filtered.length} corners from ${obstacles.length} walls`);

  return filtered;
};

const generateCandidates = (blueprint: Blueprint, step = 80): Point[] => {
  const candidates: Point[] = [];
  const boundary = detectBuildingBoundary(blueprint);

  for (let y = step / 2; y < blueprint.height; y += step) {
    for (let x = step / 2; x < blueprint.width; x += step) {
      const point = { x, y };
      if (isInsideBuilding(point, boundary)) {
        candidates.push(point);
      }
    }
  }
  return candidates;
};

const generateWallCandidates = (blueprint: Blueprint): Array<{ pos: Point; rotation: number }> => {
  const candidates: Array<{ pos: Point; rotation: number }> = [];
  const boundary = detectBuildingBoundary(blueprint);
  const offset = Math.max(8, blueprint.cellSize / 3);

  // Calculate building center for interior direction determination
  const centerX = boundary ? (boundary.minX + boundary.maxX) / 2 : blueprint.width / 2;
  const centerY = boundary ? (boundary.minY + boundary.maxY) / 2 : blueprint.height / 2;

  const addEdgePoint = (a: Point, b: Point) => {
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;

    // Wall direction (along the wall)
    const wallDirX = dx / len;
    const wallDirY = dy / len;

    // Perpendicular directions (pointing away from wall)
    const perpX = -wallDirY;
    const perpY = wallDirX;

    const p1 = { x: mid.x + perpX * offset, y: mid.y + perpY * offset };
    const p2 = { x: mid.x - perpX * offset, y: mid.y - perpY * offset };

    // Determine which point is closer to building center (interior)
    const dist1 = Math.hypot(p1.x - centerX, p1.y - centerY);
    const dist2 = Math.hypot(p2.x - centerX, p2.y - centerY);

    // Choose interior point
    const interiorPoint = dist1 < dist2 ? p1 : p2;
    const interiorPerp = dist1 < dist2 ? { x: perpX, y: perpY } : { x: -perpX, y: -perpY };

    if (isInsideBuilding(interiorPoint, boundary)) {
      // Calculate rotation pointing INWARD (opposite of perpendicular that points out)
      // The camera should look AWAY from the wall, into the room
      const inwardDirX = -interiorPerp.x;
      const inwardDirY = -interiorPerp.y;
      const rotation = Math.atan2(inwardDirY, inwardDirX) * (180 / Math.PI);

      candidates.push({ pos: interiorPoint, rotation });
    }
  };

  blueprint.obstacles.forEach((obs) => {
    const poly = obs.polygon;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      addEdgePoint(a, b);
    }
  });

  console.log(`Generated ${candidates.length} interior wall candidate positions with inward rotations`);

  return candidates;
};

const snapToWall = (p: Point, blueprint: Blueprint): Point => {
  let best: { pt: Point; dist: number } | null = null;
  const checkSeg = (a: Point, b: Point) => {
    const apx = p.x - a.x;
    const apy = p.y - a.y;
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const ab2 = abx * abx + aby * aby || 1;
    const t = Math.max(0, Math.min(1, (apx * abx + apy * aby) / ab2));
    const np = { x: a.x + abx * t, y: a.y + aby * t };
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

  checkSeg({ x: 0, y: 0 }, { x: blueprint.width, y: 0 });
  checkSeg({ x: blueprint.width, y: 0 }, { x: blueprint.width, y: blueprint.height });
  checkSeg({ x: blueprint.width, y: blueprint.height }, { x: 0, y: blueprint.height });
  checkSeg({ x: 0, y: blueprint.height }, { x: 0, y: 0 });

  return best ? best.pt : p;
};

const enumerateRotations = (fov: number): number[] => {
  const step = fov >= 180 ? 45 : 30;
  const rotations: number[] = [];
  for (let r = 0; r < 360; r += step) rotations.push(r);
  return rotations;
};

type OptimizeOptions = {
  desiredCount?: number;
  maximizeOnly?: boolean;
  minGainPercent?: number;
};

export const optimizePlacement = (
  blueprint: Blueprint,
  cameraModel: CameraModel,
  options: OptimizeOptions = {}
): CoverageResult => {
  const grid = buildGrid(blueprint).filter((c) => c.walkable);
  const uncovered = new Set(grid.map((cell) => pointKey(cell)));
  const totalCells = grid.length;

  const candidates: CameraPlacement[] = [];

  // PRIORITY 1: Corners (best coverage - see 2+ walls)
  // Use pre-computed corners from wall detection if available (more accurate)
  // Otherwise fall back to polygon-based detection
  const corners = blueprint.corners && blueprint.corners.length > 0
    ? blueprint.corners
    : detectCorners(blueprint.obstacles, blueprint);

  console.log(`📍 Using ${corners.length} corners for camera placement optimization ${blueprint.corners ? '(pre-computed from wall detection)' : '(fallback from polygons)'}`);

  const rotations = enumerateRotations(cameraModel.fov);

  corners.forEach((pos) => {
    // REDUCED: Only 4 cardinal rotations (was 8 with diagonals)
    const cornerRotations = [0, 90, 180, 270];  // Cardinal directions only
    cornerRotations.forEach((rot) => {
      candidates.push({
        id: `corner-${pos.x}-${pos.y}-${rot}`,
        modelId: cameraModel.id,
        position: pos,
        rotation: rot
      });
    });
  });

  console.log(`Added ${corners.length * 4} corner candidates (high priority)`);

  // PRIORITY 2: Wall candidates with inward-facing rotations
  const wallCandidates = generateWallCandidates(blueprint);
  wallCandidates.forEach(({ pos, rotation }) => {
    // For wall-mounted cameras, use the calculated inward rotation
    // Try a few variations around the suggested angle for flexibility
    const rotationVariations = [rotation, rotation + 15, rotation - 15];
    rotationVariations.forEach((rot) => {
      candidates.push({
        id: `wall-${pos.x}-${pos.y}-${rot}`,
        modelId: cameraModel.id,
        position: pos,
        rotation: rot
      });
    });
  });

  console.log(`Added ${wallCandidates.length * 3} wall candidates (medium priority)`);

  // PRIORITY 3: Grid candidates use standard rotation enumeration
  const gridStep = Math.max(blueprint.cellSize * 3, 120);  // INCREASED step size
  const gridPositions = generateCandidates(blueprint, gridStep);
  gridPositions.forEach((pos) => {
    rotations.forEach((rot) => {
      candidates.push({
        id: `grid-${pos.x}-${pos.y}-${rot}`,
        modelId: cameraModel.id,
        position: pos,
        rotation: rot
      });
    });
  });

  console.log(`Added ${gridPositions.length * rotations.length} grid candidates (low priority)`);
  console.log(`Total candidates: ${candidates.length}`);

  const used: CameraPlacement[] = [];
  const desired = options.desiredCount;
  const minGain = options.minGainPercent ?? 3.0;  // INCREASED from 0.8 to 3% minimum gain
  let stoppedEarly = false;
  let reason: string | undefined;

  while (uncovered.size > 0 && candidates.length > 0) {
    let best: { placement: CameraPlacement; covers: Set<string> } | null = null;
    candidates.forEach((placement) => {
      const coverage = computeCoverageForCamera(grid, placement, cameraModel, blueprint.obstacles);
      const effective = new Set<string>();
      coverage.forEach((key) => {
        if (uncovered.has(key)) effective.add(key);
      });
      if (!best || effective.size > best.covers.size) {
        best = { placement, covers: effective };
      }
    });

    if (!best || best.covers.size === 0) {
      reason = "Nu mai exista pozitii care cresc acoperirea.";
      break;
    }

    const gainPercent = totalCells === 0 ? 0 : (best.covers.size / totalCells) * 100;
    if (!options.maximizeOnly && gainPercent < minGain) {
      stoppedEarly = true;
      reason = `Cost-avoid: urmatoarea camera ar acoperi doar ${gainPercent.toFixed(2)}% din zona.`;
      break;
    }

    const snapped = { ...best.placement, position: snapToWall(best.placement.position, blueprint) };
    used.push(snapped);
    best.covers.forEach((key) => uncovered.delete(key));

    if (desired && used.length >= desired && !options.maximizeOnly) {
      break;
    }
    candidates.splice(
      candidates.findIndex((c) => c.id === best!.placement.id),
      1
    );
  }

  // If a fixed count is provided and we exited early, pick best candidates even if not covering new ground.
  if (options.maximizeOnly && options.desiredCount && used.length < options.desiredCount) {
    const remaining = options.desiredCount - used.length;
    candidates
      .sort((a, b) => {
        const coverA = computeCoverageForCamera(grid, a, cameraModel, blueprint.obstacles).size;
        const coverB = computeCoverageForCamera(grid, b, cameraModel, blueprint.obstacles).size;
        return coverB - coverA;
      })
      .slice(0, remaining)
      .forEach((p) => used.push(p));
  }

  const coveredCells = new Set<string>();
  used.forEach((placement) => {
    computeCoverageForCamera(grid, placement, cameraModel, blueprint.obstacles).forEach((key) =>
      coveredCells.add(key)
    );
  });

  const percentCovered = totalCells === 0 ? 0 : (coveredCells.size / totalCells) * 100;
  const uncoveredCells = Math.max(0, totalCells - coveredCells.size);

  return {
    coveredCells,
    percentCovered: Math.min(100, Number(percentCovered.toFixed(2))),
    placements: used,
    totalCells,
    uncoveredCells,
    stoppedEarly,
    reason
  };
};

export const computeManualCoverage = (
  blueprint: Blueprint,
  placements: CameraPlacement[],
  models: CameraModel[]
): CoverageResult => {
  const grid = buildGrid(blueprint).filter((c) => c.walkable);
  const coveredCells = new Set<string>();
  placements.forEach((placement) => {
    const model = models.find((m) => m.id === placement.modelId);
    if (!model) return;
    computeCoverageForCamera(grid, placement, model, blueprint.obstacles).forEach((key) =>
      coveredCells.add(key)
    );
  });

  const totalCells = grid.length;
  const percentCovered = totalCells === 0 ? 0 : (coveredCells.size / totalCells) * 100;
  const uncoveredCells = Math.max(0, totalCells - coveredCells.size);
  return {
    coveredCells,
    percentCovered: Number(percentCovered.toFixed(2)),
    placements,
    totalCells,
    uncoveredCells
  };
};
