export function clusterProjectedEntries(entries, threshold, selectedId = null) {
  const distanceThreshold = Math.max(8, Number(threshold) || 8);
  const cellSize = distanceThreshold;
  const buckets = new Map();
  const clusters = [];

  // Projected coordinates are bounded by the viewport. Numeric keys avoid
  // allocating nine temporary strings per point on every regroup.
  const cellKey = (x, y) => y * 65536 + x;
  const addToBucket = (cluster, cellX, cellY) => {
    const key = cellKey(cellX, cellY);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(cluster);
    else buckets.set(key, [cluster]);
  };

  for (const entry of entries) {
    const resource = entry.resource;
    const point = entry.point;
    const keepSeparate = resource.id === selectedId;

    if (keepSeparate) {
      clusters.push({
        members: [resource],
        x: point.x,
        y: point.y,
        z: point.z,
        index: entry.index,
        selected: true
      });
      continue;
    }

    const cellX = Math.floor(point.x / cellSize);
    const cellY = Math.floor(point.y / cellSize);
    let target = null;
    let targetDistance = distanceThreshold * distanceThreshold;

    for (let xOffset = -1; xOffset <= 1; xOffset += 1) {
      for (let yOffset = -1; yOffset <= 1; yOffset += 1) {
        const bucket = buckets.get(cellKey(cellX + xOffset, cellY + yOffset));
        if (!bucket) continue;
        for (const cluster of bucket) {
          if (cluster.selected) continue;
          const distance = (cluster.x - point.x) ** 2 + (cluster.y - point.y) ** 2;
          if (distance < targetDistance) {
            target = cluster;
            targetDistance = distance;
          }
        }
      }
    }

    if (target) {
      target.members.push(resource);
      // Keep the first real coordinate as the anchor, so the hit target,
      // bucket and rendered marker stay aligned as more members arrive.
      continue;
    }

    const cluster = {
      members: [resource],
      x: point.x,
      y: point.y,
      z: point.z,
      index: entry.index,
      selected: false
    };
    clusters.push(cluster);
    addToBucket(cluster, cellX, cellY);
  }

  return clusters;
}
