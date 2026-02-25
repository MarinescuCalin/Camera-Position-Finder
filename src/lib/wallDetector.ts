import { Blueprint, Obstacle, Point } from "../types";

type WallDetectionOptions = {
  sampleSize?: number;
  minComponentSize?: number;
  thresholdK?: number;
  aggressiveTextFilter?: boolean;
  minWallLength?: number;
  edgeThreshold?: number;
};

const luminance = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

const normalizeCanvasSize = (width: number, height: number, target: number) => {
  const ratio = target / Math.max(width, height);
  return {
    w: Math.max(4, Math.round(width * ratio)),
    h: Math.max(4, Math.round(height * ratio)),
    scale: ratio
  };
};

// Sobel edge detection
const sobelEdgeDetection = (data: ImageData): { edges: number[][]; angles: number[][] } => {
  const w = data.width;
  const h = data.height;
  const gray: number[][] = [];

  // Convert to grayscale
  for (let y = 0; y < h; y++) {
    gray[y] = [];
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      gray[y][x] = luminance(data.data[idx], data.data[idx + 1], data.data[idx + 2]);
    }
  }

  // Sobel kernels
  const sobelX = [[-1, 0, 1], [-2, 0, 2], [-1, 0, 1]];
  const sobelY = [[-1, -2, -1], [0, 0, 0], [1, 2, 1]];

  const edges: number[][] = Array.from({ length: h }, () => Array(w).fill(0));
  const angles: number[][] = Array.from({ length: h }, () => Array(w).fill(0));

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      let gx = 0, gy = 0;

      for (let ky = -1; ky <= 1; ky++) {
        for (let kx = -1; kx <= 1; kx++) {
          const pixel = gray[y + ky][x + kx];
          gx += pixel * sobelX[ky + 1][kx + 1];
          gy += pixel * sobelY[ky + 1][kx + 1];
        }
      }

      edges[y][x] = Math.sqrt(gx * gx + gy * gy);
      angles[y][x] = Math.atan2(gy, gx);
    }
  }

  return { edges, angles };
};

// Non-maximum suppression
const nonMaxSuppression = (edges: number[][], angles: number[][]): number[][] => {
  const h = edges.length;
  const w = edges[0].length;
  const result: number[][] = Array.from({ length: h }, () => Array(w).fill(0));

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const angle = angles[y][x];
      const mag = edges[y][x];

      // Quantize angle to 0, 45, 90, 135 degrees
      let dir = Math.round((angle * 4) / Math.PI) % 4;
      if (dir < 0) dir += 4;

      let n1 = 0, n2 = 0;

      if (dir === 0) { // Horizontal
        n1 = edges[y][x - 1];
        n2 = edges[y][x + 1];
      } else if (dir === 1) { // Diagonal /
        n1 = edges[y - 1][x + 1];
        n2 = edges[y + 1][x - 1];
      } else if (dir === 2) { // Vertical
        n1 = edges[y - 1][x];
        n2 = edges[y + 1][x];
      } else { // Diagonal \
        n1 = edges[y - 1][x - 1];
        n2 = edges[y + 1][x + 1];
      }

      if (mag >= n1 && mag >= n2) {
        result[y][x] = mag;
      }
    }
  }

  return result;
};

// Double threshold and edge tracking
const cannyThreshold = (edges: number[][], lowThreshold: number, highThreshold: number): boolean[][] => {
  const h = edges.length;
  const w = edges[0].length;
  const result: boolean[][] = Array.from({ length: h }, () => Array(w).fill(false));
  const strong: boolean[][] = Array.from({ length: h }, () => Array(w).fill(false));

  // Find strong and weak edges
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (edges[y][x] >= highThreshold) {
        strong[y][x] = true;
        result[y][x] = true;
      }
    }
  }

  // Edge tracking by hysteresis
  const stack: Point[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (strong[y][x]) stack.push({ x, y });
    }
  }

  const dirs = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];

  while (stack.length > 0) {
    const p = stack.pop()!;
    for (const [dy, dx] of dirs) {
      const nx = p.x + dx;
      const ny = p.y + dy;
      if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
        if (!result[ny][nx] && edges[ny][nx] >= lowThreshold) {
          result[ny][nx] = true;
          stack.push({ x: nx, y: ny });
        }
      }
    }
  }

  return result;
};

