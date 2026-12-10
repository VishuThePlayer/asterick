export function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="figure">
      <span className="mono">{label}</span>
      <div className="value">{value}</div>
    </div>
  );
}
