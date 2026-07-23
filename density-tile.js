(() => {
  const dataset = window.NEWBERRY_DATA;
  const canvas = document.getElementById("density-tile");
  const depthControl = document.getElementById("depth-control");
  const thresholdControl = document.getElementById("threshold-control");
  const depthValue = document.getElementById("depth-value");
  const thresholdValue = document.getElementById("threshold-value");
  const detail = document.getElementById("inversion-detail");

  if (!dataset || !canvas || !depthControl || !thresholdControl) return;

  const gl = canvas.getContext("webgl2", {
    alpha: true,
    antialias: true,
    depth: true,
    premultipliedAlpha: false,
  });

  if (!gl) {
    if (detail) detail.textContent = "WebGL 2 is required for the voxel model";
    return;
  }

  const GRID_X = 128;
  const GRID_Z = Math.round(
    GRID_X
      * (dataset.bounds[3] - dataset.bounds[1])
      / (dataset.bounds[2] - dataset.bounds[0]),
  );
  const GRID_Y = 56;
  const MODEL_DEPTH = 4_200;
  const MODEL_VOXELS = GRID_X * GRID_Z * GRID_Y;
  const DENSITY_LIMIT = 0.24;
  const VERTICAL_SCALE = 2_700;

  const state = {
    yaw: -0.68,
    pitch: -0.42,
    zoom: 1,
    revealDepth: Number(depthControl.value),
    threshold: Number(thresholdControl.value) / 100,
    dragging: false,
    pointerX: 0,
    pointerY: 0,
    ready: false,
    frameRequested: false,
    pixelRatio: 1,
  };

  const css = getComputedStyle(document.documentElement);

  const hexToRgb = (hex, fallback) => {
    const value = hex.trim().replace("#", "");
    if (!/^[\da-f]{3}$|^[\da-f]{6}$/i.test(value)) return fallback;
    const expanded = value.length === 3
      ? value.split("").map((character) => character + character).join("")
      : value;
    const parsed = Number.parseInt(expanded, 16);
    return [
      ((parsed >> 16) & 255) / 255,
      ((parsed >> 8) & 255) / 255,
      (parsed & 255) / 255,
    ];
  };

  const positiveColor = hexToRgb(
    css.getPropertyValue("--density-positive"),
    [0.686, 1, 0.788],
  );
  const negativeColor = hexToRgb(
    css.getPropertyValue("--density-negative"),
    [0.404, 0.773, 0.847],
  );
  const neutralColor = hexToRgb(
    css.getPropertyValue("--density-neutral"),
    [0.153, 0.2, 0.176],
  );
  const terrainColor = hexToRgb(
    css.getPropertyValue("--terrain-surface"),
    [0.667, 0.714, 0.678],
  );
  const terrainLowColor = hexToRgb(
    css.getPropertyValue("--terrain-low"),
    [0.149, 0.216, 0.184],
  );
  const terrainMidColor = hexToRgb(
    css.getPropertyValue("--terrain-mid"),
    [0.435, 0.439, 0.333],
  );
  const terrainHighColor = hexToRgb(
    css.getPropertyValue("--terrain-high"),
    [0.827, 0.78, 0.663],
  );

  const compileShader = (type, source) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const message = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error(message || "Shader compilation failed");
    }
    return shader;
  };

  const createProgram = (vertexSource, fragmentSource) => {
    const program = gl.createProgram();
    const vertexShader = compileShader(gl.VERTEX_SHADER, vertexSource);
    const fragmentShader = compileShader(gl.FRAGMENT_SHADER, fragmentSource);
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);
    gl.deleteShader(vertexShader);
    gl.deleteShader(fragmentShader);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const message = gl.getProgramInfoLog(program);
      gl.deleteProgram(program);
      throw new Error(message || "Shader linking failed");
    }
    return program;
  };

  const projectionShader = `
    uniform vec2 uViewport;
    uniform vec2 uCenter;
    uniform float uScale;
    uniform float uYaw;
    uniform float uPitch;

    vec4 projectModel(vec3 position) {
      float cosYaw = cos(uYaw);
      float sinYaw = sin(uYaw);
      float cosPitch = cos(uPitch);
      float sinPitch = sin(uPitch);
      float rotatedX = position.x * cosYaw - position.z * sinYaw;
      float yawDepth = position.x * sinYaw + position.z * cosYaw;
      float rotatedY = position.y * cosPitch - yawDepth * sinPitch;
      float rotatedDepth = position.y * sinPitch + yawDepth * cosPitch;
      float perspective = 4.5 / (4.5 + rotatedDepth);
      vec2 projected = vec2(rotatedX, rotatedY) * uScale * perspective;
      vec2 clip = projected / (uViewport * 0.5) + uCenter;
      float clipDepth = clamp(rotatedDepth / 3.0, -0.98, 0.98);
      return vec4(clip, clipDepth, 1.0);
    }
  `;

  const voxelVertexShader = `#version 300 es
    precision highp float;
    in vec3 aPosition;
    in float aDensity;
    in float aDepth;
    uniform float uThreshold;
    uniform float uRevealDepth;
    uniform float uPointSize;
    out float vDensity;
    out float vStrength;
    ${projectionShader}

    void main() {
      float magnitude = abs(aDensity);
      if (aDepth > uRevealDepth) {
        gl_Position = vec4(2.0, 2.0, 1.0, 1.0);
        gl_PointSize = 0.0;
        vDensity = 0.0;
        vStrength = 0.0;
        return;
      }

      gl_Position = projectModel(aPosition);
      gl_PointSize = max(1.35, uPointSize);
      vDensity = aDensity;
      vStrength = smoothstep(0.0, max(0.001, uThreshold), magnitude);
    }
  `;

  const voxelFragmentShader = `#version 300 es
    precision highp float;
    in float vDensity;
    in float vStrength;
    uniform vec3 uPositive;
    uniform vec3 uNegative;
    uniform vec3 uNeutral;
    out vec4 outColor;

    void main() {
      vec2 edgeDistance = min(gl_PointCoord, 1.0 - gl_PointCoord);
      float edge = smoothstep(0.03, 0.16, min(edgeDistance.x, edgeDistance.y));
      float signedStrength = sqrt(
        clamp(abs(vDensity) / ${DENSITY_LIMIT.toFixed(2)}, 0.0, 1.0)
      );
      vec3 anomalyColor = mix(uNegative, uPositive, step(0.0, vDensity));
      vec3 continuousColor = mix(uNeutral, anomalyColor, signedStrength * vStrength);
      vec3 color = mix(continuousColor * 1.16, continuousColor * 0.78, edge);
      float alpha = mix(0.72, 0.94, signedStrength) * mix(0.82, 1.0, edge);
      outColor = vec4(color, alpha);
    }
  `;

  const surfaceVertexShader = `#version 300 es
    precision highp float;
    in vec3 aPosition;
    in float aRelief;
    in float aShade;
    out float vRelief;
    out float vShade;
    ${projectionShader}

    void main() {
      gl_Position = projectModel(aPosition);
      vRelief = aRelief;
      vShade = aShade;
    }
  `;

  const surfaceFragmentShader = `#version 300 es
    precision highp float;
    in float vRelief;
    in float vShade;
    uniform vec3 uColor;
    uniform vec3 uTerrainLow;
    uniform vec3 uTerrainMid;
    uniform vec3 uTerrainHigh;
    uniform float uOpacity;
    uniform float uTerrainRamp;
    out vec4 outColor;

    void main() {
      vec3 lowerRamp = mix(
        uTerrainLow,
        uTerrainMid,
        smoothstep(0.0, 0.56, vRelief)
      );
      vec3 upperRamp = mix(
        uTerrainMid,
        uTerrainHigh,
        smoothstep(0.56, 1.0, vRelief)
      );
      vec3 terrainRamp = mix(lowerRamp, upperRamp, step(0.56, vRelief));
      vec3 base = mix(uColor, terrainRamp, uTerrainRamp);
      float neutralLight = 0.72 + vRelief * 0.34;
      float terrainLight = 0.48 + vShade * 0.68;
      float light = mix(neutralLight, terrainLight, uTerrainRamp);
      outColor = vec4(base * light, uOpacity);
    }
  `;

  const compatibilityVoxelVertexShader = `#version 300 es
    precision mediump float;
    in vec3 aPosition;
    in float aDensity;
    in float aDepth;
    uniform float uThreshold;
    uniform float uRevealDepth;
    uniform float uPointSize;
    out float vDensity;
    out float vStrength;
    ${projectionShader}

    void main() {
      if (aDepth > uRevealDepth) {
        gl_Position = vec4(2.0, 2.0, 1.0, 1.0);
        gl_PointSize = 1.0;
      } else {
        gl_Position = projectModel(aPosition);
        gl_PointSize = max(1.35, uPointSize);
      }
      vDensity = aDensity;
      vStrength = clamp(abs(aDensity) / max(0.001, uThreshold), 0.0, 1.0);
    }
  `;

  const compatibilityVoxelFragmentShader = `#version 300 es
    precision mediump float;
    in float vDensity;
    in float vStrength;
    uniform vec3 uPositive;
    uniform vec3 uNegative;
    uniform vec3 uNeutral;
    out vec4 outColor;

    void main() {
      vec3 anomaly = mix(uNegative, uPositive, step(0.0, vDensity));
      vec3 color = mix(uNeutral, anomaly, vStrength);
      outColor = vec4(color, 0.9);
    }
  `;

  const compatibilitySurfaceVertexShader = `#version 300 es
    precision mediump float;
    in vec3 aPosition;
    in float aRelief;
    in float aShade;
    out float vRelief;
    out float vShade;
    ${projectionShader}

    void main() {
      gl_Position = projectModel(aPosition);
      vRelief = aRelief;
      vShade = aShade;
    }
  `;

  const compatibilitySurfaceFragmentShader = `#version 300 es
    precision mediump float;
    in float vRelief;
    in float vShade;
    uniform vec3 uColor;
    uniform vec3 uTerrainLow;
    uniform vec3 uTerrainMid;
    uniform vec3 uTerrainHigh;
    uniform float uOpacity;
    uniform float uTerrainRamp;
    out vec4 outColor;

    void main() {
      vec3 lowToHigh = mix(uTerrainLow, uTerrainHigh, vRelief);
      float middleWeight = clamp(1.0 - abs(vRelief - 0.5) * 2.0, 0.0, 1.0);
      vec3 ramp = mix(lowToHigh, uTerrainMid, middleWeight * 0.55);
      vec3 base = mix(uColor, ramp, uTerrainRamp);
      float light = mix(1.0, 0.5 + vShade * 0.65, uTerrainRamp);
      outColor = vec4(base * light, uOpacity);
    }
  `;

  let voxelProgram;
  let surfaceProgram;

  try {
    voxelProgram = createProgram(voxelVertexShader, voxelFragmentShader);
    surfaceProgram = createProgram(surfaceVertexShader, surfaceFragmentShader);
  } catch (primaryError) {
    console.warn("Using compatibility voxel shaders.", primaryError);
    if (voxelProgram) gl.deleteProgram(voxelProgram);
    if (surfaceProgram) gl.deleteProgram(surfaceProgram);
    try {
      voxelProgram = createProgram(
        compatibilityVoxelVertexShader,
        compatibilityVoxelFragmentShader,
      );
      surfaceProgram = createProgram(
        compatibilitySurfaceVertexShader,
        compatibilitySurfaceFragmentShader,
      );
    } catch (compatibilityError) {
      console.error(compatibilityError);
      const firstLine = String(compatibilityError.message || compatibilityError)
        .split("\n")
        .find((line) => line.trim())
        || "unknown shader error";
      if (detail) detail.textContent = `Voxel renderer error / ${firstLine}`;
      return;
    }
  }

  const voxelLocations = {
    position: gl.getAttribLocation(voxelProgram, "aPosition"),
    density: gl.getAttribLocation(voxelProgram, "aDensity"),
    depth: gl.getAttribLocation(voxelProgram, "aDepth"),
    viewport: gl.getUniformLocation(voxelProgram, "uViewport"),
    center: gl.getUniformLocation(voxelProgram, "uCenter"),
    scale: gl.getUniformLocation(voxelProgram, "uScale"),
    yaw: gl.getUniformLocation(voxelProgram, "uYaw"),
    pitch: gl.getUniformLocation(voxelProgram, "uPitch"),
    threshold: gl.getUniformLocation(voxelProgram, "uThreshold"),
    revealDepth: gl.getUniformLocation(voxelProgram, "uRevealDepth"),
    pointSize: gl.getUniformLocation(voxelProgram, "uPointSize"),
    positive: gl.getUniformLocation(voxelProgram, "uPositive"),
    negative: gl.getUniformLocation(voxelProgram, "uNegative"),
    neutral: gl.getUniformLocation(voxelProgram, "uNeutral"),
  };

  const surfaceLocations = {
    position: gl.getAttribLocation(surfaceProgram, "aPosition"),
    relief: gl.getAttribLocation(surfaceProgram, "aRelief"),
    shade: gl.getAttribLocation(surfaceProgram, "aShade"),
    viewport: gl.getUniformLocation(surfaceProgram, "uViewport"),
    center: gl.getUniformLocation(surfaceProgram, "uCenter"),
    scale: gl.getUniformLocation(surfaceProgram, "uScale"),
    yaw: gl.getUniformLocation(surfaceProgram, "uYaw"),
    pitch: gl.getUniformLocation(surfaceProgram, "uPitch"),
    color: gl.getUniformLocation(surfaceProgram, "uColor"),
    terrainLow: gl.getUniformLocation(surfaceProgram, "uTerrainLow"),
    terrainMid: gl.getUniformLocation(surfaceProgram, "uTerrainMid"),
    terrainHigh: gl.getUniformLocation(surfaceProgram, "uTerrainHigh"),
    opacity: gl.getUniformLocation(surfaceProgram, "uOpacity"),
    terrainRamp: gl.getUniformLocation(surfaceProgram, "uTerrainRamp"),
  };

  const [minX, minY, maxX, maxY] = dataset.bounds;
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const horizontalSpan = Math.max(spanX, spanY);
  const elevationBase = dataset.terrain.minimum;
  const elevationRange = dataset.terrain.maximum - elevationBase;

  const worldPoint = (x, y, elevation) => [
    ((x - centerX) / horizontalSpan) * 2,
    (elevation - elevationBase) / VERTICAL_SCALE,
    ((y - centerY) / horizontalSpan) * 2,
  ];

  const terrainIndex = (row, column) => row * dataset.terrain.columns + column;

  const terrainElevationAt = (u, v) => {
    const columnPosition = u * (dataset.terrain.columns - 1);
    const rowPosition = (1 - v) * (dataset.terrain.rows - 1);
    const column0 = Math.floor(columnPosition);
    const row0 = Math.floor(rowPosition);
    const column1 = Math.min(dataset.terrain.columns - 1, column0 + 1);
    const row1 = Math.min(dataset.terrain.rows - 1, row0 + 1);
    const columnMix = columnPosition - column0;
    const rowMix = rowPosition - row0;
    const northWest = dataset.terrain.elevations[terrainIndex(row0, column0)];
    const northEast = dataset.terrain.elevations[terrainIndex(row0, column1)];
    const southWest = dataset.terrain.elevations[terrainIndex(row1, column0)];
    const southEast = dataset.terrain.elevations[terrainIndex(row1, column1)];
    const north = northWest + (northEast - northWest) * columnMix;
    const south = southWest + (southEast - southWest) * columnMix;
    return south + (north - south) * rowMix;
  };

  const gaussian = (value, width) => Math.exp(-((value / width) ** 2));

  const syntheticDensity = (x, z, depth) => {
    const angle = 0.34;
    const cosAngle = Math.cos(angle);
    const sinAngle = Math.sin(angle);
    const rotatedX = x * cosAngle - z * sinAngle;
    const rotatedZ = x * sinAngle + z * cosAngle;
    const faultWarp = 0.035 * Math.tanh((x + z * 0.42 - 0.08) * 24);
    const warpedDepth = Math.max(0, Math.min(1, depth + faultWarp));
    const radius = Math.hypot(rotatedX / 0.31, rotatedZ / 0.25);

    const calderaFill = -0.225
      * gaussian(radius, 0.78)
      * gaussian(warpedDepth - 0.105, 0.13);
    const ringComplex = 0.118
      * gaussian(radius - 1, 0.23)
      * gaussian(warpedDepth - 0.21, 0.23);
    const centralConduit = 0.205
      * gaussian((rotatedX - 0.035), 0.13)
      * gaussian((rotatedZ + 0.015), 0.105)
      * gaussian(warpedDepth - 0.5, 0.27);
    const deepChamber = 0.142
      * gaussian((x + 0.03), 0.38)
      * gaussian((z - 0.01), 0.27)
      * gaussian(warpedDepth - 0.73, 0.2);
    const westernLow = -0.17
      * gaussian((x + 0.48), 0.26)
      * gaussian((z - 0.23), 0.19)
      * gaussian(warpedDepth - 0.38, 0.2);
    const southeastHigh = 0.126
      * gaussian((x - 0.47), 0.23)
      * gaussian((z + 0.35), 0.18)
      * gaussian(warpedDepth - 0.31, 0.19);
    const northLow = -0.104
      * gaussian((x - 0.18), 0.3)
      * gaussian((z - 0.5), 0.2)
      * gaussian(warpedDepth - 0.5, 0.25);

    const dikeDistance = Math.abs(x * 0.77 + z * 0.64 - 0.055);
    const dike = 0.102
      * gaussian(dikeDistance, 0.032)
      * gaussian(warpedDepth - 0.43, 0.39)
      * (0.72 + 0.28 * Math.sin((x - z) * 18));

    const crossFaultDistance = Math.abs(x * 0.39 - z * 0.92 + 0.2);
    const fracturedLow = -0.071
      * gaussian(crossFaultDistance, 0.045)
      * gaussian(warpedDepth - 0.28, 0.3);

    const layering = 0.015
      * Math.sin(warpedDepth * 48 + x * 4.2 - z * 3.1)
      * Math.exp(-warpedDepth * 0.7);
    const texture = 0.011
      * Math.sin(x * 12.3 + z * 6.7 + warpedDepth * 8.1)
      * Math.sin(z * 10.1 - x * 3.4 + warpedDepth * 15.7)
      + 0.006
      * Math.sin(x * 27.4 - z * 19.2 + warpedDepth * 24.5);

    const density = calderaFill
      + ringComplex
      + centralConduit
      + deepChamber
      + westernLow
      + southeastHigh
      + northLow
      + dike
      + fracturedLow
      + layering
      + texture;

    return Math.max(-DENSITY_LIMIT, Math.min(DENSITY_LIMIT, density));
  };

  const buildTerrainVertices = () => {
    const points = [];
    const cellWidth = spanX / (dataset.terrain.columns - 1);
    const cellHeight = spanY / (dataset.terrain.rows - 1);
    for (let row = 0; row < dataset.terrain.rows; row += 1) {
      const v = 1 - row / (dataset.terrain.rows - 1);
      const y = minY + v * spanY;
      for (let column = 0; column < dataset.terrain.columns; column += 1) {
        const u = column / (dataset.terrain.columns - 1);
        const x = minX + u * spanX;
        const elevation = dataset.terrain.elevations[terrainIndex(row, column)];
        const west = dataset.terrain.elevations[
          terrainIndex(row, Math.max(0, column - 1))
        ];
        const east = dataset.terrain.elevations[
          terrainIndex(row, Math.min(dataset.terrain.columns - 1, column + 1))
        ];
        const north = dataset.terrain.elevations[
          terrainIndex(Math.max(0, row - 1), column)
        ];
        const south = dataset.terrain.elevations[
          terrainIndex(Math.min(dataset.terrain.rows - 1, row + 1), column)
        ];
        const slopeX = (east - west) / (cellWidth * 2);
        const slopeZ = (north - south) / (cellHeight * 2);
        const normalLength = Math.hypot(slopeX * 2.4, slopeZ * 2.4, 1);
        const normalX = (-slopeX * 2.4) / normalLength;
        const normalY = 1 / normalLength;
        const normalZ = (-slopeZ * 2.4) / normalLength;
        const shade = Math.max(
          0.18,
          Math.min(1, normalX * -0.54 + normalY * 0.72 + normalZ * 0.43),
        );
        const [worldX, worldY, worldZ] = worldPoint(x, y, elevation);
        points.push({
          x: worldX,
          y: worldY,
          z: worldZ,
          relief: (elevation - elevationBase) / elevationRange,
          shade,
        });
      }
    }

    const triangles = [];
    const lines = [];
    const pushPoint = (target, point) => {
      target.push(point.x, point.y, point.z, point.relief, point.shade);
    };

    for (let row = 0; row < dataset.terrain.rows - 1; row += 1) {
      for (let column = 0; column < dataset.terrain.columns - 1; column += 1) {
        const a = points[terrainIndex(row, column)];
        const b = points[terrainIndex(row, column + 1)];
        const c = points[terrainIndex(row + 1, column + 1)];
        const d = points[terrainIndex(row + 1, column)];
        [a, b, c, a, c, d].forEach((point) => pushPoint(triangles, point));
      }
    }

    for (let row = 0; row < dataset.terrain.rows; row += 2) {
      for (let column = 0; column < dataset.terrain.columns - 1; column += 1) {
        pushPoint(lines, points[terrainIndex(row, column)]);
        pushPoint(lines, points[terrainIndex(row, column + 1)]);
      }
    }
    for (let column = 0; column < dataset.terrain.columns; column += 2) {
      for (let row = 0; row < dataset.terrain.rows - 1; row += 1) {
        pushPoint(lines, points[terrainIndex(row, column)]);
        pushPoint(lines, points[terrainIndex(row + 1, column)]);
      }
    }

    return {
      triangles: new Float32Array(triangles),
      lines: new Float32Array(lines),
    };
  };

  const buildVoxelVertices = () => {
    const values = new Float32Array(MODEL_VOXELS * 5);
    let offset = 0;

    for (let zIndex = 0; zIndex < GRID_Z; zIndex += 1) {
      const v = (zIndex + 0.5) / GRID_Z;
      const y = minY + v * spanY;
      for (let xIndex = 0; xIndex < GRID_X; xIndex += 1) {
        const u = (xIndex + 0.5) / GRID_X;
        const x = minX + u * spanX;
        const terrainElevation = terrainElevationAt(u, v);
        const normalizedX = ((x - centerX) / horizontalSpan) * 2;
        const normalizedZ = ((y - centerY) / horizontalSpan) * 2;

        for (let depthIndex = 0; depthIndex < GRID_Y; depthIndex += 1) {
          // Keep each voxel center at least one vertical cell below the DEM.
          // Point sprites otherwise pierce steep terrain at oblique view angles.
          const depth = ((depthIndex + 1) / GRID_Y) * MODEL_DEPTH;
          const normalizedDepth = depth / MODEL_DEPTH;
          values[offset] = normalizedX;
          values[offset + 1] = (terrainElevation - depth - elevationBase) / VERTICAL_SCALE;
          values[offset + 2] = normalizedZ;
          values[offset + 3] = syntheticDensity(
            normalizedX,
            normalizedZ,
            normalizedDepth,
          );
          values[offset + 4] = depth;
          offset += 5;
        }
      }
    }

    return values;
  };

  const createArrayBuffer = (values, usage = gl.STATIC_DRAW) => {
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, values, usage);
    return buffer;
  };

  const createSurfaceVao = (buffer) => {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(surfaceLocations.position);
    gl.vertexAttribPointer(surfaceLocations.position, 3, gl.FLOAT, false, 20, 0);
    gl.enableVertexAttribArray(surfaceLocations.relief);
    gl.vertexAttribPointer(surfaceLocations.relief, 1, gl.FLOAT, false, 20, 12);
    gl.enableVertexAttribArray(surfaceLocations.shade);
    gl.vertexAttribPointer(surfaceLocations.shade, 1, gl.FLOAT, false, 20, 16);
    gl.bindVertexArray(null);
    return vao;
  };

  const terrainVertices = buildTerrainVertices();
  const terrainTriangleBuffer = createArrayBuffer(terrainVertices.triangles);
  const terrainLineBuffer = createArrayBuffer(terrainVertices.lines);
  const terrainTriangleVao = createSurfaceVao(terrainTriangleBuffer);
  const terrainLineVao = createSurfaceVao(terrainLineBuffer);
  const frameBuffer = createArrayBuffer(new Float32Array(120), gl.DYNAMIC_DRAW);
  const frameVao = createSurfaceVao(frameBuffer);
  let voxelVao;

  const updateProjectionUniforms = (locations) => {
    const scale = Math.min(gl.canvas.width * 0.38, gl.canvas.height * 0.4) * state.zoom;
    gl.uniform2f(locations.viewport, gl.canvas.width, gl.canvas.height);
    gl.uniform2f(locations.center, 0.06, 0.08);
    gl.uniform1f(locations.scale, scale);
    gl.uniform1f(locations.yaw, state.yaw);
    gl.uniform1f(locations.pitch, state.pitch);
    return scale;
  };

  const buildFrameVertices = () => {
    const cornerCoordinates = [
      [minX, maxY, dataset.terrain.elevations[terrainIndex(0, 0)]],
      [
        maxX,
        maxY,
        dataset.terrain.elevations[terrainIndex(0, dataset.terrain.columns - 1)],
      ],
      [
        maxX,
        minY,
        dataset.terrain.elevations[
          terrainIndex(dataset.terrain.rows - 1, dataset.terrain.columns - 1)
        ],
      ],
      [
        minX,
        minY,
        dataset.terrain.elevations[terrainIndex(dataset.terrain.rows - 1, 0)],
      ],
    ];
    const top = cornerCoordinates.map(([x, y, elevation]) => worldPoint(x, y, elevation));
    const bottomElevation = elevationBase - state.revealDepth;
    const bottom = cornerCoordinates.map(([x, y]) => worldPoint(x, y, bottomElevation));
    const values = [];
    const pushLine = (a, b) => {
      values.push(
        a[0], a[1], a[2], 0.5, 0.8,
        b[0], b[1], b[2], 0.5, 0.8,
      );
    };

    for (let index = 0; index < 4; index += 1) {
      const next = (index + 1) % 4;
      pushLine(top[index], top[next]);
      pushLine(bottom[index], bottom[next]);
      pushLine(top[index], bottom[index]);
    }

    return new Float32Array(values);
  };

  const drawSurface = (vao, count, mode, color, opacity, terrainRamp = 0) => {
    gl.useProgram(surfaceProgram);
    updateProjectionUniforms(surfaceLocations);
    gl.uniform3fv(surfaceLocations.color, color);
    gl.uniform3fv(surfaceLocations.terrainLow, terrainLowColor);
    gl.uniform3fv(surfaceLocations.terrainMid, terrainMidColor);
    gl.uniform3fv(surfaceLocations.terrainHigh, terrainHighColor);
    gl.uniform1f(surfaceLocations.opacity, opacity);
    gl.uniform1f(surfaceLocations.terrainRamp, terrainRamp);
    gl.bindVertexArray(vao);
    gl.drawArrays(mode, 0, count);
  };

  const drawScene = () => {
    state.frameRequested = false;
    if (!state.ready) return;

    gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(voxelProgram);
    const scale = updateProjectionUniforms(voxelLocations);
    gl.uniform1f(voxelLocations.threshold, state.threshold);
    gl.uniform1f(voxelLocations.revealDepth, state.revealDepth);
    gl.uniform1f(
      voxelLocations.pointSize,
      Math.max(1.8 * state.pixelRatio, (scale * 2.16) / GRID_X),
    );
    gl.uniform3fv(voxelLocations.positive, positiveColor);
    gl.uniform3fv(voxelLocations.negative, negativeColor);
    gl.uniform3fv(voxelLocations.neutral, neutralColor);
    gl.bindVertexArray(voxelVao);

    gl.drawArrays(gl.POINTS, 0, MODEL_VOXELS);

    const viewingFromAbove = state.pitch <= 0.18;
    if (viewingFromAbove) {
      // The DEM is the visual cap of the volume. Drawing it without a depth
      // test prevents square point sprites from piercing the sloped surface.
      gl.disable(gl.DEPTH_TEST);
    } else {
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(-2, -4);
    }
    drawSurface(
      terrainTriangleVao,
      terrainVertices.triangles.length / 5,
      gl.TRIANGLES,
      terrainColor,
      1,
      1,
    );
    if (!viewingFromAbove) gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.enable(gl.DEPTH_TEST);
    drawSurface(
      terrainLineVao,
      terrainVertices.lines.length / 5,
      gl.LINES,
      [0.82, 0.89, 0.84],
      0.19,
    );

    const frameValues = buildFrameVertices();
    gl.bindBuffer(gl.ARRAY_BUFFER, frameBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, frameValues);
    gl.disable(gl.DEPTH_TEST);
    drawSurface(
      frameVao,
      frameValues.length / 5,
      gl.LINES,
      [0.82, 0.89, 0.84],
      0.24,
    );
    gl.bindVertexArray(null);
  };

  const scheduleRender = () => {
    if (state.frameRequested) return;
    state.frameRequested = true;
    requestAnimationFrame(drawScene);
  };

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    state.pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.round(rect.width * state.pixelRatio));
    const height = Math.max(1, Math.round(rect.height * state.pixelRatio));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    scheduleRender();
  };

  const updateDetail = () => {
    if (!detail || !state.ready) return;
    const visibleLayers = Math.max(
      1,
      Math.min(
        GRID_Y,
        Math.floor((state.revealDepth / MODEL_DEPTH) * GRID_Y + 0.5),
      ),
    );
    const visibleVoxels = GRID_X * GRID_Z * visibleLayers;
    detail.textContent = `${visibleVoxels.toLocaleString()} / ${MODEL_VOXELS.toLocaleString()} voxels rendered`;
  };

  const updateControls = () => {
    state.revealDepth = Number(depthControl.value);
    state.threshold = Number(thresholdControl.value) / 100;
    depthValue.value = `${(state.revealDepth / 1000).toFixed(1)} km`;
    thresholdValue.value = `${state.threshold.toFixed(2)} g/cm³`;
    updateDetail();
    scheduleRender();
  };

  depthControl.addEventListener("input", updateControls);
  thresholdControl.addEventListener("input", updateControls);

  canvas.addEventListener("pointerdown", (event) => {
    state.dragging = true;
    state.pointerX = event.clientX;
    state.pointerY = event.clientY;
    canvas.setPointerCapture(event.pointerId);
    canvas.classList.add("is-dragging");
  });

  canvas.addEventListener("pointermove", (event) => {
    if (!state.dragging) return;
    const deltaX = event.clientX - state.pointerX;
    const deltaY = event.clientY - state.pointerY;
    state.pointerX = event.clientX;
    state.pointerY = event.clientY;
    state.yaw += deltaX * 0.009;
    state.pitch = Math.max(-1.32, Math.min(1.32, state.pitch + deltaY * 0.007));
    scheduleRender();
  });

  const endDrag = (event) => {
    state.dragging = false;
    canvas.classList.remove("is-dragging");
    if (canvas.hasPointerCapture(event.pointerId)) {
      canvas.releasePointerCapture(event.pointerId);
    }
  };

  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);

  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    state.zoom = Math.max(0.7, Math.min(1.5, state.zoom - event.deltaY * 0.001));
    scheduleRender();
  }, { passive: false });

  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  updateControls();
  if (detail) detail.textContent = `Building ${MODEL_VOXELS.toLocaleString()} modeled voxels`;

  requestAnimationFrame(() => {
    const voxelValues = buildVoxelVertices();
    const voxelBuffer = createArrayBuffer(voxelValues);
    voxelVao = gl.createVertexArray();
    gl.bindVertexArray(voxelVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, voxelBuffer);
    gl.enableVertexAttribArray(voxelLocations.position);
    gl.vertexAttribPointer(voxelLocations.position, 3, gl.FLOAT, false, 20, 0);
    gl.enableVertexAttribArray(voxelLocations.density);
    gl.vertexAttribPointer(voxelLocations.density, 1, gl.FLOAT, false, 20, 12);
    gl.enableVertexAttribArray(voxelLocations.depth);
    gl.vertexAttribPointer(voxelLocations.depth, 1, gl.FLOAT, false, 20, 16);
    gl.bindVertexArray(null);
    state.ready = true;
    updateDetail();
    resize();
  });
})();