// NEW: Detect short horizontal line patterns (characteristic of text)
const detectShortLinePattern = (edges: boolean[][], startX: number, startY: number, size: number): boolean => {
  let shortHorizontalCount = 0;
  const h = edges.length;
  const w = edges[0]?.length || 0;

  for (let y = startY; y < Math.min(startY + size, h); y++) {
    let runLength = 0;
    for (let x = startX; x < Math.min(startX + size, w); x++) {
      if (edges[y] && edges[y][x]) {
        runLength++;
      } else {
        // Short horizontal segments (2-12px) are typical of text characters
        if (runLength > 2 && runLength < 12) {
          shortHorizontalCount++;
        }
        runLength = 0;
      }
    }
  }

  // If 60% of rows have short segments, likely text (more conservative)
  return shortHorizontalCount > size * 0.6;
};

// NEW: Pattern-based text region detection
const detectTextRegions = (edges: boolean[][]): boolean[][] => {
  const h = edges.length;
  const w = edges[0]?.length || 0;
  const filtered = edges.map(row => [...row]);  // Clone

  // Text detection heuristics (ADAPTIVE - not hardcoded)
  const minTextHeight = Math.max(8, Math.min(h, w) * 0.015);  // 1.5% of image dimension
  const maxTextHeight = Math.max(20, Math.min(h, w) * 0.08);  // 8% of image dimension
  const textLineDensity = 0.45;  // 45% pixels must be edges (more conservative)

  // Sliding window for dense region detection
  const windowSize = Math.round(maxTextHeight * 1.5);
  const stepSize = Math.floor(windowSize / 2);

  let regionsFiltered = 0;

  for (let y = 0; y < h - windowSize; y += stepSize) {
    for (let x = 0; x < w - windowSize; x += stepSize) {
      // Count edge density in this window
      let edgeCount = 0;
      let totalPixels = 0;

      for (let dy = 0; dy < windowSize && y + dy < h; dy++) {
        for (let dx = 0; dx < windowSize && x + dx < w; dx++) {
          totalPixels++;
          if (edges[y + dy] && edges[y + dy][x + dx]) edgeCount++;
        }
      }

      const density = edgeCount / totalPixels;

      // High density regions might be text
      if (density > textLineDensity) {
        // Additional check: are edges mostly small/short?
        const hasShortLines = detectShortLinePattern(edges, x, y, windowSize);

        if (hasShortLines) {
          // Clear this region - it's likely text
          for (let dy = 0; dy < windowSize && y + dy < h; dy++) {
            for (let dx = 0; dx < windowSize && x + dx < w; dx++) {
              if (filtered[y + dy] && filtered[y + dy][x + dx]) {
                filtered[y + dy][x + dx] = false;
              }
            }
          }
          regionsFiltered++;
        }
      }
    }
  }

  console.log(`  📝 Filtered ${regionsFiltered} text regions (adaptive: window=${windowSize}px, density>${(textLineDensity * 100).toFixed(0)}%)`);
  return filtered;
};

