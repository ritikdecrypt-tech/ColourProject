export type RGB = [number, number, number];

export type RegionMap = {
  labels: Int32Array;
  sizes: Int32Array;
  width: number;
  height: number;
  backgroundId: number;
};

export type ColoringMap = RegionMap;

const STRONG_LUMA = 168;
const WEAK_LUMA = 226;
const CLOSE_RADIUS = 3;
const GAP_WINDOW = 2;
const GAP_INK_MIN = 15;
const MIN_REGION = 22;
const LINE_SEARCH = 18;

function luma(r: number, g: number, b: number) {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function colorMatches(
  r: number,
  g: number,
  b: number,
  tr: number,
  tg: number,
  tb: number,
  tolerance: number
) {
  return (
    Math.abs(r - tr) <= tolerance &&
    Math.abs(g - tg) <= tolerance &&
    Math.abs(b - tb) <= tolerance
  );
}

function asRgba(pixels: ArrayLike<number>) {
  if (pixels instanceof Uint8Array) {
    return pixels;
  }
  const out = new Uint8Array(pixels.length);
  for (let i = 0; i < pixels.length; i += 1) {
    const value = pixels[i];
    out[i] =
      value <= 1 ? Math.round(value * 255) : Math.max(0, Math.min(255, Math.round(value)));
  }
  return out;
}

export function toRgbaBytes(pixels: ArrayLike<number>) {
  return asRgba(pixels);
}

function detectInk(rgba: Uint8Array, width: number, height: number) {
  const count = width * height;
  const strong = new Uint8Array(count);
  const weak = new Uint8Array(count);
  for (let p = 0; p < count; p += 1) {
    const i = p * 4;
    const value = luma(rgba[i], rgba[i + 1], rgba[i + 2]);
    if (value < STRONG_LUMA) {
      strong[p] = 1;
      weak[p] = 1;
    } else if (value < WEAK_LUMA) {
      weak[p] = 1;
    }
  }

  const ink = new Uint8Array(count);
  const stack = new Int32Array(count);
  let top = 0;
  for (let i = 0; i < count; i += 1) {
    if (!strong[i]) {
      continue;
    }
    ink[i] = 1;
    stack[top] = i;
    top += 1;
  }

  while (top > 0) {
    top -= 1;
    const current = stack[top];
    const y = (current / width) | 0;
    const x = current - y * width;
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if (dx === 0 && dy === 0) {
          continue;
        }
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) {
          continue;
        }
        const neighbor = ny * width + nx;
        if (ink[neighbor] || !weak[neighbor]) {
          continue;
        }
        ink[neighbor] = 1;
        stack[top] = neighbor;
        top += 1;
      }
    }
  }

  return ink;
}

function morph(
  source: Uint8Array,
  width: number,
  height: number,
  radius: number,
  mode: 'dilate' | 'erode'
) {
  if (radius <= 0) {
    return source;
  }
  const next = new Uint8Array(source.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let hit = mode === 'erode' ? 1 : 0;
      outer: for (let dy = -radius; dy <= radius; dy += 1) {
        for (let dx = -radius; dx <= radius; dx += 1) {
          const nx = x + dx;
          const ny = y + dy;
          const inside = nx >= 0 && ny >= 0 && nx < width && ny < height;
          const value = inside ? source[ny * width + nx] : 0;
          if (mode === 'dilate') {
            if (value) {
              hit = 1;
              break outer;
            }
          } else if (!value) {
            hit = 0;
            break outer;
          }
        }
      }
      next[y * width + x] = hit;
    }
  }
  return next;
}

function closeGaps(lines: Uint8Array, width: number, height: number, radius: number) {
  return morph(morph(lines, width, height, radius, 'dilate'), width, height, radius, 'erode');
}

