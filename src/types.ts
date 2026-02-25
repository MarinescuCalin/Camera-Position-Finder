export type Point = {
  x: number;
  y: number;
};

export type ObstacleType = "wall" | "window" | "door";

export type Obstacle = {
  id: string;
  polygon: Point[];
  obstacleType?: ObstacleType;  // Distinguish walls from windows/doors
};

export type Blueprint = {
  id: string;
  name: string;
  image?: string;
  width: number;
  height: number;
  cellSize: number;
  obstacles: Obstacle[];
  corners?: Point[];  // Pre-computed corners from wall detection
  context?: "interior" | "exterior";
};

export type CameraModel = {
  id: string;
  name: string;
  fov: number;
  range: number;
  resolution: string;
  price?: number;
  color: string;
  vendor?: string;
  category?: "dome" | "bullet" | "ptz" | "turret" | "fisheye" | "mini" | "multi-sensor";
  tags?: string[];
};

export type CameraPlacement = {
  id: string;
  modelId: string;
  position: Point;
  rotation: number;
};

export type CoverageResult = {
  coveredCells: Set<string>;
  percentCovered: number;
  placements: CameraPlacement[];
  totalCells: number;
  uncoveredCells: number;
  stoppedEarly?: boolean;
  reason?: string;
};