// NEW: Adaptive threshold calculation based on image statistics
const calculateAdaptiveThresholds = (edges: number[], fallbackThreshold: number): { high: number; low: number } => {
  if (edges.length === 0) return { high: fallbackThreshold, low: fallbackThreshold * 0.5 };

  // Calculate mean and standard deviation
  const sum = edges.reduce((a, b) => a + b, 0);
  const mean = sum / edges.length;

  const variance = edges.reduce((acc, val) => acc + Math.pow(val - mean, 2), 0) / edges.length;
  const stdDev = Math.sqrt(variance);

  // Calculate statistical thresholds
  let highStat = mean + 1.2 * stdDev;
  let lowStat = mean + 0.4 * stdDev;

  // Fallback to percentile-based if statistical values are too extreme
  // This handles cases with very high edge values that would block detection
  const maxReasonableHigh = 200;  // Reasonable max for Sobel edge strength
  const maxReasonableLow = 100;

  let high: number;
  let low: number;

  if (highStat > maxReasonableHigh || lowStat > maxReasonableLow) {
    // Use percentile-based approach (original method)
    console.log(`  ⚠️ Statistical thresholds too high (${highStat.toFixed(1)}/${lowStat.toFixed(1)}), using percentile fallback`);
    const sortedEdges = [...edges].sort((a, b) => b - a);
    high = sortedEdges[Math.floor(sortedEdges.length * 0.20)] || fallbackThreshold;  // Top 20% (was 15%)
    low = high * 0.5;  // 50% of high threshold (was 40%)
  } else {
    // Use statistical thresholds
    high = Math.max(fallbackThreshold * 0.6, highStat);
    low = Math.max(fallbackThreshold * 0.25, lowStat);
  }

  console.log(`  🎯 Adaptive thresholds: mean=${mean.toFixed(1)}, stdDev=${stdDev.toFixed(1)}, high=${high.toFixed(1)}, low=${low.toFixed(1)}`);

  return { high, low };
};


// Improved Hough line detection to find ALL wall segments
type Line = { x1: number; y1: number; x2: number; y2: number; length: number; thickness?: number };

// Check edge thickness perpendicular to line direction
const checkLineThickness = (edges: boolean[][], x1: number, y1: number, x2: number, y2: number): number => {
  const len = Math.hypot(x2 - x1, y2 - y1);
  if (len < 1) return 0;

  const dx = (x2 - x1) / len;
  const dy = (y2 - y1) / len;

  // Perpendicular direction
  const perpX = -dy;
  const perpY = dx;

  // Sample thickness at midpoint
  const midX = Math.round((x1 + x2) / 2);
  const midY = Math.round((y1 + y2) / 2);

  let thickness = 0;
  const h = edges.length;
  const w = edges[0] ? edges[0].length : 0;

  // Check both sides of the line
  for (let dist = 0; dist <= 10; dist++) {
    const px1 = Math.round(midX + perpX * dist);
    const py1 = Math.round(midY + perpY * dist);
    const px2 = Math.round(midX - perpX * dist);
    const py2 = Math.round(midY - perpY * dist);

    const hasEdge1 = px1 >= 0 && px1 < w && py1 >= 0 && py1 < h && edges[py1] && edges[py1][px1];
    const hasEdge2 = px2 >= 0 && px2 < w && py2 >= 0 && py2 < h && edges[py2] && edges[py2][px2];

    if (hasEdge1 || hasEdge2) {
      thickness = dist + 1;
    } else if (thickness > 0) {
      break; // Found the edge boundary
    }
  }

  return thickness;
};

