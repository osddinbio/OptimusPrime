#!/usr/bin/env node
// ponytail: plain fetch + manual .env read, no dotenv/openai SDK - just measuring raw NVIDIA
// call latency for the exact prompt shape /explore uses (system prompt + JSON schema instructions).
// Usage: node backend/scripts/test-nvidia-latency.js ["your query"] [model]
'use strict';

const fs = require('fs');
const path = require('path');
const { request: httpRequest } = require('http');
const { request: httpsRequest } = require('https');
const { connect: tlsConnect } = require('tls');
const { Readable } = require('stream');

function loadEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = /^\s*([\w.]+)\s*=\s*(.*)\s*$/.exec(line);
    if (match) out[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

const env = { ...loadEnv(path.join(__dirname, '../.env')), ...process.env };
const NVIDIA_API_KEY = env.NVIDIA_API_KEY;
const NVIDIA_BASE_URL = (env.NVIDIA_BASE_URL || 'https://integrate.api.nvidia.com/v1').replace(/\/$/, '');

if (!NVIDIA_API_KEY) {
  console.error('NVIDIA_API_KEY not found in backend/.env or environment.');
  process.exit(1);
}

const query = process.argv[2] || 'Give me top 5 of each genes, diseases and drugs that relates to diabetes';
const model = process.argv[3] || 'openai/gpt-oss-120b'; // MODEL_DEFINITIONS.GPT_OSS - the nvidia default

// Same CONNECT-tunnel approach as backend/src/llm/proxy.ts - this network needs an outbound HTTP
// proxy to reach NVIDIA at all, so a plain fetch() times out without this.
function proxyFetch(targetUrl, init) {
  const proxyHost = env.LLM_PROXY_HOST;
  const proxyPort = env.LLM_PROXY_PORT;
  if (!proxyHost || !proxyPort) {
    return fetch(targetUrl, init);
  }

  const target = new URL(targetUrl);
  const auth =
    env.LLM_PROXY_USERNAME || env.LLM_PROXY_PASSWORD
      ? `Basic ${Buffer.from(`${env.LLM_PROXY_USERNAME || ''}:${env.LLM_PROXY_PASSWORD || ''}`).toString('base64')}`
      : null;

  return new Promise((resolve, reject) => {
    const connectReq = httpRequest({
      host: proxyHost,
      port: proxyPort,
      method: 'CONNECT',
      path: `${target.hostname}:443`,
      headers: { Host: `${target.hostname}:443`, ...(auth ? { 'Proxy-Authorization': auth } : {}) },
    });

    connectReq.once('connect', (res, socket, head) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`Proxy CONNECT failed with status ${res.statusCode}`));
        return;
      }
      if (head.length > 0) socket.unshift(head);

      const tlsSocket = tlsConnect({ socket, servername: target.hostname }, () => {
        const outbound = httpsRequest(
          {
            host: target.hostname,
            port: 443,
            method: init.method || 'GET',
            path: `${target.pathname}${target.search}`,
            headers: init.headers,
            createConnection: () => tlsSocket,
          },
          (response) => {
            resolve(
              new Response(Readable.toWeb(response), {
                status: response.statusCode || 200,
                statusText: response.statusMessage || '',
                headers: response.headers,
              }),
            );
          },
        );
        outbound.once('error', reject);
        outbound.end(init.body);
      });
      tlsSocket.once('error', reject);
    });

    connectReq.once('error', reject);
    connectReq.end();
  });
}

// Same system prompt as EXPLORE_BIOMEDICAL_ANSWER_SYSTEM_PROMPT (backend/src/llm/system-prompts.ts),
// trimmed to what actually drives latency: the JSON contract + rules the model has to satisfy.
const systemPrompt = `You produce structured biomedical answers for Optimus Prime's /explore page.
Return strict JSON only.
Output contract:
{
  "answer": "...",
  "entities": [{ "name": "...", "nodeType": "Gene|Disease|BiologicalProcess|Phenotype|Drug|Anatomy|MolecularFunction|CellularComponent|Pathway|Exposure" }],
  "concepts": [{ "name": "...", "nodeType": "Gene|Disease|BiologicalProcess|Phenotype|Drug|Anatomy|MolecularFunction|CellularComponent|Pathway|Exposure" }],
  "intent": { "primaryGoal": "...", "focusNodeTypes": ["..."], "preferredExpansionTypes": ["..."] }
}
Answer the biomedical question directly in concise, informative prose. Extract only graph-worthy
biomedical items using canonical names. Never collapse multiple genes/diseases/drugs into one string.
Entities and concepts are mandatory outputs.`;

const userPrompt = `Answer the biomedical question and return graph-ready entities, concepts, and graph intent in one JSON object.\n\nQuery: ${query}`;

async function main() {
  console.log(`Model: ${model}`);
  console.log(`Query: ${query}\n`);

  const t0 = Date.now();
  const response = await proxyFetch(`${NVIDIA_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${NVIDIA_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0,
      max_tokens: 1800,
      response_format: { type: 'json_object' },
      stream: true,
    }),
  });
  const headersMs = Date.now() - t0;
  console.log(`Time to response headers (status ${response.status}): ${headersMs}ms`);

  if (!response.ok || !response.body) {
    console.error(await response.text());
    process.exit(1);
  }

  let firstChunkMs = null;
  let fullText = '';
  let chunkCount = 0;

  for await (const chunk of response.body) {
    if (firstChunkMs === null) {
      firstChunkMs = Date.now() - t0;
      console.log(`Time to first streamed chunk (TTFB): ${firstChunkMs}ms`);
    }
    chunkCount += 1;
    for (const line of chunk.toString('utf8').split('\n')) {
      const data = line.replace(/^data:\s*/, '').trim();
      if (!data || data === '[DONE]') continue;
      try {
        const delta = JSON.parse(data).choices?.[0]?.delta?.content;
        if (delta) fullText += delta;
      } catch {
        // ignore partial/non-JSON keep-alive lines
      }
    }
  }

  const totalMs = Date.now() - t0;
  console.log(`\nChunks received: ${chunkCount}`);
  console.log(`Total time (full JSON object ready): ${totalMs}ms`);
  console.log(`Output length: ${fullText.length} chars`);
  console.log('\n--- raw model output ---');
  console.log(fullText);
}

main().catch((error) => {
  console.error('Request failed:', error);
  process.exit(1);
});
