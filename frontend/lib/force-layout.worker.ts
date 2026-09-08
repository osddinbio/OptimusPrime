// workers/force-layout.worker.ts
import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  type Simulation,
  type SimulationLinkDatum,
} from 'd3-force';

interface WorkerNode {
  ID: string;
  x?: number;
  y?: number;
  vx?: number;
  vy?: number;
  fx?: number | null;
  fy?: number | null;
}

interface WorkerEdge {
  source: string;
  target: string;
}

interface InitMessage {
  type: 'init';
  nodes: WorkerNode[];
  edges: WorkerEdge[];
  settings: {
    linkDistance: number;
    chargeStrength: number;
    collideRadius: number;
  };
}

interface UpdateSettingsMessage {
  type: 'updateSettings';
  settings: {
    linkDistance: number;
    chargeStrength: number;
    collideRadius: number;
  };
}

interface ControlMessage {
  type: 'start' | 'stop';
}

type WorkerMessage = InitMessage | UpdateSettingsMessage | ControlMessage;

let simulation: Simulation<WorkerNode, SimulationLinkDatum<WorkerNode>> | null = null;
let nodes: WorkerNode[] = [];
let edges: SimulationLinkDatum<WorkerNode>[] = [];
let idsSent = false;
let finished = false;
let stopTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * d3's simulation.stop() does NOT dispatch 'end', so the hard-stop timer below has to announce
 * it itself - otherwise the main thread never gets its final full refresh or camera fit.
 */
function finish() {
  if (finished) return;
  finished = true;
  if (stopTimer) {
    clearTimeout(stopTimer);
    stopTimer = null;
  }
  self.postMessage({ type: 'end' });
}

function createSimulation(settings: InitMessage['settings']) {
  simulation = forceSimulation<WorkerNode, SimulationLinkDatum<WorkerNode>>(nodes)
    .force(
      'link',
      forceLink<WorkerNode, SimulationLinkDatum<WorkerNode>>(edges)
        .id(d => d.ID)
        .distance(settings.linkDistance),
    )
    .force('charge', forceManyBody().strength(settings.chargeStrength).theta(0.8))
    .force('collide', forceCollide(settings.collideRadius))
    .on('tick', () => {
      // Ship positions as a transferable Float32Array instead of structured-cloning an array of
      // V objects ~60 times a second. `ids` only rides along on the first tick of a run; the main
      // thread caches the id -> slot mapping from it.
      const positions = new Float32Array(nodes.length * 2);
      for (let i = 0; i < nodes.length; i += 1) {
        positions[i * 2] = nodes[i].x ?? 0;
        positions[i * 2 + 1] = nodes[i].y ?? 0;
      }

      const payload: { type: string; positions: Float32Array; ids?: string[] } = {
        type: 'tick',
        positions,
      };
      if (!idsSent) {
        payload.ids = nodes.map(node => node.ID);
        idsSent = true;
      }

      self.postMessage(payload, [positions.buffer]);
    })
    .on('end', () => {
      finish();
    });
}

self.onmessage = (event: MessageEvent<WorkerMessage>) => {
  const { data } = event;

  switch (data.type) {
    case 'init': {
      nodes = data.nodes;
      edges = data.edges.map(edge => ({
        source: edge.source,
        target: edge.target,
      }));

      idsSent = false;
      finished = false;
      if (stopTimer) clearTimeout(stopTimer);

      createSimulation(data.settings);

      // Hard ceiling only - d3 normally fires `end` on its own once alpha decays below alphaMin.
      // The old ladder ran 15-30s for small graphs, which is 15-30s of the main thread applying
      // positions and refreshing sigma while the user waits.
      const nodeCount = nodes.length;
      const autoStopDelay = nodeCount > 1000 ? 5000 : 8000;

      simulation?.alpha(1).restart();

      stopTimer = setTimeout(() => {
        simulation?.stop();
        finish();
      }, autoStopDelay);

      break;
    }

    case 'updateSettings':
      if (simulation && edges) {
        simulation.force(
          'link',
          forceLink<WorkerNode, SimulationLinkDatum<WorkerNode>>(edges)
            .id(d => d.ID)
            .distance(data.settings.linkDistance),
        );
        simulation.force('collide', forceCollide(data.settings.collideRadius));
        simulation.force('charge', forceManyBody().strength(data.settings.chargeStrength).theta(0.8));
        finished = false;
        simulation.alpha(0.3).restart();
      }
      break;

    case 'start':
      finished = false;
      simulation?.alpha(1).restart();
      break;

    case 'stop':
      simulation?.stop();
      finish();
      break;
  }
};
