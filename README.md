# AI Document Router — POC

Proof of concept for AI-powered API routing. Given an input document (PDF, CSV, or HTML), a local LLM analyzes its content and selects the most appropriate API endpoint from a registry.

Uses the [Swagger Petstore](https://petstore.swagger.io/) as the target API.

## How it works

```
input document → parser → [prompt amplifier] + endpoint registry → Ollama LLM → routing decision
```

1. **Parse** the input file into plain text (PDF via `pdftotext`, CSV and HTML natively)
2. **Build the prompt** by combining the extracted text with the endpoint registry and a prompt amplifier that provides CRUD reasoning rules
3. **Send to Ollama** — the LLM returns a JSON object with the matched endpoint, confidence score, reasoning, and extracted parameters
4. **Log the result** to `logs/<filename>-<timestamp>.json`

## Prerequisites

- [Node.js](https://nodejs.org/) >= 18
- [Ollama](https://ollama.ai/) running locally
- `pdftotext` (from `poppler-utils`) for PDF support

## Setup

```bash
# Pull the recommended model
ollama pull qwen2.5:14b
```

## Usage

```bash
node router.js <file_path>
```

Examples:

```bash
node router.js ./inputs/file.pdf
node router.js ./inputs/mail.html
node router.js ./inputs/table.csv
```

Override the model or Ollama URL via environment variables:

```bash
OLLAMA_MODEL=mistral-small node router.js ./inputs/file.pdf
OLLAMA_URL=http://remote-host:11434/api/generate node router.js ./inputs/mail.html
```

## Project structure

```
router.js               Main script — parsers, prompt builder, Ollama client, logger
petstore-registry.json  Endpoint registry with enriched descriptions and trigger keywords
prompt-amplifier.txt    CRUD reasoning rules injected into the LLM prompt
inputs/                 Sample test documents (PDF, CSV, HTML)
logs/                   Generated routing results (one JSON file per run)
```

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `OLLAMA_URL` | `http://localhost:11434/api/generate` | Ollama API endpoint |
| `OLLAMA_MODEL` | `qwen2.5:14b` | Model name |
| `REGISTRY` | `./petstore-registry.json` | Path to endpoint registry |
| `AMPLIFIER` | `./prompt-amplifier.txt` | Path to prompt amplifier file |

## Supported input formats

| Format | Parser | Notes |
|---|---|---|
| PDF | `pdftotext` (poppler-utils) | Must be installed on the system |
| CSV | Built-in | Displays first 5 rows as readable text |
| HTML | Built-in | Strips tags, scripts, styles |
