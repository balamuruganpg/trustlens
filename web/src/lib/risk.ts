/** Playback treats a step as an incident at this risk. Display only. */
export const INCIDENT_RISK = 0.5

export function isIncident(risk: number): boolean {
  return typeof risk === 'number' && Number.isFinite(risk) && risk >= INCIDENT_RISK
}