function closeStrokeHoles(ink: Uint8Array, width: number, height: number) {
  const next = new Uint8Array(ink);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      if (ink[i]) {
        continue;
      }
      let inkCount = 0;
      let left = false;
      let right = false;
      let up = false;
      let down = false;
      for (let dy = -GAP_WINDOW; dy <= GAP_WINDOW; dy += 1) {
        for (let dx = -GAP_WINDOW; dx <= GAP_WINDOW; dx += 1) {
          if (dx === 0 && dy === 0) {
            continue;
          }
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) {
            continue;
          }
          if (!ink[ny * width + nx]) {
            continue;
          }
          inkCount += 1;
          if (dx < 0 && dy === 0) {
            left = true;
          }
          if (dx > 0 && dy === 0) {
            right = true;
          }
          if (dy < 0 && dx === 0) {
            up = true;
          }
          if (dy > 0 && dx === 0) {
            down = true;
          }
        }
      }
      if (inkCount >= GAP_INK_MIN && ((left && right) || (up && down))) {
        next[i] = 1;
      }
    }
  }
  return next;
}

function labelOpenRegions(ink: Uint8Array, width: number, height: number) {
  const count = width * height;
  const labels = new Int32Array(count);
  const queue = new Int32Array(count);
  let nextId = 0;

  for (let start = 0; start < count; start += 1) {
    if (ink[start] || labels[start]) {
      continue;
    }
    nextId += 1;
    let head = 0;
    let tail = 0;
    labels[start] = nextId;
    queue[tail] = start;
    tail += 1;

    while (head < tail) {
      const i = queue[head];
      head += 1;
      const y = (i / width) | 0;
      const x = i - y * width;
      const neighbors = [
        x > 0 ? i - 1 : -1,
        x < width - 1 ? i + 1 : -1,
        y > 0 ? i - width : -1,
        y < height - 1 ? i + width : -1,
      ];
      for (let n = 0; n < neighbors.length; n += 1) {
        const next = neighbors[n];
        if (next < 0 || ink[next] || labels[next]) {
          continue;
        }
        labels[next] = nextId;
        queue[tail] = next;
        tail += 1;
      }
    }
  }

  return { labels, maxId: nextId };
}

function markBackground(
  labels: Int32Array,
  width: number,
  height: number,
  maxId: number
) {
  const touchesBorder = new Uint8Array(maxId + 1);
  for (let x = 0; x < width; x += 1) {
    touchesBorder[labels[x]] = 1;
    touchesBorder[labels[(height - 1) * width + x]] = 1;
  }
  for (let y = 0; y < height; y += 1) {
    touchesBorder[labels[y * width]] = 1;
    touchesBorder[labels[y * width + width - 1]] = 1;
  }
  touchesBorder[0] = 0;

  const sizes = regionSizes(labels, maxId);
  let backgroundId = 1;
  let best = 0;
  for (let id = 1; id <= maxId; id += 1) {
    if (!touchesBorder[id] || sizes[id] <= best) {
      continue;
    }
    best = sizes[id];
    backgroundId = id;
  }

  if (backgroundId !== 1) {
    for (let i = 0; i < labels.length; i += 1) {
      const id = labels[i];
      if (id === 1) {
        labels[i] = backgroundId;
      } else if (id === backgroundId) {
        labels[i] = 1;
      }
    }
  }

  return { backgroundId: 1, maxId };
}

function regionSizes(labels: Int32Array, maxId: number) {
  const sizes = new Int32Array(maxId + 1);
  for (let i = 0; i < labels.length; i += 1) {
    sizes[labels[i]] += 1;
  }
  return sizes;
}