const houghLineDetection = (edges: boolean[][], minLength: number): Line[] => {
  const h = edges.length;
  const w = edges[0].length;
  const lines: Line[] = [];

  // Find edge points
  const edgePoints: Point[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (edges[y][x]) edgePoints.push({ x, y });
    }
  }

  if (edgePoints.length < 2) return [];

  // Reduced minLength to catch shorter wall segments
  const effectiveMinLength = Math.max(8, minLength * 0.4);
  const visited = new Set<string>();

  // Helper to extend line in a direction - IMPROVED to stop at proper boundaries
  const extendLine = (start: Point, dirX: number, dirY: number, maxGap: number, doorStopGap: number = maxGap + 1): Point => {
    let lastValid = start;
    let gapCount = 0;
    let consecutiveEdges = 0;

    for (let step = 1; step < 150; step++) {
      const nx = Math.round(start.x + dirX * step);
      const ny = Math.round(start.y + dirY * step);

      if (nx < 0 || nx >= w || ny < 0 || ny >= h) break;

      if (edges[ny] && edges[ny][nx]) {
        lastValid = { x: nx, y: ny };
        gapCount = 0;
        consecutiveEdges++;
        visited.add(`${nx},${ny}`);
      } else {
        gapCount++;
        consecutiveEdges = 0;

        // Stop if we hit a likely door/window opening (larger gap)
        if (gapCount > doorStopGap) break;

        // For normal gaps (noise, scanning artifacts), use normal threshold
        if (gapCount > maxGap && consecutiveEdges < 5) break;
      }
    }

    return lastValid;
  };

  edgePoints.forEach(point => {
    const key = `${point.x},${point.y}`;
    if (visited.has(key)) return;

    visited.add(key);

    // ADAPTIVE gap tolerance based on expected wall length (not hardcoded!)
    const maxGap = Math.max(3, Math.floor(minLength / 8));  // 12.5% of min wall length
    const doorStopGap = Math.min(maxGap + 2, Math.floor(minLength / 3));  // Larger gap = likely door

    // Try horizontal extension (both directions)
    const rightH = extendLine(point, 1, 0, maxGap, doorStopGap);
    const leftH = extendLine(point, -1, 0, maxGap, doorStopGap);
    const hLen = Math.hypot(rightH.x - leftH.x, rightH.y - leftH.y);

    if (hLen >= effectiveMinLength) {
      const thickness = checkLineThickness(edges, leftH.x, leftH.y, rightH.x, rightH.y);
      lines.push({
        x1: leftH.x,
        y1: leftH.y,
        x2: rightH.x,
        y2: rightH.y,
        length: hLen,
        thickness
      });
    }

    // Try vertical extension (both directions)
    const downV = extendLine(point, 0, 1, maxGap, doorStopGap);
    const upV = extendLine(point, 0, -1, maxGap, doorStopGap);
    const vLen = Math.hypot(downV.x - upV.x, downV.y - upV.y);

    if (vLen >= effectiveMinLength) {
      const thickness = checkLineThickness(edges, upV.x, upV.y, downV.x, downV.y);
      lines.push({
        x1: upV.x,
        y1: upV.y,
        x2: downV.x,
        y2: downV.y,
        length: vLen,
        thickness
      });
    }

    // Try diagonal directions (for walls at slight angles) - more strict
    const directions = [
      [1, 1], [1, -1], [-1, 1], [-1, -1]
    ];

    for (const [dx, dy] of directions) {
      const end1 = extendLine(point, dx, dy, 1, 2); // Very strict for diagonals
      const end2 = extendLine(point, -dx, -dy, 1, 2);
      const diagLen = Math.hypot(end1.x - end2.x, end1.y - end2.y);

      if (diagLen >= effectiveMinLength * 0.8) {
        // For diagonal lines, thickness check is more complex and might not be as reliable
        // We can skip it or implement a more sophisticated check if needed.
        // For now, we'll just add them without thickness.
        lines.push({
          x1: end2.x,
          y1: end2.y,
          x2: end1.x,
          y2: end1.y,
          length: diagLen,
          thickness: 0 // Default or calculate if needed
        });
      }
    }
  });

  // Don't filter by thickness - it's too unreliable on scanned blueprints
  // Just return all detected lines that meet length requirements
  console.log(`Detected ${lines.length} wall segments`);

  return lines;
};

