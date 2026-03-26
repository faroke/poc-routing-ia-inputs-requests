#!/usr/bin/env node

/**
 * AI Router POC — Petstore Edition
 * 
 * Usage: node router.js <file_path>
 * 
 * Supported formats: .pdf, .csv, .html, .htm
 * LLM backend: Ollama (local) — defaults to llama3.1 or qwen2.5
 * 
 * Flow:
 *   1. Parse input file → extract plain text
 *   2. Send text + endpoint registry to Ollama
 *   3. LLM picks the best matching endpoint
 *   4. Log result to console + logs/<name>-<timestamp>.json
 */

const fs   = require('fs');
const path = require('path');
const { execSync } = require('child_process');

// ─── Config ───────────────────────────────────────────────────────────────────

const CONFIG = {
  ollamaUrl      : process.env.OLLAMA_URL      || 'http://localhost:11434/api/generate',
  ollamaModel    : process.env.OLLAMA_MODEL    || 'qwen2.5:14b',
  registryPath   : process.env.REGISTRY        || './petstore-registry.json',
  amplifierPath  : process.env.AMPLIFIER       || './prompt-amplifier.txt',
  logDir         : './logs',
  maxInputChars  : 3000,   // truncate input sent to LLM to control cost
};

// ─── Registry loading ─────────────────────────────────────────────────────────

function loadRegistry() {
  const raw = fs.readFileSync(CONFIG.registryPath, 'utf8');
  const registry = JSON.parse(raw);
  return registry.endpoints.map(e =>
    `[${e.id}] ${e.method} ${e.path} — ${e.summary}. ${e.description} Tags: ${e.tags.join(', ')}`
  ).join('\n');
}

// ─── Input parsers ────────────────────────────────────────────────────────────

function parsePdf(filePath) {
  // Uses pdftotext (poppler-utils) — must be installed
  try {
    const text = execSync(`pdftotext "${filePath}" -`, { encoding: 'utf8' });
    return text.trim();
  } catch (e) {
    throw new Error(`PDF parsing failed: ${e.message}`);
  }
}

function parseCsv(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.trim().split('\n');
  const headers = lines[0].split(',').map(h => h.trim());
  const rows = lines.slice(1).map(line => {
    const vals = line.split(',').map(v => v.trim());
    return headers.reduce((obj, h, i) => ({ ...obj, [h]: vals[i] }), {});
  });
  // Render as readable text for the LLM
  let text = `CSV with ${rows.length} row(s). Columns: ${headers.join(', ')}.\n\n`;
  rows.slice(0, 5).forEach((row, i) => {
    text += `Row ${i + 1}: ${Object.entries(row).map(([k, v]) => `${k}="${v}"`).join(', ')}\n`;
  });
  return text.trim();
}

function parseHtml(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  // Strip HTML tags, decode basic entities, collapse whitespace
  const text = raw
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return text;
}

function parseInput(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.pdf':  return { type: 'PDF',  text: parsePdf(filePath)  };
    case '.csv':  return { type: 'CSV',  text: parseCsv(filePath)  };
    case '.html':
    case '.htm':  return { type: 'HTML', text: parseHtml(filePath) };
    default:
      throw new Error(`Unsupported file type: ${ext}. Supported: .pdf, .csv, .html`);
  }
}

// ─── Prompt builder ───────────────────────────────────────────────────────────

function loadAmplifier() {
  try {
    return fs.readFileSync(CONFIG.amplifierPath, 'utf8').trim();
  } catch {
    return '';
  }
}

function buildPrompt(inputText, endpointList) {
  const truncated = inputText.slice(0, CONFIG.maxInputChars);
  const amplifier = loadAmplifier();
  return `You are an API routing engine. Your task is to analyze a document and determine which API endpoint best matches its intent.

${amplifier}

AVAILABLE ENDPOINTS:
${endpointList}

DOCUMENT CONTENT:
${truncated}

INSTRUCTIONS:
- Follow the routing rules above step by step
- Select the single most appropriate endpoint from the list above
- If no endpoint matches, use "unknown"
- Respond ONLY with a JSON object, no explanation, no markdown

JSON RESPONSE FORMAT:
{
  "endpoint_id": "string (the [id] from the list)",
  "method": "GET|POST|PUT|DELETE",
  "path": "string",
  "confidence": 0.0 to 1.0,
  "reasoning": "one sentence explaining why",
  "extracted_params": { "key": "value extracted from the document" }
}`;
}

// ─── Ollama call ──────────────────────────────────────────────────────────────

