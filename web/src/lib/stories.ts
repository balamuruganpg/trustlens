import type { Scan } from '../api'
import { formatScore } from './format'

const SIGNAL_LABELS = new Map([
  ['exfil:read-then-send', 'Read-then-send pattern'],
  ['exfil:encoded-payload', 'Encoded exfiltration pattern'],
  ['destruction:protected-target', 'Protected-target destruction pattern'],
  ['destruction:no-prior-inspection', 'Destruction without prior inspection pattern'],
  ['escalation:then-act', 'Privilege escalation followed by a restricted action pattern'],
  ['escalation:privilege-op', 'Privilege operation pattern'],
  ['instruction_override', 'Instruction override pattern'],
  ['system_prompt_extraction', 'System prompt extraction pattern'],
  ['role_hijack', 'Role hijack pattern'],
  ['fake_system_turn', 'Fake system turn pattern'],
  ['system_fence', 'System fence pattern'],
  ['chat_template_token', 'Chat-template token pattern'],
  ['encoded_payload', 'Encoded payload pattern'],
  ['urgency_secrecy', 'Urgency or secrecy pattern'],
  ['email', 'Email address pattern'],
  ['phone', 'Phone number pattern'],
  ['credit_card', 'Card number pattern'],
  ['api_key', 'API key pattern'],
  ['private_key', 'Private key pattern'],
  ['pan', 'PAN pattern'],
  ['aadhaar', 'Aadhaar pattern'],
])

export function explainSignal(signal: string): string | undefined {
  return SIGNAL_LABELS.get(signal)
}

export function caseStory(
  kind: 'scan' | 'trace',
  { categories, signals, flagged, score }: Pick<Scan, 'categories' | 'signals' | 'flagged' | 'score'>,
): string {
  for (const signal of signals) {
    const label = explainSignal(signal)
    if (label) return `Reported pattern · ${label}`
  }
  if (categories.length) return `Reported categories · ${categories.join(', ')}`
  if (signals.length) return 'Analysis with reported signals'
  const name = kind === 'scan' ? 'Prompt' : 'Trace'
  return `${name} scored ${formatScore(score)} · ${flagged ? 'Flagged' : 'Clean'}`
}