// Improved line merging with angle tolerance
const mergeLines = (lines: Line[], tolerance: number): Line[] => {
  if (lines.length === 0) return [];

  const merged: Line[] = [];
  const used = new Set<number>();

  const angle = (line: Line) => Math.atan2(line.y2 - line.y1, line.x2 - line.x1);
  const distance = (p1: Point, p2: Point) => Math.hypot(p2.x - p1.x, p2.y - p1.y);

  // Helper to check if two lines are collinear and close
  const canMerge = (l1: Line, l2: Line): boolean => {
    const a1 = angle(l1);
    const a2 = angle(l2);

    // Check if angles are similar (within 15 degrees)
    let angleDiff = Math.abs(a1 - a2);
    if (angleDiff > Math.PI) angleDiff = 2 * Math.PI - angleDiff;
    if (angleDiff > Math.PI / 12) return false; // 15 degrees

    // Check if lines are close to each other
    const avgAngle = (a1 + a2) / 2;
    const perpX = -Math.sin(avgAngle);
    const perpY = Math.cos(avgAngle);

    // Distance from l1.start to l2's line
    const d1 = Math.abs(perpX * (l2.x1 - l1.x1) + perpY * (l2.y1 - l1.y1));
    const d2 = Math.abs(perpX * (l2.x2 - l1.x1) + perpY * (l2.y2 - l1.y1));

    return Math.max(d1, d2) < tolerance * 2;
  };

  // Merge collinear lines
  lines.forEach((line1, i) => {
    if (used.has(i)) return;

    const group: Line[] = [line1];
    used.add(i);

    lines.forEach((line2, j) => {
      if (i === j || used.has(j)) return;

      if (canMerge(line1, line2)) {
        group.push(line2);
        used.add(j);
      }
    });

    // Merge group into one line by finding extremes
    const allPoints = group.flatMap(l => [
      { x: l.x1, y: l.y1 },
      { x: l.x2, y: l.y2 }
    ]);

    // Find two points that are farthest apart
    let maxDist = 0;
    let p1 = allPoints[0];
    let p2 = allPoints[0];

    for (let a = 0; a < allPoints.length; a++) {
      for (let b = a + 1; b < allPoints.length; b++) {
        const d = distance(allPoints[a], allPoints[b]);
        if (d > maxDist) {
          maxDist = d;
          p1 = allPoints[a];
          p2 = allPoints[b];
        }
      }
    }

    merged.push({
      x1: p1.x,
      y1: p1.y,
      x2: p2.x,
      y2: p2.y,
      length: maxDist
    });
  });

  return merged;
};

// Detect corners from line endpoints (BEFORE polygon creation)
// This fixes the issue where polygon vertices don't share coordinates
const detectCornersFromLines = (lines: Line[], cellSize: number): Point[] => {
  const endpointMap = new Map<string, { point: Point; count: number }>();
  const tolerance = Math.max(2, cellSize * 0.1);  // Adaptive tolerance

  console.log(`🔍 Corner detection from ${lines.length} lines, tolerance=${tolerance.toFixed(1)}px`);

  lines.forEach((line, idx) => {
    // Round endpoints to tolerance grid for grouping
    const x1 = Math.round(line.x1 / tolerance) * tolerance;
    const y1 = Math.round(line.y1 / tolerance) * tolerance;
    const x2 = Math.round(line.x2 / tolerance) * tolerance;
    const y2 = Math.round(line.y2 / tolerance) * tolerance;

    const p1Key = `${x1},${y1}`;
    const p2Key = `${x2},${y2}`;

    // Count line endpoints
    if (!endpointMap.has(p1Key)) {
      endpointMap.set(p1Key, { point: { x: x1, y: y1 }, count: 0 });
    }
    endpointMap.get(p1Key)!.count++;

    if (p1Key !== p2Key) {  // Don't double-count if line is very short
      if (!endpointMap.has(p2Key)) {
        endpointMap.set(p2Key, { point: { x: x2, y: y2 }, count: 0 });
      }
      endpointMap.get(p2Key)!.count++;
    }
  });

  console.log(`  Total unique endpoint locations: ${endpointMap.size}`);

  // Corners = endpoints where 2+ lines meet (L-corner or T-junction)
  // Changed from >=3 to >=2 to detect normal L-shaped corners
  const corners: Point[] = [];
  endpointMap.forEach((data, key) => {
    if (data.count >= 2) {  // 2+ lines meet = corner
      corners.push(data.point);
      console.log(`  ✓ Corner at (${data.point.x.toFixed(0)}, ${data.point.y.toFixed(0)}) - ${data.count} lines meet`);
    }
  });

  console.log(`✅ Detected ${corners.length} corners from line intersections`);
  return corners;
};