function mergeTinyRegions(
  labels: Int32Array,
  width: number,
  height: number,
  backgroundId: number,
  maxId: number,
  minSize: number
) {
  const count = width * height;
  const parent = new Int32Array(maxId + 1);
  for (let id = 0; id <= maxId; id += 1) {
    parent[id] = id;
  }

  const find = (id: number) => {
    let current = id;
    while (parent[current] !== current) {
      parent[current] = parent[parent[current]];
      current = parent[current];
    }
    return current;
  };

  let sizes = regionSizes(labels, maxId);
  for (let pass = 0; pass < 5; pass += 1) {
    const best = new Int32Array(maxId + 1);
    const sharedWithBest = new Int32Array(maxId + 1);
    const sharedScratch = new Map<number, number>();

    const bump = (id: number, neighborId: number) => {
      const a = find(id);
      const b = find(neighborId);
      if (!a || !b || a === b || a === backgroundId || sizes[a] >= minSize) {
        return;
      }
      const key = a * (maxId + 1) + b;
      const next = (sharedScratch.get(key) ?? 0) + 1;
      sharedScratch.set(key, next);
      const currentBest = best[a];
      const currentShared = currentBest ? sharedWithBest[a] : -1;
      const preferNonBackground = b !== backgroundId && currentBest === backgroundId;
      if (
        !currentBest ||
        preferNonBackground ||
        next > currentShared ||
        (next === currentShared && sizes[b] > sizes[currentBest])
      ) {
        best[a] = b;
        sharedWithBest[a] = next;
      }
    };

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = y * width + x;
        const id = labels[i];
        if (x < width - 1) {
          bump(id, labels[i + 1]);
          bump(labels[i + 1], id);
        }
        if (y < height - 1) {
          bump(id, labels[i + width]);
          bump(labels[i + width], id);
        }
      }
    }

    let merged = 0;
    for (let id = 1; id <= maxId; id += 1) {
      const src = find(id);
      const dest = best[src];
      if (!dest) {
        continue;
      }
      const a = find(src);
      const b = find(dest);
      if (a === b) {
        continue;
      }
      if (sizes[a] < sizes[b]) {
        parent[a] = b;
        sizes[b] += sizes[a];
        sizes[a] = 0;
      } else {
        parent[b] = a;
        sizes[a] += sizes[b];
        sizes[b] = 0;
      }
      merged += 1;
    }
    if (!merged) {
      break;
    }
  }

  let usedMax = backgroundId;
  for (let i = 0; i < count; i += 1) {
    if (!labels[i]) {
      continue;
    }
    const next = find(labels[i]);
    labels[i] = next;
    if (next > usedMax) {
      usedMax = next;
    }
  }
  return { maxId: usedMax, sizes: regionSizes(labels, usedMax) };
}

function paintIntoLines(
  labels: Int32Array,
  width: number,
  height: number,
  backgroundId: number
) {
  const count = width * height;
  const queue = new Int32Array(count);
  const seen = new Uint8Array(count);
  let head = 0;
  let tail = 0;

  const enqueue = (index: number, id: number) => {
    if (seen[index] || !id) {
      return;
    }
    seen[index] = 1;
    labels[index] = id;
    queue[tail] = index;
    tail += 1;
  };

  for (let i = 0; i < count; i += 1) {
    const id = labels[i];
    if (id && id !== backgroundId) {
      enqueue(i, id);
    }
  }
  for (let i = 0; i < count; i += 1) {
    const id = labels[i];
    if (id === backgroundId && !seen[i]) {
      enqueue(i, id);
    }
  }

  const tryNeighbor = (index: number, id: number) => {
    if (index < 0 || index >= count || seen[index] || labels[index]) {
      return;
    }
    enqueue(index, id);
  };

  while (head < tail) {
    const i = queue[head];
    head += 1;
    const id = labels[i];
    const y = (i / width) | 0;
    const x = i - y * width;
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if (dx === 0 && dy === 0) {
          continue;
        }
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) {
          continue;
        }
        tryNeighbor(ny * width + nx, id);
      }
    }
  }
}

function growIntoStrokes(
  labels: Int32Array,
  rgba: Uint8Array,
  width: number,
  height: number,
  backgroundId: number
) {
  const next = new Int32Array(labels);
  for (let pass = 0; pass < 5; pass += 1) {
    let changed = 0;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = y * width + x;
        const current = labels[i];
        if (current && current !== backgroundId) {
          next[i] = current;
          continue;
        }

        const value = luma(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
        const ids = [0, 0, 0, 0, 0, 0, 0, 0];
        const votes = [0, 0, 0, 0, 0, 0, 0, 0];
        let used = 0;
        const consider = (index: number) => {
          const id = labels[index];
          if (!id || id === backgroundId) {
            return;
          }
          for (let v = 0; v < used; v += 1) {
            if (ids[v] === id) {
              votes[v] += 1;
              return;
            }
          }
          if (used < 8) {
            ids[used] = id;
            votes[used] = 1;
            used += 1;
          }
        };
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            if (dx === 0 && dy === 0) {
              continue;
            }
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) {
              continue;
            }
            consider(ny * width + nx);
          }
        }

        let best = 0;
        let bestCount = 0;
        for (let v = 0; v < used; v += 1) {
          if (votes[v] > bestCount) {
            bestCount = votes[v];
            best = ids[v];
          }
        }

        const needed = value < 253 ? 1 : 3;
        if (best && bestCount >= needed) {
          next[i] = best;
          changed += 1;
        } else {
          next[i] = current;
        }
      }
    }
    labels.set(next);
    if (!changed) {
      break;
    }
  }
}

