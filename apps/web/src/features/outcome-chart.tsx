import { Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';

const colors: Record<string, string> = {
  Succeeded: 'var(--green)',
  Failed: 'var(--red)',
  Cancelled: 'var(--muted)',
  Reconciliation: 'var(--tone-approval)',
};

export default function OutcomeChart({
  data,
}: {
  data: { name: string; value: number }[];
}) {
  const outcomes = data.map((item) => ({ ...item, fill: colors[item.name] }));
  const total = outcomes.reduce((sum, item) => sum + item.value, 0);
  return (
    <div className="outcome-chart">
      <div className="outcome-plot">
        <ResponsiveContainer width="100%" height={182}>
          <PieChart>
            <Tooltip
              cursor={false}
              contentStyle={{
                background: 'var(--surface)',
                borderColor: 'var(--border)',
                borderRadius: 8,
                color: 'var(--text)',
              }}
            />
            <Pie
              data={outcomes}
              nameKey="name"
              dataKey="value"
              innerRadius={57}
              outerRadius={79}
              paddingAngle={2}
              stroke="none"
              isAnimationActive={false}
            />
          </PieChart>
        </ResponsiveContainer>
        <div className="outcome-total" aria-hidden>
          <strong>{total.toLocaleString()}</strong>
          <small>Known outcomes</small>
        </div>
      </div>
      <ul className="outcome-legend" aria-label="Execution outcome counts">
        {Object.entries(colors).map(([name, color]) => (
          <li key={name}>
            <span style={{ background: color }} aria-hidden />
            <span>{name}</span>
            <strong>
              {outcomes
                .find((item) => item.name === name)
                ?.value.toLocaleString() ?? 'Unknown'}
            </strong>
          </li>
        ))}
      </ul>
    </div>
  );
}
