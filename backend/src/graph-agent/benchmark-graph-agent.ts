import 'reflect-metadata';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '@/app.module';
import { ExploreAnswerNetworkService } from './explore-answer-network.service';
import type { BiomedicalAnswer } from './biomedical-answer.contract';
import type { ModelId } from '@/llm/model.constants';

/**
 * Runs the same prepare -> build flow used by the explore-network endpoints.
 *
 * Usage:
 *   pnpm benchmark:graph-agent --input src/graph-agent/benchmark-cases.example.json
 *   pnpm benchmark:graph-agent --input cases.json --output results.json
 */
interface BenchmarkCase {
  id?: string;
  prompt?: string;
  query?: string;
  input?: string | { answer?: string };
  answer?: string;
  model?: ModelId;
  sessionId?: string;
  biomedicalAnswer?: BiomedicalAnswer;
}

interface BenchmarkResult {
  status: 'success' | 'error';
  [key: string]: unknown;
}

function parseArgs(args: string[]) {
  const options: { input?: string; output?: string } = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--input' || arg === '-i') options.input = args[++index];
    else if (arg === '--output' || arg === '-o') options.output = args[++index];
    else if (arg === '--help' || arg === '-h') {
      console.log('Usage: pnpm benchmark:graph-agent --input <cases.json> [--output <results.json>]');
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!options.input) throw new Error('Missing required --input <cases.json> argument.');
  return options;
}

function getQuery(testCase: BenchmarkCase) {
  const query = testCase.query ?? testCase.prompt;
  if (!query?.trim()) throw new Error('Case must provide a non-empty "query" or "prompt".');
  return query.trim();
}

function getAnswer(testCase: BenchmarkCase) {
  const answer = testCase.answer ?? (typeof testCase.input === 'string' ? testCase.input : testCase.input?.answer);
  if (!answer?.trim()) throw new Error('Case must provide a non-empty "answer" or "input" string/object.answer.');
  return answer.trim();
}