function absorbInteriorSpecks(
  labels: Int32Array,
  width: number,
  height: number,
  backgroundId: number
) {
  const next = new Int32Array(labels);
  for (let pass = 0; pass < 3; pass += 1) {
    let changed = 0;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = y * width + x;
        if (labels[i] !== backgroundId && labels[i] !== 0) {
          next[i] = labels[i];
          continue;
        }
        const ids = [0, 0, 0, 0, 0, 0, 0, 0];
        const votes = [0, 0, 0, 0, 0, 0, 0, 0];
        let used = 0;
        const consider = (index: number) => {
          const id = labels[index];
          if (!id || id === backgroundId) {
            return;
          }
          for (let v = 0; v < used; v += 1) {
            if (ids[v] === id) {
              votes[v] += 1;
              return;
            }
          }
          if (used < 8) {
            ids[used] = id;
            votes[used] = 1;
            used += 1;
          }
        };
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            if (dx === 0 && dy === 0) {
              continue;
            }
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) {
              continue;
            }
            consider(ny * width + nx);
          }
        }
        let best = 0;
        let bestCount = 0;
        for (let v = 0; v < used; v += 1) {
          if (votes[v] > bestCount) {
            bestCount = votes[v];
            best = ids[v];
          }
        }
        if (best && bestCount >= 4) {
          next[i] = best;
          changed += 1;
        } else {
          next[i] = labels[i];
        }
      }
    }
    labels.set(next);
    if (!changed) {
      break;
    }
  }
}

function compactLabels(labels: Int32Array, backgroundId: number, maxId: number) {
  const present = new Uint8Array(maxId + 1);
  for (let i = 0; i < labels.length; i += 1) {
    present[labels[i]] = 1;
  }
  const remap = new Int32Array(maxId + 1);
  remap[backgroundId] = backgroundId;
  let outId = backgroundId;
  for (let id = 1; id <= maxId; id += 1) {
    if (id === backgroundId || !present[id]) {
      continue;
    }
    outId += 1;
    remap[id] = outId;
  }
  for (let i = 0; i < labels.length; i += 1) {
    if (labels[i]) {
      labels[i] = remap[labels[i]];
    }
  }
  return { maxId: outId, sizes: regionSizes(labels, outId) };
}

export function createBlankFill(width: number, height: number) {
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = 255;
    pixels[i + 1] = 255;
    pixels[i + 2] = 255;
    pixels[i + 3] = 255;
  }
  return pixels;
}

export function prepareColoringPage(
  sourcePixels: ArrayLike<number>,
  width: number,
  height: number
): RegionMap {
  const rgba = asRgba(sourcePixels);
  const detected = detectInk(rgba, width, height);
  const closed = closeGaps(detected, width, height, CLOSE_RADIUS);
  const ink = closeStrokeHoles(closed, width, height);
  const regions = labelOpenRegions(ink, width, height);
  const background = markBackground(
    regions.labels,
    width,
    height,
    regions.maxId
  );
  paintIntoLines(regions.labels, width, height, background.backgroundId);
  growIntoStrokes(regions.labels, rgba, width, height, background.backgroundId);
  const merged = mergeTinyRegions(
    regions.labels,
    width,
    height,
    background.backgroundId,
    background.maxId,
    MIN_REGION
  );
  absorbInteriorSpecks(regions.labels, width, height, background.backgroundId);
  const compacted = compactLabels(
    regions.labels,
    background.backgroundId,
    merged.maxId
  );
  return {
    labels: regions.labels,
    sizes: compacted.sizes,
    width,
    height,
    backgroundId: background.backgroundId,
  };
}