// Helper functions for gap-based door detection
const areParallel = (l1: Line, l2: Line, angleTolerance: number): boolean => {
  const angle1 = Math.atan2(l1.y2 - l1.y1, l1.x2 - l1.x1);
  const angle2 = Math.atan2(l2.y2 - l2.y1, l2.x2 - l2.x1);
  let diff = Math.abs(angle1 - angle2);
  if (diff > Math.PI) diff = 2 * Math.PI - diff;
  return diff < angleTolerance;
};

const perpendicularDistance = (l1: Line, l2: Line): number => {
  const mid1 = { x: (l1.x1 + l1.x2) / 2, y: (l1.y1 + l1.y2) / 2 };
  const dx = l2.x2 - l2.x1;
  const dy = l2.y2 - l2.y1;
  const len = Math.hypot(dx, dy) || 1;
  return Math.abs(dy * (mid1.x - l2.x1) - dx * (mid1.y - l2.y1)) / len;
};

const findGapBetweenLines = (l1: Line, l2: Line): { start: Point; end: Point; length: number } | null => {
  // Project line endpoints onto a common axis (the average direction)
  const avgAngle = (Math.atan2(l1.y2 - l1.y1, l1.x2 - l1.x1) + Math.atan2(l2.y2 - l2.y1, l2.x2 - l2.x1)) / 2;
  const cosA = Math.cos(avgAngle);
  const sinA = Math.sin(avgAngle);

  // Project all endpoints onto this axis
  const project = (p: Point) => cosA * p.x + sinA * p.y;

  const p1_start = project({ x: l1.x1, y: l1.y1 });
  const p1_end = project({ x: l1.x2, y: l1.y2 });
  const p2_start = project({ x: l2.x1, y: l2.y1 });
  const p2_end = project({ x: l2.x2, y: l2.y2 });

  // Find the extents of each line on the projected axis
  const l1_min = Math.min(p1_start, p1_end);
  const l1_max = Math.max(p1_start, p1_end);
  const l2_min = Math.min(p2_start, p2_end);
  const l2_max = Math.max(p2_start, p2_end);

  // Check if there's a gap between them
  const gapStart = Math.max(l1_min, l2_min);
  const gapEnd = Math.min(l1_max, l2_max);

  // If lines overlap on the axis, no gap
  if (gapStart < gapEnd) return null;

  // Gap exists - calculate its actual coordinates
  const gapLength = Math.abs(Math.max(l1_max, l2_max) - Math.min(l1_min, l2_min)) - (l1_max - l1_min) - (l2_max - l2_min);

  if (gapLength <= 0) return null;

  // Reconstruct gap coordinates
  const gapMid1 = l1_max < l2_min ? l1_max : l2_max;
  const gapMid2 = l1_max < l2_min ? l2_min : l1_min;

  return {
    start: {
      x: cosA * gapMid1 - sinA * ((l1.y1 + l1.y2) / 2),
      y: sinA * gapMid1 + cosA * ((l1.y1 + l1.y2) / 2)
    },
    end: {
      x: cosA * gapMid2 - sinA * ((l2.y1 + l2.y2) / 2),
      y: sinA * gapMid2 + cosA * ((l2.y1 + l2.y2) / 2)
    },
    length: gapLength
  };
};

// NEW: Gap-based door detection (correct approach)
type DoorGap = {
  wall1Idx: number;
  wall2Idx: number;
  gapStart: Point;
  gapEnd: Point;
  gapLength: number;
};

