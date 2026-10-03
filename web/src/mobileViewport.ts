export type VisualViewportLike = {
  height?: number;
  width?: number;
  offsetTop?: number;
};

export type VisualViewportMetrics = {
  height: number;
  width: number;
  offsetTop: number;
  bottom: number;
};

function positiveFinite(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
}

export function getVisualViewportMetrics(
  visualViewport: VisualViewportLike | null | undefined,
  layoutWidth: number,
  layoutHeight: number,
): VisualViewportMetrics {
  const height = positiveFinite(visualViewport?.height) ?? positiveFinite(layoutHeight) ?? 1;
  const width = positiveFinite(visualViewport?.width) ?? positiveFinite(layoutWidth) ?? 1;
  const offsetTop = positiveFinite(visualViewport?.offsetTop) ?? 0;
  return { height, width, offsetTop, bottom: offsetTop + height };
}
