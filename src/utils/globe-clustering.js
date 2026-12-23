export function clusterProjectedEntries(entries, threshold, selectedId = null, centerGroups = false) {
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

  if (centerGroups) centerOnMembers(entries, clusters);
  return clusters;
}

// Label a dense area at its most central real site. A mean by itself can
// fall in the ocean. Keep the original anchor if labels would collide.
function centerOnMembers(entries, clusters) {
  const points = new Map(entries.map(entry => [entry.resource, entry]));
  for (const group of clusters) {
    if (group.members.length < 3) continue;
    let x = 0, y = 0;
    for (const resource of group.members) {
      const { point } = points.get(resource);
      x += point.x;
      y += point.y;
    }
    x /= group.members.length;
    y /= group.members.length;
    let best = 0, nearest = Infinity;
    for (const [index, resource] of group.members.entries()) {
      const { point } = points.get(resource);
      const score = (point.x - x) ** 2 + (point.y - y) ** 2;
      if (score < nearest) { nearest = score; best = index; }
    }
    const anchor = points.get(group.members[best]);
    if (!best || clusters.some(other => other !== group &&
      (other.x - anchor.point.x) ** 2 + (other.y - anchor.point.y) ** 2 < 49 ** 2)) continue;
    group.members[best] = group.members[0];
    group.members[0] = anchor.resource;
    Object.assign(group, anchor.point, { index: anchor.index });
  }
}