const detectRealDoors = (lines: Line[], cellSize: number): DoorGap[] => {
  const doors: DoorGap[] = [];

  // ADAPTIVE sizing - not hardcoded!
  const minDoorSize = cellSize * 0.7;   // 70% of cell
  const maxDoorSize = cellSize * 1.8;   // 180% of cell
  const maxGapDistance = cellSize * 0.5; // Max perpendicular distance between parallel walls

  // Find pairs of lines that are parallel and close
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const line1 = lines[i];
      const line2 = lines[j];

      // Check if parallel (within 15° tolerance)
      if (!areParallel(line1, line2, Math.PI / 12)) continue;

      // Check if close (perpendicular distance)
      const perpDist = perpendicularDistance(line1, line2);
      if (perpDist > maxGapDistance) continue;

      // Find gap between them along the wall direction
      const gap = findGapBetweenLines(line1, line2);
      if (!gap) continue;

      // Check if gap is door-sized
      if (gap.length >= minDoorSize && gap.length <= maxDoorSize) {
        doors.push({
          wall1Idx: i,
          wall2Idx: j,
          gapStart: gap.start,
          gapEnd: gap.end,
          gapLength: gap.length
        });
      }
    }
  }

  console.log(`🚪 Detected ${doors.length} door gaps (${minDoorSize.toFixed(1)}-${maxDoorSize.toFixed(1)}px adaptive range)`);
  return doors;
};

// NEW: Window detection based on double-line frame patterns
const detectWindows = (lines: Line[], cellSize: number): number[] => {
  const windowIndices = new Set<number>();
  const frameThickness = cellSize * 0.15;  // ADAPTIVE - 15% of cell size

  // Find pairs of parallel lines very close together (window frames)
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      if (!areParallel(lines[i], lines[j], Math.PI / 24)) continue;  // 7.5° tolerance

      const dist = perpendicularDistance(lines[i], lines[j]);
      // Window frame: two parallel lines very close
      if (dist >= frameThickness * 0.3 && dist <= frameThickness * 1.5) {
        windowIndices.add(i);
        windowIndices.add(j);
      }
    }
  }

  console.log(`🪟 Detected ${windowIndices.size / 2} potential window frames`);
  return Array.from(windowIndices);
};

// Updated: Separate walls from doors/windows
const detectDoorGaps = (lines: Line[], cellSize: number): { walls: Line[]; doors: DoorGap[]; windows: number[] } => {
  // Detect doors as gaps between parallel walls
  const doors = detectRealDoors(lines, cellSize);

  // Detect windows as double-line frames
  const windowIndices = new Set(detectWindows(lines, cellSize));

  // Door gaps don't remove lines - they just mark regions as openings
  // Windows are marked by their indices
  const walls = lines.filter((_, idx) => !windowIndices.has(idx));

  console.log(`  Separated ${lines.length} lines into ${walls.length} walls, ${doors.length} doors, ${windowIndices.size} window frame lines`);

  return { walls, doors, windows: Array.from(windowIndices) };
};

// Convert lines to wall polygons
const linesToWallPolygons = (lines: Line[], thickness: number, scaleX: number, scaleY: number, blueprint: Blueprint): Obstacle[] => {
  const obstacles: Obstacle[] = [];

  lines.forEach((line, idx) => {
    const isHorizontal = Math.abs(line.y2 - line.y1) < thickness;

    let x1, y1, x2, y2;

    if (isHorizontal) {
      // Horizontal wall
      x1 = Math.min(line.x1, line.x2) * scaleX;
      x2 = Math.max(line.x1, line.x2) * scaleX;
      y1 = (line.y1 - thickness / 2) * scaleY;
      y2 = (line.y1 + thickness / 2) * scaleY;
    } else {
      // Vertical wall
      x1 = (line.x1 - thickness / 2) * scaleX;
      x2 = (line.x1 + thickness / 2) * scaleX;
      y1 = Math.min(line.y1, line.y2) * scaleY;
      y2 = Math.max(line.y1, line.y2) * scaleY;
    }

    // Clamp to blueprint bounds
    x1 = Math.max(0, Math.min(blueprint.width, x1));
    x2 = Math.max(0, Math.min(blueprint.width, x2));
    y1 = Math.max(0, Math.min(blueprint.height, y1));
    y2 = Math.max(0, Math.min(blueprint.height, y2));

    obstacles.push({
      id: `wall-${idx}`,
      polygon: [
        { x: x1, y: y1 },
        { x: x2, y: y1 },
        { x: x2, y: y2 },
        { x: x1, y: y2 }
      ]
    });
  });

  return obstacles;
};