async function run() {
  const options = parseArgs(process.argv.slice(2));
  const inputPath = path.resolve(options.input!);
  const parsed = JSON.parse(await readFile(inputPath, 'utf8')) as unknown;
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('Input JSON must be a non-empty array of benchmark cases.');
  }

  let app: Awaited<ReturnType<typeof NestFactory.createApplicationContext>>;
  try {
    app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  } catch (error) {
    throw new Error(
      `Could not initialize the backend application context: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const exploreService = app.get(ExploreAnswerNetworkService);
  const cases = parsed as BenchmarkCase[];
  const results: BenchmarkResult[] = [];

  try {
    for (let index = 0; index < cases.length; index += 1) {
      const testCase = cases[index];
      const caseId = testCase.id?.trim() || `case-${index + 1}`;
      const query = getQuery(testCase);
      const answer = getAnswer(testCase);
      const sessionId = testCase.sessionId ?? `benchmark-${Date.now()}-${index + 1}`;
      const startedAt = new Date().toISOString();
      const prepareStarted = performance.now();
      let prepared: Awaited<ReturnType<typeof exploreService.prepare>> | undefined;

      try {
        prepared = await exploreService.prepare({
          query,
          answer,
          sessionId,
          model: testCase.model,
          biomedicalAnswer: testCase.biomedicalAnswer,
        });
        const prepareDurationMs = Math.round(performance.now() - prepareStarted);
        const buildStarted = performance.now();
        const built = await exploreService.build({
          preparationId: prepared.preparationId,
          sessionId,
        });
        const buildDurationMs = Math.round(performance.now() - buildStarted);

        results.push({
          id: caseId,
          status: 'success',
          startedAt,
          completedAt: new Date().toISOString(),
          input: { query, answer, model: testCase.model ?? null },
          timings: {
            prepareMs: prepareDurationMs,
            buildMs: buildDurationMs,
            totalMs: prepareDurationMs + buildDurationMs,
          },
          stages: {
            extraction: {
              answer: prepared.telemetry.biomedicalAnswer,
              extractedEntities: prepared.telemetry.extractedEntities,
              llmEntities: prepared.telemetry.llmEntities,
              canonicalEntities: prepared.telemetry.canonicalEntities,
              validation: prepared.telemetry.extractionValidation,
              intent: prepared.intent,
            },
            entityMatching: {
              candidateMatches: prepared.telemetry.candidateMatches,
              matchedEntities: prepared.telemetry.matchedEntities,
              candidateCount: prepared.candidateCount,
            },
            seedSelection: {
              primarySeeds: prepared.telemetry.primarySeeds,
              relatedCandidates: prepared.telemetry.relatedCandidates,
              resolvedSeeds: prepared.telemetry.resolvedSeeds,
              selectedSeeds: prepared.telemetry.selectedSeeds,
              droppedSeeds: prepared.telemetry.droppedSeeds,
              rejectedItems: prepared.rejectedItems,
            },
            graphBuild: {
              plan: built.graphEvidence.plan,
              seedNodeIds: built.seedNodeIds,
              graph: built.graph,
              graphActions: built.graphActions,
              evidence: built.graphEvidence,
              telemetry: built.graphBuildTelemetry,
            },
            conversationState: built.graphState,
          },
          // Preserve full endpoint payloads for future metrics without losing stage labels above.
          raw: { prepare: prepared, build: built },
        });
      } catch (error) {
        results.push({
          id: caseId,
          status: 'error',
          startedAt,
          completedAt: new Date().toISOString(),
          input: { query, answer, model: testCase.model ?? null },
          error: error instanceof Error ? { name: error.name, message: error.message } : String(error),
          stages: prepared
            ? {
                extraction: {
                  answer: prepared.telemetry.biomedicalAnswer,
                  extractedEntities: prepared.telemetry.extractedEntities,
                  llmEntities: prepared.telemetry.llmEntities,
                  canonicalEntities: prepared.telemetry.canonicalEntities,
                  validation: prepared.telemetry.extractionValidation,
                  intent: prepared.intent,
                },
                entityMatching: {
                  candidateMatches: prepared.telemetry.candidateMatches,
                  matchedEntities: prepared.telemetry.matchedEntities,
                  candidateCount: prepared.candidateCount,
                },
                seedSelection: {
                  primarySeeds: prepared.telemetry.primarySeeds,
                  relatedCandidates: prepared.telemetry.relatedCandidates,
                  resolvedSeeds: prepared.telemetry.resolvedSeeds,
                  selectedSeeds: prepared.telemetry.selectedSeeds,
                  droppedSeeds: prepared.telemetry.droppedSeeds,
                  rejectedItems: prepared.rejectedItems,
                },
              }
            : undefined,
          raw: prepared ? { prepare: prepared } : undefined,
        });
      }
    }
  } finally {
    await app.close();
  }

  const report = {
    benchmark: 'graph-agent-explore-answer-network',
    generatedAt: new Date().toISOString(),
    inputFile: inputPath,
    summary: {
      total: results.length,
      succeeded: results.filter((result) => result.status === 'success').length,
      failed: results.filter((result) => result.status === 'error').length,
    },
    results,
  };
  const serialized = `${JSON.stringify(report, null, 2)}\n`;
  if (options.output) {
    const outputPath = path.resolve(options.output);
    await writeFile(outputPath, serialized, 'utf8');
    console.log(`Wrote ${report.summary.succeeded}/${report.summary.total} benchmark results to ${outputPath}`);
  } else {
    console.log(serialized);
  }
  for (const result of results.filter((entry) => entry.status === 'error')) {
    const error = result.error;
    const message = typeof error === 'object' && error !== null && 'message' in error ? error.message : error;
    console.error(`Benchmark case ${String(result.id)} failed: ${String(message)}`);
  }

  // Several imported throttler providers own Redis clients without lifecycle
  // hooks. This standalone CLI has already saved its output, so exit explicitly.
  process.exit(report.summary.failed > 0 ? 1 : 0);
}

run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
