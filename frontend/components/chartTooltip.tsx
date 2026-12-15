type ChartTooltipProps = {
  x: number;
  y: number;
  lines: string[];
  containerWidth?: number;
};

function ChartTooltip({ x, y, lines, containerWidth }: ChartTooltipProps) {
  const estimatedWidth = 175;
  const flipLeft =
    typeof containerWidth === "number" &&
    containerWidth > 0 &&
    x + estimatedWidth + 16 > containerWidth;

  const left = flipLeft ? Math.max(4, x - estimatedWidth - 10) : x;
  const top = Math.max(4, y);

  return (
    <div
      className="chart-tooltip"
      style={{
        left,
        top,
        transform: flipLeft ? "translate(0, -10px)" : "translate(10px, -10px)"
      }}
    >
      {lines.map((line, index) => (
        <div
          key={`${line}-${index}`}
          className={index === 0 ? "chart-tooltip-value" : "chart-tooltip-time"}
        >
          {line}
        </div>
      ))}
    </div>
  );
}

export default ChartTooltip;