async function callOllama(prompt) {
  const response = await fetch(CONFIG.ollamaUrl, {
    method : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body   : JSON.stringify({
      model : CONFIG.ollamaModel,
      prompt: prompt,
      stream: false,
      options: {
        temperature: 0.1,   // low temp → deterministic routing
        num_predict: 300,
      },
    }),
  });

  if (!response.ok) {
    const err = await response.text();
    throw new Error(`Ollama error ${response.status}: ${err}`);
  }

  const data = await response.json();
  return data.response;
}

// ─── Result parser ────────────────────────────────────────────────────────────

function parseResult(rawLlmOutput) {
  // Extract JSON even if LLM adds surrounding text
  const match = rawLlmOutput.match(/\{[\s\S]*\}/);
  if (!match) throw new Error('LLM returned no valid JSON');
  return JSON.parse(match[0]);
}

// ─── Logger ───────────────────────────────────────────────────────────────────

function logResult(filePath, inputType, result, durationMs) {
  const entry = {
    timestamp   : new Date().toISOString(),
    model       : CONFIG.ollamaModel,
    file        : path.basename(filePath),
    input_type  : inputType,
    duration_ms : durationMs,
    ...result,
  };
  const modelDir = path.join(CONFIG.logDir, CONFIG.ollamaModel.replace(/[/:]/g, '-'));
  fs.mkdirSync(modelDir, { recursive: true });
  const baseName = path.basename(filePath, path.extname(filePath));
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const logPath = path.join(modelDir, `${baseName}-${ts}.json`);
  fs.writeFileSync(logPath, JSON.stringify(entry, null, 2) + '\n');
  entry._logPath = logPath;
  return entry;
}

// ─── Pretty printer ───────────────────────────────────────────────────────────

function printResult(entry) {
  const confidence = Math.round(entry.confidence * 100);
  const bar = '█'.repeat(Math.round(confidence / 10)) + '░'.repeat(10 - Math.round(confidence / 10));

  console.log('\n' + '─'.repeat(60));
  console.log(`  🗂  File        : ${entry.file} (${entry.input_type})`);
  console.log(`  🎯  Endpoint    : ${entry.method} ${entry.path}`);
  console.log(`  🆔  Operation   : ${entry.endpoint_id}`);
  console.log(`  📊  Confidence  : ${bar} ${confidence}%`);
  console.log(`  💬  Reasoning   : ${entry.reasoning}`);
  if (entry.extracted_params && Object.keys(entry.extracted_params).length > 0) {
    console.log(`  📦  Params      : ${JSON.stringify(entry.extracted_params)}`);
  }
  console.log(`  ⏱   Duration    : ${entry.duration_ms}ms`);
  console.log('─'.repeat(60) + '\n');
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const filePath = process.argv[2];

  if (!filePath) {
    console.error('Usage: node router.js <file_path>');
    console.error('Example: node router.js ./test-inputs/test.pdf');
    process.exit(1);
  }

  if (!fs.existsSync(filePath)) {
    console.error(`File not found: ${filePath}`);
    process.exit(1);
  }

  console.log(`\n⚡ AI Router POC — Petstore`);
  console.log(`   Model  : ${CONFIG.ollamaModel} via ${CONFIG.ollamaUrl}`);
  console.log(`   Input  : ${filePath}`);

  let inputType, text;
  try {
    console.log('\n→ Parsing input...');
    ({ type: inputType, text } = parseInput(filePath));
    console.log(`  ✓ Extracted ${text.length} chars from ${inputType}`);
  } catch (e) {
    console.error(`  ✗ Parse error: ${e.message}`);
    process.exit(1);
  }

  const endpointList = loadRegistry();
  const prompt = buildPrompt(text, endpointList);

  console.log('\n→ Calling Ollama...');
  const t0 = Date.now();

  let rawOutput;
  try {
    rawOutput = await callOllama(prompt);
  } catch (e) {
    console.error(`  ✗ Ollama error: ${e.message}`);
    console.error(`  Make sure Ollama is running: ollama serve`);
    console.error(`  And the model is pulled:    ollama pull ${CONFIG.ollamaModel}`);
    process.exit(1);
  }

  const durationMs = Date.now() - t0;
  console.log(`  ✓ Response received in ${durationMs}ms`);

  let result;
  try {
    result = parseResult(rawOutput);
  } catch (e) {
    console.error(`  ✗ Could not parse LLM response: ${e.message}`);
    console.error(`  Raw output: ${rawOutput}`);
    process.exit(1);
  }

  const entry = logResult(filePath, inputType, result, durationMs);
  printResult(entry);
  console.log(`📝 Logged to ${entry._logPath}\n`);
}

main().catch(err => {
  console.error('Unexpected error:', err);
  process.exit(1);
});