export const detectWallsFromBlueprint = async (
  blueprint: Blueprint,
  options: WallDetectionOptions = {}
): Promise<{ obstacles: Obstacle[]; corners: Point[] }> => {
  if (!blueprint.image) return { obstacles: [], corners: [] };

  const sampleSize = options.sampleSize ?? 500; // Increased for better accuracy
  const minWallLength = options.minWallLength ?? 10; // Reduced to catch shorter segments
  const edgeThreshold = options.edgeThreshold ?? 30; // LOWERED for more edge detection

  const img = new Image();
  img.src = blueprint.image;
  await new Promise((res) => (img.onload = res));

  const canvas = document.createElement("canvas");
  const w = Math.min(sampleSize, img.width);
  const h = Math.min(sampleSize, img.height);
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, w, h);
  const imageData = ctx.getImageData(0, 0, w, h);

  const { edges, angles } = sobelEdgeDetection(imageData);
  const suppressed = nonMaxSuppression(edges, angles);

  // Calculate ADAPTIVE thresholds based on image statistics (not hardcoded!)
  const flatEdges = suppressed.flat().filter(e => e > 0);
  flatEdges.sort((a, b) => b - a);
  const thresholds = calculateAdaptiveThresholds(flatEdges, edgeThreshold);

  const cannyEdges = cannyThreshold(suppressed, thresholds.low, thresholds.high);

  // NEW: Apply text filtering if enabled
  const processedEdges = options.aggressiveTextFilter
    ? detectTextRegions(cannyEdges)
    : cannyEdges;

  console.log(`📝 Text filtering: ${options.aggressiveTextFilter ? 'ENABLED' : 'DISABLED'}`);

  // Detect lines using Hough transform
  const lines = houghLineDetection(processedEdges, minWallLength);

  // Merge nearby parallel lines
  const mergedLines = mergeLines(lines, 4); // Tighter tolerance

  // NEW: Detect corners from line endpoints BEFORE creating polygons
  const corners = detectCornersFromLines(mergedLines, blueprint.cellSize);

  // Separate walls from doors/windows (ADAPTIVE sizing)
  const { walls: wallLines, doors: doorGaps, windows: windowIndices } = detectDoorGaps(mergedLines, blueprint.cellSize);

  // Filter out very short lines (likely noise)
  const validWalls = wallLines.filter(line => line.length >= minWallLength * 0.8);

  // Convert to wall polygons (only walls, not window frames!)
  const scaleX = blueprint.width / w;
  const scaleY = blueprint.height / h;
  const wallThickness = Math.max(2, Math.min(6, minWallLength / 3)); // Thinner walls

  const obstacles = linesToWallPolygons(validWalls, wallThickness, scaleX, scaleY, blueprint);

  // Mark obstacles detected from window frames
  const windowSet = new Set(windowIndices);
  mergedLines.forEach((line, idx) => {
    if (windowSet.has(idx)) {
      // Create window obstacles (non-blocking for FOV)
      const obsIdx = validWalls.findIndex(w => w === line);
      if (obsIdx >= 0 && obstacles[obsIdx]) {
        obstacles[obsIdx].obstacleType = "window";
      }
    }
  });

  console.log(`Detected ${obstacles.length} walls from ${lines.length} line segments (${doorGaps.length} doors, ${windowIndices.length} window frames excluded)`);

  // Return BOTH obstacles AND corners
  return { obstacles, corners };
};
