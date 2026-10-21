(function exposeAnnotationCoordinates(root) {
  'use strict';

  function canvasPointToImage(transform, point, clampToEdge = false) {
    if (!transform) return null;

    const clipRight = transform.clip.x + transform.clip.width;
    const clipBottom = transform.clip.y + transform.clip.height;
    if (point.x < transform.clip.x || point.x > clipRight
      || point.y < transform.clip.y || point.y > clipBottom) return null;

    const imageRight = transform.left + transform.displayWidth;
    const imageBottom = transform.top + transform.displayHeight;
    if (!clampToEdge && (point.x < transform.left || point.x > imageRight
      || point.y < transform.top || point.y > imageBottom)) return null;

    const canvasX = Math.max(transform.left, Math.min(imageRight, point.x));
    const canvasY = Math.max(transform.top, Math.min(imageBottom, point.y));
    return {
      x: Math.max(0, Math.min(transform.sourceWidth - 1,
        Math.round((canvasX - transform.left) * transform.sourceWidth / transform.displayWidth))),
      y: Math.max(0, Math.min(transform.sourceHeight - 1,
        Math.round((canvasY - transform.top) * transform.sourceHeight / transform.displayHeight))),
    };
  }

  function panForZoomAtPoint(current, nextZoom, point, center) {
    const ratio = nextZoom / current.zoom;
    return {
      panX: point.x - center.x - (point.x - center.x - current.panX) * ratio,
      panY: point.y - center.y - (point.y - center.y - current.panY) * ratio,
    };
  }

  function canvasBackingSize(width, height, ratio = 1) {
    const scale = Number(ratio) > 0 ? Number(ratio) : 1;
    return {
      width: Math.max(1, Math.round(Number(width) * scale)),
      height: Math.max(1, Math.round(Number(height) * scale)),
    };
  }

  if (root) root.annotationCoordinates = { canvasBackingSize, canvasPointToImage, panForZoomAtPoint };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { canvasBackingSize, canvasPointToImage, panForZoomAtPoint };
  }
}(typeof window !== 'undefined' ? window : null));
