/** Capability policy is independent of model, budget and adapter identity. */
export type SubagentsPolicy = 'enabled' | 'disabled';
export function parseSubagents(value:string):SubagentsPolicy {
  if(value!=='enabled' && value!=='disabled') throw new Error('Invalid subagents capability policy');
  return value;
}
export const ARMS = {
  'local-normal': {adapter:'local',subagents:'enabled',mode:'normal'},
  codex: {adapter:'codex',subagents:'client-native',mode:'native'},
  opencode: {adapter:'opencode',subagents:'client-native',mode:'native'},
  claude: {adapter:'claude',subagents:'client-native',mode:'native'},
  'local-solo': {adapter:'local',subagents:'disabled',mode:'solo'},
} as const;
export type ArmId = keyof typeof ARMS;
export const ARM_IDS = ['local-normal','local-solo','codex','opencode','claude'] as const satisfies readonly ArmId[];
export function assertModeGate(actual:unknown,expected:SubagentsPolicy) {
  if(actual!==expected) throw new Error('Offline gate does not cover this subagents capability policy');
}
