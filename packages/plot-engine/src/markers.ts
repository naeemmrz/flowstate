// ---------- marker names inside stain labels ($PnS) ----------

/** A fluorochrome, dye or reporter as cytometers write it after the marker in $PnS. */
const FLUOR = new RegExp(
  `^(?:${[
    'PE(?:[- ]?(?:Cy\\d(?:\\.\\d)?|Cy\\d\\.?\\d|Dazzle\\s*594|CF\\d{3}|Fire\\s*\\d{3}|Texas\\s*Red|eFluor\\s*\\d{3}|Vio\\s*\\d{3}|Alexa\\s*Fluor\\S*\\s*\\d{3}))*',
    'APC(?:[- ]?(?:Cy\\d(?:\\.\\d)?|H7|R700|Fire\\s*\\d{3}|eFluor\\s*\\d{3}|Vio\\s*\\d{3}|Alexa\\s*Fluor\\S*\\s*\\d{3}))*',
    'PerCP(?:[- ]?(?:Cy\\d(?:\\.\\d)?|eFluor\\s*\\d{3}|Vio\\s*\\d{3}))*',
    'FITC',
    'BUV\\s*\\d{3}',
    'BV\\s*\\d{3}',
    'BB\\s*\\d{3}',
    'Brilliant\\s+(?:Violet|Ultraviolet|UltraViolet|Blue)\\S*\\s*\\d{3}',
    'Alexa\\s*Fluor\\S*\\s*\\d{3}',
    'AF\\s*\\d{3}',
    'eFluor\\s*\\d{3}',
    'Pacific\\s*(?:Blue|Orange)',
    'Super\\s*Bright\\s*\\d{3}',
    'SB\\s*\\d{3}',
    'Spark\\s*\\w*\\s*\\d{3}',
    'NovaFluor\\s*\\w+(?:\\s*\\d{3})?',
    'Qdot\\s*\\d{3}',
    'DyLight\\s*\\d{3}',
    'iFluor\\s*\\d{3}',
    'Cy\\d(?:\\.\\d)?',
    'Zombie\\s*\\w+',
    'LIVE\\s*/\\s*DEAD.*',
    'Fixable\\s.*',
    'Viability\\s.*',
    'DAPI',
    '7-?AAD',
    'Hoechst.*',
    'E?[GYCB]FP',
    'mCherry',
    'tdTomato',
    'mNeonGreen',
    'Venus',
  ].join('|')})(?:[-_ ][AHW])?$`,
  'i',
)

/**
 * The marker of a stain label ($PnS) that also names its fluorochrome and channel feature, as the
 * Attune and other cytometers write them: "Helios-PE-A" → "Helios", "CD127-Brilliant Violet 421-A"
 * → "CD127", "LD-Fixable Near IR-A" → "LD". The first cut after which the rest is a fluorochrome
 * (with an optional "-A" / "-H" / "-W") wins, so "HLA-DR-PE" keeps "HLA-DR". A label that is not
 * marker plus fluorochrome is kept as it is; a lone fluorochrome loses only its "-A".
 */
export function stainMarker(stain: string): string {
  const s = stain.trim()
  for (let i = 1; i < s.length; i++) {
    if (!/[-_ ]/.test(s[i] as string)) continue
    const head = s.slice(0, i).trim()
    if (head && FLUOR.test(s.slice(i + 1).trim())) return head
  }
  return FLUOR.test(s) ? s.replace(/[-_ ][AHW]$/i, '') : s
}
