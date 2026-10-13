/** FlowState mark: a skyline of spires above a flow wave, with the TRIG lab wordmark. */
export function Logo({ size = 28, wordmark = false }: { size?: number; wordmark?: boolean }) {
  return (
    <svg
      width={wordmark ? size * 4.6 : size}
      height={size}
      viewBox={wordmark ? '0 0 184 40' : '0 0 40 40'}
      role="img"
      aria-label="FlowState by TRIG"
      xmlns="http://www.w3.org/2000/svg"
    >
      <g fill="none">
        <path
          d="M3 20 V14 h3 v-4 l1.5-3 l1.5 3 v4 h3 V9 l2.5-6 l2.5 6 v5 h3 v-3 h2 v-5 l1.5-2 l1.5 2 v5 h2 v-2 l2-3 l2 3 v7 z"
          fill="currentColor"
        />
        <path
          d="M3 27 C9 22 13 22 19 27 S29 32 37 25"
          stroke="var(--fs-accent, #2563eb)"
          strokeWidth="3"
          strokeLinecap="round"
        />
        <path
          d="M3 34 C9 29 13 29 19 34 S29 39 37 32"
          stroke="var(--fs-accent, #2563eb)"
          strokeWidth="3"
          strokeLinecap="round"
          opacity=".5"
        />
      </g>
      {wordmark && (
        <g fill="currentColor" fontFamily="Inter, system-ui, sans-serif">
          <text x="48" y="19" fontSize="17" fontWeight="800" letterSpacing="3">
            TRIG
          </text>
          <rect x="48" y="23" width="132" height="2" />
          <text x="48" y="37" fontSize="13" fontWeight="500" letterSpacing="1">
            Flow<tspan fontWeight="800">State</tspan>
          </text>
        </g>
      )}
    </svg>
  )
}