export function regionMapFromRle(
  width: number,
  height: number,
  rle: ArrayLike<number>,
  backgroundId = 1
): RegionMap {
  const labels = new Int32Array(width * height);
  let offset = 0;
  for (let i = 0; i + 1 < rle.length; i += 2) {
    const id = rle[i];
    const count = rle[i + 1];
    labels.fill(id, offset, offset + count);
    offset += count;
  }

  let maxId = backgroundId;
  for (let i = 0; i < labels.length; i += 1) {
    if (labels[i] > maxId) {
      maxId = labels[i];
    }
  }
  const sizes = new Int32Array(maxId + 1);
  for (let i = 0; i < labels.length; i += 1) {
    sizes[labels[i]] += 1;
  }
  return { labels, sizes, width, height, backgroundId };
}

export function encodeRegionRle(map: RegionMap) {
  const rle: number[] = [];
  let current = map.labels[0];
  let count = 1;
  for (let i = 1; i < map.labels.length; i += 1) {
    const id = map.labels[i];
    if (id === current) {
      count += 1;
      continue;
    }
    rle.push(current, count);
    current = id;
    count = 1;
  }
  rle.push(current, count);
  return rle;
}

export function hexToRgb(hex: string): RGB {
  const value = hex.replace('#', '');
  return [
    parseInt(value.slice(0, 2), 16),
    parseInt(value.slice(2, 4), 16),
    parseInt(value.slice(4, 6), 16),
  ];
}

export function resolveRegion(
  map: RegionMap,
  startX: number,
  startY: number,
  searchRadius = LINE_SEARCH
) {
  const { labels, sizes, width, height } = map;
  if (startX < 0 || startY < 0 || startX >= width || startY >= height) {
    return 0;
  }

  const direct = labels[startY * width + startX];
  const minDirect = 40;
  if (direct && (sizes[direct] || 0) >= minDirect) {
    return direct;
  }

  const radius = Math.max(0, Math.min(48, Math.round(searchRadius)));
  let bestId = direct;
  let bestScore = direct ? (sizes[direct] || 1) / 9 : -1;
  for (let dy = -radius; dy <= radius; dy += 1) {
    for (let dx = -radius; dx <= radius; dx += 1) {
      const x = startX + dx;
      const y = startY + dy;
      if (x < 0 || y < 0 || x >= width || y >= height) {
        continue;
      }
      const id = labels[y * width + x];
      if (!id) {
        continue;
      }
      const size = sizes[id] || 1;
      const score = size / ((dx * dx + dy * dy + 4) * (dx * dx + dy * dy + 4));
      if (score > bestScore) {
        bestScore = score;
        bestId = id;
      }
    }
  }
  return bestId;
}

export function fillRegion(
  pixels: Uint8Array,
  map: RegionMap,
  startX: number,
  startY: number,
  fill: RGB,
  searchRadius = LINE_SEARCH
): boolean {
  const regionId = resolveRegion(map, startX, startY, searchRadius);
  if (regionId === 0) {
    return false;
  }

  const { labels, width } = map;
  const tapIndex = (startY * width + startX) * 4;
  if (
    labels[startY * width + startX] === regionId &&
    colorMatches(
      pixels[tapIndex],
      pixels[tapIndex + 1],
      pixels[tapIndex + 2],
      fill[0],
      fill[1],
      fill[2],
      8
    )
  ) {
    return false;
  }

  let painted = false;
  let already = true;
  for (let p = 0; p < labels.length; p += 1) {
    if (labels[p] !== regionId) {
      continue;
    }
    const i = p * 4;
    if (
      already &&
      !colorMatches(
        pixels[i],
        pixels[i + 1],
        pixels[i + 2],
        fill[0],
        fill[1],
        fill[2],
        8
      )
    ) {
      already = false;
    }
    pixels[i] = fill[0];
    pixels[i + 1] = fill[1];
    pixels[i + 2] = fill[2];
    pixels[i + 3] = 255;
    painted = true;
  }

  return painted && !already;
}
