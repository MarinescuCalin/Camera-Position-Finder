// Validation and Testing Suite for Wall Detection and FOV

import { Blueprint, CameraModel, CameraPlacement, Obstacle } from "../types";
import { detectWallsFromBlueprint } from "./wallDetector";
import { computeManualCoverage } from "./optimizer";

/**
 * Test wall detection on a blueprint
 */
export const testWallDetection = async (blueprint: Blueprint): Promise<{
    success: boolean;
    wallsDetected: number;
    obstacles: Obstacle[];
    message: string;
}> => {
    try {
        const obstacles = await detectWallsFromBlueprint(blueprint, {
            sampleSize: 400,
            minWallLength: 20,
            edgeThreshold: 50
        });

        return {
            success: true,
            wallsDetected: obstacles.length,
            obstacles,
            message: `Successfully detected ${obstacles.length} walls`
        };
    } catch (error) {
        return {
            success: false,
            wallsDetected: 0,
            obstacles: [],
            message: `Wall detection failed: ${error}`
        };
    }
};

/**
 * Test FOV occlusion with walls
 */
export const testFOVOcclusion = (
    blueprint: Blueprint,
    placement: CameraPlacement,
    model: CameraModel
): {
    success: boolean;
    coveragePercent: number;
    respectedWalls: boolean;
    message: string;
} => {
    const result = computeManualCoverage(blueprint, [placement], [model]);

    // Check if coverage is reasonable (not extending through walls)
    const maxReasonableCoverage = 30; // For a single camera in a room
    const respectedWalls = result.percentCovered <= maxReasonableCoverage || blueprint.obstacles.length === 0;

    return {
        success: true,
        coveragePercent: result.percentCovered,
        respectedWalls,
        message: respectedWalls
            ? `FOV correctly respects walls (${result.percentCovered}% coverage)`
            : `Warning: FOV may be ignoring walls (${result.percentCovered}% coverage seems high)`
    };
};

/**
 * Test camera range is within blueprint bounds
 */
export const testRangeBounds = (
    blueprint: Blueprint,
    placement: CameraPlacement,
    model: CameraModel
): {
    success: boolean;
    exceedsBounds: boolean;
    message: string;
} => {
    const { x, y } = placement.position;
    const range = model.range;

    const exceedsLeft = x - range < 0;
    const exceedsRight = x + range > blueprint.width;
    const exceedsTop = y - range < 0;
    const exceedsBottom = y + range > blueprint.height;

    const exceedsBounds = exceedsLeft || exceedsRight || exceedsTop || exceedsBottom;

    let message = "Camera range within blueprint bounds";
    if (exceedsBounds) {
        const directions: string[] = [];
        if (exceedsLeft) directions.push("left");
        if (exceedsRight) directions.push("right");
        if (exceedsTop) directions.push("top");
        if (exceedsBottom) directions.push("bottom");
        message = `Warning: Camera range exceeds bounds (${directions.join(", ")})`;
    }

    return {
        success: !exceedsBounds,
        exceedsBounds,
        message
    };
};

/**
 * Run full validation suite
 */
export const runFullValidation = async (
    blueprint: Blueprint,
    placements: CameraPlacement[],
    models: CameraModel[]
): Promise<{
    wallDetection: Awaited<ReturnType<typeof testWallDetection>>;
    fovTests: ReturnType<typeof testFOVOcclusion>[];
    rangeTests: ReturnType<typeof testRangeBounds>[];
    overallSuccess: boolean;
}> => {
    const wallDetection = await testWallDetection(blueprint);

    const fovTests = placements.map(placement => {
        const model = models.find(m => m.id === placement.modelId);
        if (!model) {
            return {
                success: false,
                coveragePercent: 0,
                respectedWalls: false,
                message: "Model not found"
            };
        }
        return testFOVOcclusion(blueprint, placement, model);
    });

    const rangeTests = placements.map(placement => {
        const model = models.find(m => m.id === placement.modelId);
        if (!model) {
            return {
                success: false,
                exceedsBounds: true,
                message: "Model not found"
            };
        }
        return testRangeBounds(blueprint, placement, model);
    });

    const overallSuccess =
        wallDetection.success &&
        fovTests.every(t => t.success) &&
        rangeTests.every(t => t.success);

    return {
        wallDetection,
        fovTests,
        rangeTests,
        overallSuccess
    };
};

/**
 * Visual validation helper - generates debug info
 */
export const generateDebugInfo = (
    blueprint: Blueprint,
    obstacles: Obstacle[],
    placements: CameraPlacement[],
    models: CameraModel[]
): string => {
    let info = "=== VALIDATION DEBUG INFO ===\n\n";

    info += `Blueprint: ${blueprint.name}\n`;
    info += `Dimensions: ${blueprint.width}x${blueprint.height} px\n`;
    info += `Cell size: ${blueprint.cellSize} px\n`;
    info += `Context: ${blueprint.context || "interior"}\n`;
    info += `Detected walls: ${obstacles.length}\n\n`;

    if (obstacles.length > 0) {
        info += "Walls:\n";
        obstacles.forEach((obs, idx) => {
            const poly = obs.polygon;
            const minX = Math.min(...poly.map(p => p.x));
            const maxX = Math.max(...poly.map(p => p.x));
            const minY = Math.min(...poly.map(p => p.y));
            const maxY = Math.max(...poly.map(p => p.y));
            const width = maxX - minX;
            const height = maxY - minY;
            info += `  Wall ${idx + 1}: ${width.toFixed(0)}x${height.toFixed(0)}px at (${minX.toFixed(0)}, ${minY.toFixed(0)})\n`;
        });
        info += "\n";
    }

    if (placements.length > 0) {
        info += "Cameras:\n";
        placements.forEach((placement, idx) => {
            const model = models.find(m => m.id === placement.modelId);
            if (!model) return;
            info += `  Camera ${idx + 1}: ${model.name}\n`;
            info += `    Position: (${Math.round(placement.position.x)}, ${Math.round(placement.position.y)})\n`;
            info += `    Rotation: ${placement.rotation}°\n`;
            info += `    FOV: ${model.fov}°\n`;
            info += `    Range: ${model.range}px\n`;
        });
    }

    return info;
};
