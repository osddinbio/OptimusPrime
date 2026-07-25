import type { UIMessage } from 'ai';
import type { SerializedGraphPayload } from './optimuskg';

export interface ResolvedEntity {
  id: string;
  query: string;
  displayName: string;
  typeCode: string;
  typeName: string;
  confidence: number;
  matchedOn: string[];
  source: 'query' | 'selected' | 'memory';
}

export interface GraphSelectionNodeContext {
  id: string;
  label: string;
  nodeType?: string;
}

export interface GraphSelectionEdgeContext {
  id: string;
  source: string;
  target: string;
  relation?: string;
}

export interface GraphNetworkContext {
  totalNodes: number;
  totalEdges: number;
  selectedNodeIds?: string[];
  selectedEdgeIds?: string[];
  visibleNodeIds?: string[];
  visibleEdgeIds?: string[];
  visibleNodeContext?: GraphSelectionNodeContext[];
  topNodeTypes?: Array<{
    type: string;
    count: number;
  }>;
}

export interface RetrievalPlanStep {
  id: string;
  intent: string;
  operation: string;
  executor: string;
  tool: string;
  description: string;
  params: Record<string, unknown>;
}

export interface GraphEvidenceItem {
  id: string;
  kind: 'entity' | 'relation' | 'path' | 'guideline' | 'query';
  title: string;
  summary: string;
  score: number;
  nodeIds: string[];
  edgeIds: string[];
  metadata?: Record<string, unknown>;
}

export interface GraphEvidenceAssessment {
  confidence: number;
  confidenceLabel: 'low' | 'medium' | 'high';
  isInsufficient: boolean;
  needsReplan: boolean;
  rationale: string;
  analyticalCoverage: number;
  provenanceCoverage: number;
  matchedOperations: string[];
  replanAttempts: number;
}

export interface GraphValidationSummary {
  passed: boolean;
  seedRetention: boolean;
  requestedTypeCoverage: number;
  connectedNodeCoverage: number;
  unrelatedNodeRatio: number;
  reasons: string[];
  repairHints: string[];
}

export interface GraphEvidenceBundle {
  query: string;
  resolvedEntities: ResolvedEntity[];
  plan: RetrievalPlanStep[];
  items: GraphEvidenceItem[];
  insufficientEvidence: boolean;
  warnings: string[];
  confidence: number;
  confidenceLabel: GraphEvidenceAssessment['confidenceLabel'];
  provenanceHighlights: string[];
  assessment: GraphEvidenceAssessment;
  graphValidation?: GraphValidationSummary;
  followUpSuggestions?: string[];
}

export type GraphDebugStage =
  | 'clarification'
  | 'routing'
  | 'graph-context'
  | 'decomposition'
  | 'extraction'
  | 'intent'
  | 'resolution'
  | 'planning'
  | 'retrieval'
  | 'validation'
  | 'replanning'
  | 'interpretation'
  | 'tool-call'
  | 'answer';

export interface ConversationSemanticMemory {
  currentInvestigation?: string;
  lastIntent?: string;
  activeDiseases: string[];
  activeGenes: string[];
  activeProteins: string[];
  activeDrugs: string[];
  activePathways: string[];
  topicalConcepts: string[];
}

export type GraphDebugStatus = 'info' | 'success' | 'warning';

export interface GraphDebugStep {
  id: string;
  stage: GraphDebugStage;
  title: string;
  summary: string;
  status: GraphDebugStatus;
  createdAt: string;
  details?: Record<string, unknown>;
  llm?: {
    used: boolean;
    mode: 'direct' | 'assisted';
    deductions: string[];
  };
}

export interface ConversationGraphState {
  sessionId: string;
  activeEntities: ResolvedEntity[];
  resolvedNodeIds: string[];
  frontierNodeIds: string[];
  retrievedNodeIds: string[];
  evidenceCache: GraphEvidenceItem[];
  priorQueries: string[];
  lastPlan: RetrievalPlanStep[];
  selectedNodeIds: string[];
  selectedEdgeIds: string[];
  visibleNodeIds: string[];
  visibleEdgeIds: string[];
  memory?: ConversationSemanticMemory;
  updatedAt: string;
}

export type GraphAction =
  | {
      id: string;
      type: 'load-subgraph';
      mode: 'replace' | 'merge';
      graph: SerializedGraphPayload;
      highlightNodeIds?: string[];
      focusMode?: 'highlighted' | 'fit-viewport';
    }
  | {
      id: string;
      type: 'highlight-path';
      nodeIds: string[];
      edgeIds: string[];
    }
  | {
      id: string;
      type: 'focus-nodes';
      nodeIds: string[];
    };

export interface GraphAgentDataParts {
  [key: string]: unknown;
  graphEvidence: GraphEvidenceBundle;
  graphActions: GraphAction[];
  graphDebug: GraphDebugStep[];
  graphState: {
    sessionId: string;
    state: ConversationGraphState;
  };
}

export type GraphAgentUIMessage = UIMessage<never, GraphAgentDataParts>;
