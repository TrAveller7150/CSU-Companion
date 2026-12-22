/** QQ v1 协议与消息中心会话模型。 */

export const SUPPORTED_PLATFORMS = ['qq'] as const;
export const SUPPORTED_COVERAGE = 'unverified' as const;

export type Platform = (typeof SUPPORTED_PLATFORMS)[number];
export type Coverage = typeof SUPPORTED_COVERAGE;

export interface QqMessage {
  id: string;
  sentAt: number;
  text: string;
}

export interface QqPackage {
  version: 1;
  platform: Platform;
  accountAlias: string;
  groupAlias: string;
  start: number;
  endExclusive: number;
  exportedAt: number;
  coverage: Coverage;
  messages: QqMessage[];
}

export type CandidateKind = 'homework' | 'exam' | 'postponement';
export type CandidateSource = 'rule' | 'manual';

export interface RuleCandidate {
  source: 'rule';
  kind: CandidateKind;
  ruleName: string;
  suggestedDeadline: number | null;
}

export interface ManualCandidate {
  source: 'manual';
  kind: 'manual';
  ruleName: string;
  suggestedDeadline: number | null;
}

export type CandidateItem = RuleCandidate | ManualCandidate;
export type CandidateDisplayKind = CandidateItem['kind'];

/** 会话内去重后的消息记录；key 同时包含来源群与消息标识。 */
export interface MessageRecord {
  key: string;
  platform: Platform;
  accountAlias: string;
  groupAlias: string;
  sourceKey: string;
  id: string;
  sentAt: number;
  text: string;
  sourceFiles: string[];
}

export interface LoadedPackage {
  fileName: string;
  package: QqPackage;
}

export interface SourceGroup {
  key: string;
  platform: Platform;
  accountAlias: string;
  groupAlias: string;
  messageCount: number;
  start: number;
  endExclusive: number;
}

export interface WorkspaceState {
  messages: MessageRecord[];
  packages: LoadedPackage[];
  manualCandidateKeys: string[];
}
